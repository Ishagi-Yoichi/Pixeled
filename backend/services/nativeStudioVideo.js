import { spawn } from "node:child_process";
import { stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { EpisodeError } from "./episodeSpec.js";
import { parseStudioRender } from "./studioVideoSpec.js";

const second = 1_000_000;
const fps = 30;
const outputLimit = 320 * 1024 * 1024;
const ratios = { "9:16": 9 / 16, "4:5": 4 / 5, "1:1": 1, "16:9": 16 / 9 };
const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));

function outputSize(source, { framing, resolution }) {
  const displayRatio = source.width * source.sampleAspect / source.height;
  const rotated = source.rotated !== (framing.rotation % 180 !== 0);
  const ratio = framing.aspect === "source" ? (rotated ? 1 / displayRatio : displayRatio) : ratios[framing.aspect];
  const scale = Math.min(resolution / Math.min(1, ratio), resolution * 16 / 9 / Math.max(1, ratio));
  const even = (value) => Math.max(2, Math.round(value / 2) * 2);
  return { width: even(scale * ratio), height: even(scale) };
}

async function writeGrade(directory, grade) {
  if (!grade.brightness && !grade.contrast && !grade.saturation && (grade.look === "none" || !grade.intensity)) return false;
  const size = 33;
  const levels = size - 1;
  const rows = ["LUT_3D_SIZE " + size];
  for (let index = 0; index < size ** 3; index++) {
    // Cube rows increase red first. The grade and looks follow the local compositor's RGB transform.
    const channels = [index % size, Math.floor(index / size) % size, Math.floor(index / size ** 2)];
    const [r, g, b] = channels.map((value) => (value / levels - .5) * (1 + grade.contrast) + .5 + grade.brightness);
    const lumaBefore = r * .2126 + g * .7152 + b * .0722;
    const [red, green, blue] = [r, g, b].map((value) => clamp(value + (value - lumaBefore) * grade.saturation));
    const luma = red * .2126 + green * .7152 + blue * .0722;
    let look = [red, green, blue];
    if (grade.look === "mono") look = [luma, luma, luma];
    if (grade.look === "warm") look = [red * 1.07 + .035, green * .98 + .02, blue * .87 + .038];
    if (grade.look === "cinema") look = [red * .91 + .14 * luma ** 2, green * .91 + .07 * (1 - luma), blue * .83 + .12 * (1 - luma)];
    rows.push([red, green, blue].map((channel, color) => (channel + (clamp(look[color]) - channel) * grade.intensity).toFixed(5)).join(" "));
  }
  await writeFile(path.join(directory, "studio-grade.cube"), rows.join("\n") + "\n");
  return true;
}

function assTime(seconds) {
  const centiseconds = Math.max(0, Math.round(seconds * 100));
  const padded = (number) => String(number).padStart(2, "0");
  return [Math.floor(centiseconds / 360_000), padded(Math.floor(centiseconds / 6000) % 60),
    padded(Math.floor(centiseconds / 100) % 60)].join(":") + "." + padded(centiseconds % 100);
}

function assText(text) {
  return text.replace(/[\x00-\x09\x0b-\x1f\x7f\u2028\u2029]/g, " ")
    .replace(/[{}\\]/g, (character) => ({ "{": "｛", "}": "｝", "\\": "＼" })[character])
    .replaceAll("\n", "\\N");
}

