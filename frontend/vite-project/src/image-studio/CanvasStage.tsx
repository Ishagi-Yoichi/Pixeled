import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointer,
} from "react";
import { Aperture, ArrowUpRight, ImagePlus, Move } from "lucide-react";
import { BeforeAfterSlider } from "./BeforeAfterSlider";
import { Histogram } from "./Histogram";
import { clamp, lockCrop, type Crop, type Point, type Stroke } from "./recipe";
import type { Histograms } from "./render";

type View = { scale: number; x: number; y: number };
type Props = {
  image: ImageBitmap | null;
  original: ImageBitmap | null;
  file: File | null;
  loading: boolean;
  error: string;
  bins: Histograms | null;
  dimensions: { width: number; height: number } | null;
  zoom: number | "fit";
  setZoom: (zoom: number | "fit") => void;
  split: boolean;
  hold: boolean;
  showHistogram: boolean;
  crop: Crop;
  cropping: boolean;
  ratio: number;
  guide: "thirds" | "golden" | "none";
  onCrop: (crop: Crop) => void;
  brush: boolean;
  brushRadius: number;
  onStroke: (stroke: Stroke) => void;
  onFiles: (files: FileList) => void;
  onOpen: () => void;
};
const handles = ["nw", "n", "ne", "w", "e", "sw", "s", "se"];

function ImageCanvas({ bitmap }: { bitmap: ImageBitmap | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (!bitmap || !canvas.current) return;
    canvas.current.width = bitmap.width;
    canvas.current.height = bitmap.height;
    canvas.current.getContext("2d")?.drawImage(bitmap, 0, 0);
  }, [bitmap]);
  return (
    <canvas
      className="is-stage-bitmap"
      ref={canvas}
      aria-label="Image preview"
    />
  );
}

