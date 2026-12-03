import { useCallback, useEffect, useRef, useState } from "react";
import { FFmpeg } from "@ffmpeg/ffmpeg";
import { Link } from "react-router-dom";
import {
  cancelLocalVideo,
  compressVideo,
  convertVideo,
  extractAudio,
  extractThumbnails,
  trimVideo,
} from "./ffmpegUtils";

const tools = [
  { id: "convert", label: "Convert to WebM" },
  { id: "thumbnails", label: "Extract frames" },
  { id: "trim", label: "Trim video" },
  { id: "compress", label: "Compress video" },
  { id: "audio", label: "Extract audio" },
];

const field = "rounded-lg border border-white/20 bg-zinc-900 p-2 text-white";
const action = "rounded-lg bg-amber-400 px-4 py-2 font-semibold text-black disabled:opacity-60";

function useLocalVideo() {
  const [ffmpeg] = useState(() => new FFmpeg());
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState("");
  const [outputs, setOutputs] = useState([]);
  const outputUrls = useRef([]);
  const currentRun = useRef(null);
  const previewBlob = useRef("");

  const clearOutputs = useCallback(() => {
    for (const url of outputUrls.current) URL.revokeObjectURL(url);
    outputUrls.current = [];
  }, []);

  const cancel = useCallback((message = "") => {
    currentRun.current = null;
    cancelLocalVideo(ffmpeg);
    setLoading(false);
    setStatus(message);
  }, [ffmpeg]);

  useEffect(() => () => {
    currentRun.current = null;
    cancelLocalVideo(ffmpeg);
    if (ffmpeg.loaded) ffmpeg.terminate();
    clearOutputs();
    if (previewBlob.current) URL.revokeObjectURL(previewBlob.current);
  }, [ffmpeg, clearOutputs]);

  const changeTool = () => {
    cancel();
    clearOutputs();
    setOutputs([]);
  };

  const changePreview = (file) => {
    changeTool();
    if (previewBlob.current) URL.revokeObjectURL(previewBlob.current);
    previewBlob.current = file ? URL.createObjectURL(file) : "";
    return previewBlob.current;
  };

  const execute = async (task) => {
    if (currentRun.current) return;
    const run = {};
    currentRun.current = run;
    clearOutputs();
    setOutputs([]);
    setLoading(true);
    setStatus("Starting…");
    try {
      const files = await task(ffmpeg, (message) => {
        if (run === currentRun.current) setStatus(message);
      });
      if (run !== currentRun.current) {
        for (const { url } of files) URL.revokeObjectURL(url);
        return;
      }
      outputUrls.current = files.map(({ url }) => url);
      setOutputs(files);
      setStatus("Download ready.");
    } catch (error) {
      if (run === currentRun.current) setStatus(error.message || "Processing failed.");
    } finally {
      if (run === currentRun.current) {
        currentRun.current = null;
        setLoading(false);
      }
    }
  };

  return { cancel, changePreview, changeTool, execute, loading, outputs, status };
}