async function writeTitles(directory, spec, width, height, duration) {
  const items = [
    ...spec.overlays.map((layer) => ({ ...layer, start: 0, end: duration, order: 0 })),
    ...spec.captions.map((cue) => ({
      ...spec.captionStyle, text: cue.text, x: .5, y: .86, opacity: 1, start: cue.start / second, end: cue.end / second, order: 1,
    })),
  ];
  if (!items.length) return false;
  const lines = [
    "[Script Info]", "ScriptType: v4.00+", "PlayResX: " + width, "PlayResY: " + height, "WrapStyle: 0", "ScaledBorderAndShadow: yes",
    "[V4+ Styles]",
    "Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding",
    "Style: Text,DejaVu Sans,24,&H00FFFFFF,&H00FFFFFF,&H68000000,&H68000000,-1,0,0,0,100,100,0,0,1,1,1,5,0,0,0,1",
    "Style: Box,DejaVu Sans,24,&H00FFFFFF,&H00FFFFFF,&H35120E0C,&H35120E0C,-1,0,0,0,100,100,0,0,3,2,0,5,0,0,0,1",
    "[Events]", "Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text",
  ];
  const short = Math.min(width, height);
  for (const item of items) {
    const text = assText(item.text);
    const color = item.color.slice(1).match(/../g).reverse().join("");
    const alpha = Math.round((1 - item.opacity) * 255).toString(16).padStart(2, "0");
    const position = Math.round(width * item.x) + "," + Math.round(height * item.y);
    const fontSize = Math.max(1, Math.round(short * item.size / 100));
    const margin = Math.max(Math.round(width * .075), Math.round(width * (.5 - Math.min(item.x, 1 - item.x))));
    const tags = "{\\pos(" + position + ")\\fs" + fontSize + "\\1c&H" + color + "&\\1a&H" + alpha + "&}";
    lines.push(["Dialogue: " + item.order, assTime(item.start), assTime(item.end), item.background ? "Box" : "Text",
      "", margin, margin, 0, "", tags + text].join(","));
  }
  await writeFile(path.join(directory, "studio-titles.ass"), lines.join("\n") + "\n");
  return true;
}

function geometry(framing, width, height) {
  const filters = ["scale=w='max(2,trunc(iw*sar/2)*2)':h=ih", "setsar=1"];
  if (framing.rotation === 90 || framing.rotation === 270) filters.push("transpose=" + (framing.rotation === 90 ? "clock" : "cclock"));
  if (framing.rotation === 180) filters.push("hflip", "vflip");
  if (framing.flipX) filters.push("hflip");
  if (framing.flipY) filters.push("vflip");
  if (framing.aspect === "source") {
    filters.push("scale=" + width + ":" + height + ":force_original_aspect_ratio=decrease:force_divisible_by=2",
      "pad=" + width + ":" + height + ":(ow-iw)/2:(oh-ih)/2");
  } else {
    const ratio = width / height;
    const w = "max(2,trunc(min(iw,ih*" + ratio + ")/2)*2)";
    const h = "max(2,trunc(min(ih,iw/" + ratio + ")/2)*2)";
    filters.push("crop=w='" + w + "':h='" + h + "':x='(iw-ow)*" + ((1 + framing.x) / 2) +
      "':y='(ih-oh)*" + ((1 + framing.y) / 2) + "'", "scale=" + width + ":" + height);
  }
  return [...filters, "setsar=1", "format=yuv420p"];
}

