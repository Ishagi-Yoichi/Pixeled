import { useAuth } from "@clerk/clerk-react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownToLine, ArrowLeft, Clapperboard, Plus, RefreshCw, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { apiRequest } from "../lib/api";

const outputFormats = ["vertical", "square", "landscape"] as const;
type Format = typeof outputFormats[number];
type RenderStatus = "PENDING" | "PROCESSING" | "COMPLETED" | "FAILED" | "CANCELED";
type Output = { name: string; contentType: string };
type Render = {
  id: string;
  status: RenderStatus;
  progress: number;
  error: string | null;
  credits: number;
  createdAt: string;
  resolution: number;
  outputs?: Output[] | null;
};
type Project = {
  id: string;
  title: string;
  sourceETag: string | null;
  contentType: string;
  size: number;
  expiresAt: string;
  renders: Render[];
};
type Template = { id: string; name: string; showName: string; accent: string };
type Billing = { paid: boolean; balance: number; trialAvailable: boolean };
type Part = { start: number; end: number; url: string };
type Token = () => Promise<string | null>;
type Caption = { start: number; end: number; text: string };
type Clip = { start: number; end: number; title: string; crop: number; captions: Caption[] };
type DraftCaption = { id: string; start: string; end: string; text: string };
type DraftClip = {
  id: string;
  start: string;
  end: string;
  title: string;
  crop: number;
  captions: DraftCaption[];
};
type RenderRequest = {
  clips: Clip[];
  formats: Format[];
  templateId?: string;
};

const maxBytes = 250 * 1024 * 1024;
const field = "w-full rounded-lg border border-white/12 bg-zinc-950 px-3 py-2 text-sm text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400";
const panel = "rounded-2xl border border-white/10 bg-zinc-900/70 p-5 sm:p-6";
const secondary = "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-white/12 px-3 text-sm font-semibold text-zinc-200 hover:bg-white/8 disabled:cursor-not-allowed disabled:opacity-50";
const primary = "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-amber-400 px-4 text-sm font-bold text-black hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-50";
const formatsLabel: Record<Format, string> = { vertical: "Vertical · 9:16", square: "Square · 1:1", landscape: "Landscape · 16:9" };
const statusLabel: Record<RenderStatus, string> = { PENDING: "Queued", PROCESSING: "Rendering", COMPLETED: "Ready", FAILED: "Failed", CANCELED: "Canceled" };

const active = (render?: Render) => render?.status === "PENDING" || render?.status === "PROCESSING";
const message = (error: unknown) => error instanceof Error ? error.message : "Something went wrong. Please try again.";
const shortDate = (date: string) => new Date(date).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

async function json<T>(path: `/${string}`, getToken: Token, options?: RequestInit): Promise<T> {
  const response = await apiRequest(path, getToken, options);
  return response.json();
}

function post(data?: unknown, signal?: AbortSignal): RequestInit {
  return {
    method: "POST",
    headers: data === undefined ? undefined : { "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
    signal,
  };
}

function sourceType(file: File) {
  const mime = { mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm" };
  if (Object.values(mime).some((type) => type === file.type)) return file.type;
  const extension = file.name.split(".").at(-1)?.toLowerCase() as keyof typeof mime;
  return mime[extension];
}

function putPart(part: Part, blob: Blob, signal: AbortSignal, onProgress: (bytes: number) => void) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const settle = (error?: Error) => {
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    };
    try {
      xhr.open("PUT", part.url);
      xhr.timeout = 120_000;
      xhr.upload.onprogress = (event) => onProgress(Math.min(event.loaded, blob.size));
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) settle();
        else if (xhr.status === 401 || xhr.status === 403) {
          settle(new Error("The upload link expired. Resume the upload to get fresh links."));
        } else {
          settle(Object.assign(new Error("Storage could not accept this part."), {
            retryable: xhr.status === 408 || xhr.status === 429 || xhr.status >= 500,
          }));
        }
      };
      xhr.onerror = xhr.ontimeout = () => settle(Object.assign(
        new Error("The upload connection was interrupted."), { retryable: true },
      ));
      xhr.onabort = () => settle(new DOMException("Upload paused.", "AbortError"));
      signal.addEventListener("abort", abort, { once: true });
      xhr.send(blob);
    } catch (error) {
      signal.removeEventListener("abort", abort);
      reject(error);
    }
  });
}

