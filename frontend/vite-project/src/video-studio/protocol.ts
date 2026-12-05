import type { Asset, AssetInfo, Recipe } from './recipe';

export type ExportKind = 'mp4' | 'webm' | 'wav' | 'gif' | 'png';
export type ExportOptions = {
  format: ExportKind;
  mode: 'precise' | 'lossless';
  resolution: 480 | 720 | 1080;
  preset: 'quality' | 'balanced' | 'small';
  time: number;
  fileHandle?: FileSystemFileHandle;
};
export type MediaRequest =
  | { kind: 'inspect'; file: File }
  | { kind: 'keyframe'; asset: Asset; time: number }
  | { kind: 'step'; asset: Asset; time: number; direction: -1 | 0 | 1 }
  | { kind: 'frame'; asset: Asset; time: number; limit: number }
  | { kind: 'check' | 'export'; assets: Asset[]; recipe: Recipe; options: ExportOptions };
export type MediaResult =
  | { kind: 'inspect'; info: AssetInfo }
  | { kind: 'keyframe' | 'step'; time: number }
  | { kind: 'frame'; image: ImageBitmap; time: number }
  | { kind: 'check'; allowed: boolean; reason?: string }
  | { kind: 'export'; blob?: Blob };
export type Request = MediaRequest & { id: number };
export type Reply =
  | { id: number; result: MediaResult }
  | { id: number; phase: string; progress?: number }
  | { id: number; error: string };