async function runNative(directory, args, duration, signal, report) {
  const scoped = AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)]);
  await new Promise((resolve, reject) => {
    const child = spawn(process.env.FFMPEG_PATH || "ffmpeg", args, { cwd: directory, signal: scoped, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let last = 0;
    let failure;
    child.stderr.resume();
    child.stdout.on("data", (data) => {
      stdout += data.toString();
      const lines = stdout.split(/\r?\n/);
      stdout = lines.pop() ?? "";
      for (const line of lines) {
        const match = line.match(/^out_time_us=(\d+)$/);
        if (!match) continue;
        const progress = clamp(Number(match[1]) / second / duration);
        if (progress > last + .012) {
          last = progress;
          report(progress);
        }
      }
    });
    child.once("error", (error) => { failure = error; });
    child.once("close", (code) => {
      if (scoped.aborted) reject(scoped.reason);
      else if (failure) reject(failure);
      else if (code) reject(new EpisodeError("Native FFmpeg could not render this source with the selected settings."));
      else resolve();
    });
  });
}

export async function renderStudioVideo({ directory, source, sourceInfo, spec: input, signal, report = () => {} }) {
  // Revalidate persisted input as well, including after retries or a worker upgrade.
  const spec = parseStudioRender(input);
  if (spec.clips.some((clip) => clip.out / second > sourceInfo.duration + 1 / fps)) {
    throw new EpisodeError("A timeline cut ends after the uploaded video.");
  }
  if (sourceInfo.sampleAspect < .25 || sourceInfo.sampleAspect > 4 ||
      sourceInfo.width * sourceInfo.sampleAspect > 8192) {
    throw new EpisodeError("This source uses an unsupported pixel aspect ratio.");
  }
  const { width, height } = outputSize(sourceInfo, spec);
  const lengthOf = (clip) => Math.max(1, Math.round((clip.out - clip.in) / second / clip.speed * fps)) / fps;
  const duration = spec.clips.reduce((sum, clip) => sum + lengthOf(clip), 0);
  const grade = await writeGrade(directory, spec.grade);
  const titles = await writeTitles(directory, spec, width, height, duration);
  const withAudio = !spec.audio.muted && sourceInfo.audioStream !== undefined;
  const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-progress", "pipe:1", "-filter_complex_threads", "2"];
  const graph = [];
  const inputs = [];
  const framing = geometry(spec.framing, width, height);
  for (const [index, clip] of spec.clips.entries()) {
    const length = lengthOf(clip);
    args.push("-protocol_whitelist", "file", "-format_whitelist", "mov,mp4,matroska,webm",
      "-thread_queue_size", "8", "-threads", "1", "-ss", (clip.in / second).toFixed(6),
      "-t", ((clip.out - clip.in) / second + .12).toFixed(6), "-i", source);
    const v = "[v" + index + "]";
    const a = "[a" + index + "]";
    const visual = ["setpts=(PTS-STARTPTS)/" + clip.speed, "fps=" + fps, "tpad=stop_mode=clone:stop_duration=0.12", "trim=duration=" + length.toFixed(6), ...framing];
    graph.push("[" + index + ":" + sourceInfo.videoStream + "]" + visual.join(",") + v);
    if (withAudio) {
      graph.push("[" + index + ":" + sourceInfo.audioStream + "]aresample=48000,asetrate=" + Math.round(48000 * clip.speed) +
        ",aresample=48000,aformat=channel_layouts=stereo,volume=" + spec.audio.volume + ",apad=whole_dur=" + length.toFixed(6) +
        ",atrim=duration=" + length.toFixed(6) + ",asetpts=N/SR/TB" + a);
    }
    inputs.push(v + (withAudio ? a : ""));
  }
  const count = spec.clips.length;
  graph.push(inputs.join("") + "concat=n=" + count + ":v=1:a=" + Number(withAudio) + "[joined]" + (withAudio ? "[audio]" : ""));
  const post = [];
  if (grade) post.push("format=rgb24", "lut3d=file=studio-grade.cube:interp=trilinear", "format=yuv420p");
  if (titles) post.push("ass=filename=studio-titles.ass");
  graph.push("[joined]" + (post.length ? post.join(",") : "null") + "[video]");

  const mode = { small: 27, balanced: 21, quality: 17 }[spec.preset];
  const maxRate = Math.round(width * height * ({ small: .075, balanced: .14, quality: .20 }[spec.preset]) * fps);
  const mp4 = spec.format === "mp4";
  const name = "video-studio." + spec.format;
  args.push("-filter_complex", graph.join(";"), "-map", "[video]");
  if (withAudio) args.push("-map", "[audio]", "-c:a", mp4 ? "aac" : "libopus", "-b:a", "128k");
  args.push("-c:v", mp4 ? "libx264" : "libvpx-vp9", "-threads", "2", "-crf", String(mp4 ? mode : mode + 8));
  if (mp4) args.push("-preset", "veryfast", "-movflags", "+faststart");
  else args.push("-deadline", "good", "-cpu-used", "5", "-b:v", String(Math.round(maxRate * .75)));
  args.push("-maxrate", String(maxRate), "-bufsize", String(maxRate * 2), "-pix_fmt", "yuv420p", "-t", duration.toFixed(6),
    "-map_metadata", "-1", "-map_chapters", "-1", "-fs", String(outputLimit), name);
  await runNative(directory, args, duration, signal, report);
  const { size } = await stat(path.join(directory, name));
  if (size < 1024 || size >= outputLimit) throw new EpisodeError("The native export was empty or exceeded the output size limit.");
  return { name, contentType: mp4 ? "video/mp4" : "video/webm" };
}
