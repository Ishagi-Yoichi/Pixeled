import { useEffect, useRef, useState } from "react";
import { Archive, Plus, X } from "lucide-react";
import { bytesLabel, type ExportOptions } from "./outputOptions";
import type { Recipe } from "./recipe";
import { downloadBlob, startOutput } from "./workerClient";

export function BatchProcessor({
  files,
  onFiles,
  remove,
  recipe,
  options,
}: {
  files: File[];
  onFiles: (files: FileList) => void;
  remove: (index: number) => void;
  recipe: Recipe;
  options: ExportOptions;
}) {
  const abort = useRef<(() => void) | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState(""),
    [busy, setBusy] = useState(false),
    [skipped, setSkipped] = useState<string[]>([]);
  useEffect(() => () => abort.current?.(), []);
  function run() {
    setBusy(true);
    setSkipped([]);
    setStatus("Starting encoder…");
    try {
      abort.current = startOutput(
        { kind: "batch", files, recipe, options },
        (reply) => {
          if (reply.kind === "status") setStatus(reply.message);
          if (reply.kind === "error") {
            setBusy(false);
            setStatus(reply.message);
          }
          if (reply.kind === "batch") {
            setBusy(false);
            setSkipped(reply.skipped);
            setStatus("Archive ready.");
            downloadBlob(reply.blob, "pixeled-batch.zip");
          }
        },
      );
    } catch {
      setBusy(false);
      setStatus("The batch worker could not start.");
    }
  }
  return (
    <div
      className="is-batch"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!busy) onFiles(e.dataTransfer.files);
      }}
    >
      <input
        ref={input}
        type="file"
        accept="image/*,.ico"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files) onFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <button
        className="is-dropzone"
        type="button"
        disabled={busy}
        onClick={() => input.current?.click()}
      >
        <Plus size={18} /> Drop images or browse
      </button>
      <small>
        Up to 30 files. The current recipe and {options.format.toUpperCase()}{" "}
        export settings apply to each source.
      </small>
      <ul>
        {files.map((file, index) => (
          <li key={file.name + "-" + index}>
            <span title={file.name}>
              {file.name}
              <small>{bytesLabel(file.size)}</small>
            </span>
            <button
              type="button"
              className="is-icon"
              aria-label={"Remove " + file.name}
              disabled={busy}
              onClick={() => remove(index)}
            >
              <X size={14} />
            </button>
          </li>
        ))}
      </ul>
      {busy ? (
        <button
          type="button"
          className="is-subtle"
          onClick={() => {
            abort.current?.();
            setBusy(false);
            setStatus("Batch canceled.");
          }}
        >
          Cancel batch
        </button>
      ) : (
        <button
          type="button"
          className="is-primary is-full"
          disabled={!files.length}
          onClick={run}
        >
          <Archive size={15} /> Apply recipe & download ZIP
        </button>
      )}
      {status && <small role="status">{status}</small>}
      {skipped.length > 0 && (
        <ul className="is-error">
          {skipped.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