async function sendParts(file: File, parts: Part[], signal: AbortSignal, report: (percent: number) => void) {
  let end = 0;
  for (const part of parts) {
    if (part.start !== end || !Number.isSafeInteger(part.end) || part.end <= end || part.end > file.size) {
      throw new Error("Storage returned invalid upload parts. Resume the upload to try again.");
    }
    end = part.end;
  }
  if (end !== file.size) throw new Error("Storage returned an incomplete set of upload parts.");

  const sizes = parts.map(() => 0);
  let nextPart = 0;
  const controller = new AbortController();
  const scopedSignal = AbortSignal.any([signal, controller.signal]);
  const update = (index: number, bytes: number) => {
    sizes[index] = bytes;
    report(Math.min(100, Math.round(sizes.reduce((sum, value) => sum + value, 0) * 100 / file.size)));
  };

  async function uploader() {
    while (nextPart < parts.length) {
      const index = nextPart++;
      const part = parts[index];
      const blob = file.slice(part.start, part.end, "");
      for (let attempt = 0; ; attempt += 1) {
        scopedSignal.throwIfAborted();
        try {
          await putPart(part, blob, scopedSignal, (bytes) => update(index, bytes));
          update(index, blob.size);
          break;
        } catch (error) {
          if (scopedSignal.aborted || !(error as { retryable?: boolean }).retryable || attempt >= 2) throw error;
          update(index, 0);
          await new Promise((resolve) => window.setTimeout(resolve, 400 * 2 ** attempt));
        }
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(2, parts.length) }, uploader));
  } catch (error) {
    controller.abort();
    throw error;
  }
}

function LocalPreview({ file }: { file: File }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const url = URL.createObjectURL(file);
    video.src = url;
    return () => {
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(url);
    };
  }, [file]);
  return <video ref={ref} controls playsInline preload="metadata" className="mt-3 max-h-72 w-full rounded-lg bg-black" aria-label="Local source video preview" />;
}

function makeClip(): DraftClip {
  return { id: crypto.randomUUID(), start: "0", end: "10", title: "", crop: 0.5, captions: [] };
}

function parseDraft(clips: DraftClip[], maxSeconds: number): RenderRequest["clips"] {
  return clips.map((clip, index) => {
    const number = index + 1;
    const start = Number(clip.start);
    const end = Number(clip.end);
    if (!clip.start.trim() || !clip.end.trim() || !Number.isFinite(start) ||
        !Number.isFinite(end) || start < 0 || end > maxSeconds || end - start < 1 || end - start > 90) {
      throw new Error(`Clip ${number} needs a valid range of 1 to 90 seconds.`);
    }
    const captions = clip.captions.map((caption) => {
      const cueStart = Number(caption.start);
      const cueEnd = Number(caption.end);
      const text = caption.text.trim();
      if (!caption.start.trim() || !caption.end.trim() || !text ||
          !Number.isFinite(cueStart) || !Number.isFinite(cueEnd) || cueStart < 0 ||
          cueEnd - cueStart < 0.15 || cueEnd > end - start + 0.001) {
        throw new Error(`Set valid caption times within clip ${number}, measured from the start of that clip.`);
      }
      return { start: cueStart, end: cueEnd, text };
    }).sort((left, right) => left.start - right.start);
    if (captions.some((caption, i) => i > 0 && captions[i - 1].end > caption.start)) {
      throw new Error(`Captions in clip ${number} overlap.`);
    }
    return { start, end, title: clip.title, crop: clip.crop, captions };
  });
}

