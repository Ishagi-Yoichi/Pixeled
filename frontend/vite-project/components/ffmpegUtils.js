const CORE_URL = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm";
const MAX_BYTES = 100 * 1024 * 1024;
const LOCAL_TIMEOUT_MS = 180_000;
const jobs = new WeakMap();

async function loadFFmpeg(ffmpeg, onStatus, signal) {
  if (ffmpeg.loaded) return;
  onStatus?.("Loading FFmpeg core…");
  const assetUrl = async (name, type) => {
    const response = await fetch(`${CORE_URL}/${name}`, { signal });
    if (!response.ok) throw new Error("The local video engine could not load.");
    return URL.createObjectURL(new Blob([await response.arrayBuffer()], { type }));
  };
  const assets = await Promise.allSettled([
    assetUrl("ffmpeg-core.js", "text/javascript"),
    assetUrl("ffmpeg-core.wasm", "application/wasm"),
  ]);
  try {
    const failed = assets.find((asset) => asset.status === "rejected");
    if (failed) throw failed.reason;
    signal.throwIfAborted();
    await ffmpeg.load({ coreURL: assets[0].value, wasmURL: assets[1].value });
  } finally {
    for (const asset of assets) {
      if (asset.status === "fulfilled") URL.revokeObjectURL(asset.value);
    }
  }
}

export function cancelLocalVideo(ffmpeg) {
  const job = jobs.get(ffmpeg);
  if (!job) return;
  jobs.delete(ffmpeg);
  job.aborter.abort(new Error("Processing canceled."));
  ffmpeg.terminate();
}

async function run(ffmpeg, file, onStatus, task) {
  if (!file?.size || file.size > MAX_BYTES) throw new Error("Choose a video up to 100 MiB.");
  if (jobs.has(ffmpeg)) throw new Error("Another local video job is already running.");

  const aborter = new AbortController();
  const job = { aborter };
  const { signal } = aborter;
  jobs.set(ffmpeg, job);
  const outputs = [];
  const temporaryFiles = new Set(["source"]);
  try {
    await loadFFmpeg(ffmpeg, onStatus, signal);
    signal.throwIfAborted();
    const input = new Uint8Array(await file.arrayBuffer());
    signal.throwIfAborted();
    await ffmpeg.writeFile("source", input);
    const context = {
      async exec(args, inputOptions = []) {
        signal.throwIfAborted();
        return ffmpeg.exec(["-threads", "1", ...inputOptions, "-i", "source", ...args], LOCAL_TIMEOUT_MS);
      },
      async output(name, type) {
        temporaryFiles.add(name);
        const data = await ffmpeg.readFile(name);
        signal.throwIfAborted();
        const url = URL.createObjectURL(new Blob([data], { type }));
        outputs.push(url);
        return url;
      },
      temporaryFiles,
    };
    const result = await task(context);
    signal.throwIfAborted();
    onStatus?.("Done.");
    return result;
  } catch (error) {
    for (const url of outputs) URL.revokeObjectURL(url);
    signal.throwIfAborted();
    throw error;
  } finally {
    if (jobs.get(ffmpeg) === job) {
      try {
        await Promise.allSettled([...temporaryFiles].map((name) => ffmpeg.deleteFile(name)));
      } finally {
        if (jobs.get(ffmpeg) === job) jobs.delete(ffmpeg);
      }
    }
  }
}

async function checked(result) {
  if ((await result) !== 0) throw new Error("FFmpeg could not complete the job. Try a shorter clip or a different format.");
}

