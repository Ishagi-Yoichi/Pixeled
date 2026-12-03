import {
  RotateCcw,
  RotateCw,
  Sparkles,
  Maximize2,
  FileDown,
  FlipHorizontal,
  FlipVertical,
  Sun,
  Contrast,
  Droplets,
} from "lucide-react";
import type { ImageState } from "../../src/pages/ImageEditor";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import React from "react";
import { MAX_IMAGE_EDGE } from "../../src/lib/imageLimits";

interface ToolsPanelProps {
  image: ImageState;
  updateImage: (updates: Partial<ImageState>) => void;
  onResetToOriginal: () => void;
}

/** Radix Select uses real DOM items — native <select> cannot style options this way. */
const formatSelectContentClass =
  "border-border bg-[rgba(0,0,0,0.35)] text-foreground";
const formatSelectItemClass =
  "text-xs text-neutral-300  data-[highlighted]:bg-[rgba(0,0,0,0.5)] data-[highlighted]:text-white data-[state=checked]:text-white data-[state=checked]:bg-transparent focus:bg-[rgba(0,0,0,0.5)] focus:text-white";

const ToolsPanel = ({
  image,
  updateImage,
  onResetToOriginal,
}: ToolsPanelProps) => {
  return (
    <aside
      className="w-56 shrink-0 border-r overflow-y-auto"
      style={{
        backgroundColor: "rgba(0,0,0,0.35)",
        borderColor: "rgba(255,255,255,0.06)",
      }}
    >
      {/* Transform */}
      <Section title="Transform">
        <div className="flex gap-2">
          <ToolButton
            icon={<RotateCcw size={16} />}
            label="Left"
            onClick={() =>
              updateImage({ rotation: (image.rotation - 90 + 360) % 360 })
            }
          />
          <ToolButton
            icon={<RotateCw size={16} />}
            label="Right"
            onClick={() =>
              updateImage({ rotation: (image.rotation + 90) % 360 })
            }
          />
        </div>
        <div className="mt-2 flex gap-2">
          <ToolButton
            icon={<FlipHorizontal size={16} />}
            label="Flip X"
            active={image.flipHorizontal}
            onClick={() =>
              updateImage({ flipHorizontal: !image.flipHorizontal })
            }
          />
          <ToolButton
            icon={<FlipVertical size={16} />}
            label="Flip Y"
            active={image.flipVertical}
            onClick={() => updateImage({ flipVertical: !image.flipVertical })}
          />
        </div>
      </Section>

      {/* Enhancement */}
      <Section title="Enhance">
        <RangeControl
          icon={<Sparkles size={14} className="text-primary shrink-0" />}
          label="Sharp"
          value={image.sharpness}
          min={0}
          max={200}
          onChange={(sharpness) => updateImage({ sharpness })}
        />
        <RangeControl
          icon={<Droplets size={14} className="text-primary shrink-0" />}
          label="Blur"
          value={image.blur}
          min={0}
          max={50}
          onChange={(blur) => updateImage({ blur })}
        />
        <RangeControl
          icon={<Sun size={14} className="text-primary shrink-0" />}
          label="Bright"
          value={image.brightness}
          min={10}
          max={200}
          onChange={(brightness) => updateImage({ brightness })}
        />
        <RangeControl
          icon={<Contrast size={14} className="text-primary shrink-0" />}
          label="Contrast"
          value={image.contrast}
          min={10}
          max={200}
          onChange={(contrast) => updateImage({ contrast })}
        />
        <label className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={image.grayscale}
            onChange={(e) => updateImage({ grayscale: e.target.checked })}
            className="accent-primary"
          />
          Grayscale
        </label>
      </Section>

      {/* Resize */}
      <Section title="Resize">
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Maximize2 size={14} className="text-primary shrink-0" />
            <label className="text-xs text-muted-foreground flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={image.aspectLocked}
                onChange={(e) =>
                  updateImage({ aspectLocked: e.target.checked })
                }
                className="accent-primary"
              />
              Lock aspect
            </label>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <DimInput
              label="W"
              value={image.width}
              onChange={(w) => {
                if (image.aspectLocked && image.originalWidth > 0) {
                  const ratio = image.originalHeight / image.originalWidth;
                  updateImage({ width: w, height: Math.round(w * ratio) });
                } else {
                  updateImage({ width: w });
                }
              }}
            />
            <DimInput
              label="H"
              value={image.height}
              onChange={(h) => {
                if (image.aspectLocked && image.originalHeight > 0) {
                  const ratio = image.originalWidth / image.originalHeight;
                  updateImage({ height: h, width: Math.round(h * ratio) });
                } else {
                  updateImage({ height: h });
                }
              }}
            />
          </div>
          <button
            type="button"
            onClick={onResetToOriginal}
            className="text-xs text-primary hover:underline"
          >
            Reset to original
          </button>
        </div>
      </Section>

      {/* Format */}
      <Section title="Format">
        <div className="flex items-center gap-2">
          <FileDown size={14} className="text-primary shrink-0" />
          <Select
            value={image.exportFormat}
            onValueChange={(v) => updateImage({ exportFormat: v })}
          >
            <SelectTrigger className="flex-1 h-8 min-h-8 bg-muted/40 text-foreground text-xs rounded px-2 py-1.5 border border-border focus:ring-1 focus:ring-ring focus:ring-offset-0 gap-1">
              <SelectValue placeholder="Format" />
            </SelectTrigger>
            <SelectContent
              position="popper"
              className={formatSelectContentClass}
            >
              <SelectItem value="png" className={formatSelectItemClass}>
                PNG
              </SelectItem>
              <SelectItem value="jpeg" className={formatSelectItemClass}>
                JPEG
              </SelectItem>
              <SelectItem value="webp" className={formatSelectItemClass}>
                WEBP
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        {(image.exportFormat === "jpeg" || image.exportFormat === "webp") && (
          <div className="mt-2 flex items-center gap-2">
            <span className="text-xs text-muted-foreground">Quality</span>
            <input
              type="range"
              min={10}
              max={100}
              value={image.exportQuality}
              onChange={(e) =>
                updateImage({ exportQuality: Number(e.target.value) })
              }
              className="flex-1 accent-primary h-1"
            />
            <span className="text-xs text-muted-foreground w-8 text-right font-mono">
              {image.exportQuality}
            </span>
          </div>
        )}
      </Section>
    </aside>
  );
};