function ClipFields({ clip, index, onChange, onRemove }: {
  clip: DraftClip;
  index: number;
  onChange: (changes: Partial<DraftClip>) => void;
  onRemove?: () => void;
}) {
  const [pastedCaptions, setPastedCaptions] = useState("");
  const [pasteError, setPasteError] = useState<string | null>(null);

  function updateCaption(id: string, changes: Partial<DraftCaption>) {
    onChange({ captions: clip.captions.map((caption) => caption.id === id ? { ...caption, ...changes } : caption) });
  }

  function addPastedCaptions() {
    const lines = pastedCaptions.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const cues = lines.map((line) => {
      const [start = "", end = "", ...text] = line.split("|").map((part) => part.trim());
      return { id: crypto.randomUUID(), start, end, text: text.join(" | ") };
    });
    if (!cues.length || cues.some((cue) => !cue.start || !cue.end || !cue.text || cue.text.length > 180)) {
      setPasteError("Enter one caption per line as start|end|text, using seconds and up to 180 characters of text.");
      return;
    }
    if (clip.captions.length + cues.length > 75) {
      setPasteError("Each clip can have up to 75 captions.");
      return;
    }
    onChange({ captions: [...clip.captions, ...cues] });
    setPastedCaptions("");
    setPasteError(null);
  }

  return <fieldset className="rounded-xl border border-white/10 p-4">
    <legend className="px-2 text-sm font-semibold">Clip {index + 1}</legend>
    {onRemove && <button type="button" className="mb-3 text-sm text-zinc-400 hover:text-white" onClick={onRemove}>Remove clip</button>}
    <div className="grid gap-3 sm:grid-cols-3">
      <label className="block text-sm text-zinc-300 sm:col-span-1">Clip title
        <input className={field} value={clip.title} maxLength={80} onChange={(event) => onChange({ title: event.target.value })} />
      </label>
      <label className="block text-sm text-zinc-300">Start (seconds)
        <input className={field} type="number" step="0.001" min="0" value={clip.start} onChange={(event) => onChange({ start: event.target.value })} />
      </label>
      <label className="block text-sm text-zinc-300">End (seconds)
        <input className={field} type="number" step="0.001" min="0" value={clip.end} onChange={(event) => onChange({ end: event.target.value })} />
      </label>
    </div>
    <label className="mt-4 block text-sm text-zinc-300">Horizontal crop
      <input className="mt-2 w-full accent-amber-400" type="range" step="0.05" min="0" max="1" value={clip.crop} onChange={(event) => onChange({ crop: Number(event.target.value) })} />
      <span className="flex justify-between text-xs text-zinc-500"><span>Left</span><span>Center</span><span>Right</span></span>
    </label>

    {clip.captions.length > 0 && <p className="mt-4 text-xs text-zinc-400">Caption times start at 0 for this clip.</p>}
    <div className="mt-2 space-y-3">
      {clip.captions.map((caption, cue) => (
        <div key={caption.id} className="grid gap-2 sm:grid-cols-[6rem_6rem_minmax(0,1fr)_auto]">
          <input className={field} aria-label={`Caption ${cue + 1} start`} placeholder="Start (s)" type="number" min="0" step="0.001" value={caption.start} onChange={(event) => updateCaption(caption.id, { start: event.target.value })} />
          <input className={field} aria-label={`Caption ${cue + 1} end`} placeholder="End (s)" type="number" min="0" step="0.001" value={caption.end} onChange={(event) => updateCaption(caption.id, { end: event.target.value })} />
          <input className={field} aria-label={`Caption ${cue + 1} text`} placeholder="Caption text" maxLength={180} value={caption.text} onChange={(event) => updateCaption(caption.id, { text: event.target.value })} />
          <button type="button" className={secondary} aria-label={`Remove caption ${cue + 1}`} onClick={() => onChange({ captions: clip.captions.filter((item) => item.id !== caption.id) })}>Remove</button>
        </div>
      ))}
    </div>
    <button type="button" className="mt-3 inline-flex items-center gap-1 text-sm text-amber-300 disabled:opacity-50" disabled={clip.captions.length >= 75}
      onClick={() => onChange({ captions: [...clip.captions, { id: crypto.randomUUID(), start: "", end: "", text: "" }] })}>
      <Plus size={15} /> Add caption
    </button>
    <details className="mt-3 text-sm text-zinc-300">
      <summary className="cursor-pointer text-amber-300">Paste timestamped captions</summary>
      <label className="mt-2 block text-xs text-zinc-400">One caption per line using start|end|text. Times are in seconds from the start of this clip.
        <textarea className={`${field} mt-1`} rows={3} maxLength={16_000}
          placeholder="0.25|2.5|When did you first get the idea?" value={pastedCaptions} onChange={(event) => setPastedCaptions(event.target.value)} />
      </label>
      <button type="button" className={`${secondary} mt-2`} disabled={!pastedCaptions.trim()} onClick={addPastedCaptions}>Add pasted captions</button>
      {pasteError && <p role="alert" className="mt-2 text-xs text-rose-300">{pasteError}</p>}
    </details>
  </fieldset>;
}

