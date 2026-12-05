import { useEffect, useRef, useState } from 'react';
import { Check, Download, Film, HardDriveDownload, X, Zap } from 'lucide-react';
import { SECOND, formatTime, outputDimensions, ratioFor, segmentsFor, type Asset, type Recipe } from './recipe';
import type { ExportKind, ExportOptions } from './protocol';
import { createMediaClient, type MediaClient } from './workerClient';
import { CloudExport, type CloudSession } from './CloudExport';

type Picker = (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
const formats: Record<ExportKind, string> = { mp4: 'MP4 · H.264 / AAC', webm: 'WebM', png: 'PNG · Current frame', gif: 'GIF · Short loop', wav: 'WAV · Audio only' };
type Progress = { phase: string; fraction?: number };

function forClip(recipe: Recipe, id?: string) {
  const entry = segmentsFor(recipe.clips).find(({ clip }) => clip.id === id);
  if (!entry) return { recipe, offset: 0 };
  return {
    offset: entry.start,
    recipe: {
      ...recipe, clips: [entry.clip],
      captions: recipe.captions.filter(({ start, end }) => end > entry.start && start < entry.end)
        .map((cue) => ({ ...cue, start: Math.max(0, cue.start - entry.start), end: Math.min(entry.end, cue.end) - entry.start })),
    },
  };
}

export function ExportDialog({ initialFormat, small, recipe, assets, selected, time, allow1080, cloudSession, close }: {
  initialFormat: ExportKind; small: boolean; recipe: Recipe; assets: Asset[]; selected?: string; time: number; allow1080: boolean;
  cloudSession: CloudSession; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const active = useRef<MediaClient | undefined>(undefined);
  const pending = useRef<AbortController | undefined>(undefined);
  const urlRef = useRef('');
  const [format, setFormat] = useState(initialFormat);
  const [mode, setMode] = useState<ExportOptions['mode']>('precise');
  const [resolution, setResolution] = useState<ExportOptions['resolution']>(small || !allow1080 ? 720 : 1080);
  const [preset, setPreset] = useState<ExportOptions['preset']>(small ? 'small' : 'balanced');
  const [scope, setScope] = useState<'sequence' | 'clip'>(initialFormat === 'gif' && selected ? 'clip' : 'sequence');
  const [progress, setProgress] = useState<Progress | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [download, setDownload] = useState('');
  const [cloud, setCloud] = useState(false);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [eligibility, setEligibility] = useState<{ allowed: boolean; reason?: string } | null>(null);
  const selection = forClip(recipe, scope === 'clip' ? selected : undefined);
  const total = segmentsFor(selection.recipe.clips).at(-1)?.end ?? 0;
  const primary = assets.find(({ id }) => id === selection.recipe.clips[0]?.assetId);
  const size = outputDimensions(ratioFor(selection.recipe, primary?.info), resolution);
  const video = format === 'mp4' || format === 'webm';
  const exportMode = video ? mode : 'precise';
  const gifTooLong = format === 'gif' && total > 6 * SECOND;
  const picker = (window as Window & { showSaveFilePicker?: Picker }).showSaveFilePicker;
  const safeTitle = recipe.title.trim().replace(/[^\p{L}\p{N}._ -]/gu, '-').slice(0, 90) || 'Pixeled video';
  const filename = safeTitle + '.' + format;
  const options: ExportOptions = { format, mode: exportMode, resolution, preset, time: Math.max(0, Math.min(total - 1, time - selection.offset)) };

  useEffect(() => {
    dialog.current?.showModal();
    return () => {
      pending.current?.abort();
      active.current?.dispose();
      active.current = undefined;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    };
  }, []);

  useEffect(() => {
    if (exportMode !== 'lossless') return;
    let client: MediaClient | undefined;
    const timer = window.setTimeout(() => {
      client = createMediaClient();
      const selection = forClip(recipe, scope === 'clip' ? selected : undefined);
      void client.request({ kind: 'check', recipe: selection.recipe, assets, options: { format, mode: 'lossless', time: 0, preset: 'balanced', resolution: 1080 } })
        .then(({ allowed, reason }) => setEligibility({ allowed, reason }))
        .catch((error: Error) => {
          if (error.name !== 'AbortError') setEligibility({ allowed: false, reason: error.message });
        })
        .finally(() => client?.dispose());
    }, 80);
    return () => { clearTimeout(timer); client?.dispose(); };
  }, [assets, recipe, format, scope, selected, exportMode]);

  async function run(toDisk = false) {
    if (pending.current) return;
    const run = new AbortController();
    pending.current = run;
    setError('');
    setStatus('');
    setDownload('');
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = '';
    let client: MediaClient | undefined;
    try {
      setProgress({ phase: toDisk ? 'Choose save location' : 'Preparing export', fraction: toDisk ? undefined : 0 });
      const fileHandle = toDisk && picker ? await picker.call(window, { suggestedName: filename }) : undefined;
      run.signal.throwIfAborted();
      client = createMediaClient();
      active.current = client;
      setProgress({ phase: 'Preparing export', fraction: 0 });
      const { blob } = await client.request({ kind: 'export', recipe: selection.recipe, assets, options: { ...options, fileHandle } },
        (phase, fraction) => setProgress({ phase, fraction }));
      if (blob) {
        const url = URL.createObjectURL(blob);
        urlRef.current = url;
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.click();
        setDownload(url);
      }
      setStatus(blob ? 'Export ready · ' + (blob.size / (1024 * 1024)).toFixed(2) + ' MB' : 'Saved to disk');
    } catch (error) {
      if (error instanceof Error && error.name !== 'AbortError') setError(error.message);
    } finally {
      client?.dispose();
      if (active.current === client) active.current = undefined;
      if (pending.current === run) pending.current = undefined;
      setProgress(null);
    }
  }

  function cancel() {
    pending.current?.abort();
    active.current?.dispose();
    setStatus('Export canceled');
  }

  const busy = Boolean(progress);
  const blocked = busy || cloudBusy || gifTooLong || (exportMode === 'lossless' && !eligibility?.allowed);
  return <dialog ref={dialog} className="vs-export" onCancel={(event) => { event.preventDefault(); if (busy) cancel(); else if (!cloudBusy) close(); }}
    onClick={(event) => { if (event.target === dialog.current && !busy && !cloudBusy) close(); }}>
    <div className="vs-export-panel">
      <header><div><span className="vs-eyebrow">LOCAL EXPORT</span><h2>Export sequence</h2></div>
        <button type="button" title="Close export" aria-label="Close export" onClick={close} disabled={busy || cloudBusy}><X size={20} /></button>
      </header>
      <fieldset disabled={busy || cloudBusy}>
        <div className="vs-pair">
          <label className="vs-field"><span>Format</span><select value={format} onChange={(event) => {
            setFormat(event.currentTarget.value as ExportKind); setEligibility(null); setStatus(''); setDownload(''); setError('');
          }}>{Object.entries(formats).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label className="vs-field"><span>Range</span><select value={scope} onChange={(event) => {
            setScope(event.currentTarget.value as typeof scope); setEligibility(null); setStatus(''); setDownload(''); setError('');
          }}><option value="sequence">Entire sequence</option>{selected && <option value="clip">Selected clip</option>}</select></label>
        </div>
        {video && <div className="vs-mode">
          <button aria-pressed={mode === 'precise'} onClick={() => { setMode('precise'); setEligibility(null); }}><Film size={17} /> Precise Export</button>
          <button aria-pressed={mode === 'lossless'} onClick={() => setMode('lossless')}><Zap size={17} /> Lossless Fast Export</button>
        </div>}
        {video && mode === 'lossless' && <div className={'vs-export-note' + (eligibility?.allowed ? ' vs-positive' : '')} role="status">
          {eligibility?.allowed ? <><Check size={16} /> Source packets will be copied without re-encoding.</> : eligibility?.reason || 'Checking codecs, cuts, and packet boundaries…'}
        </div>}
        {((video && mode === 'precise') || format === 'png') && <div className="vs-pair">
          <label className="vs-field"><span>Resolution</span><select value={resolution} onChange={(event) => setResolution(Number(event.currentTarget.value) as ExportOptions['resolution'])}>
            <option value={480}>480p</option><option value={720}>720p</option>{allow1080 && <option value={1080}>1080p</option>}</select></label>
          {video && <label className="vs-field"><span>Compression</span><select value={preset} onChange={(event) => setPreset(event.currentTarget.value as ExportOptions['preset'])}>
            <option value="quality">High quality</option><option value="balanced">Balanced</option><option value="small">Smaller file</option></select></label>}
        </div>}
      </fieldset>
      <div className="vs-export-summary">
        <span>{format === 'png' ? 'One frame' : formatTime(total)}</span>
        <span>{video && mode === 'precise' || format === 'png' ? size.width + ' × ' + size.height : format === 'gif' ? '10 fps · silent' : format === 'wav' ? '48 kHz · stereo' : 'Source quality'}</span>
        <span>Watermark-free</span>
      </div>
      {gifTooLong && <p className="vs-export-note">Trim the sequence or choose a clip that is six seconds or shorter.</p>}
      {error && <p className="vs-error" role="alert">{error}</p>}
      {progress && <div className="vs-export-progress" role="status">
        <span>{progress.phase}</span><progress max={1} value={progress.fraction} />
        {progress.fraction !== undefined && <small>{Math.floor(progress.fraction * 100)}%</small>}
      </div>}
      {status && <p className="vs-export-note" role="status">{status}{download && <a href={download} download={filename}>Download again</a>}</p>}
      <button className="vs-cloud-toggle" type="button" aria-expanded={cloud} disabled={busy || cloudBusy} onClick={() => setCloud(!cloud)}>
        {cloud ? 'Hide cloud options' : error ? 'Try cloud rendering' : 'Cloud export or Episode Studio'}
      </button>
      {cloud && <CloudExport key={[scope, format, resolution, preset].join(':')} recipe={selection.recipe} assets={assets}
        options={options} session={cloudSession} onBusy={setCloudBusy} />}
      <footer>
        {busy ? <button onClick={cancel}>Cancel export</button> : <>
          {picker && (video || format === 'wav') && <button disabled={blocked} onClick={() => void run(true)}><HardDriveDownload size={17} /> Save to disk</button>}
          <button className="vs-primary" disabled={blocked} onClick={() => void run()}><Download size={17} /> Download {format.toUpperCase()}</button>
        </>}
      </footer>
    </div>
  </dialog>;
}
