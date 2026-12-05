import {
  clamp,
  channels,
  fullCrop,
  hslColors,
  lockCrop,
  ratios,
  rotatedSize,
  type Crop,
  type Layer,
  type Lut,
  type Point,
  type Recipe,
} from "./recipe";

export type Histograms = [Uint32Array, Uint32Array, Uint32Array, Uint32Array];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const luma = (r: number, g: number, b: number) =>
  r * 0.2126 + g * 0.7152 + b * 0.0722;
function context(canvas: OffscreenCanvas, read = false) {
  const ctx = canvas.getContext("2d", { willReadFrequently: read });
  if (!ctx) throw new Error("Canvas rendering is unavailable in this browser.");
  ctx.imageSmoothingQuality = "high";
  return ctx;
}

function curveTable(points: Point[]) {
  const table = new Float32Array(1024);
  const slopes = points
    .slice(1)
    .map(([x, y], i) => (y - points[i][1]) / (x - points[i][0]));
  const tangents = points.map((_, i) => {
    if (i === 0) return slopes[0];
    if (i === points.length - 1) return slopes.at(-1)!;
    const a = slopes[i - 1],
      b = slopes[i];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  let segment = 0;
  for (let i = 0; i < table.length; i++) {
    const x = i / (table.length - 1);
    while (segment + 2 < points.length && points[segment + 1][0] < x) segment++;
    const [x0, y0] = points[segment],
      [x1, y1] = points[segment + 1];
    const w = x1 - x0,
      t = clamp((x - x0) / w),
      t2 = t * t,
      t3 = t2 * t;
    table[i] = clamp(
      (2 * t3 - 3 * t2 + 1) * y0 +
        (t3 - 2 * t2 + t) * w * tangents[segment] +
        (-2 * t3 + 3 * t2) * y1 +
        (t3 - t2) * w * tangents[segment + 1],
    );
  }
  return table;
}

function applyLut(
  lut: Lut,
  r: number,
  g: number,
  b: number,
  output: Float32Array,
) {
  const size = lut.size;
  const x = clamp((r - lut.min[0]) / (lut.max[0] - lut.min[0])) * (size - 1);
  const y = clamp((g - lut.min[1]) / (lut.max[1] - lut.min[1])) * (size - 1);
  const z = clamp((b - lut.min[2]) / (lut.max[2] - lut.min[2])) * (size - 1);
  const x0 = Math.min(size - 2, Math.floor(x)),
    y0 = Math.min(size - 2, Math.floor(y)),
    z0 = Math.min(size - 2, Math.floor(z));
  const dx = x - x0,
    dy = y - y0,
    dz = z - z0;
  const base = (x0 + size * (y0 + size * z0)) * 3,
    row = size * 3,
    plane = size * row;
  const v = lut.values;
  for (let c = 0; c < 3; c++) {
    const i = base + c;
    output[c] = mix(
      mix(mix(v[i], v[i + 3], dx), mix(v[i + row], v[i + row + 3], dx), dy),
      mix(
        mix(v[i + plane], v[i + plane + 3], dx),
        mix(v[i + plane + row], v[i + plane + row + 3], dx),
        dy,
      ),
      dz,
    );
  }
}

const centers = [0, 30, 59, 120, 184, 231, 274, 313];
function hueValue(p: number, q: number, t: number) {
  t = (t + 1) % 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 0.5) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function boxBlur(data: Uint8ClampedArray, w: number, h: number, r: number) {
  const first = new Uint8ClampedArray(data.length),
    output = new Uint8ClampedArray(data.length);
  const diameter = 2 * r + 1;
  for (let y = 0; y < h; y++)
    for (let c = 0; c < 3; c++) {
      let sum = 0,
        index = y * w * 4 + c;
      for (let k = -r; k <= r; k++) sum += data[index + 4 * clamp(k, 0, w - 1)];
      for (let x = 0; x < w; x++) {
        first[index + 4 * x] = sum / diameter;
        sum +=
          data[index + 4 * clamp(x + r + 1, 0, w - 1)] -
          data[index + 4 * clamp(x - r, 0, w - 1)];
      }
    }
  for (let x = 0; x < w; x++)
    for (let c = 0; c < 3; c++) {
      let sum = 0,
        index = x * 4 + c;
      for (let k = -r; k <= r; k++)
        sum += first[index + 4 * w * clamp(k, 0, h - 1)];
      for (let y = 0; y < h; y++) {
        output[index + 4 * w * y] = sum / diameter;
        sum +=
          first[index + 4 * w * clamp(y + r + 1, 0, h - 1)] -
          first[index + 4 * w * clamp(y - r, 0, h - 1)];
      }
    }
  return output;
}

function grade(
  ctx: OffscreenCanvasRenderingContext2D,
  w: number,
  h: number,
  recipe: Recipe,
) {
  const a = recipe.tone,
    weights = hslColors.map((color) => recipe.hsl[color]);
  const hasHsl = weights.some(
    ({ hue, saturation, luminance }) => hue || saturation || luminance,
  );
  const hasCurve = channels.some(
    (key) =>
      recipe.curves[key].length !== 2 ||
      recipe.curves[key].some(([x, y]) => x !== y),
  );
  if (
    !hasHsl &&
    !hasCurve &&
    !recipe.lut &&
    recipe.look === "None" &&
    Object.entries(a).every(([key, value]) => key === "feather" || !value)
  )
    return;
  const pixels = ctx.getImageData(0, 0, w, h),
    d = pixels.data;
  const curves = hasCurve
    ? channels.map((channel) => curveTable(recipe.curves[channel]))
    : null;
  const soft = a.clarity
    ? boxBlur(d, w, h, Math.max(1, Math.round(Math.min(w, h) * 0.009)))
    : null;
  const lutColor = new Float32Array(3),
    strength = recipe.intensity / 100;
  const exposure = 2 ** a.exposure,
    contrast = 1 + a.contrast * 0.009,
    saturation = a.saturation / 100;
  const temperature = a.temperature * 0.0015,
    tint = a.tint * 0.0011,
    dehaze = a.dehaze * 0.0018;
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    let r = d[i] / 255,
      g = d[i + 1] / 255,
      b = d[i + 2] / 255;
    const y = luma(r, g, b);
    const detail = soft
      ? ((y - luma(soft[i], soft[i + 1], soft[i + 2]) / 255) * a.clarity) / 42
      : 0;
    const tone =
      a.shadows * (1 - y) ** 2 * 0.0024 +
      a.highlights * y * y * 0.0024 +
      a.blacks * (1 - y) ** 5 * 0.002 +
      a.whites * y ** 5 * 0.002 +
      detail;
    r =
      ((r * exposure + tone - 0.5) * contrast +
        0.5 +
        temperature +
        tint -
        dehaze) *
      (1 + 2 * dehaze);
    g =
      ((g * exposure + tone - 0.5) * contrast + 0.5 - tint * 0.65 - dehaze) *
      (1 + 2 * dehaze);
    b =
      ((b * exposure + tone - 0.5) * contrast +
        0.5 -
        temperature +
        tint -
        dehaze) *
      (1 + 2 * dehaze);
    const lum = luma(r, g, b);
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    const sat = 1 + saturation + a.vibrance * 0.012 * (1 - clamp(chroma));
    r = mix(lum, r, sat);
    g = mix(lum, g, sat);
    b = mix(lum, b, sat);
    if (hasHsl) {
      r = clamp(r);
      g = clamp(g);
      b = clamp(b);
      const max = Math.max(r, g, b),
        min = Math.min(r, g, b),
        diff = max - min,
        light = (max + min) / 2;
      if (diff > 0.0001) {
        const hue =
          ((max === r
            ? (g - b) / diff
            : max === g
              ? (b - r) / diff + 2
              : (r - g) / diff + 4) *
            60 +
            360) %
          360;
        let dh = 0,
          ds = 0,
          dl = 0,
          total = 0;
        for (let k = 0; k < 8; k++) {
          const distance = Math.abs(hue - centers[k]);
          const weight = Math.max(
            0,
            1 - Math.min(distance, 360 - distance) / 42,
          );
          total += weight;
          dh += weight * weights[k].hue;
          ds += weight * weights[k].saturation;
          dl += weight * weights[k].luminance;
        }
        const divisor = Math.max(1, total),
          newHue = ((hue + dh / divisor + 360) % 360) / 360;
        const s = clamp(
          (diff / (1 - Math.abs(2 * light - 1))) * (1 + ds / (100 * divisor)),
        );
        const l = clamp(light + dl / (435 * divisor));
        const q = l < 0.5 ? l * (1 + s) : l + s - l * s,
          p = 2 * l - q;
        r = hueValue(p, q, newHue + 1 / 3);
        g = hueValue(p, q, newHue);
        b = hueValue(p, q, newHue - 1 / 3);
      }
    }
    if (curves) {
      r = curves[1][Math.round(1023 * curves[0][Math.round(clamp(r) * 1023)])];
      g = curves[2][Math.round(1023 * curves[0][Math.round(clamp(g) * 1023)])];
      b = curves[3][Math.round(1023 * curves[0][Math.round(clamp(b) * 1023)])];
    }
    if (strength) {
      const l = luma(r, g, b),
        shadow = 1 - clamp(l);
      switch (recipe.look) {
        case "Portra":
          r = mix(r, 0.055 + r * 0.96, strength);
          g = mix(g, 0.019 + g * 0.98, strength);
          b = mix(b, 0.034 + b * 0.85, strength);
          break;
        case "Silver":
          r = mix(r, l * 1.13 - 0.06, strength);
          g = mix(g, l * 1.13 - 0.06, strength);
          b = mix(b, l * 1.13 - 0.06, strength);
          break;
        case "Teal & Ember":
          r = mix(r, r + (l - 0.48) * 0.22, strength);
          g = mix(g, g + shadow * 0.045, strength);
          b = mix(b, b + (shadow - 0.4) * 0.17, strength);
          break;
        case "Golden Hour":
          r = mix(r, r * 1.09 + 0.025, strength);
          g = mix(g, g * 1.02 + 0.01, strength);
          b = mix(b, b * 0.83, strength);
          break;
        case "Soft Editorial":
          r = mix(r, 0.076 + r * 0.86, strength);
          g = mix(g, 0.067 + g * 0.85, strength);
          b = mix(b, 0.087 + b * 0.82, strength);
          break;
        case "Night Film":
          r = mix(r, r * 0.9 - 0.016, strength);
          g = mix(g, g * 0.93 + shadow * 0.025, strength);
          b = mix(b, b * 0.98 + shadow * 0.09, strength);
          break;
      }
      if (recipe.lut) {
        applyLut(recipe.lut, r, g, b, lutColor);
        r = mix(r, lutColor[0], strength);
        g = mix(g, lutColor[1], strength);
        b = mix(b, lutColor[2], strength);
      }
    }
    if (a.grain || a.vignette) {
      const p = i / 4,
        x = ((p % w) + 0.5) / w - 0.5,
        y = (Math.floor(p / w) + 0.5) / h - 0.5;
      const hash = Math.imul(
        Math.floor((x + 0.5) * 1451) ^
          Math.imul(Math.floor((y + 0.5) * 1451), 733),
        1597334677,
      );
      const grain = ((hash >>> 0) / 4294967296 - 0.5) * a.grain * 0.003;
      const inner = 0.16 + (100 - a.feather) * 0.0033;
      const edge = clamp(
        (Math.hypot(x, y) - inner) / Math.max(0.05, 0.72 - inner),
      );
      const vignette = 1 - a.vignette * 0.009 * edge * edge;
      r = r * vignette + grain;
      g = g * vignette + grain;
      b = b * vignette + grain;
    }
    d[i] = 255 * r;
    d[i + 1] = 255 * g;
    d[i + 2] = 255 * b;
  }
  ctx.putImageData(pixels, 0, 0);
}

function effects(
  ctx: OffscreenCanvasRenderingContext2D,
  w: number,
  h: number,
  r: Recipe,
) {
  if (!r.blur && !r.dim && !r.sharpen) return;
  const pixels = ctx.getImageData(0, 0, w, h),
    d = pixels.data;
  const soft = r.blur
    ? boxBlur(
        d,
        w,
        h,
        Math.max(1, Math.round(Math.min(w, h) * r.blur * 0.00045)),
      )
    : null;
  const detail = r.sharpen
    ? boxBlur(d, w, h, Math.max(1, Math.round(Math.min(w, h) * 0.0015)))
    : null;
  for (let i = 0; i < d.length; i += 4) {
    const p = i / 4,
      x = (p % w) / w - 0.5,
      y = Math.floor(p / w) / h - 0.5;
    const distance =
      r.blurMode === "linear"
        ? Math.abs(y) * 1.8
        : r.blurMode === "background"
          ? Math.hypot(x * 0.8, y * 1.3) * 1.65
          : Math.hypot(x, y) * 1.5;
    const mask = clamp((distance - r.focus * 0.006) / 0.26);
    const dim = 1 - mask * r.dim * 0.008;
    for (let c = 0; c < 3; c++) {
      let v = d[i + c];
      if (detail) v += ((v - detail[i + c]) * r.sharpen) / 48;
      if (soft) v = mix(v, soft[i + c], mask);
      d[i + c] = v * dim;
    }
  }
  ctx.putImageData(pixels, 0, 0);
}

function overlays(
  canvas: OffscreenCanvas,
  ctx: OffscreenCanvasRenderingContext2D,
  layer: Exclude<Layer, { kind: "grade" | "effect" }>,
) {
  const { width: w, height: h } = canvas;
  if (layer.kind === "text") {
    if (!layer.text.trim()) return;
    const size = (layer.size / 100) * Math.min(w, h);
    ctx.save();
    ctx.globalAlpha = layer.opacity / 100;
    ctx.globalCompositeOperation = layer.blend;
    ctx.font = layer.weight + " " + size + "px " + layer.font;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.letterSpacing = (layer.tracking * size) / 100 + "px";
    const width = Math.min(w * 0.96, ctx.measureText(layer.text).width);
    const x = (w * layer.x) / 100,
      y = (h * layer.y) / 100;
    if (layer.pill) {
      ctx.fillStyle = layer.background;
      ctx.beginPath();
      ctx.roundRect(
        x - width / 2 - size * 0.42,
        y - size * 0.71,
        width + size * 0.84,
        size * 1.42,
        size * 0.36,
      );
      ctx.fill();
    }
    ctx.fillStyle = layer.color;
    ctx.fillText(layer.text, x, y, w * 0.96);
    ctx.restore();
    return;
  }
  if (!layer.strokes.length) return;
  const mask = new OffscreenCanvas(w, h),
    mc = context(mask);
  if (layer.mode === "pixel") {
    const bw = Math.max(1, Math.round(w / Math.max(9, Math.min(w, h) * 0.022))),
      bh = Math.max(1, Math.round(h / Math.max(9, Math.min(w, h) * 0.022)));
    const small = new OffscreenCanvas(bw, bh);
    context(small).drawImage(canvas, 0, 0, bw, bh);
    mc.imageSmoothingEnabled = false;
    mc.drawImage(small, 0, 0, w, h);
  } else {
    mc.fillStyle = "#0c0c0e";
    mc.fillRect(0, 0, w, h);
  }
  const strokes = new OffscreenCanvas(w, h),
    sc = context(strokes);
  sc.lineCap = "round";
  sc.lineJoin = "round";
  for (const stroke of layer.strokes) {
    const [start, ...points] = stroke.points;
    if (!start) continue;
    const radius = stroke.radius * Math.min(w, h);
    sc.beginPath();
    sc.arc(start[0] * w, start[1] * h, radius, 0, 2 * Math.PI);
    sc.fill();
    sc.beginPath();
    sc.lineWidth = radius * 2;
    sc.moveTo(start[0] * w, start[1] * h);
    for (const [x, y] of points) sc.lineTo(x * w, y * h);
    sc.stroke();
  }
  mc.globalCompositeOperation = "destination-in";
  mc.drawImage(strokes, 0, 0);
  ctx.drawImage(mask, 0, 0);
}

function perspective(
  ctx: OffscreenCanvasRenderingContext2D,
  bitmap: ImageBitmap,
  w: number,
  h: number,
  r: Recipe,
  crop: Crop,
  size: ReturnType<typeof rotatedSize>,
  pixelBudget: number,
) {
  const sourceScale = Math.min(
    1,
    Math.sqrt(pixelBudget / (bitmap.width * bitmap.height)),
  );
  const aw = Math.max(1, Math.round(bitmap.width * sourceScale)),
    ah = Math.max(1, Math.round(bitmap.height * sourceScale));
  const input = new OffscreenCanvas(aw, ah),
    sourceContext = context(input, true);
  sourceContext.drawImage(bitmap, 0, 0, aw, ah);
  const source = sourceContext.getImageData(0, 0, aw, ah).data,
    result = ctx.createImageData(w, h);
  const px = r.horizontal * 0.004,
    py = r.vertical * 0.004;
  const expansion = 1 + Math.abs(px) + Math.abs(py);
  const cos = Math.cos(size.radians),
    sin = Math.sin(size.radians),
    flipX = r.flipX ? -1 : 1,
    flipY = r.flipY ? -1 : 1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const u = crop.x + ((x + 0.5) / w) * crop.width - 0.5,
        v = crop.y + ((y + 0.5) / h) * crop.height - 0.5;
      const z = expansion * (1 + 2 * (u * px + v * py));
      const gx = (u * size.width) / z,
        gy = (v * size.height) / z;
      const sx =
        (((cos * gx + sin * gy) * flipX) / bitmap.width + 0.5) * aw - 0.5;
      const sy =
        (((-sin * gx + cos * gy) * flipY) / bitmap.height + 0.5) * ah - 0.5;
      if (sx < -0.5 || sy < -0.5 || sx > aw - 0.5 || sy > ah - 0.5) continue;
      const ax = clamp(Math.floor(sx), 0, aw - 1),
        ay = clamp(Math.floor(sy), 0, ah - 1);
      const bx = Math.min(aw - 1, ax + 1),
        by = Math.min(ah - 1, ay + 1),
        dx = clamp(sx - ax),
        dy = clamp(sy - ay);
      const i = (y * w + x) * 4;
      for (let c = 0; c < 4; c++)
        result.data[i + c] = mix(
          mix(
            source[(ay * aw + ax) * 4 + c],
            source[(ay * aw + bx) * 4 + c],
            dx,
          ),
          mix(
            source[(by * aw + ax) * 4 + c],
            source[(by * aw + bx) * 4 + c],
            dx,
          ),
          dy,
        );
    }
  ctx.putImageData(result, 0, 0);
}