function PackComposer({ paid, credits, blocked, templates, onSaveTemplate, onSubmit }: {
  paid: boolean;
  credits: number;
  blocked: boolean;
  templates: Template[];
  onSaveTemplate: (draft: Omit<Template, "id">) => Promise<Template>;
  onSubmit: (request: RenderRequest) => Promise<void>;
}) {
  const [clips, setClips] = useState<DraftClip[]>(() => [makeClip()]);
  const [formats, setFormats] = useState<Format[]>(["vertical"]);
  const [templateId, setTemplate] = useState("");
  const [templateDraft, setTemplateDraft] = useState({ name: "", showName: "", accent: "#fbbf24" });
  const [showNewTemplate, setShowNewTemplate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choices: Format[] = paid ? formats : ["vertical"];
  const draft = paid ? clips : clips.slice(0, 1);
  const estimatedSeconds = draft.reduce((sum, clip) => sum + Math.max(0, Number(clip.end) - Number(clip.start)), 0);
  const cost = Math.ceil(estimatedSeconds * choices.length / 30);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || blocked) return;
    setBusy(true);
    setError(null);
    try {
      const parsed = parseDraft(draft, paid ? 30 * 60 : 10 * 60);
      await onSubmit({ clips: parsed, formats: choices, templateId: paid && templateId ? templateId : undefined });
    } catch (error) {
      setError(message(error));
    } finally {
      setBusy(false);
    }
  }

  async function saveTemplate() {
    if (saving || !templateDraft.name.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await onSaveTemplate(templateDraft);
      setTemplate(saved.id);
      setShowNewTemplate(false);
      setTemplateDraft({ name: "", showName: "", accent: "#fbbf24" });
    } catch (error) {
      setError(message(error));
    } finally {
      setSaving(false);
    }
  }

  return <form className={panel} onSubmit={submit}>
    <h2 className="text-xl font-bold">Build your episode pack</h2>
    <p className="mb-5 mt-1 text-sm text-zinc-400">Choose the moments to publish. The pack includes video, cover art, post copy, and any captions you add.</p>
    <div className="space-y-4">
      {draft.map((clip, index) => <ClipFields key={clip.id} clip={clip} index={index}
        onChange={(changes) => setClips((items) => items.map((item) => item.id === clip.id ? { ...item, ...changes } : item))}
        onRemove={draft.length > 1 ? () => setClips((items) => items.filter((item) => item.id !== clip.id)) : undefined} />)}
    </div>
    {paid && <button type="button" className={`${secondary} mt-3`} disabled={clips.length >= 5 || (clips.length + 1) * choices.length > 9}
      onClick={() => setClips((items) => [...items, makeClip()])}><Plus size={16} /> Add clip</button>}

    <fieldset className="mt-5">
      <legend className="mb-2 text-sm font-semibold">Output formats</legend>
      <div className="flex flex-wrap gap-2">
        {outputFormats.map((format) => (
          <label key={format} className="inline-flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-sm has-disabled:opacity-50">
            <input type="checkbox" className="accent-amber-400" checked={choices.includes(format)}
              disabled={!paid || (formats.includes(format) ? formats.length === 1 : (formats.length + 1) * clips.length > 9)}
              onChange={() => setFormats((items) => items.includes(format) ? items.filter((item) => item !== format) : [...items, format])} />
            {formatsLabel[format]}
          </label>
        ))}
      </div>
      <p className="mt-2 text-xs text-zinc-400">{paid ? "1080p · Up to 5 clips and 9 output videos per pack" : "Free trial · One clean vertical clip at 720p"}</p>
    </fieldset>

    {paid && <div className="mt-5 space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-48 flex-1 text-sm text-zinc-300">Show template
          <select className={field} value={templateId} onChange={(event) => setTemplate(event.target.value)}>
            <option value="">Default</option>
            {templates.map((template) => <option value={template.id} key={template.id}>{template.name}</option>)}
          </select>
        </label>
        <button type="button" className={secondary} onClick={() => setShowNewTemplate((visible) => !visible)}>
          {showNewTemplate ? "Close template editor" : "New template"}
        </button>
      </div>
      {showNewTemplate && <div className="flex flex-wrap items-end gap-3 rounded-xl border border-white/10 bg-black/20 p-3">
        <label className="min-w-36 flex-1 text-sm text-zinc-300">Template name
          <input className={field} value={templateDraft.name} maxLength={80} onChange={(event) => setTemplateDraft({ ...templateDraft, name: event.target.value })} />
        </label>
        <label className="min-w-36 flex-1 text-sm text-zinc-300">Show name
          <input className={field} value={templateDraft.showName} maxLength={80} onChange={(event) => setTemplateDraft({ ...templateDraft, showName: event.target.value })} />
        </label>
        <label className="grid gap-1 text-sm text-zinc-300">Accent
          <input type="color" className="h-9 w-14 cursor-pointer rounded border border-white/15 bg-zinc-950" value={templateDraft.accent} onChange={(event) => setTemplateDraft({ ...templateDraft, accent: event.target.value })} />
        </label>
        <button type="button" className={secondary} disabled={saving || !templateDraft.name.trim()} onClick={() => void saveTemplate()}>{saving ? "Saving…" : "Save template"}</button>
      </div>}
    </div>}

    <div className="mt-5 flex flex-wrap items-center gap-3">
      <button className={primary} type="submit" disabled={busy || blocked || (paid && cost > credits)}><Clapperboard size={16} /> {busy ? "Submitting…" : "Render episode pack"}</button>
      {paid && Number.isFinite(cost) && <p className="text-sm text-zinc-400">Estimated {cost} {cost === 1 ? "credit" : "credits"} · {credits} available</p>}
    </div>
    {paid && cost > credits && <Link className="mt-2 inline-block text-sm text-amber-300 underline" to="/pricing">Top up credits</Link>}
    {error && <p role="alert" className="mt-3 text-sm text-rose-300">{error}</p>}
  </form>;
}

