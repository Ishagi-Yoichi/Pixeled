import type { Recipe, TextLayer } from "./recipe";
export type Preset = { name: string; recipe: Recipe };

async function store<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("pixeled-image-studio", 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("recipes", { keyPath: "name" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction("recipes", mode);
      const request = action(transaction.objectStore("recipes"));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export const listPresets = () =>
  store<Preset[]>("readonly", (object) => object.getAll());
export const savePreset = (preset: Preset) =>
  store("readwrite", (object) => object.put(preset));
export const removePreset = (name: string) =>
  store("readwrite", (object) => object.delete(name));
export const rememberWatermark = (layer: TextLayer) =>
  localStorage.setItem("pixeled.studio.watermark", JSON.stringify(layer));
export function readWatermark(): TextLayer | undefined {
  const raw = localStorage.getItem("pixeled.studio.watermark");
  if (!raw) return;
  const parsed = JSON.parse(raw) as TextLayer;
  if (parsed.kind === "text") return { ...parsed, id: crypto.randomUUID() };
}
