import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Copy,
  FlipHorizontal2,
  FlipVertical2,
  Layers3,
  Plus,
  RotateCcw,
  RotateCw,
  Upload,
} from "lucide-react";
import {
  FEATURES,
  type FeatureKey,
  useStudioEntitlements,
} from "../config/features";
import { Group, Locked, Slider } from "./controls";
import { ToneCurveEditor } from "./ToneCurveEditor";
import { BatchProcessor } from "./BatchProcessor";
import { ExportSettings } from "./ExportModal";
import {
  listPresets,
  readWatermark,
  rememberWatermark,
  removePreset,
  savePreset,
  type Preset,
} from "./presets";
import { startOutput } from "./workerClient";
import {
  clamp,
  createText,
  fullCrop,
  hslColors,
  lockCrop,
  looks,
  ratios,
  rotatedSize,
  type HslColor,
  type Recipe,
  type Ratio,
  type TextLayer,
  type ToneKey,
} from "./recipe";
import type { ExportOptions } from "./outputOptions";
import type { useRecipeHistory } from "./history";

export type Tool =
  | "adjust"
  | "crop"
  | "looks"
  | "retouch"
  | "layers"
  | "batch"
  | "convert";
export const toolCopy: Record<
  Tool,
  { title: string; description: string; feature: FeatureKey }
> = {
  adjust: {
    title: "Adjust",
    description: "Shape color, tone and texture.",
    feature: "adjustments",
  },
  crop: {
    title: "Crop & Transform",
    description: "Set framing and geometry.",
    feature: "crop",
  },
  looks: {
    title: "Filters & LUTs",
    description: "Apply a film look or import a 3D LUT.",
    feature: "filmLooks",
  },
  retouch: {
    title: "Retouch & Effects",
    description: "Direct focus and finish the image.",
    feature: "effects",
  },
  layers: {
    title: "Text & Layers",
    description: "Compose type and watermarks.",
    feature: "layers",
  },
  batch: {
    title: "Batch / Presets",
    description: "Reuse recipes across a set of images.",
    feature: "batch",
  },
  convert: {
    title: "Quick Convert",
    description: "Set the format and output size.",
    feature: "export",
  },
};
const groups: [
  string,
  [ToneKey, string, number?, number?, number?, number?][],
][] = [
  [
    "Light",
    [
      ["exposure", "Exposure", -3, 3, 0.05],
      ["contrast", "Contrast"],
      ["highlights", "Highlights"],
      ["shadows", "Shadows"],
      ["whites", "Whites"],
      ["blacks", "Blacks"],
    ],
  ],
  [
    "Color",
    [
      ["temperature", "Temperature"],
      ["tint", "Tint"],
      ["vibrance", "Vibrance"],
      ["saturation", "Saturation"],
    ],
  ],
  [
    "Presence",
    [
      ["clarity", "Clarity"],
      ["dehaze", "Dehaze"],
      ["vignette", "Vignette", 0, 100],
      ["feather", "Feather", 0, 100, 1, 50],
      ["grain", "Film grain", 0, 100],
    ],
  ],
];
const colors = [
  "#fb6c7b",
  "#fb965a",
  "#f1cb64",
  "#77c778",
  "#62c8b6",
  "#6f9bf7",
  "#ad8bf3",
  "#eb8ac3",
];
const filmColors = [
  "#333645",
  "#ba7352",
  "#71747f",
  "#41777c",
  "#d29d48",
  "#9a8fae",
  "#273754",
];

type Props = {
  tool: Tool;
  history: ReturnType<typeof useRecipeHistory>;
  access: ReturnType<typeof useStudioEntitlements>;
  source: { width: number; height: number } | null;
  ratio: Ratio;
  guide: "thirds" | "golden" | "none";
  setGuide: (guide: Props["guide"]) => void;
  cropDraft: boolean;
  setCropDraft: (active: boolean) => void;
  brush: boolean;
  setBrush: (active: boolean) => void;
  brushSize: number;
  setBrushSize: (size: number) => void;
  redactionMode: "pixel" | "solid";
  setRedactionMode: (mode: "pixel" | "solid") => void;
  activeLayer: string | null;
  setActiveLayer: (layer: string) => void;
  files: File[];
  addFiles: (files: FileList) => void;
  removeFile: (index: number) => void;
  options: ExportOptions;
  setOptions: (options: ExportOptions) => void;
  onExport: () => void;
  notify: (text: string) => void;
};

