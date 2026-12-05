import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Aperture,
  ArrowLeft,
  ChartNoAxesColumn,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Crop,
  Download,
  Eye,
  FolderOpen,
  ImagePlus,
  Layers3,
  Maximize,
  PanelLeft,
  PanelRight,
  Redo2,
  ScanLine,
  SlidersHorizontal,
  Undo2,
  WandSparkles,
} from "lucide-react";
import { useStudioEntitlements } from "../config/features";
import { CanvasStage } from "./CanvasStage";
import { ExportModal, useExportEstimate } from "./ExportModal";
import { Inspector } from "./Inspector";
import { ToolDrawer, cropFromRecipe, toolCopy, type Tool } from "./ToolDrawer";
import {
  initialExport,
  safeName,
  validateSourceFile,
  type ExportOptions,
} from "./outputOptions";
import { useRecipeHistory } from "./history";
import {
  fullCrop,
  initialRecipe,
  ratios,
  type Layer,
  type Stroke,
} from "./recipe";
import { useImagePreview } from "./workerClient";
import "./studio.css";

const tools = {
  adjust: SlidersHorizontal,
  crop: Crop,
  looks: Aperture,
  retouch: WandSparkles,
  layers: Layers3,
  batch: Layers3,
  convert: ScanLine,
};

