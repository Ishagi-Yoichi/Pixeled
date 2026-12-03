export const MAX_EPISODE_BYTES = 250 * 1024 * 1024;
export const MAX_SOURCE_SECONDS = 30 * 60;
export const MAX_TRIAL_SOURCE_SECONDS = 10 * 60;
export const MULTIPART_SIZE = 16 * 1024 * 1024;
export const VIDEO_TYPES = new Set(["video/mp4", "video/quicktime", "video/webm"]);
export const FRAME_FORMATS = ["vertical", "square", "landscape"];

export class EpisodeError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function shortText(value, maxLength, fallback = "") {
  if (typeof value !== "string") return fallback;
  return value.trim().replace(/[\x00-\x1f\x7f]/g, " ").slice(0, maxLength) || fallback;
}

export function parseEpisodeSource(input) {
  const contentType = input.contentType;
  const size = input.size;
  if (!VIDEO_TYPES.has(contentType)) {
    throw new EpisodeError("Choose an MP4, MOV, or WebM video.");
  }
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_EPISODE_BYTES) {
    throw new EpisodeError("Choose a video under 250 MiB.");
  }
  return { title: shortText(input.title, 100, "Untitled episode"), contentType, size };
}

export function parseTemplate(input) {
  const name = shortText(input?.name, 80);
  const accent = input?.accent ?? "#FBBF24";
  if (!name || typeof accent !== "string" || !/^#[0-9a-f]{6}$/i.test(accent)) {
    throw new EpisodeError("Enter a template name and a six-digit accent color.");
  }
  return { name, accent, showName: shortText(input?.showName, 80) };
}

const isTime = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
const roundTime = (value) => Math.round(value * 1000) / 1000;

export function parseRender(input) {
  const { clips } = input;
  const formats = input.formats ?? ["vertical"];
  if (!Array.isArray(formats) || !formats.length ||
      formats.some((format) => !FRAME_FORMATS.includes(format)) ||
      new Set(formats).size !== formats.length) {
    throw new EpisodeError("Choose valid, distinct output formats.");
  }
  if (!Array.isArray(clips) || !clips.length || clips.length > 5 || clips.length * formats.length > 9) {
    throw new EpisodeError("Choose one to five clips and at most nine output videos.");
  }
  const parsedClips = clips.map((clip, index) => {
    const { start, end, crop = 0.5, captions = [] } = clip ?? {};
    if (!isTime(start) || !isTime(end) || end - start < 1 || end - start > 90 ||
        end > MAX_SOURCE_SECONDS || !isTime(crop) || crop > 1 ||
        !Array.isArray(captions) || captions.length > 75) {
      throw new EpisodeError(`Clip ${index + 1} needs valid times, crop, and a length of 1–90 seconds.`);
    }
    const cues = captions.map((cue) => {
      const text = shortText(cue?.text, 180);
      if (!text || !isTime(cue.start) || !isTime(cue.end) || cue.end - cue.start < 0.15 ||
          cue.end > end - start + 0.001) {
        throw new EpisodeError(`Clip ${index + 1} has a caption outside the clip or shorter than 0.15 seconds.`);
      }
      return { start: roundTime(cue.start), end: roundTime(cue.end), text };
    }).sort((left, right) => left.start - right.start);
    if (cues.some((cue, cueIndex) => cueIndex > 0 && cues[cueIndex - 1].end > cue.start)) {
      throw new EpisodeError(`Clip ${index + 1} has overlapping captions.`);
    }
    return { title: shortText(clip.title, 80, `Clip ${index + 1}`), start: roundTime(start),
      end: roundTime(end), crop, captions: cues };
  });
  return { clips: parsedClips, formats };
}

export function renderCreditCost({ clips, formats }) {
  return Math.ceil(clips.reduce((sum, clip) => sum + clip.end - clip.start, 0) * formats.length / 30);
}
