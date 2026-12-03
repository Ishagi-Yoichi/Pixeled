import { useEffect, useRef, useState } from "react";
import { ZoomIn, ZoomOut, Maximize } from "lucide-react";
import type { ImageState } from "../../src/pages/ImageEditor";
import React from "react";

interface ImageCanvasProps {
  image: ImageState;
  canvasRef: React.RefObject<HTMLCanvasElement>;
}

const MAX_PREVIEW_EDGE = 1024;

function sharpenPreview(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  amount: number,
) {
  const pixels = context.getImageData(0, 0, width, height);
  const original = new Uint8ClampedArray(pixels.data);
  const strength = amount / 100 * 0.3;
  const row = width * 4;

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const pixel = (y * width + x) * 4;
      if (original[pixel + 3] !== 255) continue;
      for (let channel = pixel; channel < pixel + 3; channel++) {
        const center = original[channel];
        const neighbors = original[channel - 4] + original[channel + 4]
          + original[channel - row] + original[channel + row];
        pixels.data[channel] = center + strength * (4 * center - neighbors);
      }
    }
  }
  context.putImageData(pixels, 0, 0);
}

const ImageCanvas = ({ image, canvasRef }: ImageCanvasProps) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [source, setSource] = useState<HTMLImageElement | null>(null);
  const [manualZoom, setManualZoom] = useState<number | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const width = Math.max(1, Math.round(image.width));
  const height = Math.max(1, Math.round(image.height));
  const angle = image.rotation * Math.PI / 180;
  const sin = Math.abs(Math.sin(angle));
  const cos = Math.abs(Math.cos(angle));
  const outputWidth = Math.ceil(width * cos + height * sin - 1e-8);
  const outputHeight = Math.ceil(width * sin + height * cos - 1e-8);
  const fitZoom = Math.max(0.001, Math.min(
    (viewport.width - 40) / outputWidth,
    (viewport.height - 40) / outputHeight,
    1,
  ));
  const zoom = manualZoom ?? fitZoom;

  useEffect(() => {
    if (!image.src) return;
    const nextSource = new Image();
    nextSource.onload = () => setSource(nextSource);
    nextSource.src = image.src;
    return () => { nextSource.onload = null; };
  }, [image.src]);

  useEffect(() => {
    if (!containerRef.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setViewport({ width, height });
    });
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const scale = Math.min(1, MAX_PREVIEW_EDGE / Math.max(outputWidth, outputHeight));
    canvas.width = Math.max(1, Math.round(outputWidth * scale));
    canvas.height = Math.max(1, Math.round(outputHeight * scale));
    if (!source || source.src !== image.src) return;

    ctx.save();
    ctx.setTransform(canvas.width / outputWidth, 0, 0, canvas.height / outputHeight, 0, 0);
    ctx.translate(outputWidth / 2, outputHeight / 2);
    ctx.rotate(angle);
    ctx.scale(image.flipHorizontal ? -1 : 1, image.flipVertical ? -1 : 1);
    ctx.imageSmoothingQuality = "high";
    ctx.filter = [
      image.grayscale && "grayscale(1)",
      image.blur > 0 && `blur(${Math.max(0.3, image.blur / 10) * scale}px)`,
      image.brightness !== 100 && `brightness(${image.brightness}%)`,
      image.contrast !== 100 && `contrast(${image.contrast}%)`,
    ].filter(Boolean).join(" ") || "none";
    ctx.drawImage(source, -width / 2, -height / 2, width, height);
    ctx.restore();

    if (image.sharpness > 0) {
      sharpenPreview(ctx, canvas.width, canvas.height, image.sharpness);
    }
    if (image.exportFormat === "jpeg") {
      ctx.globalCompositeOperation = "destination-over";
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.globalCompositeOperation = "source-over";
    }
  }, [
    source,
    image.src,
    angle,
    width,
    height,
    outputWidth,
    outputHeight,
    image.exportFormat,
    image.sharpness,
    image.grayscale,
    image.blur,
    image.brightness,
    image.contrast,
    image.flipHorizontal,
    image.flipVertical,
    canvasRef,
  ]);

  return (
    <div
      ref={containerRef}
      className="h-full flex flex-col"
      style={{ backgroundColor: "hsl(0 0% 7%)" }}
    >
      {/* Canvas area */}
      <div className="flex-1 overflow-auto flex items-center justify-center p-4">
        <canvas
          ref={canvasRef}
          style={{
            width: Math.max(1, outputWidth * zoom),
            height: Math.max(1, outputHeight * zoom),
            imageRendering: zoom > 2 ? "pixelated" : "auto",
          }}
          className="max-w-none shadow-2xl rounded"
        />
      </div>

      {/* Zoom controls */}
      <div className="h-18 flex items-center justify-center gap-2 border-t border-border/50 shrink-0">
        <button
          onClick={() => setManualZoom(Math.max(0.01, zoom / 1.25))}
          className="p-1.5 rounded text-muted-foreground hover:text-foreground transition-colors"
        >
          <ZoomOut size={20} />
        </button>
        <span className="text-xs text-muted-foreground w-14 text-center font-mono">
          {Math.round(zoom * 100)}%
        </span>
        <button
          onClick={() => setManualZoom(Math.min(5, zoom * 1.25))}
          className="p-1.5 rounded text-muted-foreground hover:text-foreground transition-colors"
        >
          <ZoomIn size={20} />
        </button>
        <button
          onClick={() => setManualZoom(null)}
          className="p-1.5 rounded text-muted-foreground hover:text-foreground transition-colors"
          title="Fit to view"
        >
          <Maximize size={20} />
        </button>
      </div>
    </div>
  );
};

export default ImageCanvas;