export default function EpisodeStudio() {
  const { getToken, isLoaded, isSignedIn, userId } = useAuth();
  const [search, setSearch] = useSearchParams();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [preview, setPreview] = useState<{ projectId: string; file: File } | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [operationError, setOperationError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const upload = useRef<AbortController | null>(null);
  const request = useRef<{ signature: string; id: string } | null>(null);
  const enabled = Boolean(isLoaded && isSignedIn);

  const projectQuery = useQuery({
    queryKey: ["episode-projects", userId],
    queryFn: ({ signal }) => json<{ projects: Project[] }>("/episodes/projects", getToken, { signal }),
    enabled,
    retry: false,
    refetchInterval: (query) => query.state.data?.projects.some((project) => project.renders.some(active)) ? 10_000 : false,
  });
  const billingQuery = useQuery({
    queryKey: ["episode-billing", userId],
    queryFn: ({ signal }) => json<Billing>("/billing/summary", getToken, { signal }),
    enabled,
    retry: false,
  });
  const billing = billingQuery.data;
  const templateQuery = useQuery({
    queryKey: ["episode-templates", userId],
    queryFn: ({ signal }) => json<{ templates: Template[] }>("/episodes/templates", getToken, { signal }),
    enabled: enabled && Boolean(billing?.paid) && projectQuery.isSuccess,
    retry: false,
  });

  const projects = projectQuery.data?.projects ?? [];
  const project = projects.find(({ id }) => id === search.get("project")) ?? projects[0];
  const selected = project?.renders.find(({ id }) => id === search.get("render")) ?? project?.renders[0];
  const renderQuery = useQuery({
    queryKey: ["episode-render", userId, project?.id, selected?.id],
    queryFn: ({ signal }) => {
      if (!project || !selected) throw new Error("Select a render to see its details.");
      return json<Render>(`/episodes/projects/${project.id}/renders/${selected.id}`, getToken, { signal });
    },
    enabled: enabled && Boolean(project && selected),
    retry: false,
    refetchInterval: (query) => active(query.state.data ?? selected) ? 2500 : false,
  });
  const render = renderQuery.data ?? selected;
  const onScreen = project && preview?.projectId === project.id ? preview.file : null;
  const cloudAccess = Boolean(billing && (billing.paid ? billing.balance > 0 : billing.trialAvailable));
  const activeCount = projects.flatMap((item) => item.renders).filter(active).length;
  const limit = billing?.paid ? 2 : 1;

  useEffect(() => () => upload.current?.abort(), []);
  useEffect(() => {
    if (!renderQuery.data || active(renderQuery.data)) return;
    void projectQuery.refetch();
    void billingQuery.refetch();
  }, [renderQuery.data, projectQuery.refetch, billingQuery.refetch]);

  function choose(projectId: string, renderId?: string) {
    setSearch(renderId ? { project: projectId, render: renderId } : { project: projectId });
    setOperationError(null);
  }

  async function refresh() {
    await Promise.all([projectQuery.refetch(), billingQuery.refetch(), project && selected ? renderQuery.refetch() : Promise.resolve()]);
  }

  async function uploadSource(resume?: Project) {
    if (!file || upload.current) return;
    const contentType = sourceType(file);
    if (!contentType || file.size < 1 || file.size > maxBytes) {
      setOperationError("Choose an MP4, MOV, or WebM under 250 MiB.");
      return;
    }
    if (resume && (resume.size !== file.size || resume.contentType !== contentType || resume.sourceETag)) {
      setOperationError("Choose the original file to resume this upload.");
      return;
    }

    const controller = new AbortController();
    upload.current = controller;
    const { signal } = controller;
    setProgress(0);
    setOperationError(null);
    setNotice(null);
    try {
      let recovered = false;
      if (resume) {
        try {
          await json(`/episodes/projects/${resume.id}/complete`, getToken, post(undefined, signal));
          recovered = true;
        } catch (error) {
          if (!message(error).startsWith("The video upload is incomplete.")) throw error;
        }
      }
      const path = resume ? `/episodes/projects/${resume.id}/parts` as const : "/episodes/projects";
      const result = recovered ? null : await json<{ id?: string; parts: Part[] }>(path, getToken,
        resume ? { signal } : post({ title: title.trim() || file.name, contentType, size: file.size }, signal));
      const id = resume?.id ?? result?.id;
      if (!id) throw new Error("Storage did not return a project. Refresh and try again.");
      choose(id);
      setPreview({ projectId: id, file });
      if (result) {
        void projectQuery.refetch();
        await sendParts(file, result.parts, signal, setProgress);
        setNotice("Completing upload…");
        await json(`/episodes/projects/${id}/complete`, getToken, post(undefined, signal));
      }
      setNotice("Source ready to edit.");
      setFile(null);
      if (fileInput.current) fileInput.current.value = "";
      setTitle("");
    } catch (error) {
      setNotice(null);
      setOperationError(signal.aborted ? "Upload paused. Select the project and the original file to resume." : message(error));
    } finally {
      upload.current = null;
      setProgress(null);
      await projectQuery.refetch();
    }
  }

  async function submitRender(draft: RenderRequest) {
    if (!project) return;
    const signature = JSON.stringify({ project: project.id, ...draft });
    if (request.current?.signature !== signature) request.current = { signature, id: crypto.randomUUID() };
    let response: Render;
    try {
      response = await json<Render>(`/episodes/projects/${project.id}/renders`, getToken,
        post({ ...draft, requestId: request.current.id }));
    } catch (error) {
      void billingQuery.refetch();
      throw error;
    }
    request.current = null;
    choose(project.id, response.id);
    setNotice("Pack queued. You can close this page and return to it later.");
    await Promise.all([projectQuery.refetch(), billingQuery.refetch()]);
  }

  async function saveTemplate(draft: Omit<Template, "id">) {
    const template = await json<Template>("/episodes/templates", getToken, post(draft));
    await templateQuery.refetch();
    return template;
  }

  async function useRender(action: "cancel" | "download", filename?: string) {
    if (!project || !render || busyAction) return;
    const path = `/episodes/projects/${project.id}/renders/${render.id}` as const;
    setBusyAction(filename ?? "cancel");
    setOperationError(null);
    try {
      if (action === "cancel") {
        await json(`${path}/cancel`, getToken, post());
        await refresh();
      } else if (filename) {
        const { url } = await json<{ url: string }>(`${path}/download/${encodeURIComponent(filename)}`, getToken);
        const signed = new URL(url);
        if (signed.protocol !== "https:" && signed.protocol !== "http:") throw new Error("The download link is invalid.");
        const link = document.createElement("a");
        link.href = signed.href;
        link.download = filename;
        link.rel = "noopener noreferrer";
        document.body.append(link);
        link.click();
        link.remove();
      }
    } catch (error) {
      setOperationError(message(error));
    } finally {
      setBusyAction(null);
    }
  }

  const resumeProject = project && !project.sourceETag ? project : undefined;
  const cloudError = projectQuery.error || billingQuery.error;

  return <div className="min-h-screen bg-[#0b0b0c] text-white">
    <div className="border-b border-white/10">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-8">
        <Link to="/editor" className="inline-flex items-center gap-2 text-sm text-zinc-300 hover:text-white"><ArrowLeft size={16} /> Editor</Link>
        <Link to="/pricing" className="text-sm font-semibold text-amber-300">{billing?.paid ? `${billing.balance} credits` : "Plans and credits"}</Link>
      </div>
    </div>

    <main className="mx-auto max-w-6xl px-4 py-8 sm:px-8 sm:py-12">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-4xl font-bold tracking-tight sm:text-5xl">Episode Studio</h1>
          <p className="mt-2 max-w-xl text-zinc-400">Turn a recording into ready-to-publish clips, covers, and captions.</p>
        </div>
        <button type="button" className={secondary} disabled={!enabled || projectQuery.isFetching} onClick={() => void refresh()}><RefreshCw size={15} /> Refresh</button>
      </div>
      {cloudError && <p role="alert" className="mb-5 rounded-lg border border-rose-400/25 bg-rose-950/30 p-3 text-sm text-rose-200">{message(cloudError)}</p>}
      {operationError && <p role="alert" className="mb-5 rounded-lg border border-rose-400/25 bg-rose-950/30 p-3 text-sm text-rose-200">{operationError}</p>}
      {notice && <p role="status" className="mb-5 rounded-lg border border-amber-400/25 bg-amber-400/8 p-3 text-sm text-amber-200">{notice}</p>}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="min-w-0 space-y-5">
          <form className={panel} onSubmit={(event) => { event.preventDefault(); void uploadSource(); }}>
            <h2 className="text-xl font-bold">Upload a source</h2>
            <p className="mt-1 text-sm text-zinc-400">MP4, MOV, or WebM · Up to 250 MiB and {billing?.paid ? "30" : "10"} minutes</p>
            <p className="mt-1 text-xs text-zinc-500">Uploaded media is private to your account and expires after {billing?.paid ? "30 days" : "24 hours"}.</p>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <label className="text-sm text-zinc-300">New project title
                <input className={field} maxLength={100} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Use the filename" disabled={progress !== null} />
              </label>
              <label className="text-sm text-zinc-300">Video file
                <input className={field} ref={fileInput} type="file" accept=".mp4,.mov,.webm,video/mp4,video/quicktime,video/webm"
                  disabled={progress !== null} onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
              </label>
            </div>
            {file && <p className="mt-2 truncate text-xs text-zinc-400">{file.name}</p>}
            {progress !== null && <div className="mt-3">
              <progress className="h-2 w-full accent-amber-400" value={progress} max={100} aria-label="Upload progress" />
              <p className="text-sm text-zinc-300">{progress}% uploaded</p>
            </div>}
            <div className="mt-4 flex flex-wrap gap-2">
              <button className={primary} type="submit" disabled={!file || !cloudAccess || Boolean(cloudError) || progress !== null}><Upload size={16} /> Upload video</button>
              {resumeProject && <button type="button" className={secondary} disabled={!file || Boolean(cloudError) || progress !== null} onClick={() => void uploadSource(resumeProject)}>Resume selected upload</button>}
              {progress !== null && <button type="button" className={secondary} onClick={() => upload.current?.abort()}>Pause upload</button>}
              {billing && !cloudAccess && <Link className={secondary} to="/pricing">{billing.paid ? "Top up credits" : "Unlock more renders"}</Link>}
            </div>
            {resumeProject && <p className="mt-2 text-xs text-zinc-400">Select the original file to resume “{resumeProject.title}”.</p>}
            {onScreen && <LocalPreview file={onScreen} />}
          </form>

          {project?.sourceETag && billing && <PackComposer key={project.id} paid={billing.paid} credits={billing.balance}
            blocked={!cloudAccess || activeCount >= limit} templates={templateQuery.data?.templates ?? []}
            onSubmit={submitRender} onSaveTemplate={saveTemplate} />}
          {activeCount >= limit && <p className="text-sm text-zinc-400">You have {activeCount} active {activeCount === 1 ? "render" : "renders"}. Wait for one to finish or cancel it to submit another.</p>}

          {render && <section className={panel} aria-labelledby="render-title">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 id="render-title" className="text-xl font-bold">Render status</h2>
                <p className="mt-1 text-sm text-zinc-400">{statusLabel[render.status]} · {render.resolution}p · {shortDate(render.createdAt)}</p>
              </div>
              {active(render) && <button type="button" className={secondary} disabled={Boolean(busyAction)} onClick={() => void useRender("cancel")}>{busyAction === "cancel" ? "Canceling…" : "Cancel render"}</button>}
            </div>
            {active(render) && <div className="mt-3">
              <progress className="h-2 w-full accent-amber-400" value={render.progress} max={100} aria-label="Render progress" />
              <p aria-live="polite" className="text-sm text-zinc-300">{render.progress}%</p>
            </div>}
            {render.error && <p role="status" className="mt-3 text-sm text-rose-300">{render.error}</p>}
            {renderQuery.error && <p role="alert" className="mt-3 text-sm text-rose-300">{message(renderQuery.error)}</p>}
            {render.status === "COMPLETED" && !!render.outputs?.length && <div className="mt-4 grid gap-2">
              {[...render.outputs].sort((left, right) => Number(right.contentType === "application/zip") - Number(left.contentType === "application/zip"))
                .map((output) => <button key={output.name} type="button" className={`${output.contentType === "application/zip" ? primary : secondary} justify-start`}
                  disabled={Boolean(busyAction)} onClick={() => void useRender("download", output.name)}>
                  <ArrowDownToLine size={16} /> {busyAction === output.name ? "Preparing download…" : output.contentType === "application/zip" ? "Download episode pack (ZIP)" : output.name}
                </button>)}
            </div>}
          </section>}
        </div>

        <aside className={`${panel} self-start`} aria-labelledby="project-list">
          <h2 id="project-list" className="text-lg font-bold">Projects</h2>
          {projectQuery.isPending && enabled && <p className="mt-3 text-sm text-zinc-400">Loading projects…</p>}
          {projectQuery.isSuccess && !projects.length && <p className="mt-3 text-sm text-zinc-400">Your uploaded recordings will appear here.</p>}
          {!!projects.length && <ul className="mt-3 space-y-2">
            {projects.map((item) => <li key={item.id}>
              <button type="button" aria-current={project?.id === item.id ? "true" : undefined}
                className="w-full rounded-lg border border-transparent px-3 py-2 text-left hover:bg-white/8 aria-[current=true]:border-amber-400/30 aria-[current=true]:bg-amber-400/10" onClick={() => choose(item.id)}>
                <span className="block truncate text-sm font-semibold">{item.title}</span>
                <span className="text-xs text-zinc-400">{item.sourceETag ? `Expires ${shortDate(item.expiresAt)}` : "Upload incomplete"}</span>
              </button>
            </li>)}
          </ul>}
          {!!project?.renders.length && <div className="mt-5 border-t border-white/10 pt-4">
            <h3 className="mb-2 text-sm font-semibold">Recent renders</h3>
            <ul className="space-y-1">
              {project.renders.map((item) => <li key={item.id}>
                <button type="button" className="w-full rounded px-2 py-2 text-left text-sm text-zinc-300 hover:bg-white/8 aria-[current=true]:bg-amber-400/12 aria-[current=true]:text-amber-200"
                  aria-current={render?.id === item.id ? "true" : undefined} onClick={() => choose(project.id, item.id)}>
                  {statusLabel[item.status]} · {shortDate(item.createdAt)}
                </button>
              </li>)}
            </ul>
          </div>}
        </aside>
      </div>
    </main>
  </div>;
}
