import {
  ArrowDown,
  ArrowUp,
  Aperture,
  Eye,
  EyeOff,
  History,
  Layers3,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Type,
} from "lucide-react";
import { useState } from "react";
import { bytesLabel, type ExportOptions } from "./outputOptions";
import { Histogram } from "./Histogram";
import type { Histograms } from "./render";
import type { useExportEstimate } from "./ExportModal";
import type { useRecipeHistory } from "./history";
import type { Layer } from "./recipe";

function layerName(layer: Layer) {
  if (layer.kind === "grade") return "Color & tone";
  if (layer.kind === "effect") return "Retouch & effects";
  if (layer.kind === "text") return layer.text.trim() || "Text layer";
  return layer.mode === "solid" ? "Solid redaction" : "Pixelate";
}

export function Inspector({
  history,
  file,
  dimensions,
  bins,
  showHistogram,
  toggleHistogram,
  activeLayer,
  selectLayer,
  estimate,
  options,
}: {
  history: ReturnType<typeof useRecipeHistory>;
  file: File | null;
  dimensions: { width: number; height: number } | null;
  bins: Histograms | null;
  showHistogram: boolean;
  toggleHistogram: () => void;
  activeLayer: string | null;
  selectLayer: (layer: Layer) => void;
  estimate: ReturnType<typeof useExportEstimate>;
  options: ExportOptions;
}) {
  const [tab, setTab] = useState<"layers" | "history">("layers");
  const layers = history.value.layers;
  const reorder = (index: number, by: number) =>
    history.set((old) => {
      const next = [...old.layers];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return { ...old, layers: next };
    }, "Reorder layer");
  return (
    <>
      <header className="is-panel-header">
        <div>
          <span className="is-overline">IMAGE STUDIO</span>
          <h2>Inspector</h2>
        </div>
        <SlidersHorizontal size={17} />
      </header>
      <div className="is-inspector-body">
        <section className="is-inspector-section">
          <div className="is-section-title">
            <h3>Histogram</h3>
            <button
              type="button"
              className="is-icon"
              aria-label="Toggle stage histogram overlay"
              title="Toggle stage histogram overlay"
              aria-pressed={showHistogram}
              onClick={toggleHistogram}
            >
              {showHistogram ? <Eye size={15} /> : <EyeOff size={15} />}
            </button>
          </div>
          <Histogram bins={bins} />
        </section>
        <section className="is-inspector-section">
          <div className="is-segment">
            <button
              type="button"
              aria-pressed={tab === "layers"}
              onClick={() => setTab("layers")}
            >
              <Layers3 size={14} /> Layers
            </button>
            <button
              type="button"
              aria-pressed={tab === "history"}
              onClick={() => setTab("history")}
            >
              <History size={14} /> History
            </button>
          </div>
          {tab === "layers" ? (
            <div className="is-stack">
              {[...layers].reverse().map((layer, reversed) => {
                const index = layers.length - 1 - reversed,
                  Icon =
                    layer.kind === "text"
                      ? Type
                      : layer.kind === "grade"
                        ? SlidersHorizontal
                        : layer.kind === "effect"
                          ? Sparkles
                          : Aperture;
                return (
                  <div
                    className={
                      "is-layer" +
                      (activeLayer === layer.id ? " is-active" : "")
                    }
                    key={layer.id}
                  >
                    <button
                      type="button"
                      className="is-icon"
                      title={layer.visible ? "Hide layer" : "Show layer"}
                      aria-label={
                        (layer.visible ? "Hide " : "Show ") + layerName(layer)
                      }
                      disabled={!file}
                      onClick={() =>
                        history.set(
                          (old) => ({
                            ...old,
                            layers: old.layers.map((item) =>
                              item.id === layer.id
                                ? { ...item, visible: !item.visible }
                                : item,
                            ),
                          }),
                          layer.visible ? "Hide layer" : "Show layer",
                        )
                      }
                    >
                      {layer.visible ? <Eye size={14} /> : <EyeOff size={14} />}
                    </button>
                    <button
                      type="button"
                      className="is-layer-name"
                      title={layerName(layer)}
                      onClick={() => selectLayer(layer)}
                    >
                      <Icon size={14} />
                      <span>{layerName(layer)}</span>
                    </button>
                    <div className="is-layer-actions">
                      <button
                        type="button"
                        className="is-icon"
                        aria-label={"Move " + layerName(layer) + " up"}
                        disabled={!file || index === layers.length - 1}
                        onClick={() => reorder(index, 1)}
                      >
                        <ArrowUp size={12} />
                      </button>
                      <button
                        type="button"
                        className="is-icon"
                        aria-label={"Move " + layerName(layer) + " down"}
                        disabled={!file || index === 0}
                        onClick={() => reorder(index, -1)}
                      >
                        <ArrowDown size={12} />
                      </button>
                      {(layer.kind === "text" || layer.kind === "redact") && (
                        <button
                          type="button"
                          className="is-icon"
                          aria-label={"Delete " + layerName(layer)}
                          onClick={() =>
                            history.set(
                              (old) => ({
                                ...old,
                                layers: old.layers.filter(
                                  (item) => item.id !== layer.id,
                                ),
                              }),
                              "Delete layer",
                            )
                          }
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
              <small>Applied from bottom to top.</small>
            </div>
          ) : (
            <div className="is-stack is-history">
              {history.entries.map((entry, index) => (
                <button
                  type="button"
                  key={index}
                  aria-current={history.index === index ? "step" : undefined}
                  onClick={() => history.go(index)}
                >
                  <span>{String(index + 1).padStart(2, "0")}</span>
                  {entry.label}
                </button>
              ))}
            </div>
          )}
        </section>
        <section className="is-inspector-section is-document-info">
          <div className="is-section-title">
            <h3>Output</h3>
            <span className="is-format-chip">
              {options.format.toUpperCase()}
            </span>
          </div>
          <dl>
            <dt>Canvas</dt>
            <dd>
              {dimensions ? dimensions.width + " × " + dimensions.height : "—"}
            </dd>
            <dt>Source</dt>
            <dd>{file ? bytesLabel(file.size) : "—"}</dd>
            <dt>Encoded size</dt>
            <dd aria-live="polite">
              {!file
                ? "—"
                : estimate.result
                  ? bytesLabel(estimate.result.blob.size)
                  : estimate.error
                    ? "Unavailable"
                    : "Measuring…"}
            </dd>
          </dl>
          {estimate.result && (
            <small>
              {estimate.result.width} × {estimate.result.height} px at current
              settings
            </small>
          )}
        </section>
      </div>
    </>
  );
}
