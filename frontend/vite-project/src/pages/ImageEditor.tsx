import { useState, useRef, useCallback, useEffect, type RefObject } from "react";
import { useAuth } from "@clerk/clerk-react";
import { apiRequest } from "../lib/api";
import { validateImageDimensions } from "../lib/imageLimits";
import ImageUpload from "../../components/editor/ImageUpload";
import ImageCanvas from "../../components/editor/ImageCanvas";
import ToolsPanel from "../../components/editor/ToolsPanel";
import PropertiesPanel from "../../components/editor/PropertiesPanel";
import EditorHeader from "../../components/editor/EditorHeader";

export interface ImageState {
  file: File | null;
  src: string | null;
  rotation: number;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  sharpness: number;
  exportFormat: string;
  exportQuality: number;
  aspectLocked: boolean;
  grayscale: boolean;
  blur: number;
  brightness: number;
  contrast: number;
  flipHorizontal: boolean;
  flipVertical: boolean;
}

const initialState: ImageState = {
  file: null,
  src: null,
  rotation: 0,
  width: 0,
  height: 0,
  originalWidth: 0,
  originalHeight: 0,
  sharpness: 0,
  exportFormat: "png",
  exportQuality: 92,
  aspectLocked: true,
  grayscale: false,
  blur: 0,
  brightness: 100,
  contrast: 100,
  flipHorizontal: false,
  flipVertical: false,
};

const POLL_INTERVAL_MS = 1500;
const MAX_POLL_ATTEMPTS = 80;

const ImageEditor = () => {
  const { getToken } = useAuth();
  const [image, setImage] = useState<ImageState>(initialState);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const exportController = useRef<AbortController | null>(null);
  const loadSequence = useRef(0);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => () => {
    loadSequence.current++;
    exportController.current?.abort();
  }, []);

  useEffect(() => {
    const sourceUrl = image.src;
    return () => {
      if (sourceUrl) URL.revokeObjectURL(sourceUrl);
    };
  }, [image.src]);

  const handleFileLoad = useCallback((file: File) => {
    setLoadError(null);
    const sequence = ++loadSequence.current;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onerror = () => {
      URL.revokeObjectURL(url);
      if (sequence === loadSequence.current) setLoadError("This image could not be opened.");
    };
    img.onload = () => {
      const error = validateImageDimensions(img.naturalWidth, img.naturalHeight);
      if (error || sequence !== loadSequence.current) {
        URL.revokeObjectURL(url);
        if (sequence === loadSequence.current) setLoadError(error);
        return;
      }

      setImage({
        ...initialState,
        file,
        src: url,
        width: img.naturalWidth,
        height: img.naturalHeight,
        originalWidth: img.naturalWidth,
        originalHeight: img.naturalHeight,
      });
    };
    img.src = url;
  }, []);

  const updateImage = useCallback((updates: Partial<ImageState>) => {
    setImage((prev) => ({ ...prev, ...updates }));
  }, []);

  const resetToOriginal = useCallback(() => {
    setImage((prev) => ({
      ...prev,
      rotation: initialState.rotation,
      width: prev.originalWidth,
      height: prev.originalHeight,
      sharpness: initialState.sharpness,
      exportFormat: initialState.exportFormat,
      exportQuality: initialState.exportQuality,
      aspectLocked: initialState.aspectLocked,
      grayscale: initialState.grayscale,
      blur: initialState.blur,
      brightness: initialState.brightness,
      contrast: initialState.contrast,
      flipHorizontal: initialState.flipHorizontal,
      flipVertical: initialState.flipVertical,
    }));
  }, []);

  const waitForDownloadUrl = useCallback(async (imageId: string, signal: AbortSignal) => {
    for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
      signal.throwIfAborted();

      const response = await apiRequest(`/image/status/${encodeURIComponent(imageId)}`, getToken, { signal });
      const data = await response.json();

      setExportStatus(`Status: ${String(data.status).toLowerCase()}`);

      if (data.status === "COMPLETED" && data.downloadUrl) {
        return data;
      }

      if (data.status === "FAILED") {
        throw new Error("Image processing failed on the server");
      }
    }

    throw new Error(
      "This export is taking longer than expected.",
    );
  }, [getToken]);

  const handleExport = useCallback(async () => {
    if (!image.file || exportController.current) return;
    const dimensionError = validateImageDimensions(image.width, image.height);
    if (dimensionError) {
      setExportStatus(dimensionError);
      return;
    }

    const controller = new AbortController();
    exportController.current = controller;
    setIsExporting(true);
    setDownloadUrl(null);
    setExportStatus("Uploading original for cloud export…");

    try {
      const formData = new FormData();
      formData.append("image", image.file);
      formData.append("width", String(image.width));
      formData.append("height", String(image.height));
      formData.append("rotation", String(image.rotation));
      formData.append("sharpness", String(image.sharpness));
      formData.append("exportFormat", image.exportFormat);
      formData.append("exportQuality", String(image.exportQuality));
      formData.append("grayscale", String(image.grayscale));
      formData.append("blur", String(image.blur));
      formData.append("brightness", String(image.brightness));
      formData.append("contrast", String(image.contrast));
      formData.append("flipHorizontal", String(image.flipHorizontal));
      formData.append("flipVertical", String(image.flipVertical));

      const response = await apiRequest("/upload", getToken, {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });
      const upload = await response.json();

      setExportStatus("Waiting for cloud export…");
      const result = await waitForDownloadUrl(upload.imageId, controller.signal);
      setDownloadUrl(result.downloadUrl);
      setExportStatus("Download ready");
    } catch (error) {
      if (!controller.signal.aborted) {
        setExportStatus(error instanceof Error ? error.message : "Export failed");
      }
    } finally {
      exportController.current = null;
      if (!controller.signal.aborted) setIsExporting(false);
    }
  }, [getToken, image, waitForDownloadUrl]);

  return (
    <div className="relative h-screen overflow-hidden bg-background">
      <div className="pointer-events-none absolute inset-0 opacity-[0.03] bg-[linear-gradient(to_right,#ffffff_1px,transparent_1px),linear-gradient(to_bottom,#ffffff_1px,transparent_1px)] bg-[size:80px_80px]" />

      <div className="relative z-10 h-full flex flex-col">
        <EditorHeader
          onExport={image.src ? handleExport : undefined}
          isExporting={isExporting}
        />

        {!image.src ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-4 p-8">
            <ImageUpload onFileLoad={handleFileLoad} />
            {loadError && <p role="alert" className="text-sm text-red-300">{loadError}</p>}
          </div>
        ) : (
          <div className="flex-1 flex min-h-0">
            {/* Tools Panel */}
            <ToolsPanel
              image={image}
              updateImage={updateImage}
              onResetToOriginal={resetToOriginal}
            />

            {/* Canvas */}

            <div className="flex-1 min-w-0">
              <ImageCanvas
                image={image}
                canvasRef={canvasRef as RefObject<HTMLCanvasElement>}
              />
              {exportStatus && (
                <div role="status" className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded bg-black/80 px-4 py-2 text-xs text-white shadow-lg">
                  {exportStatus}
                  {downloadUrl && (
                    <a className="ml-3 underline" href={downloadUrl} download>
                      Download image
                    </a>
                  )}
                </div>
              )}
            </div>

            {/* Properties Panel */}
            <PropertiesPanel image={image} updateImage={updateImage} />
          </div>
        )}
      </div>
    </div>
  );
};

export default ImageEditor;
