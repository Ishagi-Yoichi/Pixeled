export const SECOND = 1_000_000;
export const MIN_CLIP = 1_000;
export const RATIOS = { source: 0, '9:16': 9 / 16, '4:5': 4 / 5, '1:1': 1, '16:9': 16 / 9 } as const;

export type Aspect = keyof typeof RATIOS;
export type Look = 'none' | 'cinema' | 'warm' | 'mono';
export type Clip = { id: string; assetId: string; in: number; out: number; speed: number };
export type Overlay = { id: string; text: string; x: number; y: number; size: number; color: string; opacity: number; background: boolean };
export type Caption = { start: number; end: number; text: string };
export type Grade = { brightness: number; contrast: number; saturation: number; look: Look; intensity: number };
export type Recipe = {
  version: 1;
  title: string;
  clips: Clip[];
  framing: { aspect: Aspect; rotation: number; flipX: boolean; flipY: boolean; x: number; y: number };
  grade: Grade;
  audio: { muted: boolean; volume: number };
  overlays: Overlay[];
  captions: Caption[];
  captionStyle: { size: number; color: string; background: boolean };
};

export type AssetInfo = { duration: number; width: number; height: number; hasAudio: boolean; hdr: boolean };
export type Asset = { id: string; file: File; info: AssetInfo };
export type Segment = { clip: Clip; start: number; end: number };

export const initialRecipe: Recipe = {
  version: 1, title: 'Untitled sequence', clips: [],
  framing: { aspect: 'source', rotation: 0, flipX: false, flipY: false, x: 0, y: 0 },
  grade: { brightness: 0, contrast: 0, saturation: 0, look: 'none', intensity: 1 },
  audio: { muted: false, volume: 1 }, overlays: [], captions: [],
  captionStyle: { size: 5, color: '#ffffff', background: true },
};

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
export const clipDuration = (clip: Clip) => Math.max(1, Math.round((clip.out - clip.in) / clip.speed));

export function segmentsFor(clips: Clip[]): Segment[] {
  let offset = 0;
  return clips.map((clip) => {
    const start = offset;
    offset += clipDuration(clip);
    return { clip, start, end: offset };
  });
}

export function atTime(segments: Segment[], time: number) {
  return segments.find(({ end }) => time < end) ?? segments.at(-1);
}

export function sourceTime(segment: Segment, time: number) {
  return clamp(segment.clip.in + Math.round((time - segment.start) * segment.clip.speed), segment.clip.in, segment.clip.out - 1);
}

export function ratioFor(recipe: Recipe, asset?: AssetInfo) {
  const ratio = asset ? asset.width / asset.height : 16 / 9;
  return RATIOS[recipe.framing.aspect] || (recipe.framing.rotation % 180 ? 1 / ratio : ratio);
}

export function outputDimensions(ratio: number, maxShort: number) {
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  const scale = Math.min(maxShort / Math.min(1, ratio), maxShort * 16 / 9 / Math.max(1, ratio));
  return { width: even(scale * ratio), height: even(scale) };
}

export function formatTime(time: number, precision = 2) {
  const units = 10 ** precision;
  const ticks = Math.max(0, Math.floor(time * units / SECOND + 1e-6));
  const seconds = Math.floor(ticks / units);
  const hours = Math.floor(seconds / 3600);
  const clock = `${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  return `${hours ? `${hours}:` : ''}${clock}${precision ? `.${String(ticks % units).padStart(precision, '0')}` : ''}`;
}

export function parseCaptions(contents: string): Caption[] {
  const timestamp = (value: string) => value.replace(',', '.').split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
  const blocks = contents.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim().split(/\n\s*\n/);
  const cues = blocks.flatMap((block) => {
    const lines = block.split('\n');
    if (/^(NOTE|STYLE|REGION)\b/.test(lines[0])) return [];
    const index = lines.findIndex((line) => line.includes('-->'));
    const match = lines[index]?.match(/^\s*((?:\d+:)?\d{2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d+:)?\d{2}:\d{2}[.,]\d{3})(?:\s|$)/);
    if (!match) return [];
    const start = Math.round(timestamp(match[1]) * SECOND);
    const end = Math.round(timestamp(match[2]) * SECOND);
    const text = lines.slice(index + 1).join('\n').replace(/<[^>]*>/g, '').trim();
    return text && end > start ? [{ start, end, text: text.slice(0, 512) }] : [];
  });
  return cues.sort((a, b) => a.start - b.start).slice(0, 5000);
}