const Section = ({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) => (
  <div
    className="p-3 border-b"
    style={{ borderColor: "rgba(255,255,255,0.06)" }}
  >
    <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-2.5">
      {title}
    </h3>
    {children}
  </div>
);

const ToolButton = ({
  icon,
  label,
  onClick,
  active = false,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  active?: boolean;
}) => (
  <button
    onClick={onClick}
    className={`flex-1 flex flex-col items-center gap-1 py-2 rounded-lg text-foreground transition-colors ${
      active ? "bg-primary/30" : "bg-muted/30 hover:bg-muted/60"
    }`}
  >
    {icon}
    <span className="text-[10px] text-muted-foreground">{label}</span>
  </button>
);

const RangeControl = ({
  icon,
  label,
  value,
  min,
  max,
  onChange,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
}) => (
  <div className="mb-2 flex items-center gap-2">
    {icon}
    <span className="w-12 text-[10px] text-muted-foreground">{label}</span>
    <input
      type="range"
      min={min}
      max={max}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className="min-w-0 flex-1 accent-primary h-1"
    />
    <span className="text-xs text-muted-foreground w-8 text-right font-mono">
      {value}
    </span>
  </div>
);

const DimInput = ({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
}) => (
  <div className="flex items-center gap-1">
    <span className="text-[10px] text-muted-foreground">{label}</span>
    <input
      type="number"
      min={1}
      max={MAX_IMAGE_EDGE}
      value={value}
      onChange={(e) =>
        onChange(Math.min(MAX_IMAGE_EDGE, Math.max(1, Math.round(Number(e.target.value)))))
      }
      className="w-full bg-muted/40 text-foreground text-xs rounded px-2 py-1 border border-border focus:ring-1 focus:ring-primary outline-none font-mono"
    />
  </div>
);

export default ToolsPanel;
