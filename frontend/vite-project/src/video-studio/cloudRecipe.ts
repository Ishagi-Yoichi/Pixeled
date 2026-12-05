import { EPISODE_MAX_BYTES, episodeSourceType } from '../lib/episodeUploads';
import type { EpisodeClipDraft } from '../lib/episodeHandoff';
import { SECOND, segmentsFor, type Asset, type Recipe } from './recipe';
import type { ExportOptions } from './protocol';

const frame = 33_334;
const ms = (microseconds: number) => Math.round(microseconds / 1000) / 1000;

export type StudioLimits = { sourceBytes: number; sourceSeconds: number; outputSeconds: number; clips: number; dailyPerAccount: number };
export type StudioAccess = { limits: StudioLimits; remaining: number };
const launchLimits: StudioLimits = {
  sourceBytes: EPISODE_MAX_BYTES, sourceSeconds: 600, outputSeconds: 180, clips: 4, dailyPerAccount: 2,
};

export function cloudDraft(recipe: Recipe, assets: Asset[], options: ExportOptions, limits = launchLimits) {
  const sourceId = recipe.clips[0]?.assetId;
  const asset = assets.find(({ id }) => id === sourceId);
  if (!asset || recipe.clips.some(({ assetId }) => assetId !== sourceId)) {
    return { reason: 'Choose a selected clip or a sequence from one source for cloud export and Episode Studio.' } as const;
  }
  const contentType = episodeSourceType(asset.file);
  if (!contentType || asset.file.size > limits.sourceBytes || asset.info.duration > limits.sourceSeconds * SECOND) {
    return { reason: 'Cloud upload supports MP4, MOV, or WebM up to 250 MiB and ten minutes.' } as const;
  }
  if (asset.info.hdr) return { reason: 'Choose an SDR source for cloud export and Episode Studio.' } as const;

  const segments = segmentsFor(recipe.clips);
  const duration = segments.at(-1)?.end ?? 0;
  const captions = recipe.captions.filter((cue) => cue.start < duration)
    .map((cue) => ({ ...cue, end: Math.min(cue.end, duration) }));
  const videoFormat = options.format === 'mp4' || options.format === 'webm';
  let reason = !videoFormat ? 'Cloud rendering supports MP4 and WebM.' :
    segments.length > limits.clips || duration > limits.outputSeconds * SECOND
      ? 'Cloud export supports up to four clips and three minutes per export.' :
      segments.some(({ clip, start, end }) => clip.out - clip.in < frame || end - start < frame)
        ? 'Each cloud clip must contain at least one full 30 fps frame.' :
        captions.length > 500 ? 'Cloud export supports up to 500 caption cues.' : '';
  const spec = {
    version: 1,
    format: options.format,
    resolution: options.resolution,
    preset: options.preset,
    clips: recipe.clips.map(({ in: from, out, speed }) => ({ in: from, out, speed })),
    framing: recipe.framing,
    grade: recipe.grade,
    audio: recipe.audio,
    overlays: recipe.overlays.filter(({ text }) => text.trim()),
    captions,
    captionStyle: recipe.captionStyle,
  };
  if (!reason && new TextEncoder().encode(JSON.stringify(spec)).byteLength > 90 * 1024) {
    reason = 'The cloud export has too much caption and overlay text. Reduce the text or export locally.';
  }

  const episodeClips: EpisodeClipDraft[] = segments.flatMap(({ clip, start, end }, index) => {
    const startSeconds = ms(clip.in);
    const endSeconds = ms(clip.out);
    if (endSeconds - startSeconds < .999999 || endSeconds - startSeconds > 90.000001) return [];
    const cues: EpisodeClipDraft['captions'] = [];
    for (const cue of captions) {
      const cueStart = ms((Math.max(start, cue.start) - start) * clip.speed);
      const cueEnd = Math.min(endSeconds - startSeconds, ms((Math.min(end, cue.end) - start) * clip.speed));
      if (cueEnd - cueStart < .15 || (cues.at(-1)?.end ?? 0) > cueStart) continue;
      cues.push({ start: cueStart, end: cueEnd, text: cue.text.slice(0, 180) });
      if (cues.length === 75) break;
    }
    return [{
      title: segments.length === 1 ? recipe.title.slice(0, 80) : 'Clip ' + (index + 1),
      start: startSeconds, end: endSeconds, crop: (recipe.framing.x + 1) / 2, captions: cues,
    }];
  });
  const handoff = episodeClips.length === segments.length && episodeClips.length <= 5 ? episodeClips : undefined;
  return { asset, contentType, reason, spec, handoff };
}
