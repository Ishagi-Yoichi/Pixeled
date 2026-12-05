import { apiRequest } from './api';

export type EpisodePart = { start: number; end: number } & ({ uploaded: true } | { uploaded?: false; url: string });
type Token = () => Promise<string | null>;
export const EPISODE_MAX_BYTES = 250 * 1024 * 1024;

export async function episodeJson<T>(path: `/${string}`, getToken: Token, options?: RequestInit): Promise<T> {
  const response = await apiRequest(path, getToken, options);
  return response.json();
}

export function episodePost(data?: unknown, signal?: AbortSignal): RequestInit {
  return {
    method: "POST",
    headers: data === undefined ? undefined : { "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
    signal,
  };
}

export function episodeSourceType(file: File) {
  const mime = { mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm" };
  if (Object.values(mime).some((type) => type === file.type)) return file.type;
  const extension = file.name.split(".").at(-1)?.toLowerCase() as keyof typeof mime;
  return mime[extension];
}

function putPart(url: string, blob: Blob, signal: AbortSignal, onProgress: (bytes: number) => void) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const settle = (error?: Error) => {
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    };
    try {
      xhr.open("PUT", url);
      xhr.timeout = 120_000;
      xhr.upload.onprogress = (event) => onProgress(Math.min(event.loaded, blob.size));
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) settle();
        else if (xhr.status === 401 || xhr.status === 403) {
          settle(new Error("The upload link expired. Resume the upload to get fresh links."));
        } else {
          settle(Object.assign(new Error("Storage could not accept this part."), {
            retryable: xhr.status === 408 || xhr.status === 429 || xhr.status >= 500,
          }));
        }
      };
      xhr.onerror = xhr.ontimeout = () => settle(Object.assign(
        new Error("The upload connection was interrupted."), { retryable: true },
      ));
      xhr.onabort = () => settle(new DOMException("Upload paused.", "AbortError"));
      signal.addEventListener("abort", abort, { once: true });
      xhr.send(blob);
    } catch (error) {
      signal.removeEventListener("abort", abort);
      reject(error);
    }
  });
}

export async function sendEpisodeParts(file: File, parts: EpisodePart[], signal: AbortSignal, report: (percent: number) => void) {
  let end = 0;
  for (const part of parts) {
    if (part.start !== end || !Number.isSafeInteger(part.end) || part.end <= end || part.end > file.size ||
        (!part.uploaded && typeof part.url !== "string")) {
      throw new Error("Storage returned invalid upload parts. Resume the upload to try again.");
    }
    end = part.end;
  }
  if (end !== file.size) throw new Error("Storage returned an incomplete set of upload parts.");

  const sizes = parts.map((part) => part.uploaded ? part.end - part.start : 0);
  let nextPart = 0;
  const controller = new AbortController();
  const scopedSignal = AbortSignal.any([signal, controller.signal]);
  const publish = () => report(Math.min(100, Math.round(sizes.reduce((sum, value) => sum + value, 0) * 100 / file.size)));
  const update = (index: number, bytes: number) => { sizes[index] = bytes; publish(); };
  publish();

  async function uploader() {
    while (nextPart < parts.length) {
      const index = nextPart++;
      const part = parts[index];
      if (part.uploaded) continue;
      const blob = file.slice(part.start, part.end, "");
      for (let attempt = 0; ; attempt += 1) {
        scopedSignal.throwIfAborted();
        try {
          await putPart(part.url, blob, scopedSignal, (bytes) => update(index, bytes));
          update(index, blob.size);
          break;
        } catch (error) {
          if (scopedSignal.aborted || !(error as { retryable?: boolean }).retryable || attempt >= 2) throw error;
          update(index, 0);
          await new Promise((resolve) => window.setTimeout(resolve, 400 * 2 ** attempt));
        }
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(2, parts.length) }, uploader));
  } catch (error) {
    controller.abort();
    throw error;
  }
}
