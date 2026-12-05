import { defaultOptions as avifDefaults } from "@jsquash/avif/meta.js";
import type { AVIFModule } from "@jsquash/avif/codec/enc/avif_enc.js";
import { renderImage } from "./render";
import type { Recipe } from "./recipe";
import {
  supportsMetadata,
  validateSourceFile,
  type ExportOptions,
} from "./outputOptions";

const ascii = (value: string) => new TextEncoder().encode(value);
const u32 = (n: number, little = false) => {
  const a = new Uint8Array(4);
  new DataView(a.buffer).setUint32(0, n, little);
  return a;
};
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(
    parts.reduce((size, part) => size + part.length, 0),
  );
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0);
  return i;
});
function pngChunk(type: string, data: Uint8Array) {
  const payload = concat(ascii(type), data);
  let crc = 0xffffffff;
  for (const byte of payload) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return concat(u32(data.length), payload, u32((crc ^ 0xffffffff) >>> 0));
}

async function exif(source: Blob, dpi: number, strip: boolean) {
  const selected = strip
    ? {}
    : ((await import("exifr")
        .then(({ parse }) =>
          parse(source, {
            pick: ["Make", "Model", "DateTimeOriginal"],
            reviveValues: false,
          }),
        )
        .catch(() => null)) ?? {});
  const camera: { tag: number; data: Uint8Array }[] = [];
  for (const [key, tag] of [
    ["Make", 271],
    ["Model", 272],
    ["DateTimeOriginal", 306],
  ] as const) {
    const value = (selected as Record<string, unknown>)[key];
    if (typeof value === "string" && value)
      camera.push({
        tag,
        data: ascii(value.replace(/[^\x20-\x7e]/g, "").slice(0, 120) + "\0"),
      });
  }
  const entries = [
    ...camera.map(({ tag, data }) => ({
      tag,
      data,
      type: 2,
      count: data.length,
    })),
    { tag: 282, data: concat(u32(dpi, true), u32(1, true)), type: 5, count: 1 },
    { tag: 283, data: concat(u32(dpi, true), u32(1, true)), type: 5, count: 1 },
    { tag: 296, data: new Uint8Array([2, 0]), type: 3, count: 1 },
  ].sort((a, b) => a.tag - b.tag);
  const directory = 8 + 2 + entries.length * 12 + 4;
  const out = new Uint8Array(
    directory +
      entries.reduce((n, e) => n + (e.data.length > 4 ? e.data.length : 0), 0),
  );
  const v = new DataView(out.buffer);
  out.set([73, 73, 42, 0, 8, 0, 0, 0]);
  v.setUint16(8, entries.length, true);
  let offset = directory;
  entries.forEach((e, i) => {
    const pos = 10 + i * 12;
    v.setUint16(pos, e.tag, true);
    v.setUint16(pos + 2, e.type, true);
    v.setUint32(pos + 4, e.count, true);
    if (e.data.length <= 4) out.set(e.data, pos + 8);
    else {
      v.setUint32(pos + 8, offset, true);
      out.set(e.data, offset);
      offset += e.data.length;
    }
  });
  return out;
}

async function applyMetadata(
  blob: Blob,
  source: Blob,
  options: ExportOptions,
  w: number,
  h: number,
) {
  if (!supportsMetadata(options.format)) return blob;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const contents = options.strip
    ? undefined
    : await exif(source, options.dpi, false);
  if (options.format === "jpeg") {
    let result = bytes;
    const jfif =
      bytes[2] === 255 &&
      bytes[3] === 224 &&
      String.fromCharCode(...bytes.subarray(6, 11)) === "JFIF\0";
    if (jfif) {
      bytes[13] = 1;
      new DataView(bytes.buffer).setUint16(14, options.dpi);
      new DataView(bytes.buffer).setUint16(16, options.dpi);
    }
    if (contents || !jfif) {
      const payload = concat(
        ascii("Exif\0\0"),
        contents ?? (await exif(source, options.dpi, true)),
      );
      const offset = jfif ? 4 + new DataView(bytes.buffer).getUint16(4) : 2;
      const n = payload.length + 2;
      result = concat(
        bytes.subarray(0, offset),
        new Uint8Array([255, 225, n >> 8, n & 255]),
        payload,
        bytes.subarray(offset),
      );
    }
    return new Blob([result], { type: blob.type });
  }
  if (options.format === "png") {
    const ppm = u32(Math.round(options.dpi / 0.0254));
    const chunks = [
      bytes.subarray(0, 33),
      pngChunk("pHYs", concat(ppm, ppm, new Uint8Array([1]))),
    ];
    if (contents) chunks.push(pngChunk("eXIf", contents));
    let offset = 33;
    const view = new DataView(bytes.buffer);
    while (offset + 12 <= bytes.length) {
      const length = 12 + view.getUint32(offset);
      if (
        String.fromCharCode(...bytes.subarray(offset + 4, offset + 8)) !==
        "pHYs"
      )
        chunks.push(bytes.subarray(offset, offset + length));
      offset += length;
    }
    return new Blob(chunks, { type: blob.type });
  }
  // WebP carries physical resolution in EXIF. Original capture tags are opt-in.
  const tiff = contents ?? (await exif(source, options.dpi, true));
  const ext = bytes.slice(12, 16),
    hasExt = String.fromCharCode(...ext) === "VP8X";
  const lossless = String.fromCharCode(...ext) === "VP8L";
  const flags = hasExt
    ? bytes[20] | 8
    : 8 | (lossless && bytes[24] & 16 ? 16 : 0);
  const vp8x = new Uint8Array([
    flags,
    0,
    0,
    0,
    (w - 1) & 255,
    ((w - 1) >> 8) & 255,
    (w - 1) >> 16,
    (h - 1) & 255,
    ((h - 1) >> 8) & 255,
    (h - 1) >> 16,
  ]);
  const riffChunk = (label: string, data: Uint8Array) =>
    concat(
      ascii(label),
      u32(data.length, true),
      data,
      new Uint8Array(data.length % 2),
    );
  const data = concat(
    ascii("WEBP"),
    riffChunk("VP8X", vp8x),
    bytes.subarray(hasExt ? 30 : 12),
    riffChunk("EXIF", tiff),
  );
  return new Blob([ascii("RIFF"), u32(data.length, true), data], {
    type: blob.type,
  });
}