export default function VideoArena() {
  const videoJob = useLocalVideo();
  const [inputFile, setInputFile] = useState(null);
  const [preview, setPreview] = useState("");
  const [tool, setTool] = useState("trim");
  const [duration, setDuration] = useState(null);
  const [start, setStart] = useState("0");
  const [end, setEnd] = useState("10");
  const [accurate, setAccurate] = useState(false);
  const [interval, setInterval] = useState("3");
  const [quality, setQuality] = useState("2");

  const selectFile = (file) => {
    setPreview(videoJob.changePreview(file));
    setInputFile(file);
    setDuration(null);
    setStart("0");
    setEnd("10");
  };

  const run = () => videoJob.execute(async (ffmpeg, status) => {
    if (tool === "thumbnails") {
      return extractThumbnails(ffmpeg, inputFile, Number(interval), status);
    }
    if (tool === "trim") {
      if (start === "" || end === "" || (duration && Number(end) > duration + 0.01)) {
        throw new Error("Choose a range within this video's duration.");
      }
      const url = await trimVideo(ffmpeg, inputFile, Number(start), Number(end), status, accurate);
      return [{ url, name: accurate ? "trimmed.webm" : "trimmed.mp4" }];
    }
    if (tool === "audio") {
      return [{ url: await extractAudio(ffmpeg, inputFile, status), name: "audio.ogg" }];
    }
    if (tool === "compress") {
      return [{ url: await compressVideo(ffmpeg, inputFile, status, Number(quality)), name: "compressed.webm" }];
    }
    return [{ url: await convertVideo(ffmpeg, inputFile, status), name: "converted.webm" }];
  });

  return (
    <main className="min-h-screen bg-zinc-950 px-5 py-14 text-white">
      <div className="mx-auto max-w-4xl space-y-7">
        <div>
          <Link to="/" className="text-sm text-amber-300">Pixeled</Link>
          <h1 className="mt-3 text-4xl font-semibold tracking-tight">Local video tools</h1>
          <p className="mt-2 text-zinc-300">Trim, convert, or extract from a video up to 100 MiB on this device.</p>
          <Link to="/editor/episodes" className="mt-3 inline-block text-sm text-amber-300">Create an episode pack</Link>
        </div>

        {!inputFile ? (
          <label className="grid gap-3 rounded-xl border border-white/15 bg-white/5 p-6">
            Choose a video
            <input type="file" accept="video/*" onChange={(event) => selectFile(event.target.files?.[0] ?? null)} />
          </label>
        ) : (
          <>
            <div className="space-y-3">
              <div className="flex min-w-0 items-center justify-between gap-4">
                <span className="truncate text-sm text-zinc-300">{inputFile.name}</span>
                <button onClick={() => selectFile(null)} className="shrink-0 text-sm text-amber-300">Change video</button>
              </div>
              <video
                src={preview}
                controls
                playsInline
                className="max-h-[50vh] w-full rounded-xl bg-black"
                onLoadedMetadata={(event) => {
                  const seconds = event.currentTarget.duration;
                  if (Number.isFinite(seconds)) {
                    setDuration(seconds);
                    setEnd(String(Math.min(10, Math.floor(seconds * 100) / 100)));
                  }
                }}
              />
            </div>
            <div className="flex flex-wrap gap-2" aria-label="Video tools">
              {tools.map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={tool === id}
                  className="rounded-lg border border-white/20 px-3 py-2 text-sm aria-pressed:border-amber-400 aria-pressed:text-amber-300"
                  onClick={() => {
                    if (tool === id) return;
                    videoJob.changeTool();
                    setTool(id);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="space-y-4 rounded-xl border border-white/15 bg-white/5 p-5">
              {tool === "trim" && (
                <>
                  <div className="flex flex-wrap gap-4">
                    <label className="grid gap-1">Start in seconds
                      <input className={field} type="number" min="0" step="0.01" value={start} onChange={(event) => setStart(event.target.value)} />
                    </label>
                    <label className="grid gap-1">End in seconds
                      <input className={field} type="number" min="0" step="0.01" value={end} onChange={(event) => setEnd(event.target.value)} />
                    </label>
                  </div>
                  <label className="flex gap-2">
                    <input type="checkbox" checked={accurate} onChange={(event) => setAccurate(event.target.checked)} />
                    Re-encode for a more precise cut
                  </label>
                  {!accurate && <p className="text-sm text-zinc-400">Fast MP4 cuts follow source keyframes and require a compatible codec.</p>}
                </>
              )}
              {tool === "thumbnails" && (
                <label className="flex flex-wrap items-center gap-3">Seconds between frames
                  <input className={field} type="number" min="1" max="60" value={interval} onChange={(event) => setInterval(event.target.value)} />
                </label>
              )}
              {tool === "compress" && (
                <label className="flex items-center gap-3">Compression
                  <select className={field} value={quality} onChange={(event) => setQuality(event.target.value)}>
                    <option value="1">Smallest</option>
                    <option value="2">Balanced</option>
                    <option value="3">Light</option>
                  </select>
                </label>
              )}
              <div className="flex flex-wrap items-center gap-4">
                <button className={action} disabled={videoJob.loading} onClick={run}>{tools.find(({ id }) => id === tool).label}</button>
                {videoJob.loading && (
                  <button onClick={() => videoJob.cancel("Processing canceled.")} className="text-sm text-zinc-200">Cancel</button>
                )}
                <span role="status" className="text-sm text-zinc-300">{videoJob.status}</span>
              </div>
              {videoJob.outputs.length > 0 && (
                <div className={tool === "thumbnails" ? "grid grid-cols-2 gap-4 sm:grid-cols-4" : "space-y-3"}>
                  {videoJob.outputs.map(({ url, name, timestamp }) => (
                    <div key={name} className="space-y-2">
                      {tool === "thumbnails" ? (
                        <img src={url} alt={`Frame at ${timestamp.toFixed(2)} seconds`} className="w-full rounded-lg" />
                      ) : tool === "audio" ? (
                        <audio src={url} controls className="max-w-full" />
                      ) : (
                        <video src={url} controls playsInline className="max-h-[50vh] w-full rounded-lg bg-black" />
                      )}
                      <a href={url} download={name} className="inline-block text-sm text-amber-300">
                        {timestamp === undefined ? `Download ${name}` : `Download frame at ${timestamp.toFixed(2)}s`}
                      </a>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </main>
  );
}
