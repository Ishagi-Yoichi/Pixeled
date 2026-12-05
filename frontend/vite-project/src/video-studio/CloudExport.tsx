import { useAuth } from '@clerk/clerk-react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Cloud, Download } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError } from '../lib/api';
import { episodeJson, episodePost, sendEpisodeParts, type EpisodePart } from '../lib/episodeUploads';
import type { EpisodeHandoff } from '../lib/episodeHandoff';
import { cloudDraft, type StudioAccess } from './cloudRecipe';
import type { ExportOptions } from './protocol';
import type { Asset, Recipe } from './recipe';

type Render = {
  id: string;
  status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'CANCELED';
  progress: number;
  error?: string;
  outputs?: { name: string }[];
};
type Job = { projectId: string; ownerId: string; render: Render };
type Attempt = { id: string; job?: Job };
type CloudSource = { id: string; started: boolean; ready: boolean; requests: Map<string, Attempt> };
export type CloudSession = Map<string, CloudSource>;

const active = (render?: Render) => render?.status === 'PENDING' || render?.status === 'PROCESSING';
const projectPath = (id: string) => `/episodes/projects/${id}` as const;
const renderPath = (job: Job) => `${projectPath(job.projectId)}/renders/${job.render.id}` as const;
const detailsUrl = (job: Job) => '/editor/episodes?project=' + encodeURIComponent(job.projectId) + '&render=' + encodeURIComponent(job.render.id);
const message = (error: unknown) => error instanceof Error ? error.message : 'Cloud rendering is temporarily unavailable.';

