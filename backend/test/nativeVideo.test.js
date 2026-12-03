import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import sharp from "sharp";
import { EpisodeError, parseRender, parseTemplate, renderCreditCost } from "../services/episodeSpec.js";
import { probeSource, renderClip, toSrt } from "../services/nativeVideo.js";

const exec = promisify(execFile);
const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
const ffprobe = process.env.FFPROBE_PATH || "ffprobe";
const binaryMissing = [ffmpeg, ffprobe].some((tool) => spawnSync(tool, ["-version"]).error?.code === "ENOENT");

test("episode clip validation and caption serialization", () => {
  const spec = parseRender({
    clips: [{
      start: 0,
      end: 2,
      captions: [{ start: 0.2, end: 1.6, text: "Hello, <friend>" }],
    }],
    formats: ["vertical", "square"],
  });
  assert.equal(renderCreditCost(spec), 1);
  assert.match(toSrt(spec.clips[0].captions), /00:00:00,200 --> 00:00:01,600\nHello, ＜friend＞/);
  assert.throws(() => parseRender({
    clips: [{ start: 1, end: 4, captions: [{ start: 0, end: 3.5, text: "Beyond clip" }] }],
  }), EpisodeError);
});

test("native FFmpeg produces a captioned MP4, cover, SRT, and post copy", {
  skip: binaryMissing ? "FFmpeg and FFprobe are required" : false,
  timeout: 45_000,
}, async (context) => {
  const scratchRoot = path.resolve(tmpdir());
  const directory = await mkdtemp(path.join(scratchRoot, "pixeled-native-test-"));
  context.after(async () => {
    assert.equal(path.dirname(directory), scratchRoot);
    assert.ok(path.basename(directory).startsWith("pixeled-native-test-"));
    await rm(directory, { recursive: true, force: true });
  });
  const source = "source.mp4";
  await exec(ffmpeg, [
    "-hide_banner", "-loglevel", "error", "-nostdin",
    "-f", "lavfi", "-i", "color=c=blue:s=320x180:r=30",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
    "-t", "3", "-c:v", "libx264", "-threads", "2", "-pix_fmt", "yuv420p",
    "-c:a", "aac", source,
  ], { cwd: directory, timeout: 10_000 });

  const sourceInfo = await probeSource(directory, source, 10);
  assert.equal(sourceInfo.duration, 3);
  await assert.rejects(probeSource(directory, source, 2), EpisodeError);
  const { clips } = parseRender({
    clips: [{
      title: "Pilot highlight",
      start: 0.2,
      end: 2.2,
      captions: [{ start: 0.2, end: 1.6, text: "Hello from the pilot." }],
    }],
  });
  const files = await renderClip({
    directory, source, sourceInfo, clip: clips[0], format: "vertical", resolution: 720,
    template: parseTemplate({ name: "Pilot", showName: "The Interview" }), index: 0,
  });
  assert.deepEqual(files.map(({ name }) => name), [
    "clip-1-vertical.mp4", "clip-1-vertical-cover.jpg", "clip-1-vertical.txt", "clip-1-vertical.srt",
  ]);
  const { stdout } = await exec(ffprobe, [
    "-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height:format=duration",
    "-of", "json", files[0].name,
  ], { cwd: directory, timeout: 5_000 });
  const { streams, format } = JSON.parse(stdout);
  const video = streams.find((stream) => stream.codec_type === "video");
  assert.deepEqual([video.codec_name, video.width, video.height], ["h264", 720, 1280]);
  assert.equal(streams.find((stream) => stream.codec_type === "audio").codec_name, "aac");
  assert.ok(Math.abs(Number(format.duration) - 2) < 0.1);
  const cover = await sharp(path.join(directory, files[1].name)).metadata();
  assert.deepEqual([cover.format, cover.width, cover.height], ["jpeg", 720, 1280]);
  assert.match(await readFile(path.join(directory, files[2].name), "utf8"), /Pilot highlight \| The Interview/);
  assert.match(await readFile(path.join(directory, files[3].name), "utf8"), /Hello from the pilot\./);
});