export function renderImage(
  bitmap: ImageBitmap,
  recipe: Recipe,
  edge: number,
  pixels: number,
  mode: "edit" | "before" | "crop" = "edit",
  factor = 1,
) {
  const sourceSize = rotatedSize(bitmap.width, bitmap.height, recipe);
  const crop =
    mode === "crop"
      ? fullCrop
      : lockCrop(
          recipe.crop,
          ratios[recipe.cropRatio] || 0,
          sourceSize.width,
          sourceSize.height,
        );
  const trimW = sourceSize.width * crop.width,
    trimH = sourceSize.height * crop.height;
  const framed = mode !== "crop" && recipe.frame !== "none";
  const marginRatio = framed ? recipe.padding / 100 : 0;
  const frameRatio = framed && recipe.frame === "window" ? 0.065 : 0;
  const estimatedW = trimW + 2 * marginRatio * Math.min(trimW, trimH);
  const estimatedH =
    trimH + (2 * marginRatio + frameRatio) * Math.min(trimW, trimH);
  const scale = Math.min(
    factor,
    edge / Math.max(estimatedW, estimatedH),
    Math.sqrt(pixels / (estimatedW * estimatedH)),
  );
  const w = Math.max(1, Math.round(trimW * scale)),
    h = Math.max(1, Math.round(trimH * scale));
  const canvas = new OffscreenCanvas(w, h),
    ctx = context(canvas, true);
  if (mode === "before") {
    ctx.drawImage(bitmap, 0, 0, w, h);
    return canvas;
  }
  if (recipe.horizontal || recipe.vertical)
    perspective(ctx, bitmap, w, h, recipe, crop, sourceSize, pixels);
  else {
    ctx.save();
    ctx.translate(
      (0.5 - crop.x) * sourceSize.width * scale,
      (0.5 - crop.y) * sourceSize.height * scale,
    );
    ctx.rotate(sourceSize.radians);
    ctx.scale(recipe.flipX ? -1 : 1, recipe.flipY ? -1 : 1);
    ctx.drawImage(
      bitmap,
      (-bitmap.width * scale) / 2,
      (-bitmap.height * scale) / 2,
      bitmap.width * scale,
      bitmap.height * scale,
    );
    ctx.restore();
  }
  if (mode === "crop") return canvas;
  for (const layer of recipe.layers) {
    if (!layer.visible) continue;
    if (layer.kind === "grade") grade(ctx, w, h, recipe);
    else if (layer.kind === "effect") effects(ctx, w, h, recipe);
    else overlays(canvas, ctx, layer);
  }
  if (!framed) return canvas;
  const m = Math.round(Math.min(w, h) * marginRatio),
    bar = Math.round(Math.min(w, h) * frameRatio);
  const output = new OffscreenCanvas(w + 2 * m, h + 2 * m + bar),
    out = context(output);
  if (recipe.frame === "gradient") {
    const gradient = out.createLinearGradient(
      0,
      0,
      output.width,
      output.height,
    );
    gradient.addColorStop(0, recipe.frameColor);
    gradient.addColorStop(1, "#101321");
    out.fillStyle = gradient;
  } else out.fillStyle = recipe.frameColor;
  out.fillRect(0, 0, output.width, output.height);
  const radius = Math.min(24, Math.min(w, h) * 0.04);
  if (recipe.frame === "shadow") {
    out.shadowColor = "rgba(0,0,0,.54)";
    out.shadowBlur = Math.min(w, h) * 0.06;
    out.shadowOffsetY = Math.min(w, h) * 0.021;
  }
  out.fillStyle = "#101116";
  out.beginPath();
  out.roundRect(m, m, w, h + bar, radius);
  out.fill();
  out.shadowColor = "transparent";
  out.clip();
  out.drawImage(canvas, m, m + bar);
  if (bar)
    for (const [i, color] of ["#fc6358", "#f4bb41", "#50c75b"].entries()) {
      out.fillStyle = color;
      out.beginPath();
      out.arc(
        m + bar * (0.39 + i * 0.31),
        m + bar / 2,
        bar * 0.105,
        0,
        Math.PI * 2,
      );
      out.fill();
    }
  return output;
}

export function histogram(canvas: OffscreenCanvas): Histograms {
  const raw = context(canvas, true).getImageData(
    0,
    0,
    canvas.width,
    canvas.height,
  ).data;
  const bins: Histograms = [
    new Uint32Array(128),
    new Uint32Array(128),
    new Uint32Array(128),
    new Uint32Array(128),
  ];
  for (let i = 0; i < raw.length; i += 12)
    if (raw[i + 3]) {
      bins[0][raw[i] >> 1]++;
      bins[1][raw[i + 1] >> 1]++;
      bins[2][raw[i + 2] >> 1]++;
      bins[3][Math.round(luma(raw[i], raw[i + 1], raw[i + 2])) >> 1]++;
    }
  return bins;
}
