import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ArrowLeft, CircleHelp, Download, Film, FolderOpen, Grid2X2, PanelRight, Plus, Redo2, Undo2, Upload, X } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { useStudioEntitlements } from '../config/features';
import { ExportDialog } from './ExportDialog';
import type { CloudSession } from './CloudExport';
import { Inspector, TOOLS, type Tool } from './Inspector';
import { Timeline } from './Timeline';
import { useTimelineHistory } from './history';
import { createPlayback } from './playback';
import { MIN_CLIP, SECOND, atTime, clamp, parseCaptions, ratioFor, segmentsFor, sourceTime, type Asset, type Clip } from './recipe';
import type { ExportKind } from './protocol';
import { createMediaClient } from './workerClient';
import './studio.css';

const ALL_TOOLS = Object.keys(TOOLS) as Tool[];
const aliases: Record<string, Tool> = {
  cut: 'trim', split: 'trim', 'resize-for-reels': 'frame', resize: 'frame', crop: 'frame', rotate: 'frame',
  convert: 'compress', gif: 'compress', 'capture-frame': 'compress', 'extract-audio': 'audio', watermark: 'text',
};
const LIMIT = 16;

export default function VideoStudio() {
  const [params, setParams] = useSearchParams();
  const rawTool = params.get('tool') ?? 'trim';
  const tool = Object.hasOwn(TOOLS, rawTool) ? rawTool as Tool : Object.hasOwn(aliases, rawTool) ? aliases[rawTool] : 'trim';
  const [player] = useState(createPlayback);
  const entitlement = useStudioEntitlements();
  const { recipe, edit, undo, redo, canUndo, canRedo, end } = useTimelineHistory();
  const [assets, setAssets] = useState<Map<string, Asset>>(() => new Map());
  const [selectedId, setSelectedId] = useState('');
  const [drawer, showDrawer] = useState(() => params.has('tool') || !window.matchMedia('(max-width: 650px)').matches);
  const [guides, setGuides] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [help, setHelp] = useState(false);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState('');
  const [exporting, setExporting] = useState<{ format: ExportKind; small: boolean; time: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const captions = useRef<HTMLInputElement>(null);
  const cloudSession = useRef<CloudSession>(new Map());
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const importClient = useRef<ReturnType<typeof createMediaClient> | undefined>(undefined);
  const seekClient = useRef<ReturnType<typeof createMediaClient> | undefined>(undefined);
  const dragDepth = useRef(0);
  const sequence = useMemo(() => segmentsFor(recipe.clips), [recipe.clips]);
  const allAssets = useMemo(() => [...assets.values()], [assets]);
  const selected = sequence.find(({ clip }) => clip.id === selectedId) ?? sequence[0];
  const selectedAsset = selected ? assets.get(selected.clip.assetId) : undefined;
  const primary = sequence[0] ? assets.get(sequence[0].clip.assetId) : undefined;
  const hasVideo = Boolean(sequence.length);
  const ratio = ratioFor(recipe, primary?.info);
  const reels = rawTool === 'resize-for-reels' || params.get('aspect') === '9:16';

  useLayoutEffect(() => {
    if (!video.current || !canvas.current) return;
    return player.attach(video.current, canvas.current, setNotice);
  }, [player]);
  useLayoutEffect(() => player.configure(recipe, assets), [player, recipe, assets]);
  useEffect(() => () => { importClient.current?.dispose(); seekClient.current?.dispose(); }, []);

  async function addFiles(files: File[]) {
    if (!files.length || importClient.current) return;
    const remaining = Math.max(0, LIMIT - assets.size);
    if (!remaining) { setNotice('A sequence can reference up to 16 local source files.'); return; }
    const client = createMediaClient();
    importClient.current = client;
    const added: Asset[] = [];
    const errors: string[] = [];
    setImporting(true);
    setNotice('');
    try {
      for (const file of files.slice(0, remaining)) {
        try {
          const { info } = await client.request({ kind: 'inspect', file });
          if (info.duration < MIN_CLIP) throw new Error('The source has no usable video duration.');
          added.push({ id: crypto.randomUUID(), file, info });
        } catch (error) {
          if (error instanceof Error && error.name === 'AbortError') return;
          errors.push(file.name + ' could not be opened.');
        }
      }
      if (added.length) {
        setAssets((existing) => new Map([...existing, ...added.map((asset) => [asset.id, asset] as const)]));
        const clips = added.map(({ id, info }) => ({ id: crypto.randomUUID(), assetId: id, in: 0, out: info.duration, speed: 1 }));
        setSelectedId(clips[0].id);
        edit((current) => ({
          ...current,
          title: current.clips.length || current.title !== 'Untitled sequence' ? current.title : added[0].file.name.replace(/\.[^.]+$/, ''),
          clips: [...current.clips, ...clips],
          framing: reels && !current.clips.length ? { ...current.framing, aspect: '9:16' } : current.framing,
        }));
      }
      if (files.length > remaining) errors.push('A sequence can reference up to 16 local sources.');
      if (added.some(({ info }) => info.hdr)) errors.push('HDR footage can be previewed when supported. Local picture exports require SDR.');
      setNotice(errors.join(' '));
    } finally {
      client.dispose();
      if (importClient.current === client) importClient.current = undefined;
      setImporting(false);
    }
  }

  const changeClip = useCallback((patch: Partial<Clip>) => {
    if (!selected || !selectedAsset) return;
    edit((current) => {
      const original = current.clips.find(({ id }) => id === selected.clip.id);
      if (!original) return current;
      const next = { ...original, ...patch };
      next.in = clamp(next.in, 0, Math.max(0, next.out - MIN_CLIP));
      next.out = clamp(next.out, next.in + MIN_CLIP, selectedAsset.info.duration);
      if (next.in === original.in && next.out === original.out && next.speed === original.speed) return current;
      return { ...current, clips: current.clips.map((clip) => clip.id === original.id ? next : clip) };
    });
  }, [edit, selected, selectedAsset]);

  const split = useCallback(() => {
    if (!entitlement('videoTrim').allowed) return;
    const now = player.getTime();
    const segment = atTime(sequence, now);
    if (!segment) return;
    const cut = sourceTime(segment, now);
    if (cut - segment.clip.in < MIN_CLIP || segment.clip.out - cut < MIN_CLIP) return;
    player.pause();
    const id = crypto.randomUUID();
    edit((current) => ({
      ...current, clips: current.clips.flatMap((clip) => clip.id === segment.clip.id
        ? [{ ...clip, out: cut }, { ...clip, id, in: cut }] : [clip]),
    }));
    setSelectedId(id);
  }, [edit, entitlement, player, sequence]);

  const remove = useCallback(() => {
    if (!selected || !entitlement('videoTrim').allowed) return;
    player.pause();
    edit((current) => ({ ...current, clips: current.clips.filter(({ id }) => id !== selected.clip.id) }));
  }, [edit, entitlement, player, selected]);

  const move = (direction: -1 | 1) => {
    if (!selected) return;
    edit((current) => {
      const index = current.clips.findIndex(({ id }) => id === selected.clip.id);
      const destination = index + direction;
      if (index < 0 || destination < 0 || destination >= current.clips.length) return current;
      const clips = [...current.clips];
      [clips[index], clips[destination]] = [clips[destination], clips[index]];
      return { ...current, clips };
    });
  };

  const step = useCallback(async (direction: -1 | 1) => {
    player.pause();
    seekClient.current?.dispose();
    const time = player.getTime();
    const segment = atTime(sequence, time);
    const asset = segment && assets.get(segment.clip.assetId);
    if (!segment || !asset) return;
    const client = createMediaClient();
    seekClient.current = client;
    try {
      const result = await client.request({ kind: 'step', asset, time: sourceTime(segment, time), direction });
      if (player.getTime() !== time) return;
      const next = segment.start + Math.round((result.time - segment.clip.in) / segment.clip.speed);
      if (direction < 0 && time === segment.start && segment.start > 0) {
        const previous = atTime(sequence, segment.start - 1)!;
        const previousAsset = assets.get(previous.clip.assetId);
        if (!previousAsset) return;
        const frame = await client.request({ kind: 'step', asset: previousAsset, time: previous.clip.out - 1, direction: 0 });
        if (player.getTime() === time) player.seek(Math.max(previous.start, previous.start + Math.round((frame.time - previous.clip.in) / previous.clip.speed)));
      } else if (direction > 0 && next <= time && segment.end < sequence.at(-1)!.end) player.seek(segment.end);
      else player.seek(clamp(next, segment.start, segment.end));
    } catch (error) {
      if (error instanceof Error && error.name !== 'AbortError') player.seek(time + direction * SECOND / 30);
    } finally {
      client.dispose();
      if (seekClient.current === client) seekClient.current = undefined;
    }
  }, [assets, player, sequence]);

  const mark = useCallback((side: 'in' | 'out') => {
    if (!selected || !entitlement('videoTrim').allowed) return;
    const time = player.getTime();
    if (time < selected.start || time > selected.end) { setNotice('Move the playhead into the selected clip to set a trim point.'); return; }
    changeClip({ [side]: side === 'out' && time === selected.end ? selected.clip.out : sourceTime(selected, time) });
  }, [changeClip, entitlement, player, selected]);

  async function snap(side: 'in' | 'out') {
    if (!selected || !selectedAsset) return;
    seekClient.current?.dispose();
    const client = createMediaClient();
    seekClient.current = client;
    try {
      const result = await client.request({ kind: 'keyframe', asset: selectedAsset, time: selected.clip[side] });
      if (side === 'out' && result.time <= selected.clip.in || side === 'in' && result.time >= selected.clip.out) {
        setNotice('No nearby keyframe leaves a usable clip. Use Precise Export for these trim points.');
        return;
      }
      changeClip({ [side]: result.time });
    } catch (error) {
      if (error instanceof Error && error.name !== 'AbortError') setNotice(error.message);
    } finally {
      client.dispose();
      if (seekClient.current === client) seekClient.current = undefined;
    }
  }

  function showExport(format: ExportKind = 'mp4', small = false) {
    player.pause();
    setExporting({ format, small, time: player.getTime() });
  }

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (exporting || event.defaultPrevented || (event.target as HTMLElement).closest('input, textarea, select, [contenteditable], dialog')) return;
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && (key === 'z' || key === 'y')) {
        event.preventDefault();
        if (key === 'y' || event.shiftKey) redo(); else undo();
      } else if (!event.altKey && !event.ctrlKey && !event.metaKey) {
        if (key === ' ' && !(event.target as HTMLElement).closest('button, a')) { event.preventDefault(); player.toggle(); }
        else if (key === 'arrowleft' || key === 'arrowright') { event.preventDefault(); void step(key === 'arrowleft' ? -1 : 1); }
        else if (key === 's') split();
        else if (key === 'i') mark('in');
        else if (key === 'o') mark('out');
        else if (key === 'delete') remove();
        else if (key === 'escape') setHelp(false);
      }
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [exporting, mark, player, redo, remove, split, step, undo]);

  const toolAccess = entitlement(TOOLS[tool].feature);
  return <main className="vs-studio">
    <header className="vs-command">
      <div className="vs-brand"><Link to="/editor" title="Back to editor" aria-label="Back to editor"><ArrowLeft size={18} /></Link><div className="vs-brand-mark"><Film size={19} /></div>
        <div className="vs-project"><span>Video Studio</span><input aria-label="Sequence title" maxLength={90} value={recipe.title} placeholder="Untitled sequence"
          onBlur={end} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }}
          onChange={(event) => { const title = event.currentTarget.value; edit((current) => ({ ...current, title }), 'title'); }} /></div>
      </div>
      <div className="vs-command-history">
        <button title="Undo (Ctrl+Z)" aria-label="Undo" onClick={undo} disabled={!canUndo}><Undo2 size={18} /></button>
        <button title="Redo (Ctrl+Y)" aria-label="Redo" onClick={redo} disabled={!canRedo}><Redo2 size={18} /></button>
      </div>
      <div className="vs-command-actions">
        <button type="button" title="Keyboard shortcuts" aria-label="Keyboard shortcuts" aria-expanded={help} onClick={() => setHelp(!help)}><CircleHelp size={18} /></button>
        <button title="Import video" aria-label="Import video" disabled={importing} onClick={() => input.current?.click()}><FolderOpen size={18} /></button>
        <button title="Toggle inspector" aria-label="Toggle inspector" aria-expanded={drawer} onClick={() => showDrawer(!drawer)}><PanelRight size={18} /></button>
        <button className="vs-primary" disabled={!hasVideo} onClick={() => showExport()}><Download size={17} /> <span>Export</span></button>
      </div>
    </header>
    <div className={'vs-body' + (drawer ? ' vs-drawer-open' : '')}>
      <nav className="vs-rail" aria-label="Video tools">
        {ALL_TOOLS.map((key) => {
          const { label, icon: Icon, feature } = TOOLS[key];
          const access = entitlement(feature);
          return <button key={key} title={label} aria-label={label} aria-pressed={key === tool && drawer}
            disabled={!access.allowed} onClick={() => { const next = new URLSearchParams(params); next.set('tool', key); setParams(next, { replace: true }); showDrawer(true); }}>
            <Icon size={20} />{access.badge && <span className="vs-pro">PRO</span>}
          </button>;
        })}
        <Link className="vs-legacy" to="/editor/video?mode=legacy" title="Classic video tools"><Film size={17} /><span>Classic</span></Link>
      </nav>
      <section className="vs-stage" aria-label="Video preview" onDragEnter={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault(); dragDepth.current++; setDragging(true);
      }} onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }} onDragLeave={(event) => {
        event.preventDefault(); dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false);
      }} onDrop={(event) => {
        event.preventDefault(); dragDepth.current = 0; setDragging(false); void addFiles([...event.dataTransfer.files]);
      }}>
        <div className="vs-stage-bar"><span><i /> PROGRAM MONITOR</span>
          <div>{hasVideo && <span className="vs-stage-format">{recipe.framing.aspect === 'source' ? 'Source aspect' : recipe.framing.aspect}</span>}
            <button title="Toggle framing guides" aria-label="Toggle framing guides" aria-pressed={guides} onClick={() => setGuides(!guides)}><Grid2X2 size={16} /></button></div></div>
        <div className="vs-stage-inner">
          <div className={'vs-view-frame' + (hasVideo ? '' : ' vs-hidden-frame')} style={{ '--vs-ratio': ratio } as CSSProperties}>
            <video ref={video} playsInline preload="auto" aria-hidden="true" tabIndex={-1} />
            <canvas ref={canvas} aria-label="Edited video preview" role="img" />
            {guides && <div className="vs-guides" aria-hidden="true"><i /><i /><i /><i /></div>}
          </div>
          {!hasVideo && <div className="vs-empty">
            <div className="vs-empty-icon"><Film size={30} strokeWidth={1.5} /></div>
            <h1>Start with a video</h1><p>Drop your footage here to cut, frame, and export it.</p>
            <button className="vs-primary" disabled={importing} onClick={() => input.current?.click()}><Plus size={18} /> Open video</button>
            <small>MP4, MOV, WebM, MKV · Files stay on this device</small>
          </div>}
          {dragging && <div className="vs-drop"><Upload size={29} /><strong>Drop videos to add to the timeline</strong></div>}
          {help && <aside className="vs-help"><strong>Keyboard shortcuts</strong>
            <dl><dt>Play or pause</dt><dd>Space</dd><dt>Frame step</dt><dd>← / →</dd><dt>Split at playhead</dt><dd>S</dd><dt>Set In / Out</dt><dd>I / O</dd><dt>Undo / redo</dt><dd>Ctrl or ⌘ + Z / Y</dd></dl></aside>}
        </div>
        <div className="vs-stage-status" role="status"><span>{importing ? 'Reading source metadata…' : notice || (hasVideo ? 'Local preview' : 'Ready to import')}</span>{notice && <button onClick={() => setNotice('')} aria-label="Dismiss message"><X size={14} /></button>}</div>
      </section>
      {drawer && (toolAccess.allowed ? <Inspector tool={tool} recipe={recipe} segment={selected} asset={selectedAsset} edit={edit} end={end}
        changeClip={changeClip} moveClip={move} mark={mark} snap={(side) => void snap(side)} captionsFile={() => captions.current?.click()}
        exportFor={showExport} close={() => showDrawer(false)} /> : <aside className="vs-inspector"><p className="vs-muted">This tool requires Pro.</p></aside>)}
      <Timeline player={player} sequence={sequence} selected={selected?.clip.id} select={setSelectedId} split={split} remove={remove} step={(direction) => void step(direction)} />
    </div>
    <input ref={input} type="file" accept="video/*,.mp4,.mov,.webm,.mkv,.m4v" multiple hidden onChange={(event) => {
      const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ''; void addFiles(files);
    }} />
    <input ref={captions} type="file" accept=".srt,.vtt" hidden onChange={async (event) => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (!file || !entitlement('videoCaptions').allowed) return;
      if (file.size > 1024 * 1024) { setNotice('Choose an SRT or WebVTT file under 1 MB.'); return; }
      try {
        const cues = parseCaptions(await file.text());
        if (!cues.length) { setNotice('No valid caption cues were found.'); return; }
        edit((current) => ({ ...current, captions: cues }));
        setNotice('Imported ' + cues.length + ' caption cues.');
      } catch { setNotice('The caption file could not be read.'); }
    }} />
    {exporting && <ExportDialog initialFormat={exporting.format} small={exporting.small} time={exporting.time} recipe={recipe}
      assets={allAssets} selected={selected?.clip.id} allow1080={entitlement('videoExport1080').allowed} cloudSession={cloudSession.current} close={() => setExporting(null)} />}
  </main>;
}
