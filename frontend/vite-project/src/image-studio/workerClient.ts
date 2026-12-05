import { useEffect, useRef, useState } from "react";
import type { Recipe } from "./recipe";
import type { Histograms } from "./render";
import type { OutputRequest, PreviewRequest, Reply } from "./processor.worker";

export const makeProcessor = () =>
  new Worker(new URL("./processor.worker.ts", import.meta.url), {
    type: "module",
  });

type Preview = {
  image: ImageBitmap | null;
  original: ImageBitmap | null;
  bins: Histograms | null;
  size: { width: number; height: number } | null;
  error: string;
  loading: boolean;
};
const empty: Preview = {
  image: null,
  original: null,
  bins: null,
  size: null,
  error: "",
  loading: false,
};
type RenderOptions = {
  recipe: Recipe;
  crop: boolean;
  showHistogram: boolean;
  fast: boolean;
};

export function useImagePreview(
  file: File | null,
  recipe: Recipe,
  crop: boolean,
  showHistogram: boolean,
  fast: boolean,
) {
  const [state, setState] = useState<Preview>(empty);
  const wanted = useRef<RenderOptions>({ recipe, crop, showHistogram, fast });
  const controller = useRef<{ render: () => void; dispose: () => void } | null>(
    null,
  );
  useEffect(() => {
    if (!file) {
      setState(empty);
      return;
    }
    let worker: Worker;
    try {
      worker = makeProcessor();
    } catch {
      setState({
        ...empty,
        error: "The browser could not start the Image Studio worker.",
      });
      return;
    }
    let active = true,
      ready = false,
      pending = false,
      queued = false,
      ticket = 1,
      drawn: ImageBitmap | null = null,
      original: ImageBitmap | null = null;
    let lastLut: Recipe["lut"] | undefined;
    function render() {
      if (!ready || !active) return;
      if (pending) {
        queued = true;
        return;
      }
      queued = false;
      pending = true;
      const { recipe, crop, showHistogram, fast } = wanted.current;
      const request: PreviewRequest = {
        kind: "preview",
        id: ++ticket,
        source: 1,
        recipe: { ...recipe, lut: null },
        crop,
        histogram: showHistogram,
        edge: fast ? 780 : 1440,
        ...(lastLut !== recipe.lut ? { lut: recipe.lut } : {}),
      };
      lastLut = recipe.lut;
      worker.postMessage(request);
    }
    const dispose = () => {
      active = false;
      worker.terminate();
      drawn?.close();
      original?.close();
    };
    controller.current = { render, dispose };
    setState({ ...empty, loading: true });
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (!active) return;
      if (data.kind === "source") {
        original = data.original;
        ready = true;
        setState({
          ...empty,
          original,
          size: { width: data.width, height: data.height },
          loading: true,
        });
        render();
      } else if (data.kind === "preview") {
        pending = false;
        const prev = drawn;
        drawn = data.image;
        setState((current) => ({
          ...current,
          image: data.image,
          bins: data.bins,
          loading: false,
          error: "",
        }));
        if (prev) requestAnimationFrame(() => prev.close());
        if (queued) render();
      } else if (data.kind === "error") {
        pending = false;
        setState((current) => ({
          ...current,
          loading: false,
          error: data.message,
        }));
        if (queued) render();
      }
    };
    worker.onerror = () => {
      setState((current) => ({
        ...current,
        loading: false,
        error: "The rendering worker stopped. Reopen the image to retry.",
      }));
      dispose();
    };
    worker.postMessage({
      kind: "source",
      id: 1,
      file,
    } satisfies PreviewRequest);
    return () => {
      dispose();
      controller.current = null;
    };
  }, [file]);
  useEffect(() => {
    wanted.current = { recipe, crop, showHistogram, fast };
    const frame = requestAnimationFrame(() => controller.current?.render());
    return () => cancelAnimationFrame(frame);
  }, [recipe, crop, showHistogram, fast]);
  return state;
}

type OutputJob = OutputRequest extends infer P
  ? P extends OutputRequest
    ? Omit<P, "id">
    : never
  : never;
export function startOutput(job: OutputJob, receive: (reply: Reply) => void) {
  const worker = makeProcessor();
  worker.onmessage = ({ data }: MessageEvent<Reply>) => {
    if (
      data.kind === "export" ||
      data.kind === "batch" ||
      data.kind === "lut" ||
      data.kind === "error"
    )
      worker.terminate();
    receive(data);
  };
  worker.onerror = () => {
    worker.terminate();
    receive({
      kind: "error",
      id: 1,
      message: "The encoder stopped. Try smaller output dimensions.",
    });
  };
  worker.postMessage({ ...job, id: 1 });
  return () => worker.terminate();
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 20_000);
}
