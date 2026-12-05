import { zipSync } from "fflate";
import { decodeImage, exportImage } from "./export";
import { extension, safeName, type ExportOptions } from "./outputOptions";
import { histogram, renderImage, type Histograms } from "./render";
import { initialRecipe, loadCube, type Lut, type Recipe } from "./recipe";

export type PreviewRequest =
  | { kind: "source"; id: number; file: File }
  | {
      kind: "preview";
      id: number;
      source: number;
      recipe: Recipe;
      crop: boolean;
      histogram: boolean;
      edge: number;
      lut?: Lut | null;
    };
export type OutputRequest =
  | {
      kind: "export";
      id: number;
      file: File;
      recipe: Recipe;
      options: ExportOptions;
    }
  | {
      kind: "batch";
      id: number;
      files: File[];
      recipe: Recipe;
      options: ExportOptions;
    }
  | { kind: "lut"; id: number; file: File };
export type Reply =
  | {
      kind: "source";
      id: number;
      width: number;
      height: number;
      original: ImageBitmap;
    }
  | {
      kind: "preview";
      id: number;
      source: number;
      image: ImageBitmap;
      bins: Histograms | null;
    }
  | { kind: "export"; id: number; blob: Blob; width: number; height: number }
  | { kind: "batch"; id: number; blob: Blob; skipped: string[] }
  | { kind: "lut"; id: number; lut: Lut }
  | { kind: "status"; id: number; message: string }
  | { kind: "error"; id: number; message: string };
const scope = self as unknown as {
  postMessage: (message: Reply, transfer?: Transferable[]) => void;
  onmessage:
    | ((event: MessageEvent<PreviewRequest | OutputRequest>) => void)
    | null;
};
const send = (message: Reply, transfer: Transferable[] = []) =>
  scope.postMessage(message, transfer);
let source: ImageBitmap | undefined,
  sourceId = 0,
  lut: Lut | null = null;

scope.onmessage = async ({ data: job }) => {
  try {
    if (job.kind === "source") {
      sourceId = job.id;
      const decoded = await decodeImage(job.file);
      if (sourceId !== job.id) {
        decoded.close();
        return;
      }
      source?.close();
      source = decoded;
      const original = renderImage(
        source,
        initialRecipe,
        1600,
        1_500_000,
        "before",
      ).transferToImageBitmap();
      send(
        {
          kind: "source",
          id: job.id,
          width: source.width,
          height: source.height,
          original,
        },
        [original],
      );
    } else if (job.kind === "preview") {
      if (!source || sourceId !== job.source)
        throw new Error("The source image is still loading.");
      if (job.lut !== undefined) lut = job.lut;
      const canvas = renderImage(
        source,
        { ...job.recipe, lut },
        job.edge,
        job.edge ** 2,
        job.crop ? "crop" : "edit",
      );
      const bins = job.histogram ? histogram(canvas) : null;
      const image = canvas.transferToImageBitmap();
      send({ kind: "preview", id: job.id, source: job.source, image, bins }, [
        image,
      ]);
    } else if (job.kind === "export") {
      const output = await exportImage(
        job.file,
        job.recipe,
        job.options,
        (message) => send({ kind: "status", id: job.id, message }),
      );
      send({ kind: "export", id: job.id, ...output });
    } else if (job.kind === "lut") {
      const cube = await loadCube(job.file);
      send({ kind: "lut", id: job.id, lut: cube }, [
        cube.values.buffer as ArrayBuffer,
      ]);
    } else {
      const entries: Record<string, [Uint8Array, { level: 0 }]> =
        Object.create(null);
      const skipped: string[] = [];
      let bytes = 0;
      for (const [index, file] of job.files.entries()) {
        const status = (message: string) =>
          send({
            kind: "status",
            id: job.id,
            message: index + 1 + " / " + job.files.length + " · " + message,
          });
        try {
          status("Preparing " + file.name);
          const { blob } = await exportImage(
            file,
            job.recipe,
            job.options,
            status,
          );
          if (bytes + blob.size > 200 * 1024 ** 2) {
            skipped.push(file.name + " · Archive limit exceeded");
            continue;
          }
          bytes += blob.size;
          entries[
            String(index + 1).padStart(2, "0") +
              "-" +
              safeName(file.name) +
              "." +
              extension(job.options.format)
          ] = [new Uint8Array(await blob.arrayBuffer()), { level: 0 }];
        } catch (error) {
          skipped.push(
            file.name +
              " · " +
              (error instanceof Error ? error.message : "Encoding failed"),
          );
        }
      }
      if (!Object.keys(entries).length)
        throw new Error(skipped[0] || "Select images for the batch.");
      const zip = zipSync(entries);
      send({
        kind: "batch",
        id: job.id,
        blob: new Blob([new Uint8Array(zip)], { type: "application/zip" }),
        skipped,
      });
    }
  } catch (error) {
    send({
      kind: "error",
      id: job.id,
      message:
        error instanceof Error ? error.message : "Image processing failed.",
    });
  }
};