const realtime = ["-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "0"];
const vorbis = ["-c:a", "libvorbis", "-q:a", "4"];

export function convertVideo(ffmpeg, file, onStatus) {
  return run(ffmpeg, file, onStatus, async ({ exec, output, temporaryFiles }) => {
    onStatus?.("Converting to WebM…");
    temporaryFiles.add("converted.webm");
    await checked(exec(["-vf", "scale='trunc(min(640,iw)/2)*2':-2", ...realtime,
      "-crf", "35", ...vorbis, "converted.webm"]));
    return output("converted.webm", "video/webm");
  });
}

export function extractThumbnails(ffmpeg, file, interval = 3, onStatus) {
  if (!Number.isFinite(interval) || interval < 1 || interval > 60) {
    throw new Error("Choose a frame interval from 1 to 60 seconds.");
  }
  return run(ffmpeg, file, onStatus, async ({ exec, output, temporaryFiles }) => {
    onStatus?.("Extracting up to 50 frames…");
    const timestamps = [];
    const onLog = ({ message }) => {
      const time = /\bpts_time:\s*(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/i.exec(message);
      if (message.includes("showinfo") && time) timestamps.push(Number(time[1]));
    };
    ffmpeg.on("log", onLog);
    for (let i = 1; i <= 50; i++) temporaryFiles.add(`frame-${String(i).padStart(3, "0")}.jpg`);
    try {
      await checked(exec(["-loglevel", "info", "-an",
        "-vf", `setpts=PTS-STARTPTS,select='isnan(prev_selected_t)+gte(t-prev_selected_t,${interval})',showinfo,scale='trunc(min(480,iw)/2)*2':-2`,
        "-fps_mode", "vfr", "-frames:v", "50", "-q:v", "8", "frame-%03d.jpg"]));
    } finally {
      ffmpeg.off("log", onLog);
    }
    const files = (await ffmpeg.listDir(".")).map(({ name }) => name).filter((name) => /^frame-\d{3}\.jpg$/.test(name)).sort();
    if (!files.length || timestamps.length < files.length) throw new Error("Could not determine the timestamps for extracted frames.");
    const frames = [];
    for (const [index, name] of files.entries()) {
      frames.push({ name, timestamp: timestamps[index], url: await output(name, "image/jpeg") });
    }
    return frames;
  });
}

export function trimVideo(ffmpeg, file, start, end, onStatus, accurate = false) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
    throw new Error("Choose a valid start and end time.");
  }
  return run(ffmpeg, file, onStatus, async ({ exec, output, temporaryFiles }) => {
    onStatus?.("Trimming…");
    const name = accurate ? "trimmed.webm" : "trimmed.mp4";
    temporaryFiles.add(name);
    const encode = accurate ? ["-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
      ...realtime, "-crf", "33", ...vorbis] : ["-c", "copy", "-avoid_negative_ts", "make_zero"];
    await checked(exec(["-t", String(end - start), ...encode, name], ["-ss", String(start)]));
    return output(name, accurate ? "video/webm" : "video/mp4");
  });
}

export function compressVideo(ffmpeg, file, onStatus, quality = 2) {
  const { width, fps, crf } = [
    { width: 360, fps: 20, crf: 50 },
    { width: 480, fps: 24, crf: 40 },
    { width: 640, fps: 30, crf: 33 },
  ][quality - 1] ?? { width: 480, fps: 24, crf: 40 };
  return run(ffmpeg, file, onStatus, async ({ exec, output, temporaryFiles }) => {
    onStatus?.("Compressing…");
    temporaryFiles.add("compressed.webm");
    await checked(exec(["-vf", `scale='trunc(min(${width},iw)/2)*2':-2,fps=${fps}`,
      ...realtime, "-crf", String(crf), ...vorbis, "compressed.webm"]));
    return output("compressed.webm", "video/webm");
  });
}

export function extractAudio(ffmpeg, file, onStatus, reencode = false) {
  return run(ffmpeg, file, onStatus, async ({ exec, output, temporaryFiles }) => {
    onStatus?.("Extracting audio…");
    temporaryFiles.add("audio.ogg");
    if (!reencode && (await exec(["-vn", "-c:a", "copy", "audio.ogg"])) === 0) {
      return output("audio.ogg", "audio/ogg");
    }
    onStatus?.("Re-encoding audio…");
    await checked(exec(["-vn", ...vorbis, "audio.ogg"]));
    return output("audio.ogg", "audio/ogg");
  });
}
