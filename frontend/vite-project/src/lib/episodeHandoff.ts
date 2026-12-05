export type EpisodeClipDraft = {
  title: string;
  start: number;
  end: number;
  crop: number;
  captions: { start: number; end: number; text: string }[];
};

export type EpisodeHandoff = { projectId: string; ownerId: string; clips: EpisodeClipDraft[] };

export function readEpisodeHandoff(state: unknown, projectId?: string, ownerId?: string | null): EpisodeHandoff | undefined {
  const candidate = (state as { episodeHandoff?: EpisodeHandoff } | null)?.episodeHandoff;
  if (!candidate || !projectId || !ownerId || candidate.projectId !== projectId || candidate.ownerId !== ownerId ||
      !Array.isArray(candidate.clips) || !candidate.clips.length || candidate.clips.length > 5) return undefined;
  return candidate;
}