export function CanvasStage(p: Props) {
  const root = useRef<HTMLDivElement>(null),
    surface = useRef<HTMLDivElement>(null),
    media = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ width: 800, height: 500 });
  const [space, setSpace] = useState(false),
    [divider, setDivider] = useState(50),
    [over, setOver] = useState(false);
  const [draft, setDraft] = useState<Crop | null>(null),
    [stroke, setStroke] = useState<Point[] | null>(null);
  const view = useRef<View>({ scale: 1, x: 0, y: 0 }),
    fit = useRef(1),
    frame = useRef(0);
  const drag = useRef<{
    mode: "pan" | "crop" | "brush";
    origin: Point;
    start: View;
    rect: Crop;
    handle: string;
    points: Point[];
  } | null>(null);
  const latestCrop = useRef<Crop | null>(null);

  const update = (immediately = false) => {
    cancelAnimationFrame(frame.current);
    const draw = () => {
      if (surface.current) {
        const { x, y, scale } = view.current;
        surface.current.style.transform =
          "translate3d(" + x + "px," + y + "px,0) scale(" + scale + ")";
      }
    };
    if (immediately) draw();
    else frame.current = requestAnimationFrame(draw);
  };
  useEffect(() => {
    const node = root.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) =>
      setViewport({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      }),
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame.current);
    };
  }, []);
  const width = p.dimensions?.width || p.image?.width || 1,
    height = p.dimensions?.height || p.image?.height || 1;
  const imageRatio = (p.image?.width || width) / (p.image?.height || height);
  const layoutHeight = p.cropping ? height : width / imageRatio;
  useLayoutEffect(() => {
    const scale = Math.min(
      Math.max(1, viewport.width - 44) / width,
      Math.max(1, viewport.height - 82) / layoutHeight,
      1,
    );
    fit.current = scale;
    if (p.zoom === "fit") view.current = { scale: 1, x: 0, y: 0 };
    else view.current.scale = p.zoom / (100 * scale);
    update(true);
  }, [width, layoutHeight, viewport, p.zoom, p.file, p.cropping]);
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (
        event.code === "Space" &&
        !(
          event.target instanceof HTMLElement &&
          event.target.closest("input,textarea,select,button,[contenteditable]")
        )
      ) {
        event.preventDefault();
        setSpace(true);
      }
    };
    const up = (event: KeyboardEvent) => {
      if (event.code === "Space") setSpace(false);
    };
    const blur = () => setSpace(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);
  const setZoom = useRef(p.setZoom);
  useEffect(() => {
    setZoom.current = p.setZoom;
  }, [p.setZoom]);
  useEffect(() => {
    const node = root.current;
    if (!node || !p.file) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const box = node.getBoundingClientRect(),
        current = view.current;
      const next = clamp(
        current.scale *
          Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.035 : 0.0025)),
        0.05 / fit.current,
        8 / fit.current,
      );
      const ratio = next / current.scale,
        x = event.clientX - box.left - box.width / 2,
        y = event.clientY - box.top - box.height / 2;
      view.current = {
        scale: next,
        x: x - (x - current.x) * ratio,
        y: y - (y - current.y) * ratio,
      };
      update();
      setZoom.current(next * fit.current * 100);
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, [p.file]);
  const point = (x: number, y: number): Point => {
    const bounds = media.current?.getBoundingClientRect();
    return bounds
      ? [
          clamp((x - bounds.left) / bounds.width),
          clamp((y - bounds.top) / bounds.height),
        ]
      : [0, 0];
  };
  const down = (e: ReactPointer<HTMLDivElement>) => {
    if (
      !p.image ||
      e.button === 2 ||
      (!space &&
        (e.target as HTMLElement).closest("input,button") &&
        e.button !== 1)
    )
      return;
    const identifiable = (e.target as HTMLElement).closest<HTMLElement>(
      "[data-crop]",
    );
    const isMedia = (e.target as HTMLElement).closest(".is-stage-media");
    const mode =
      space || e.button === 1
        ? "pan"
        : p.cropping && identifiable
          ? "crop"
          : p.brush && isMedia
            ? "brush"
            : null;
    if (!mode) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      mode,
      origin: [e.clientX, e.clientY],
      start: { ...view.current },
      rect: p.crop,
      handle: identifiable?.dataset.crop || "move",
      points: mode === "brush" ? [point(e.clientX, e.clientY)] : [],
    };
    if (mode === "brush") setStroke([...drag.current.points]);
  };
  const move = (e: ReactPointer<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.origin[0],
      dy = e.clientY - d.origin[1];
    if (d.mode === "pan") {
      view.current = { ...d.start, x: d.start.x + dx, y: d.start.y + dy };
      update();
      return;
    }
    if (d.mode === "brush") {
      const next = point(e.clientX, e.clientY),
        last = d.points.at(-1)!;
      if (
        d.points.length < 1200 &&
        Math.hypot(next[0] - last[0], next[1] - last[1]) > 0.002
      ) {
        d.points.push(next);
        setStroke([...d.points]);
      }
      return;
    }
    const rect = media.current!.getBoundingClientRect(),
      mx = dx / rect.width,
      my = dy / rect.height;
    const c = d.rect,
      h = d.handle,
      min = 0.035;
    let result: Crop;
    if (h === "move")
      result = {
        ...c,
        x: clamp(c.x + mx, 0, 1 - c.width),
        y: clamp(c.y + my, 0, 1 - c.height),
      };
    else {
      const x1 = h.includes("w")
        ? clamp(c.x + mx, 0, c.x + c.width - min)
        : c.x;
      const y1 = h.includes("n")
        ? clamp(c.y + my, 0, c.y + c.height - min)
        : c.y;
      const x2 = h.includes("e")
        ? clamp(c.x + c.width + mx, c.x + min, 1)
        : c.x + c.width;
      const y2 = h.includes("s")
        ? clamp(c.y + c.height + my, c.y + min, 1)
        : c.y + c.height;
      result = { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
      if (p.ratio) {
        if (h === "e" || h === "w") {
          const hh = Math.min(1, (result.width * width) / (p.ratio * height));
          result = {
            ...result,
            y: clamp(c.y + (c.height - hh) / 2, 0, 1 - hh),
            height: hh,
          };
        } else if (h === "n" || h === "s") {
          const ww = Math.min(1, (result.height * height * p.ratio) / width);
          result = {
            ...result,
            x: clamp(c.x + (c.width - ww) / 2, 0, 1 - ww),
            width: ww,
          };
        }
        result = lockCrop(result, p.ratio, width, height);
        if (h.length === 2) {
          result.x = h.includes("w") ? x2 - result.width : x1;
          result.y = h.includes("n") ? y2 - result.height : y1;
        }
      }
    }
    latestCrop.current = result;
    setDraft(result);
  };
  const up = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.mode === "crop" && latestCrop.current) p.onCrop(latestCrop.current);
    if (d?.mode === "brush" && d.points.length)
      p.onStroke({ points: d.points, radius: p.brushRadius });
    latestCrop.current = null;
    setDraft(null);
    setStroke(null);
  };
  const fitted = Math.min(
    Math.max(1, viewport.width - 44) / width,
    Math.max(1, viewport.height - 82) / layoutHeight,
    1,
  );
  const crop = draft || p.crop,
    compare = !p.cropping && (p.split || p.hold);
  const style = {
    width: width * fitted,
    height: layoutHeight * fitted,
  } satisfies CSSProperties;
  const grid = p.guide === "golden" ? [38.2, 61.8] : [100 / 3, 200 / 3];
  return (
    <div
      ref={root}
      className={
        "is-stage" +
        (space ? " is-panning" : "") +
        (over ? " is-over" : "") +
        (p.brush ? " is-brushing" : "")
      }
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        p.onFiles(e.dataTransfer.files);
      }}
    >
      <div className="is-stage-meta">
        <span className="is-live-dot" /> {p.cropping ? "CROP VIEW" : "CANVAS"}
        <span className="is-meta-divider" /> <span>sRGB</span>
      </div>
      {p.file && p.image ? (
        <div className="is-stage-center">
          <div ref={surface} className="is-stage-surface" style={style}>
            <div ref={media} className="is-stage-media">
              <ImageCanvas bitmap={p.image} />
              {compare && (
                <div
                  className="is-original"
                  style={{
                    clipPath: p.hold
                      ? "none"
                      : "inset(0 " + (100 - divider) + "% 0 0)",
                  }}
                >
                  <ImageCanvas bitmap={p.original} />
                </div>
              )}
              {compare && !p.hold && (
                <BeforeAfterSlider value={divider} onChange={setDivider} />
              )}
              {p.hold && compare && (
                <span className="is-compare-tag is-before">ORIGINAL</span>
              )}
              {p.cropping && (
                <div
                  data-crop="move"
                  className="is-crop-box"
                  style={{
                    left: crop.x * 100 + "%",
                    top: crop.y * 100 + "%",
                    width: crop.width * 100 + "%",
                    height: crop.height * 100 + "%",
                  }}
                >
                  {p.guide !== "none" &&
                    grid.map((position) => (
                      <span
                        key={position}
                        style={{ left: position + "%" }}
                        className="is-grid-vertical"
                      />
                    ))}
                  {p.guide !== "none" &&
                    grid.map((position) => (
                      <span
                        key={position}
                        style={{ top: position + "%" }}
                        className="is-grid-horizontal"
                      />
                    ))}
                  {handles.map((handle) => (
                    <i
                      key={handle}
                      data-crop={handle}
                      className={"is-crop-handle is-crop-" + handle}
                    />
                  ))}
                </div>
              )}
              {stroke && (
                <svg
                  className="is-stroke-preview"
                  viewBox={"0 0 " + width + " " + layoutHeight}
                >
                  <circle
                    cx={stroke[0][0] * width}
                    cy={stroke[0][1] * layoutHeight}
                    r={p.brushRadius * Math.min(width, layoutHeight)}
                    fill="#bcb8ff"
                    opacity=".65"
                  />
                  <polyline
                    points={stroke
                      .map(([x, y]) => [x * width, y * layoutHeight].join(","))
                      .join(" ")}
                    fill="none"
                    stroke="#bcb8ff"
                    strokeWidth={
                      p.brushRadius * 2 * Math.min(width, layoutHeight)
                    }
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity=".65"
                  />
                </svg>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="is-empty">
          <div className="is-empty-mark">
            <Aperture size={31} />
          </div>
          <h1>{p.loading ? "Opening image…" : "Start with an image"}</h1>
          <p>
            Drop an image anywhere on the canvas, or paste it from your
            clipboard.
          </p>
          <button className="is-primary" onClick={p.onOpen}>
            <ImagePlus size={16} /> Open image <ArrowUpRight size={14} />
          </button>
          <small>JPEG, PNG, WebP, AVIF and more · Up to 50 MiB</small>
        </div>
      )}
      {p.showHistogram && p.bins && (
        <div className="is-stage-histogram">
          <Histogram bins={p.bins} />
        </div>
      )}
      {over && (
        <div className="is-drop-overlay">
          <ImagePlus size={24} /> Drop image to open
        </div>
      )}
      {p.error && (
        <div className="is-stage-error" role="alert">
          {p.error}
        </div>
      )}
      {!p.error && p.loading && p.image && (
        <div className="is-stage-error" role="status">
          Updating preview…
        </div>
      )}
      <div className="is-stage-footer">
        <span>
          <Move size={13} /> <kbd>Space</kbd> Pan <span>·</span> Scroll to zoom
        </span>
        {p.image && (
          <span>
            {p.zoom === "fit"
              ? "Fit · " + Math.round(fitted * 100) + "%"
              : Math.round(p.zoom) + "%"}{" "}
            <span>·</span> {width} × {height}
          </span>
        )}
      </div>
    </div>
  );
}
