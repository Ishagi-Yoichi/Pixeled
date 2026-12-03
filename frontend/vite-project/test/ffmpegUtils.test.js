import assert from "node:assert/strict";
import { test } from "node:test";
import { cancelLocalVideo, convertVideo, extractAudio, extractThumbnails } from "../components/ffmpegUtils.js";

const file = new Blob(["sample"]);

function engine(exec) {
  const deleted = [];
  const hooks = new Map();
  return {
    loaded: true,
    deleted,
    hooks,
    writeFile: async () => {},
    exec,
    readFile: async () => new Uint8Array([1]),
    deleteFile: async (name) => deleted.push(name),
    listDir: async () => [{ name: "frame-002.jpg" }, { name: "source" }, { name: "frame-001.jpg" }],
    on: (event, hook) => hooks.set(event, hook),
    off: (event) => hooks.delete(event),
  };
}

test("nonzero conversion exits report failure and clean up both files", async () => {
  const ffmpeg = engine(async () => 1);
  await assert.rejects(convertVideo(ffmpeg, file), /could not complete/);
  assert.deepEqual(ffmpeg.deleted, ["source", "converted.webm"]);
});

test("audio falls back to re-encoding when stream copy fails", async () => {
  const commands = [];
  const ffmpeg = engine(async (args) => {
    commands.push(args);
    return args.includes("copy") ? 1 : 0;
  });
  const url = await extractAudio(ffmpeg, file);
  assert.ok(commands[1].includes("libvorbis"));
  URL.revokeObjectURL(url);
});

test("thumbnail timestamps come from frame presentation times", async () => {
  const ffmpeg = engine(async () => {
    const log = ffmpeg.hooks.get("log");
    log({ message: "showinfo pts_time:0" });
    log({ message: "showinfo pts_time:3.083" });
    return 0;
  });
  const frames = await extractThumbnails(ffmpeg, file, 3);
  assert.deepEqual(frames.map(({ timestamp }) => timestamp), [0, 3.083]);
  assert.equal(ffmpeg.hooks.size, 0);
  for (const { url } of frames) URL.revokeObjectURL(url);
});

test("a running job rejects concurrent work and can be canceled", async () => {
  let rejectExec;
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  const ffmpeg = engine(() => new Promise((_resolve, reject) => { rejectExec = reject; entered(); }));
  ffmpeg.terminate = () => rejectExec(new Error("worker terminated"));
  const working = convertVideo(ffmpeg, file);
  await started;
  await assert.rejects(convertVideo(ffmpeg, file), /already running/);
  cancelLocalVideo(ffmpeg);
  await assert.rejects(working, /canceled/);
});
