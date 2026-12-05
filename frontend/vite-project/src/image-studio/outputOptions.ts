export type Format = "png" | "jpeg" | "webp" | "avif" | "ico";
export type ExportOptions = {
  format: Format;
  quality: number;
  scale: ".5" | "1" | "2" | "4k";
  dpi: number;
  strip: boolean;
  target: number;
};
export const initialExport: ExportOptions = {
  format: "png",
  quality: 90,
  scale: "1",
  dpi: 300,
  strip: true,
  target: 0,
};
export const supportsMetadata = (format: Format) =>
  format === "jpeg" || format === "png" || format === "webp";
export const extension = (format: Format) =>
  format === "jpeg" ? "jpg" : format;
export const safeName = (name: string) =>
  name
    .replace(/\.[a-z0-9]{1,8}$/i, "")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .trim()
    .slice(0, 100) || "Pixeled";
export const bytesLabel = (bytes: number) =>
  bytes >= 1024 ** 2
    ? (bytes / 1024 ** 2).toFixed(2) + " MB"
    : bytes >= 1024
      ? (bytes / 1024).toFixed(1) + " KB"
      : bytes + " B";

export function validateSourceFile(file: File) {
  if (file.size > 50 * 1024 * 1024 || !file.size)
    throw new Error("Choose an image up to 50 MiB.");
  if (
    !/^(image\/(jpeg|png|webp|avif|bmp|x-ms-bmp|gif|x-icon|vnd.microsoft.icon))$/i.test(
      file.type,
    ) &&
    !(
      file.type === "" &&
      /\.(jpe?g|png|webp|avif|bmp|gif|ico)$/i.test(file.name)
    )
  )
    throw new Error("Choose a JPEG, PNG, WebP, AVIF, BMP, GIF, or ICO image.");
}
