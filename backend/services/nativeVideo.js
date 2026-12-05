import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { EpisodeError } from "./episodeSpec.js";

const exec = promisify(execFile);
const ffmpeg = () => process.env.FFMPEG_PATH || "ffmpeg";
const ffprobe = () => process.env.FFPROBE_PATH || "ffprobe";
const sourceFormats = "mov,mp4,matroska,webm";
const ratios = {
  vertical: [1080, 1920],
  square: [1080, 1080],
  landscape: [1920, 1080],
};

export async function probeSource(directory, filename, maxSeconds, signal) {
  let info;
  try {
    const { stdout } = await exec(ffprobe(), [
      "-v", "error", "-protocol_whitelist", "file", "-format_whitelist", sourceFormats,
      "-show_entries", "format=format_name,duration:stream=index,codec_type,width,height,color_transfer,sample_aspect_ratio:stream_disposition=attached_pic:stream_side_data=rotation",
      "-of", "json", filename,
    ], { cwd: directory, timeout: 30_000, maxBuffer: 512 * 1024, signal });
    info = JSON.parse(stdout);
  } catch (error) {
    if (error.code === "ENOENT" || signal?.aborted) throw error;
    throw new EpisodeError("The uploaded file could not be read as a video.");
  }
  const format = info.format?.format_name?.split(",") ?? [];
  const video = info.streams?.find((stream) => stream.codec_type === "video" && !stream.disposition?.attached_pic);
  const duration = Number(info.format?.duration);
  if (!format.some((name) => ["mov", "mp4", "webm"].includes(name)) || !video ||
      !Number.isFinite(duration) || duration < 1 || duration > maxSeconds ||
      !video.width || !video.height || Math.min(video.width, video.height) < 2 ||
      Math.max(video.width, video.height) > 4096 || video.width * video.height > 4096 * 2160) {
    throw new EpisodeError(`The source must be a supported video, up to ${maxSeconds / 60} minutes and 4K.`);
  }
  if (["smpte2084", "arib-std-b67"].includes(video.color_transfer)) {
    throw new EpisodeError("Convert the source to SDR before uploading.");
  }
  const [sarWidth, sarHeight] = (video.sample_aspect_ratio ?? "1:1").split(":").map(Number);
  const sampleAspect = sarWidth > 0 && sarHeight > 0 ? sarWidth / sarHeight : 1;
  const sourceRotation = video.side_data_list?.find(({ rotation }) => Number.isFinite(rotation))?.rotation ?? 0;
  const rotated = Math.round(sourceRotation / 90) % 2 !== 0;
  const audioStream = info.streams.find((stream) => stream.codec_type === "audio")?.index;
  return { duration, videoStream: video.index, audioStream, width: video.width, height: video.height, sampleAspect, rotated };
}

function srtTime(seconds) {
  const ms = Math.round(seconds * 1000);
  const digits = (value, count = 2) => String(value).padStart(count, "0");
  return `${digits(Math.floor(ms / 3_600_000))}:${digits(Math.floor(ms / 60_000) % 60)}:${digits(Math.floor(ms / 1000) % 60)},${digits(ms % 1000, 3)}`;
}

export function toSrt(captions) {
  return captions.map(({ start, end, text }, i) =>
    `${i + 1}\n${srtTime(start)} --> ${srtTime(end)}\n${text.replace(/[<>{}\\]/g, (character) =>
      ({ "<": "＜", ">": "＞", "{": "｛", "}": "｝", "\\": "＼" })[character])}\n`).join("\n");
}

const xml = (text) => text.replace(/[&<>"']/g, (character) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[character]);

async function makeCover(directory, filename, video, { title }, accent, width, height, signal) {
  const frame = `${filename}.jpg`;
  await exec(ffmpeg(), ["-hide_banner", "-loglevel", "error", "-nostdin", "-y",
    "-protocol_whitelist", "file", "-threads", "2", "-i", video, "-frames:v", "1", frame],
  { cwd: directory, timeout: 30_000, maxBuffer: 256 * 1024, signal });
  const safeTitle = title.length > 42 ? title.slice(0, 41) + "…" : title;
  const overlay = Buffer.from(`<svg width="${width}" height="${height}">
    <rect y="${height - 125}" width="${width}" height="125" fill="#151515" fill-opacity=".85"/>
    <rect y="${height - 125}" width="${width}" height="7" fill="${accent}"/>
    <text x="24" y="${height - 55}" fill="white" font-family="sans-serif" font-size="${Math.floor(width / 26)}">${xml(safeTitle)}</text>
  </svg>`);
  await sharp(await readFile(path.join(directory, frame)))
    .composite([{ input: overlay }]).jpeg({ quality: 88 }).toFile(path.join(directory, `${filename}-cover.jpg`));
}

export async function renderClip({ directory, source, sourceInfo, clip, format, resolution, template, index, signal }) {
  if (clip.end > sourceInfo.duration + 0.05) {
    throw new EpisodeError(`Clip ${index + 1} ends after the source video.`);
  }
  const [width, height] = ratios[format].map((dimension) => Math.round(dimension * resolution / 1080));
  const filename = `clip-${index + 1}-${format}`;
  const mp4 = `${filename}.mp4`;
  const srt = `${filename}.srt`;
  const filters = [
    `scale=${width}:${height}:force_original_aspect_ratio=increase:force_divisible_by=2`,
    `crop=${width}:${height}:(iw-ow)*${clip.crop}:(ih-oh)/2`,
    "setsar=1",
  ];
  if (clip.captions.length) {
    await writeFile(path.join(directory, srt), toSrt(clip.captions));
    filters.push(`subtitles=${srt}:force_style='FontName=DejaVu Sans,FontSize=19,Alignment=2,MarginV=34,Outline=2'`);
  }
  await exec(ffmpeg(), [
    "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
    "-protocol_whitelist", "file", "-format_whitelist", sourceFormats,
    "-threads", "2", "-ss", String(clip.start), "-i", source,
    "-t", String(clip.end - clip.start), "-map", `0:${sourceInfo.videoStream}`, "-map", "0:a:0?",
    "-filter_threads", "2", "-vf", filters.join(","), "-r", "30",
    "-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-crf", "20",
    "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2",
    "-map_metadata", "-1", "-map_chapters", "-1", "-movflags", "+faststart", mp4,
  ], { cwd: directory, timeout: 180_000, maxBuffer: 512 * 1024, signal });
  await makeCover(directory, filename, mp4, clip, template.accent, width, height, signal);

  const copy = `${filename}.txt`;
  const heading = [clip.title, template.showName].filter(Boolean).join(" | ");
  const excerpt = clip.captions.map((cue) => cue.text).join(" ").slice(0, 400);
  await writeFile(path.join(directory, copy), [heading, excerpt].filter(Boolean).join("\n\n") + "\n");
  const files = [
    { name: mp4, contentType: "video/mp4" },
    { name: `${filename}-cover.jpg`, contentType: "image/jpeg" },
    { name: copy, contentType: "text/plain; charset=utf-8" },
  ];
  if (clip.captions.length) files.push({ name: srt, contentType: "text/plain; charset=utf-8" });
  return files;
}
