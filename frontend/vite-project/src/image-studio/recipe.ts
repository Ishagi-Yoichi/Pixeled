export type Point = [number, number];
export type Crop = { x: number; y: number; width: number; height: number };
export type Channel = "master" | "red" | "green" | "blue";
export type HslColor =
  | "Red"
  | "Orange"
  | "Yellow"
  | "Green"
  | "Aqua"
  | "Blue"
  | "Purple"
  | "Magenta";
export type Hsl = { hue: number; saturation: number; luminance: number };
export type Lut = {
  name: string;
  size: number;
  min: number[];
  max: number[];
  values: Float32Array;
};
export type TextLayer = {
  id: string;
  kind: "text";
  visible: boolean;
  text: string;
  x: number;
  y: number;
  size: number;
  weight: number;
  tracking: number;
  color: string;
  background: string;
  pill: boolean;
  opacity: number;
  blend: "source-over" | "multiply" | "screen" | "overlay" | "soft-light";
  font: "sans-serif" | "serif" | "monospace";
};
export type Stroke = { points: Point[]; radius: number };
export type Redaction = {
  id: string;
  kind: "redact";
  visible: boolean;
  strokes: Stroke[];
  mode: "pixel" | "solid";
};
export type Layer =
  | TextLayer
  | Redaction
  | { id: "grade"; kind: "grade"; visible: boolean }
  | { id: "effect"; kind: "effect"; visible: boolean };

export const neutralTone = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  temperature: 0,
  tint: 0,
  vibrance: 0,
  saturation: 0,
  clarity: 0,
  dehaze: 0,
  vignette: 0,
  feather: 50,
  grain: 0,
};
export type ToneKey = keyof typeof neutralTone;
export const hslColors: HslColor[] = [
  "Red",
  "Orange",
  "Yellow",
  "Green",
  "Aqua",
  "Blue",
  "Purple",
  "Magenta",
];
export const channels: Channel[] = ["master", "red", "green", "blue"];
export const identityCurve: Point[] = [
  [0, 0],
  [1, 1],
];
export const fullCrop: Crop = { x: 0, y: 0, width: 1, height: 1 };
export const looks = [
  "None",
  "Portra",
  "Silver",
  "Teal & Ember",
  "Golden Hour",
  "Soft Editorial",
  "Night Film",
] as const;
export type Look = (typeof looks)[number];
export type Frame = "none" | "window" | "shadow" | "gradient";

export type Recipe = {
  tone: typeof neutralTone;
  curves: Record<Channel, Point[]>;
  hsl: Record<HslColor, Hsl>;
  look: Look;
  lut: Lut | null;
  intensity: number;
  crop: Crop;
  cropRatio: Ratio;
  angle: number;
  quarter: number;
  flipX: boolean;
  flipY: boolean;
  horizontal: number;
  vertical: number;
  blurMode: "radial" | "linear" | "background";
  blur: number;
  focus: number;
  dim: number;
  sharpen: number;
  frame: Frame;
  padding: number;
  frameColor: string;
  layers: Layer[];
};

export const initialRecipe: Recipe = {
  tone: neutralTone,
  curves: {
    master: identityCurve,
    red: identityCurve,
    green: identityCurve,
    blue: identityCurve,
  },
  hsl: Object.fromEntries(
    hslColors.map((key) => [key, { hue: 0, saturation: 0, luminance: 0 }]),
  ) as Recipe["hsl"],
  look: "None",
  lut: null,
  intensity: 100,
  crop: fullCrop,
  cropRatio: "Free",
  angle: 0,
  quarter: 0,
  flipX: false,
  flipY: false,
  horizontal: 0,
  vertical: 0,
  blurMode: "radial",
  blur: 0,
  focus: 50,
  dim: 0,
  sharpen: 0,
  frame: "none",
  padding: 8,
  frameColor: "#45508a",
  layers: [
    { id: "grade", kind: "grade", visible: true },
    { id: "effect", kind: "effect", visible: true },
  ],
};

export const ratios = {
  Free: 0,
  "1:1": 1,
  "4:5": 4 / 5,
  "9:16": 9 / 16,
  "16:9": 16 / 9,
  "3:2": 3 / 2,
  A4: 210 / 297,
};
export type Ratio = keyof typeof ratios;
export const clamp = (value: number, min = 0, max = 1) =>
  Math.min(max, Math.max(min, value));
export function rotatedSize(width: number, height: number, recipe: Recipe) {
  const radians = ((recipe.angle + 90 * recipe.quarter) * Math.PI) / 180;
  const cos = Math.abs(Math.cos(radians)),
    sin = Math.abs(Math.sin(radians));
  return {
    width: Math.max(1, Math.ceil(width * cos + height * sin - 1e-7)),
    height: Math.max(1, Math.ceil(width * sin + height * cos - 1e-7)),
    radians,
  };
}

export function lockCrop(
  crop: Crop,
  ratio: number,
  width: number,
  height: number,
): Crop {
  if (!ratio) return crop;
  const aspect = (ratio * height) / width;
  const w = Math.min(crop.width, crop.height * aspect);
  const h = w / aspect;
  return {
    x: crop.x + (crop.width - w) / 2,
    y: crop.y + (crop.height - h) / 2,
    width: w,
    height: h,
  };
}

export function createText(): TextLayer {
  return {
    id: crypto.randomUUID(),
    kind: "text",
    visible: true,
    text: "Your text",
    x: 50,
    y: 82,
    size: 7,
    weight: 650,
    tracking: 0,
    color: "#ffffff",
    background: "#131620",
    pill: false,
    opacity: 100,
    blend: "source-over",
    font: "sans-serif",
  };
}

export async function loadCube(file: File): Promise<Lut> {
  if (file.size > 12 * 1024 * 1024)
    throw new Error("Choose a .cube file under 12 MiB.");
  let size = 0,
    name = file.name.replace(/\.cube$/i, ""),
    min = [0, 0, 0],
    max = [1, 1, 1],
    count = 0;
  let values: Float32Array | undefined;
  for (const raw of (await file.text()).split(/\r?\n/)) {
    const line = raw.split("#", 1)[0].trim();
    if (!line) continue;
    const [key, ...parts] = line.split(/\s+/);
    if (key === "TITLE") {
      name = parts.join(" ").replace(/^"|"$/g, "").slice(0, 80);
      continue;
    }
    if (key === "LUT_1D_SIZE")
      throw new Error(
        "Import a 3D .cube LUT. 1D and combined LUTs are unsupported.",
      );
    const triple = parts.map(Number);
    if (key === "DOMAIN_MIN" || key === "DOMAIN_MAX") {
      if (triple.length !== 3 || !triple.every(Number.isFinite))
        throw new Error("Invalid LUT domain.");
      if (key === "DOMAIN_MIN") min = triple;
      else max = triple;
    } else if (key === "LUT_3D_SIZE") {
      size = Number(parts[0]);
      if (values || !Number.isInteger(size) || size < 2 || size > 64)
        throw new Error("Use a 3D LUT sized 2 to 64.");
      values = new Float32Array(3 * size ** 3);
    } else {
      const row = [Number(key), ...triple];
      if (
        !values ||
        count + 3 > values.length ||
        row.length !== 3 ||
        !row.every(Number.isFinite)
      )
        throw new Error("Invalid LUT sample.");
      values.set(row, count);
      count += 3;
    }
  }
  if (
    !values ||
    count !== values.length ||
    min.some((value, index) => value >= max[index])
  )
    throw new Error("Incomplete or invalid 3D LUT.");
  return { name, size, min, max, values };
}
