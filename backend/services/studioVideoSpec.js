import { EpisodeError, MAX_EPISODE_BYTES } from "./episodeSpec.js";

const second = 1_000_000;
const day = 24 * 60 * 60 * 1000;
export const STUDIO_LIMITS = Object.freeze({
  sourceBytes: MAX_EPISODE_BYTES,
  sourceSeconds: 600,
  outputSeconds: 180,
  clips: 4,
  dailyPerAccount: 2,
});

export const studioEnabled = () => process.env.VIDEO_STUDIO_CLOUD_ENABLED === "true";
const between = (value, low, high) => Number.isFinite(value) && value >= low && value <= high;
const time = (value) => Number.isSafeInteger(value) && between(value, 0, STUDIO_LIMITS.sourceSeconds * second);
const boolean = (value) => typeof value === "boolean";
const color = (value) => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
const captionText = (value, max) => typeof value === "string" && value.trim().length && value.length <= max;

export function parseStudioRender(input) {
  const { version, clips, framing, grade, audio, overlays, captions, captionStyle, resolution, format, preset } = input ?? {};
  if (version !== 1 || !["mp4", "webm"].includes(format) || ![480, 720, 1080].includes(resolution) ||
      !["small", "balanced", "quality"].includes(preset)) {
    throw new EpisodeError("Choose a supported cloud video export profile.");
  }
  if (!Array.isArray(clips) || !clips.length || clips.length > STUDIO_LIMITS.clips) {
    throw new EpisodeError("Cloud export supports one to four clips from the same source.");
  }
  let duration = 0;
  const sequence = clips.map((clip) => {
    const { in: start, out: end, speed } = clip ?? {};
    if (!time(start) || !time(end) || end - start < 33_334 || !between(speed, .25, 4)) {
      throw new EpisodeError("Cloud export requires valid trim times and playback speeds.");
    }
    const length = Math.round((end - start) / speed);
    if (length < 33_334) throw new EpisodeError("Each cloud clip must contain at least one 30 fps frame.");
    duration += length;
    return { in: start, out: end, speed };
  });
  if (duration > STUDIO_LIMITS.outputSeconds * second) throw new EpisodeError("Cloud export supports up to three minutes of output.");
  if (!framing || !["source", "9:16", "4:5", "1:1", "16:9"].includes(framing.aspect) ||
      ![0, 90, 180, 270].includes(framing.rotation) || !boolean(framing.flipX) || !boolean(framing.flipY) ||
      !between(framing.x, -1, 1) || !between(framing.y, -1, 1)) throw new EpisodeError("The framing settings are invalid.");
  if (!grade || !between(grade.brightness, -.5, .5) || !between(grade.contrast, -.75, .75) ||
      !between(grade.saturation, -1, 1) || !between(grade.intensity, 0, 1) ||
      !["none", "cinema", "warm", "mono"].includes(grade.look)) throw new EpisodeError("The color settings are invalid.");
  if (!audio || !boolean(audio.muted) || !between(audio.volume, 0, 1)) throw new EpisodeError("The audio settings are invalid.");
  if (!Array.isArray(overlays) || overlays.length > 8 || overlays.some((layer) => !layer || !captionText(layer.text, 256) ||
      !between(layer.x, .1, .9) || !between(layer.y, .08, .92) || !between(layer.size, 2, 18) ||
      !between(layer.opacity, 0, 1) || !color(layer.color) || !boolean(layer.background))) {
    throw new EpisodeError("The text overlays are invalid.");
  }
  if (!Array.isArray(captions) || captions.length > 500 || captions.some((cue) => !cue ||
      !time(cue.start) || !time(cue.end) || cue.start >= cue.end || cue.end > duration || !captionText(cue.text, 512)) ||
      !captionStyle || !between(captionStyle.size, 2, 12) || !color(captionStyle.color) || !boolean(captionStyle.background)) {
    throw new EpisodeError("Cloud export supports up to 500 valid caption cues within the sequence.");
  }
  return {
    version, resolution, format, preset, duration, clips: sequence,
    framing: { aspect: framing.aspect, rotation: framing.rotation, flipX: framing.flipX, flipY: framing.flipY, x: framing.x, y: framing.y },
    grade: { brightness: grade.brightness, contrast: grade.contrast, saturation: grade.saturation, look: grade.look, intensity: grade.intensity },
    audio: { muted: audio.muted, volume: audio.volume },
    overlays: overlays.map(({ text, x, y, size, opacity, color, background }) => ({ text, x, y, size, opacity, color, background })),
    captions: captions.map(({ start, end, text }) => ({ start, end, text })),
    captionStyle: { size: captionStyle.size, color: captionStyle.color, background: captionStyle.background },
  };
}

export async function studioQuota(tx, ownerId, now = new Date()) {
  const since = new Date(now.getTime() - day);
  const limit = Number(process.env.VIDEO_STUDIO_DAILY_RENDER_LIMIT ?? 15);
  const [accountRenders, globalRenders] = await Promise.all([
    tx.episodeRender.count({ where: { kind: "studio", createdAt: { gte: since }, project: { ownerId } } }),
    tx.episodeRender.count({ where: { kind: "studio", createdAt: { gte: since } } }),
  ]);
  return Math.max(0, Math.min(STUDIO_LIMITS.dailyPerAccount - accountRenders,
    Number.isSafeInteger(limit) ? limit - globalRenders : 0));
}