export function CloudExport({ recipe, assets, options, session, onBusy }: {
  recipe: Recipe; assets: Asset[]; options: ExportOptions; session: CloudSession; onBusy: (value: boolean) => void;
}) {
  const { getToken, isLoaded, isSignedIn, userId } = useAuth();
  const navigate = useNavigate();
  const operation = useRef<AbortController | undefined>(undefined);
  const [progress, setProgress] = useState<number | null>(null);
  const [action, setAction] = useState('');
  const [error, setError] = useState('');
  const [job, setJob] = useState<Job | undefined>();
  const access = useQuery({
    queryKey: ['video-studio-cloud-access', userId],
    queryFn: ({ signal }) => episodeJson<StudioAccess>('/episodes/studio/access', getToken, { signal }),
    enabled: Boolean(isLoaded && isSignedIn),
    retry: false,
    staleTime: 15_000,
  });
  const plan = cloudDraft(recipe, assets, options, access.data?.limits);
  const { asset, contentType, spec, handoff, reason } = plan;
  const key = userId && asset ? userId + ':' + asset.id : '';
  const signature = spec ? JSON.stringify(spec) : '';
  const cached = key && signature ? session.get(key)?.requests.get(signature)?.job : undefined;
  const current = job?.ownerId === userId ? job : cached;
  const status = useQuery({
    queryKey: ['video-studio-cloud-render', userId, current?.projectId, current?.render.id],
    queryFn: ({ signal }) => episodeJson<Render>(renderPath(current!), getToken, { signal }),
    enabled: Boolean(isSignedIn && current),
    refetchInterval: (query) => active(query.state.data ?? current?.render) ? 2500 : false,
    retry: false,
  });
  const render = status.data ?? current?.render;

  useEffect(() => () => { operation.current?.abort(); }, [userId]);
  useEffect(() => () => { onBusy(false); }, [onBusy]);

  async function completedUpload(saved: CloudSource, signal: AbortSignal) {
    if (!saved.started) return false;
    try {
      await episodeJson(`${projectPath(saved.id)}/complete`, getToken, episodePost(undefined, signal));
      return true;
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 || error.status === 410 ||
          error.status === 409 && /incomplete|no active upload/i.test(error.message))) return false;
      throw error;
    }
  }

  async function prepare(signal: AbortSignal) {
    if (!asset || !contentType) throw new Error(reason);
    let saved = session.get(key);
    if (!saved) {
      saved = { id: crypto.randomUUID(), started: false, ready: false, requests: new Map() };
      session.set(key, saved);
    }
    if (saved.ready || await completedUpload(saved, signal)) {
      saved.ready = true;
      return saved;
    }
    saved.started = true;
    const upload = await episodeJson<{ id: string; parts: EpisodePart[]; ready?: boolean }>('/episodes/studio/projects', getToken,
      episodePost({ id: saved.id, title: recipe.title.trim() || asset.file.name, contentType, size: asset.file.size }, signal));
    if (!upload.ready) {
      await sendEpisodeParts(asset.file, upload.parts, signal, setProgress);
      setAction('Completing upload');
      await episodeJson(`${projectPath(saved.id)}/complete`, getToken, episodePost(undefined, signal));
    }
    saved.ready = true;
    return saved;
  }

  async function submit(destination: 'render' | 'episode') {
    if (!key || !asset || !userId || operation.current || !access.data ||
        destination === 'render' && (!spec || reason || !access.data.remaining) || destination === 'episode' && !handoff) return;
    const controller = new AbortController();
    operation.current = controller;
    onBusy(true);
    setError('');
    setProgress(0);
    setAction('Uploading source');
    let carry: EpisodeHandoff | undefined;
    try {
      const source = await prepare(controller.signal);
      controller.signal.throwIfAborted();
      if (destination === 'episode' && handoff) {
        carry = { projectId: source.id, ownerId: userId, clips: handoff };
      } else {
        setProgress(null);
        setAction('Submitting render');
        let attempt = source.requests.get(signature);
        if (!attempt || attempt.job && !active(render)) {
          attempt = { id: crypto.randomUUID() };
          source.requests.set(signature, attempt);
        }
        const response = await episodeJson<Render>(`${projectPath(source.id)}/studio-renders`, getToken,
          episodePost({ requestId: attempt.id, spec }, controller.signal));
        const queued = { projectId: source.id, ownerId: userId, render: response };
        attempt.job = queued;
        setJob(queued);
        void access.refetch();
      }
    } catch (error) {
      if (error instanceof ApiError && (error.status === 404 ||
          error.status === 409 && error.message.includes('Upload the source again'))) session.delete(key);
      setError(controller.signal.aborted ? 'Upload paused. Select the same action to resume.' : message(error));
    } finally {
      operation.current = undefined;
      setProgress(null);
      setAction('');
      onBusy(false);
    }
    if (carry) navigate('/editor/episodes?project=' + encodeURIComponent(carry.projectId), { state: { episodeHandoff: carry } });
  }

  async function useRender(action: 'cancel' | 'download', output?: string) {
    if (!current || operation.current || !render || action === 'download' && !output) return;
    const controller = new AbortController();
    operation.current = controller;
    setAction(action === 'download' ? 'Preparing download' : 'Canceling render');
    setError('');
    try {
      if (action === 'cancel') {
        await episodeJson(`${renderPath(current)}/cancel`, getToken, episodePost(undefined, controller.signal));
        await status.refetch();
      } else if (output) {
        const { url } = await episodeJson<{ url: string }>(`${renderPath(current)}/download/${encodeURIComponent(output)}`,
          getToken, { signal: controller.signal });
        const signed = new URL(url);
        if (signed.protocol !== 'https:') throw new Error('The download URL is invalid.');
        const link = Object.assign(document.createElement('a'), { href: signed.href, rel: 'noopener noreferrer', download: output });
        link.click();
      }
    } catch (error) {
      if (!controller.signal.aborted) setError(message(error));
    } finally {
      operation.current = undefined;
      setAction('');
    }
  }

  const running = active(render);
  return <section className="vs-cloud" aria-label="Cloud export">
    <h3><Cloud size={17} /> Cloud export</h3>
    <p>Render on our servers or send the source and cuts to Episode Studio. Your source uploads privately and expires after 24 hours.</p>
    {!isLoaded && <p role="status">Checking your account…</p>}
    {isLoaded && !isSignedIn && <p><Link to="/auth/signin?next=%2Feditor%2Fvideo" target="_blank" rel="noopener noreferrer">Sign in in a new tab <ArrowUpRight size={14} /></Link> and return here to keep editing.</p>}
    {isSignedIn && access.isPending && <p role="status">Checking cloud availability…</p>}
    {isSignedIn && access.error && <p role="status">{message(access.error)} <button type="button" onClick={() => void access.refetch()}>Check again</button></p>}
    {access.data && <>
      <p>{access.data.remaining ? access.data.remaining + ' free cloud ' + (access.data.remaining === 1 ? 'export' : 'exports') + ' available today.' : 'Today’s free cloud allowance has been used.'}</p>
      {reason && <p>{reason}</p>}
      {handoff && <p>Episode packs carry over trims, horizontal crop and compatible caption text. Use Cloud Export to preserve the full edit.</p>}
      {asset && !handoff && <p>Episode Studio needs clips from 1 to 90 seconds each.</p>}
      <div className="vs-cloud-actions">
        <button type="button" disabled={Boolean(reason || action || running || !access.data.remaining)} onClick={() => void submit('render')}>Queue cloud export</button>
        <button type="button" disabled={!handoff || Boolean(action)} onClick={() => void submit('episode')}>Upload and open Episode Studio <ArrowUpRight size={14} /></button>
      </div>
    </>}
    {action && <div className="vs-export-progress" role="status"><span>{action}</span>
      {progress !== null && <><small>{progress}%</small><progress value={progress} max={100} /></>}
    </div>}
    {action === 'Uploading source' && <button type="button" onClick={() => operation.current?.abort()}>Pause upload</button>}
    {error && <p className="vs-error" role="alert">{error}</p>}
    {current && render && <div className="vs-cloud-result">
      <p role="status">{render.status === 'PENDING' ? 'Queued' : render.status === 'PROCESSING' ? 'Rendering' : render.status === 'COMPLETED' ? 'Export ready' : render.status === 'FAILED' ? 'Export failed' : 'Export canceled'}</p>
      {running && <><progress value={render.progress} max={100} aria-label="Cloud render progress" /><button type="button" disabled={Boolean(action)} onClick={() => void useRender('cancel')}>Cancel cloud render</button></>}
      {render.error && <p className="vs-error">{render.error}</p>}
      {status.error && <p role="status">{message(status.error)} <button type="button" onClick={() => void status.refetch()}>Refresh status</button></p>}
      {render.outputs?.map(({ name }) => <button key={name} type="button" disabled={Boolean(action)} onClick={() => void useRender('download', name)}><Download size={15} /> Download {name}</button>)}
      <Link to={detailsUrl(current)} target="_blank" rel="noopener noreferrer">View render in Episode Studio <ArrowUpRight size={14} /></Link>
    </div>}
  </section>;
}