export default function ImageStudio() {
  const [file, setFile] = useState<File | null>(null),
    [title, setTitle] = useState("");
  const [tool, setTool] = useState<Tool>("adjust"),
    [drawer, setDrawer] = useState(
      () => !window.matchMedia("(max-width: 650px)").matches,
    ),
    [inspector, setInspector] = useState(
      () => !window.matchMedia("(max-width: 930px)").matches,
    );
  const [zoom, setZoom] = useState<number | "fit">("fit"),
    [split, setSplit] = useState(false),
    [hold, setHold] = useState(false);
  const [showHistogram, setShowHistogram] = useState(false),
    [cropDraft, setCropDraft] = useState(true);
  const [guide, setGuide] = useState<"thirds" | "golden" | "none">("thirds");
  const [brush, setBrush] = useState(false),
    [brushSize, setBrushSize] = useState(8),
    [redactionMode, setRedactionMode] = useState<"solid" | "pixel">("solid");
  const [activeLayer, setActiveLayer] = useState<string | null>("grade"),
    [batchFiles, setBatchFiles] = useState<File[]>([]);
  const [options, setOptions] = useState<ExportOptions>(initialExport),
    [exporting, setExporting] = useState(false),
    [notice, setNotice] = useState("");
  const [scrubbing, setScrubbing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const history = useRecipeHistory(),
    access = useStudioEntitlements();
  const { undo, redo, reset } = history;
  const open = useCallback(() => input.current?.click(), []);
  const load = useCallback(
    (next: File) => {
      try {
        validateSourceFile(next);
      } catch (error) {
        setNotice(
          error instanceof Error ? error.message : "Choose a supported image.",
        );
        return;
      }
      reset();
      setFile(next);
      setTitle(safeName(next.name));
      setZoom("fit");
      setHold(false);
      setBrush(false);
      setActiveLayer("grade");
      setNotice("");
      setExporting(false);
    },
    [reset],
  );
  const addFiles = (files: FileList) => {
    const images = Array.from(files).filter(
      (input) =>
        input.type.startsWith("image/") ||
        /\.(jpg|jpeg|png|webp|avif|ico|bmp|gif)$/i.test(input.name),
    );
    if (!images.length) {
      setNotice("No supported images were selected.");
      return;
    }
    setBatchFiles((previous) => [...previous, ...images].slice(0, 30));
    if (!file) load(images[0]);
    if (images.length + batchFiles.length > 30)
      setNotice("Only the first 30 images were added to the batch.");
  };
  const onFiles = (files: FileList) => {
    if (!files.length) return;
    if (tool === "batch" || (files.length > 1 && access("batch").allowed)) {
      addFiles(files);
      setTool("batch");
      setDrawer(true);
      return;
    }
    load(files[0]);
  };
  const recipe = useMemo(() => {
    const r = history.value;
    if (
      access("curves").allowed &&
      access("hsl").allowed &&
      access("cube").allowed &&
      access("perspective").allowed &&
      access("effects").allowed &&
      access("layers").allowed
    )
      return r;
    return {
      ...r,
      curves: access("curves").allowed ? r.curves : initialRecipe.curves,
      hsl: access("hsl").allowed ? r.hsl : initialRecipe.hsl,
      lut: access("cube").allowed ? r.lut : null,
      horizontal: access("perspective").allowed ? r.horizontal : 0,
      vertical: access("perspective").allowed ? r.vertical : 0,
      frame: access("effects").allowed ? r.frame : ("none" as const),
      layers: r.layers.filter((layer) =>
        layer.kind === "text"
          ? access("layers").allowed
          : layer.kind === "grade" || access("effects").allowed,
      ),
    };
  }, [history.value, access]);
  const selectedOptions = useMemo(
    () =>
      !access("export4k").allowed && options.scale === "4k"
        ? { ...options, scale: "1" as const }
        : options,
    [options, access],
  );
  const ratio = recipe.cropRatio || "Free";
  const cropping = tool === "crop" && cropDraft,
    drawing = tool === "retouch" && brush && access("effects").allowed;
  const previewRecipe = useMemo(
    () =>
      drawing && recipe.frame !== "none"
        ? { ...recipe, frame: "none" as const }
        : recipe,
    [drawing, recipe],
  );
  const preview = useImagePreview(
    file,
    previewRecipe,
    cropping,
    true,
    scrubbing,
  );
  const estimate = useExportEstimate(
    preview.size ? file : null,
    recipe,
    selectedOptions,
    !scrubbing,
  );
  const dimensions = cropFromRecipe(previewRecipe, preview.size, cropping);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("input,textarea,select,[contenteditable]")
      )
        return;
      if (event.key === "Escape") {
        setHold(false);
        setBrush(false);
        setSplit(false);
        return;
      }
      if (event.key.toLowerCase() === "c" && !event.ctrlKey && !event.metaKey) {
        setHold(true);
        return;
      }
      if (!event.ctrlKey && !event.metaKey) return;
      const key = event.key.toLowerCase();
      if (key === "z" || key === "y") {
        event.preventDefault();
        if (key === "y" || event.shiftKey) redo();
        else undo();
      }
      if (key === "o") {
        event.preventDefault();
        open();
      }
    };
    const keyup = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "c") setHold(false);
    };
    const blur = () => {
      setHold(false);
      setScrubbing(false);
    };
    const paste = (event: ClipboardEvent) => {
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("input,textarea,[contenteditable]")
      )
        return;
      const pasted = Array.from(event.clipboardData?.files || []).find((item) =>
        item.type.startsWith("image/"),
      );
      if (pasted) {
        event.preventDefault();
        load(pasted);
      }
    };
    window.addEventListener("keydown", keydown);
    window.addEventListener("keyup", keyup);
    window.addEventListener("blur", blur);
    window.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("keyup", keyup);
      window.removeEventListener("blur", blur);
      window.removeEventListener("paste", paste);
    };
  }, [load, open, redo, undo]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4500);
    return () => clearTimeout(timer);
  }, [notice]);
  function selectTool(next: Tool) {
    if (next === tool) setDrawer(!drawer);
    else {
      setDrawer(true);
      setTool(next);
      if (next === "crop") setCropDraft(true);
    }
    if (window.matchMedia("(max-width: 930px)").matches) setInspector(false);
    if (next !== "retouch") setBrush(false);
  }
  function selectLayer(layer: Layer) {
    setActiveLayer(layer.id);
    setDrawer(true);
    if (window.matchMedia("(max-width: 930px)").matches) setInspector(false);
    setTool(
      layer.kind === "text"
        ? "layers"
        : layer.kind === "grade"
          ? "adjust"
          : "retouch",
    );
  }
  function toggleDrawer() {
    if (!drawer && window.matchMedia("(max-width: 930px)").matches)
      setInspector(false);
    setDrawer(!drawer);
  }
  function toggleInspector() {
    if (!inspector && window.matchMedia("(max-width: 930px)").matches)
      setDrawer(false);
    setInspector(!inspector);
  }
  function addStroke(stroke: Stroke) {
    history.set(
      (previous) => {
        const selected = previous.layers.find(
          (layer) => layer.id === activeLayer,
        );
        if (
          selected?.kind === "redact" &&
          selected.mode === redactionMode &&
          selected.visible &&
          selected.strokes.length < 100
        ) {
          return {
            ...previous,
            layers: previous.layers.map((layer) =>
              layer.id === selected.id
                ? { ...selected, strokes: [...selected.strokes, stroke] }
                : layer,
            ),
          };
        }
        const last = previous.layers.at(-1);
        if (
          last?.kind === "redact" &&
          last.mode === redactionMode &&
          last.visible &&
          last.strokes.length < 100
        ) {
          return {
            ...previous,
            layers: [
              ...previous.layers.slice(0, -1),
              { ...last, strokes: [...last.strokes, stroke] },
            ],
          };
        }
        return {
          ...previous,
          layers: [
            ...previous.layers,
            {
              id: crypto.randomUUID(),
              kind: "redact",
              visible: true,
              mode: redactionMode,
              strokes: [stroke],
            },
          ],
        };
      },
      redactionMode === "solid" ? "Paint solid redaction" : "Paint pixelation",
    );
  }
  function startExport() {
    if (!file || !preview.size) {
      setNotice("Open an image to export.");
      return;
    }
    setExporting(true);
  }
  const handlePointer = (e: React.PointerEvent) => {
    if (
      (e.target as HTMLElement).matches(
        'input[type="range"], .is-curve svg, .is-curve svg *',
      )
    )
      setScrubbing(true);
  };
  return (
    <main
      className="is-studio"
      onPointerUpCapture={() => setScrubbing(false)}
      onPointerCancelCapture={() => setScrubbing(false)}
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
      <header className="is-command">
        <div className="is-project">
          <Link
            to="/editor"
            className="is-icon is-back"
            aria-label="Back to workspace"
            title="Back to workspace"
          >
            <ArrowLeft size={16} />
          </Link>
          <div className="is-brand">
            <Aperture size={20} />
            <span>Image Studio</span>
          </div>
          <span className="is-command-divider" />
          <input
            aria-label="Project title"
            title="Edit the project title"
            value={title}
            placeholder="Untitled image"
            maxLength={100}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <div className="is-command-center">
          <div className="is-toolbar-group">
            <button
              type="button"
              className="is-icon"
              title="Undo (Ctrl/⌘+Z)"
              aria-label="Undo"
              disabled={history.index === 0}
              onClick={undo}
            >
              <Undo2 size={17} />
            </button>
            <button
              type="button"
              className="is-icon"
              title="Redo (Ctrl/⌘+Y)"
              aria-label="Redo"
              disabled={history.index === history.entries.length - 1}
              onClick={redo}
            >
              <Redo2 size={17} />
            </button>
          </div>
          <span className="is-command-divider" />
          <div className="is-toolbar-group is-zoom-group">
            <button
              type="button"
              className="is-icon"
              aria-label="Fit image"
              title="Fit image"
              onClick={() => setZoom("fit")}
            >
              <Maximize size={15} />
            </button>
            <label className="is-zoom-select">
              <select
                aria-label="Zoom preset"
                value={
                  zoom === "fit"
                    ? "fit"
                    : zoom === 100
                      ? "100"
                      : zoom === 200
                        ? "200"
                        : "custom"
                }
                onChange={(e) =>
                  setZoom(
                    e.target.value === "fit" ? "fit" : Number(e.target.value),
                  )
                }
              >
                <option value="fit">Fit</option>
                <option value="100">100%</option>
                <option value="200">200%</option>
                {zoom !== "fit" && ![100, 200].includes(zoom) && (
                  <option value="custom">{Math.round(zoom)}%</option>
                )}
              </select>
              <ChevronDown size={12} />
            </label>
          </div>
          <span className="is-command-divider" />
          <div className="is-toolbar-group">
            <button
              type="button"
              className="is-icon"
              title="Split before/after"
              aria-label="Toggle before and after split"
              aria-pressed={split}
              disabled={!preview.image || cropping}
              onClick={() => setSplit(!split)}
            >
              <Columns2 size={16} />
            </button>
            <button
              type="button"
              className="is-compare-button"
              aria-label="Hold to compare"
              title="Hold to compare (C)"
              aria-pressed={hold}
              disabled={!preview.image || cropping}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                setHold(true);
              }}
              onPointerUp={() => setHold(false)}
              onPointerCancel={() => setHold(false)}
              onKeyDown={(e) => {
                if (e.key === " " || e.key === "Enter") {
                  e.preventDefault();
                  setHold(true);
                }
              }}
              onKeyUp={() => setHold(false)}
              onBlur={() => setHold(false)}
            >
              <Eye size={16} />
              <span>Hold to compare</span>
            </button>
          </div>
        </div>
        <div className="is-command-end">
          <button
            type="button"
            className="is-icon"
            aria-label="Open image"
            title="Open image (Ctrl/⌘+O)"
            onClick={open}
          >
            <FolderOpen size={17} />
          </button>
          <button
            type="button"
            className="is-icon is-layout-button"
            aria-label="Toggle tool drawer"
            title="Toggle tool drawer"
            onClick={toggleDrawer}
          >
            <PanelLeft size={16} />
          </button>
          <button
            type="button"
            className="is-icon"
            aria-label="Toggle inspector"
            title="Toggle inspector"
            onClick={toggleInspector}
          >
            <PanelRight size={16} />
          </button>
          <button
            type="button"
            className="is-primary is-export-btn"
            onClick={startExport}
            disabled={!preview.size}
          >
            <Download size={16} /> Export
          </button>
        </div>
      </header>
      <div
        className={
          "is-workspace" +
          (drawer ? " is-drawer-on" : "") +
          (inspector ? " is-inspector-on" : "")
        }
      >
        <nav className="is-rail" aria-label="Image Studio tools">
          <div>
            {(Object.keys(tools) as Tool[]).map((key) => {
              const Icon = tools[key],
                item = toolCopy[key];
              return (
                <button
                  type="button"
                  key={key}
                  aria-label={item.title}
                  title={
                    item.title + (access(item.feature).badge ? " · PRO" : "")
                  }
                  aria-pressed={key === tool && drawer}
                  className="is-rail-tool"
                  onClick={() => selectTool(key)}
                >
                  <Icon size={19} />
                  {access(item.feature).badge && (
                    <span className="is-pro-dot" />
                  )}
                </button>
              );
            })}
          </div>
          <div>
            <button
              type="button"
              className="is-rail-tool"
              title="Toggle histogram overlay"
              aria-label="Toggle histogram overlay"
              aria-pressed={showHistogram}
              onClick={() => setShowHistogram(!showHistogram)}
            >
              <ChartNoAxesColumn size={18} />
            </button>
            <button
              type="button"
              className="is-rail-tool"
              title="Open image"
              aria-label="Open image from tool rail"
              onClick={open}
            >
              <ImagePlus size={18} />
            </button>
          </div>
        </nav>
        {drawer && (
          <aside className="is-drawer">
            <header className="is-panel-header">
              <div>
                <span className="is-overline">TOOLBOX</span>
                <h2>{toolCopy[tool].title}</h2>
              </div>
              <button
                type="button"
                className="is-icon"
                aria-label="Collapse tool drawer"
                onClick={() => setDrawer(false)}
              >
                <ChevronLeft size={18} />
              </button>
            </header>
            <div
              className="is-drawer-body"
              onPointerDownCapture={handlePointer}
            >
              <p className="is-tool-description">
                {toolCopy[tool].description}
              </p>
              <fieldset
                disabled={
                  !preview.size && tool !== "batch" && tool !== "convert"
                }
              >
                <ToolDrawer
                  tool={tool}
                  history={history}
                  access={access}
                  source={preview.size}
                  ratio={ratio}
                  guide={guide}
                  setGuide={setGuide}
                  cropDraft={cropDraft}
                  setCropDraft={setCropDraft}
                  brush={brush}
                  setBrush={setBrush}
                  brushSize={brushSize}
                  setBrushSize={setBrushSize}
                  redactionMode={redactionMode}
                  setRedactionMode={setRedactionMode}
                  activeLayer={activeLayer}
                  setActiveLayer={setActiveLayer}
                  files={batchFiles}
                  addFiles={addFiles}
                  removeFile={(index) =>
                    setBatchFiles((files) =>
                      files.filter((_, i) => i !== index),
                    )
                  }
                  options={selectedOptions}
                  setOptions={setOptions}
                  onExport={startExport}
                  notify={setNotice}
                />
              </fieldset>
            </div>
          </aside>
        )}
        <CanvasStage
          image={preview.image}
          original={preview.original}
          file={file}
          loading={preview.loading}
          error={preview.error}
          bins={preview.bins}
          dimensions={dimensions}
          zoom={zoom}
          setZoom={setZoom}
          split={split}
          hold={hold}
          showHistogram={showHistogram}
          crop={recipe.crop || fullCrop}
          cropping={cropping}
          ratio={ratios[ratio]}
          guide={guide}
          onCrop={(crop) =>
            history.set((old) => ({ ...old, crop }), "Crop image")
          }
          brush={drawing}
          brushRadius={brushSize / 200}
          onStroke={addStroke}
          onFiles={onFiles}
          onOpen={open}
        />
        {inspector && (
          <aside className="is-inspector">
            <button
              className="is-inspector-close is-icon"
              type="button"
              aria-label="Collapse inspector"
              onClick={() => setInspector(false)}
            >
              <ChevronRight size={17} />
            </button>
            <Inspector
              history={history}
              file={file}
              dimensions={dimensions}
              bins={preview.bins}
              showHistogram={showHistogram}
              toggleHistogram={() => setShowHistogram(!showHistogram)}
              activeLayer={activeLayer}
              selectLayer={selectLayer}
              estimate={estimate}
              options={selectedOptions}
            />
          </aside>
        )}
      </div>
      {notice && (
        <div className="is-toast" role="status">
          {notice}
        </div>
      )}
      {exporting && file && (
        <ExportModal
          file={file}
          recipe={recipe}
          title={title.trim() || safeName(file.name)}
          options={selectedOptions}
          setOptions={setOptions}
          allow4k={access("export4k").allowed}
          badge4k={access("export4k").badge}
          estimate={estimate}
          onClose={() => setExporting(false)}
        />
      )}
    </main>
  );
}
