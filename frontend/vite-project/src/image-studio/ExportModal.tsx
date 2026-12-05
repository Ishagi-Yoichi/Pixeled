import { useEffect, useRef, useState } from "react";
import { Download, X } from "lucide-react";
import {
  bytesLabel,
  extension,
  safeName,
  supportsMetadata,
  type ExportOptions,
  type Format,
} from "./outputOptions";
import type { Recipe } from "./recipe";
import { downloadBlob, startOutput } from "./workerClient";
import { Slider } from "./controls";

const formats: Format[] = ["png", "jpeg", "webp", "avif", "ico"];
type Estimate = {
  blob: Blob;
  width: number;
  height: number;
  file: File;
  recipe: Recipe;
  options: ExportOptions;
};

export function useExportEstimate(
  file: File | null,
  recipe: Recipe,
  options: ExportOptions,
  enabled: boolean,
) {
  const [estimate, setEstimate] = useState<Estimate | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    setError("");
    if (!file || !enabled) return;
    let end: (() => void) | undefined;
    const timer = setTimeout(() => {
      try {
        end = startOutput(
          { kind: "export", file, recipe, options },
          (reply) => {
            if (reply.kind === "export")
              setEstimate({
                file,
                recipe,
                options,
                blob: reply.blob,
                width: reply.width,
                height: reply.height,
              });
            if (reply.kind === "error") setError(reply.message);
          },
        );
      } catch {
        setError("The export worker could not start.");
      }
    }, 800);
    return () => {
      clearTimeout(timer);
      end?.();
    };
  }, [file, recipe, options, enabled]);
  const result =
    estimate?.file === file &&
    estimate?.recipe === recipe &&
    estimate?.options === options
      ? estimate
      : null;
  return { result, error };
}

export function ExportSettings({
  options,
  setOptions,
  allow4k,
  badge4k,
}: {
  options: ExportOptions;
  setOptions: (options: ExportOptions) => void;
  allow4k: boolean;
  badge4k?: boolean;
}) {
  const metadata = supportsMetadata(options.format);
  return (
    <div className="is-export-settings">
      <div className="is-form-label">File format</div>
      <div className="is-segment">
        {formats.map((format) => (
          <button
            type="button"
            key={format}
            aria-pressed={format === options.format}
            onClick={() => setOptions({ ...options, format })}
          >
            {format.toUpperCase()}
          </button>
        ))}
      </div>
      {options.format !== "png" && options.format !== "ico" && (
        <Slider
          label="Quality"
          min={5}
          max={100}
          reset={90}
          suffix="%"
          value={options.quality}
          onChange={(quality) => setOptions({ ...options, quality })}
        />
      )}
      <div className="is-fields">
        <label>
          Output scale
          <select
            disabled={options.format === "ico"}
            value={options.scale}
            onChange={(e) =>
              setOptions({
                ...options,
                scale: e.target.value as ExportOptions["scale"],
              })
            }
          >
            <option value=".5">0.5×</option>
            <option value="1">1×</option>
            <option value="2">2×</option>
            <option value="4k" disabled={!allow4k}>
              4K · 3840 px{badge4k ? " · PRO" : ""}
            </option>
          </select>
        </label>
        <label>
          Print DPI
          <input
            type="number"
            min={1}
            max={1200}
            disabled={!metadata}
            value={options.dpi}
            onChange={(e) =>
              setOptions({
                ...options,
                dpi: Math.max(1, Math.min(1200, Number(e.target.value) || 1)),
              })
            }
          />
        </label>
      </div>
      <label className="is-target-label">
        Compress under{" "}
        <span>
          <input
            aria-label="Target file size in kilobytes"
            inputMode="numeric"
            type="number"
            min={0}
            max={51200}
            placeholder="No target"
            value={options.target || ""}
            onChange={(e) =>
              setOptions({
                ...options,
                target: Math.max(
                  0,
                  Math.min(51200, Number(e.target.value) || 0),
                ),
              })
            }
          />{" "}
          KB
        </span>
      </label>
      <label className="is-check">
        <input
          type="checkbox"
          checked={!metadata || options.strip}
          disabled={!metadata}
          onChange={(e) => setOptions({ ...options, strip: e.target.checked })}
        />{" "}
        Strip original EXIF metadata
      </label>
      {metadata && !options.strip && (
        <small>
          Retains camera make, model and capture date when available. GPS,
          embedded previews and orientation are omitted.
        </small>
      )}
      {options.format === "ico" && (
        <small>ICO embeds a PNG and fits the image within 256 × 256.</small>
      )}
      {options.target > 0 && (
        <small>
          Dimensions may shrink if quality alone cannot meet the target.
        </small>
      )}
    </div>
  );
}

export function ExportModal({
  file,
  recipe,
  title,
  options,
  setOptions,
  allow4k,
  badge4k,
  estimate,
  onClose,
}: {
  file: File;
  recipe: Recipe;
  title: string;
  options: ExportOptions;
  setOptions: (options: ExportOptions) => void;
  allow4k: boolean;
  badge4k?: boolean;
  estimate: ReturnType<typeof useExportEstimate>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    abort = useRef<(() => void) | null>(null);
  const [progress, setProgress] = useState(""),
    [error, setError] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
    return () => abort.current?.();
  }, []);
  function save() {
    const name = safeName(title) + "." + extension(options.format);
    if (estimate.result) {
      downloadBlob(estimate.result.blob, name);
      onClose();
      return;
    }
    setError("");
    setProgress("Preparing export…");
    try {
      abort.current = startOutput(
        { kind: "export", file, recipe, options },
        (reply) => {
          if (reply.kind === "status") setProgress(reply.message);
          if (reply.kind === "error") {
            setError(reply.message);
            setProgress("");
          }
          if (reply.kind === "export") {
            downloadBlob(reply.blob, name);
            onClose();
          }
        },
      );
    } catch {
      setError("The export encoder could not start.");
      setProgress("");
    }
  }
  return (
    <dialog
      ref={dialog}
      className="is-modal"
      aria-labelledby="is-export-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <header className="is-modal-header">
        <div>
          <h2 id="is-export-title">Export image</h2>
          <p>{title}</p>
        </div>
        <button
          type="button"
          className="is-icon"
          aria-label="Close export"
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </header>
      <div className="is-modal-content">
        <fieldset disabled={Boolean(progress)}>
          <ExportSettings
            options={options}
            setOptions={setOptions}
            allow4k={allow4k}
            badge4k={badge4k}
          />
        </fieldset>
        <div className="is-estimate" aria-live="polite">
          <span>Encoded output</span>
          <b
            title={
              estimate.result
                ? estimate.result.blob.size.toLocaleString() + " bytes"
                : undefined
            }
          >
            {estimate.result
              ? bytesLabel(estimate.result.blob.size)
              : estimate.error
                ? "Unavailable"
                : "Measuring…"}
          </b>
          {estimate.result && (
            <small>
              {estimate.result.width} × {estimate.result.height} px
            </small>
          )}
        </div>
        {(error || estimate.error) && (
          <p className="is-error" role="alert">
            {error || estimate.error}
          </p>
        )}
      </div>
      <footer className="is-modal-footer">
        <span role="status">{progress || "Processed on this device"}</span>
        <button
          type="button"
          className="is-primary"
          disabled={Boolean(progress)}
          onClick={save}
        >
          <Download size={15} /> Download {options.format.toUpperCase()}
        </button>
      </footer>
    </dialog>
  );
}