export function ToolDrawer(p: Props) {
  const { history, access } = p;
  const r = history.value;
  const [adjustTab, setAdjustTab] = useState<"basic" | "curves" | "hsl">(
    "basic",
  );
  const [band, setBand] = useState<HslColor>("Red");
  const [presetName, setPresetName] = useState("");
  const [presets, setPresets] = useState<Preset[]>([]);
  const lut = useRef<HTMLInputElement>(null);
  const lutWorker = useRef<(() => void) | null>(null);
  const [readingLut, setReadingLut] = useState(false);
  useEffect(() => () => lutWorker.current?.(), []);
  useEffect(() => {
    if (p.tool === "batch" && access("presets").allowed)
      void listPresets()
        .then(setPresets)
        .catch(() => {});
  }, [p.tool, access]);
  const editing = { onBegin: history.begin, onEnd: history.end };
  const field = <K extends keyof Recipe>(
    key: K,
    value: Recipe[K],
    label: string,
  ) => history.set((old) => ({ ...old, [key]: value }), label);
  const feature = (key: FeatureKey, element: ReactNode) =>
    access(key).allowed ? element : <Locked label={FEATURES[key].label} />;
  const group = (key: FeatureKey, title: string, body: ReactNode) => (
    <Group title={title + (access(key).badge ? " · PRO" : "")}>
      {feature(key, body)}
    </Group>
  );
  const text = r.layers.find(
    (layer): layer is TextLayer =>
      layer.kind === "text" && layer.id === p.activeLayer,
  );
  const setText = (patch: Partial<TextLayer>) =>
    history.set(
      (old) => ({
        ...old,
        layers: old.layers.map((layer) =>
          layer.id === text?.id ? ({ ...layer, ...patch } as TextLayer) : layer,
        ),
      }),
      "Edit text layer",
    );
  const addText = (layer: TextLayer) => {
    history.set(
      (old) => ({ ...old, layers: [...old.layers, layer] }),
      "Add text layer",
    );
    p.setActiveLayer(layer.id);
  };
  const changeRatio = (ratio: Ratio) => {
    history.set((old) => {
      if (!p.source || ratio === "Free") return { ...old, cropRatio: ratio };
      const size = rotatedSize(p.source.width, p.source.height, r);
      return {
        ...old,
        cropRatio: ratio,
        crop: lockCrop(fullCrop, ratios[ratio], size.width, size.height),
      };
    }, "Crop ratio " + ratio);
  };
  const transform = (patch: Partial<Recipe>, label: string) =>
    history.set((old) => {
      const next = { ...old, ...patch };
      if (p.source && ratios[p.ratio]) {
        const size = rotatedSize(p.source.width, p.source.height, next);
        next.crop = lockCrop(
          fullCrop,
          ratios[p.ratio],
          size.width,
          size.height,
        );
      }
      return next;
    }, label);
  const exportProps = {
    options: p.options,
    setOptions: p.setOptions,
    allow4k: access("export4k").allowed,
    badge4k: access("export4k").badge,
  };

  if (p.tool === "adjust")
    return (
      <>
        <div className="is-segment is-adjust-tabs">
          {(
            [
              ["basic", "Basic"],
              ["curves", "Curves"],
              ["hsl", "HSL"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={adjustTab === id}
              onClick={() => setAdjustTab(id)}
            >
              {label}
              {id !== "basic" && access(id).badge ? " · PRO" : ""}
            </button>
          ))}
        </div>
        {adjustTab === "basic" &&
          groups.map(([title, controls]) => (
            <Group key={title} title={title}>
              {controls.map(([key, label, min, max, step, reset]) => (
                <Slider
                  key={key}
                  label={label}
                  value={r.tone[key]}
                  min={min}
                  max={max}
                  step={step}
                  reset={reset}
                  {...editing}
                  onChange={(value) =>
                    history.set(
                      (old) => ({
                        ...old,
                        tone: { ...old.tone, [key]: value },
                      }),
                      label,
                    )
                  }
                />
              ))}
            </Group>
          ))}
        {adjustTab === "curves" &&
          feature(
            "curves",
            <ToneCurveEditor
              curves={r.curves}
              begin={history.begin}
              end={history.end}
              onChange={(channel, points) =>
                history.set(
                  (old) => ({
                    ...old,
                    curves: { ...old.curves, [channel]: points },
                  }),
                  "Edit " + channel + " curve",
                )
              }
            />,
          )}
        {adjustTab === "hsl" &&
          feature(
            "hsl",
            <Group title={band + " mixer"}>
              <div className="is-swatches">
                {hslColors.map((color, i) => (
                  <button
                    type="button"
                    key={color}
                    aria-label={color}
                    aria-pressed={band === color}
                    title={color}
                    onClick={() => setBand(color)}
                    style={{ background: colors[i] }}
                  />
                ))}
              </div>
              {(["hue", "saturation", "luminance"] as const).map((key) => (
                <Slider
                  key={key}
                  label={key[0].toUpperCase() + key.slice(1)}
                  min={key === "hue" ? -60 : -100}
                  max={key === "hue" ? 60 : 100}
                  value={r.hsl[band][key]}
                  {...editing}
                  onChange={(value) =>
                    history.set(
                      (old) => ({
                        ...old,
                        hsl: {
                          ...old.hsl,
                          [band]: { ...old.hsl[band], [key]: value },
                        },
                      }),
                      band + " " + key,
                    )
                  }
                />
              ))}
            </Group>,
          )}
      </>
    );
  if (p.tool === "crop")
    return (
      <>
        <Group title="Aspect ratio">
          <div className="is-ratios">
            {(Object.keys(ratios) as Ratio[]).map((ratio) => (
              <button
                type="button"
                key={ratio}
                aria-pressed={p.ratio === ratio}
                onClick={() => {
                  changeRatio(ratio);
                  p.setCropDraft(true);
                }}
              >
                {ratio}
              </button>
            ))}
          </div>
          <label className="is-select-label">
            Crop guides
            <select
              value={p.guide}
              onChange={(e) => p.setGuide(e.target.value as Props["guide"])}
            >
              <option value="thirds">Rule of thirds</option>
              <option value="golden">Golden ratio</option>
              <option value="none">None</option>
            </select>
          </label>
          <div className="is-row">
            <button
              type="button"
              className="is-subtle"
              onClick={() =>
                history.set(
                  (old) => ({ ...old, cropRatio: "Free", crop: fullCrop }),
                  "Reset crop",
                )
              }
            >
              Reset crop
            </button>
            <button
              type="button"
              className="is-subtle"
              onClick={() => p.setCropDraft(!p.cropDraft)}
            >
              {p.cropDraft ? "Apply crop" : "Edit crop"}
            </button>
          </div>
          <small>
            Drag the crop edges or move the selection on the canvas.
          </small>
        </Group>
        <Group title="Crop bounds">
          {(["x", "y", "width", "height"] as const).map((key) => {
            if (p.ratio !== "Free" && key === "height") return null;
            const label = {
              x: "Left",
              y: "Top",
              width: p.ratio === "Free" ? "Width" : "Locked width",
              height: "Height",
            }[key];
            return (
              <Slider
                key={key}
                label={label}
                min={key === "width" || key === "height" ? 5 : 0}
                max={100}
                step={0.1}
                reset={key === "width" || key === "height" ? 100 : 0}
                suffix="%"
                value={Number((r.crop[key] * 100).toFixed(1))}
                {...editing}
                onChange={(value) => {
                  const crop = { ...r.crop, [key]: value / 100 };
                  if (p.ratio !== "Free" && p.source && key === "width") {
                    const size = rotatedSize(
                      p.source.width,
                      p.source.height,
                      r,
                    );
                    crop.width = Math.min(
                      crop.width,
                      (ratios[p.ratio] * size.height) / size.width,
                    );
                    crop.height =
                      (crop.width * size.width) /
                      (ratios[p.ratio] * size.height);
                  }
                  crop.x = clamp(crop.x, 0, 1 - crop.width);
                  crop.y = clamp(crop.y, 0, 1 - crop.height);
                  field("crop", crop, "Set crop " + label.toLowerCase());
                }}
              />
            );
          })}
        </Group>
        <Group title="Rotate & flip">
          <div className="is-transform">
            <button
              type="button"
              title="Rotate left 90°"
              aria-label="Rotate left 90°"
              onClick={() =>
                transform({ quarter: (r.quarter + 3) % 4 }, "Rotate left")
              }
            >
              <RotateCcw size={17} />
            </button>
            <button
              type="button"
              title="Rotate right 90°"
              aria-label="Rotate right 90°"
              onClick={() =>
                transform({ quarter: (r.quarter + 1) % 4 }, "Rotate right")
              }
            >
              <RotateCw size={17} />
            </button>
            <button
              type="button"
              title="Flip horizontal"
              aria-label="Flip horizontal"
              aria-pressed={r.flipX}
              onClick={() => field("flipX", !r.flipX, "Flip horizontally")}
            >
              <FlipHorizontal2 size={17} />
            </button>
            <button
              type="button"
              title="Flip vertical"
              aria-label="Flip vertical"
              aria-pressed={r.flipY}
              onClick={() => field("flipY", !r.flipY, "Flip vertically")}
            >
              <FlipVertical2 size={17} />
            </button>
          </div>
          <Slider
            label="Straighten"
            min={-45}
            max={45}
            step={0.1}
            suffix="°"
            value={r.angle}
            {...editing}
            onChange={(angle) => transform({ angle }, "Straighten")}
          />
        </Group>
        {group(
          "perspective",
          "Perspective",
          <>
            <Slider
              label="Horizontal tilt"
              value={r.horizontal}
              {...editing}
              onChange={(value) =>
                field("horizontal", value, "Horizontal perspective")
              }
            />
            <Slider
              label="Vertical tilt"
              value={r.vertical}
              {...editing}
              onChange={(value) =>
                field("vertical", value, "Vertical perspective")
              }
            />
          </>,
        )}
      </>
    );
  if (p.tool === "looks")
    return (
      <>
        <Group title="Film looks">
          <div className="is-looks">
            {looks.map((look, i) => (
              <button
                type="button"
                key={look}
                aria-pressed={!r.lut && r.look === look}
                onClick={() =>
                  history.set(
                    (old) => ({ ...old, look, lut: null }),
                    "Apply " + look,
                  )
                }
              >
                <span
                  style={{
                    background:
                      "linear-gradient(135deg," +
                      filmColors[i] +
                      ",#171823 72%)",
                  }}
                />
                <small>{look}</small>
              </button>
            ))}
          </div>
          <Slider
            label="Intensity"
            min={0}
            max={100}
            reset={100}
            suffix="%"
            value={r.intensity}
            {...editing}
            onChange={(value) => field("intensity", value, "Look intensity")}
          />
        </Group>
        {group(
          "cube",
          "Custom LUT",
          <>
            <input
              ref={lut}
              type="file"
              accept=".cube"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                lutWorker.current?.();
                setReadingLut(true);
                try {
                  lutWorker.current = startOutput(
                    { kind: "lut", file },
                    (reply) => {
                      if (reply.kind === "lut") {
                        const data = reply.lut;
                        history.set(
                          (old) => ({ ...old, lut: data, look: "None" }),
                          "Import " + data.name,
                        );
                        setReadingLut(false);
                      }
                      if (reply.kind === "error") {
                        p.notify(reply.message);
                        setReadingLut(false);
                      }
                    },
                  );
                } catch {
                  setReadingLut(false);
                  p.notify("The LUT worker could not start.");
                }
              }}
            />
            <button
              type="button"
              className="is-subtle is-full"
              disabled={readingLut}
              onClick={() => lut.current?.click()}
            >
              <Upload size={15} />{" "}
              {readingLut ? "Reading LUT…" : "Import .cube"}
            </button>
            {r.lut && (
              <div className="is-row">
                <small>
                  {r.lut.name} · {r.lut.size}³
                </small>
                <button
                  className="is-subtle"
                  type="button"
                  onClick={() => field("lut", null, "Remove LUT")}
                >
                  Remove
                </button>
              </div>
            )}
          </>,
        )}
      </>
    );
  if (p.tool === "retouch")
    return feature(
      "effects",
      <>
        <Group title="Depth & detail">
          <label className="is-select-label">
            Focus mask
            <select
              value={r.blurMode}
              onChange={(e) =>
                field(
                  "blurMode",
                  e.target.value as Recipe["blurMode"],
                  "Change focus mask",
                )
              }
            >
              <option value="radial">Radial blur</option>
              <option value="linear">Linear tilt-shift</option>
              <option value="background">Background blur</option>
            </select>
          </label>
          {(
            [
              ["blur", "Blur", 0],
              ["focus", "Focus area", 50],
              ["dim", "Background dim", 0],
              ["sharpen", "Unsharp mask", 0],
            ] as const
          ).map(([key, label, reset]) => (
            <Slider
              key={key}
              label={label}
              min={0}
              max={100}
              reset={reset}
              value={r[key]}
              {...editing}
              onChange={(value) => field(key, value, label)}
            />
          ))}
          <small>Background blur uses a geometric focus mask.</small>
        </Group>
        <Group title="Redaction brush">
          <div className="is-segment">
            {(["solid", "pixel"] as const).map((mode) => (
              <button
                type="button"
                key={mode}
                aria-pressed={p.redactionMode === mode}
                onClick={() => p.setRedactionMode(mode)}
              >
                {mode === "solid" ? "Solid" : "Pixelate"}
              </button>
            ))}
          </div>
          <Slider
            label="Brush diameter"
            min={1}
            max={30}
            reset={8}
            value={p.brushSize}
            suffix="%"
            onChange={p.setBrushSize}
          />
          <button
            type="button"
            className={p.brush ? "is-primary is-full" : "is-subtle is-full"}
            aria-pressed={p.brush}
            onClick={() => p.setBrush(!p.brush)}
          >
            {p.brush ? "Brush active · Done" : "Paint on canvas"}
          </button>
          {p.brush && r.frame !== "none" && (
            <small>
              The frame is hidden while painting to keep the brush aligned with
              the image.
            </small>
          )}
          <small>
            Use Solid to conceal sensitive details. Pixelation can leave details
            recognizable.
          </small>
        </Group>
        <Group title="Studio frame">
          <label className="is-select-label">
            Style
            <select
              value={r.frame}
              onChange={(e) =>
                field(
                  "frame",
                  e.target.value as Recipe["frame"],
                  "Change studio frame",
                )
              }
            >
              <option value="none">None</option>
              <option value="window">macOS window</option>
              <option value="shadow">Soft shadow card</option>
              <option value="gradient">Gradient showcase</option>
            </select>
          </label>
          {r.frame !== "none" && (
            <>
              <Slider
                label="Padding"
                min={0}
                max={35}
                reset={8}
                suffix="%"
                value={r.padding}
                {...editing}
                onChange={(value) => field("padding", value, "Frame padding")}
              />
              <label className="is-color-label">
                Frame color
                <input
                  type="color"
                  value={r.frameColor}
                  onFocus={history.begin}
                  onBlur={history.end}
                  onChange={(e) =>
                    field("frameColor", e.target.value, "Frame color")
                  }
                />
              </label>
            </>
          )}
        </Group>
      </>,
    );
  if (p.tool === "layers")
    return feature(
      "layers",
      <>
        <Group title="Typography">
          <div className="is-row">
            <button
              type="button"
              className="is-primary"
              onClick={() => addText(createText())}
            >
              <Plus size={15} /> Add text
            </button>
            <button
              type="button"
              className="is-subtle"
              onClick={() => {
                try {
                  const layer = readWatermark();
                  if (layer) addText(layer);
                  else p.notify("Save a text layer as a watermark first.");
                } catch {
                  p.notify("Could not load the saved watermark.");
                }
              }}
            >
              <Copy size={14} /> Watermark
            </button>
          </div>
        </Group>
        {text ? (
          <Group title="Selected text">
            <label className="is-select-label">
              Content
              <textarea
                value={text.text}
                maxLength={160}
                rows={2}
                onFocus={history.begin}
                onBlur={history.end}
                onChange={(e) =>
                  setText({ text: e.target.value.replace(/\n/g, " ") })
                }
              />
            </label>
            <div className="is-fields">
              <label>
                Font
                <select
                  value={text.font}
                  onChange={(e) =>
                    setText({ font: e.target.value as TextLayer["font"] })
                  }
                >
                  <option value="sans-serif">Sans</option>
                  <option value="serif">Serif</option>
                  <option value="monospace">Mono</option>
                </select>
              </label>
              <label>
                Blend
                <select
                  value={text.blend}
                  onChange={(e) =>
                    setText({ blend: e.target.value as TextLayer["blend"] })
                  }
                >
                  <option value="source-over">Normal</option>
                  <option value="multiply">Multiply</option>
                  <option value="screen">Screen</option>
                  <option value="overlay">Overlay</option>
                  <option value="soft-light">Soft light</option>
                </select>
              </label>
            </div>
            {(
              [
                ["size", "Size", 1, 45, 7, 1],
                ["weight", "Weight", 100, 900, 650, 50],
                ["tracking", "Letter spacing", -10, 30, 0, 1],
                ["opacity", "Opacity", 0, 100, 100, 1],
                ["x", "Position X", 0, 100, 50, 1],
                ["y", "Position Y", 0, 100, 82, 1],
              ] as const
            ).map(([key, label, min, max, reset, step]) => (
              <Slider
                key={key}
                label={label}
                min={min}
                max={max}
                reset={reset}
                step={step}
                value={text[key]}
                {...editing}
                onChange={(value) => setText({ [key]: value })}
              />
            ))}
            <label className="is-color-label">
              Text color
              <input
                type="color"
                value={text.color}
                onFocus={history.begin}
                onBlur={history.end}
                onChange={(e) => setText({ color: e.target.value })}
              />
            </label>
            <label className="is-check">
              <input
                type="checkbox"
                checked={text.pill}
                onChange={(e) => setText({ pill: e.target.checked })}
              />{" "}
              Background pill
            </label>
            {text.pill && (
              <label className="is-color-label">
                Pill color
                <input
                  type="color"
                  value={text.background}
                  onFocus={history.begin}
                  onBlur={history.end}
                  onChange={(e) => setText({ background: e.target.value })}
                />
              </label>
            )}
            <button
              type="button"
              className="is-subtle is-full"
              onClick={() => {
                try {
                  rememberWatermark(text);
                  p.notify("Watermark saved on this device.");
                } catch {
                  p.notify("Could not save the watermark.");
                }
              }}
            >
              Save as watermark
            </button>
          </Group>
        ) : (
          <div className="is-muted-note">
            <Layers3 size={18} /> Pick a text layer in the inspector to edit it.
          </div>
        )}
      </>,
    );
  if (p.tool === "batch")
    return (
      <>
        {group(
          "presets",
          "Saved recipes",
          <>
            <form
              className="is-row"
              onSubmit={(e) => {
                e.preventDefault();
                const name = presetName.trim();
                if (!name) return;
                void savePreset({ name, recipe: r })
                  .then(listPresets)
                  .then((items) => {
                    setPresets(items);
                    setPresetName("");
                    p.notify("Recipe saved on this device.");
                  })
                  .catch(() => p.notify("Could not save the recipe."));
              }}
            >
              <input
                aria-label="Recipe name"
                maxLength={34}
                placeholder="Recipe name"
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
              />
              <button
                type="submit"
                className="is-subtle"
                disabled={!presetName.trim()}
              >
                Save
              </button>
            </form>
            {presets.map((preset) => (
              <div className="is-row" key={preset.name}>
                <button
                  type="button"
                  className="is-layer-name"
                  onClick={() =>
                    history.set(() => preset.recipe, "Apply " + preset.name)
                  }
                >
                  {preset.name}
                </button>
                <button
                  type="button"
                  className="is-subtle"
                  aria-label={"Delete recipe " + preset.name}
                  onClick={() =>
                    void removePreset(preset.name)
                      .then(listPresets)
                      .then(setPresets)
                      .catch(() => p.notify("Could not delete the recipe."))
                  }
                >
                  Delete
                </button>
              </div>
            ))}
          </>,
        )}
        {group(
          "batch",
          "Batch export",
          <BatchProcessor
            files={p.files}
            onFiles={p.addFiles}
            remove={p.removeFile}
            recipe={r}
            options={p.options}
          />,
        )}
      </>
    );
  return (
    <>
      <Group title="Convert or compress">
        <ExportSettings {...exportProps} />
      </Group>
      <button type="button" className="is-primary is-full" onClick={p.onExport}>
        Review export
      </button>
    </>
  );
}

export function cropFromRecipe(
  r: Recipe,
  source: { width: number; height: number } | null,
  editing: boolean,
) {
  if (!source) return null;
  const size = rotatedSize(source.width, source.height, r);
  if (editing) return size;
  const width = size.width * r.crop.width,
    height = size.height * r.crop.height;
  const padding = r.frame === "none" ? 0 : clamp(r.padding / 100);
  const short = Math.min(width, height);
  return {
    width: Math.round(width + 2 * short * padding),
    height: Math.round(
      height + 2 * short * padding + (r.frame === "window" ? short * 0.065 : 0),
    ),
  };
}