let avifModule: Promise<AVIFModule> | undefined;
async function encodeAvif(canvas: OffscreenCanvas, quality: number) {
  avifModule ??= Promise.all([
    import("@jsquash/avif/codec/enc/avif_enc.js"),
    import("@jsquash/avif/codec/enc/avif_enc.wasm?url"),
  ]).then(([module, wasm]) =>
    module.default({ locateFile: () => wasm.default }),
  );
  const module = await avifModule;
  const pixels = canvas
    .getContext("2d")!
    .getImageData(0, 0, canvas.width, canvas.height);
  const result = module.encode(
    new Uint8Array(pixels.data.buffer),
    canvas.width,
    canvas.height,
    {
      ...avifDefaults,
      quality,
      qualityAlpha: 100,
      speed: 7,
    },
  );
  if (!result?.length) throw new Error("AVIF encoding failed for this image.");
  return new Blob([new Uint8Array(result)], { type: "image/avif" });
}

async function encode(
  canvas: OffscreenCanvas,
  source: Blob,
  options: ExportOptions,
  quality: number,
) {
  const { format } = options;
  if (format === "ico") {
    const png = await canvas.convertToBlob({ type: "image/png" });
    const header = new Uint8Array(22),
      v = new DataView(header.buffer);
    v.setUint16(2, 1, true);
    v.setUint16(4, 1, true);
    header[6] = canvas.width % 256;
    header[7] = canvas.height % 256;
    v.setUint16(10, 1, true);
    v.setUint16(12, 32, true);
    v.setUint32(14, png.size, true);
    v.setUint32(18, 22, true);
    return new Blob([header, png], { type: "image/x-icon" });
  }
  if (format === "avif") return encodeAvif(canvas, quality);
  let surface = canvas;
  if (format === "jpeg") {
    surface = new OffscreenCanvas(canvas.width, canvas.height);
    const ctx = surface.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, surface.width, surface.height);
    ctx.drawImage(canvas, 0, 0);
  }
  const type = "image/" + format;
  const blob = await surface.convertToBlob({ type, quality: quality / 100 });
  if (blob.type !== type)
    throw new Error(
      format.toUpperCase() + " encoding is unavailable in this browser.",
    );
  return applyMetadata(blob, source, options, canvas.width, canvas.height);
}

export async function exportImage(
  source: File,
  recipe: Recipe,
  options: ExportOptions,
  progress: (status: string) => void,
) {
  const bitmap = await decodeImage(source);
  const maxEdge =
    options.format === "ico" ? 256 : options.scale === "4k" ? 3840 : 8192;
  const factor =
    options.format === "ico"
      ? 1
      : options.scale === "4k"
        ? 2048
        : Number(options.scale);
  const target = options.target * 1024;
  try {
    let canvas = renderImage(
      bitmap,
      recipe,
      maxEdge,
      20_000_000,
      "edit",
      factor,
    );
    progress("Encoding " + options.format.toUpperCase());
    let blob = await encode(canvas, source, options, options.quality);
    if (target && blob.size > target) {
      for (let pass = 0; pass < 6 && blob.size > target; pass++) {
        if (
          options.format === "jpeg" ||
          options.format === "webp" ||
          options.format === "avif"
        ) {
          let low = 5,
            high = options.quality - 1,
            best: Blob | undefined;
          while (low <= high) {
            const quality = Math.floor((low + high) / 2);
            progress("Fitting the file size target");
            const attempt = await encode(canvas, source, options, quality);
            if (attempt.size <= target) {
              best = attempt;
              low = quality + 1;
            } else high = quality - 1;
          }
          if (best) {
            blob = best;
            break;
          }
        }
        const factor = Math.min(
          0.84,
          Math.max(0.27, Math.sqrt(target / blob.size) * 0.92),
        );
        const smaller = new OffscreenCanvas(
          Math.max(1, Math.floor(canvas.width * factor)),
          Math.max(1, Math.floor(canvas.height * factor)),
        );
        if (smaller.width === canvas.width && smaller.height === canvas.height)
          break;
        const ctx = smaller.getContext("2d")!;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(canvas, 0, 0, smaller.width, smaller.height);
        canvas = smaller;
        progress("Resizing to fit the target");
        blob = await encode(canvas, source, options, options.quality);
      }
      if (blob.size > target)
        throw new Error(
          "This format cannot fit the requested size. Increase the target.",
        );
    }
    return { blob, width: canvas.width, height: canvas.height };
  } finally {
    bitmap.close();
  }
}

export async function decodeImage(file: File) {
  validateSourceFile(file);
  const bitmap = await createImageBitmap(file);
  if (
    bitmap.width * bitmap.height > 40_000_000 ||
    Math.max(bitmap.width, bitmap.height) > 8192
  ) {
    bitmap.close();
    throw new Error(
      "Choose an image under 40 megapixels and 8192 pixels per side.",
    );
  }
  return bitmap;
}
