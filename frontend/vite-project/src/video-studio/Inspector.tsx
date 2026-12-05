import { useId, useState, type ReactNode } from 'react';
import {
  Aperture, Captions, ChevronLeft, ChevronRight, Crop, FlipHorizontal2, FlipVertical2, RotateCcw, RotateCw, ScanLine, Scissors,
  SlidersHorizontal, Type, Volume2, X,
} from 'lucide-react';
import { RATIOS, SECOND, clamp, formatTime, initialRecipe, type Asset, type Clip, type Overlay, type Recipe, type Segment } from './recipe';
import type { FeatureKey } from '../config/features';

export const TOOLS = {
  trim: { label: 'Trim & cut', icon: Scissors, feature: 'videoTrim' },
  frame: { label: 'Frame & rotate', icon: Crop, feature: 'videoFraming' },
  color: { label: 'Color & looks', icon: Aperture, feature: 'videoLooks' },
  audio: { label: 'Audio', icon: Volume2, feature: 'videoAudio' },
  text: { label: 'Text & watermark', icon: Type, feature: 'videoOverlays' },
  captions: { label: 'Captions', icon: Captions, feature: 'videoCaptions' },
  compress: { label: 'Convert & compress', icon: SlidersHorizontal, feature: 'videoConvert' },
} as const satisfies Record<string, { label: string; icon: typeof Scissors; feature: FeatureKey }>;
export type Tool = keyof typeof TOOLS;
export type Edit = (update: (recipe: Recipe) => Recipe, group?: string) => void;

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="vs-field"><span>{label}</span>{children}</label>;
}

function Slider({ title, value, min = 0, max = 1, step = .01, reset = 0, end, onChange }: {
  title: string; value: number; min?: number; max?: number; step?: number; reset?: number; end: () => void; onChange: (value: number) => void;
}) {
  const id = useId();
  return <div className="vs-slider">
    <label htmlFor={id}>{title}</label><output htmlFor={id}>{Math.round(value * 100)}%</output>
    <input id={id} type="range" {...{ min, max, step, value }} onBlur={end} onPointerUp={end} onKeyUp={end}
      onChange={(event) => onChange(Number(event.currentTarget.value))} onDoubleClick={() => { onChange(reset); end(); }} />
  </div>;
}

function ClipTime({ label, time, min, max, set }: { label: string; time: number; min: number; max: number; set: (time: number) => void }) {
  return <Field label={label}><input type="number" key={time} defaultValue={+(time / SECOND).toFixed(6)} min={min / SECOND} max={max / SECOND} step=".001"
    onBlur={(event) => {
      const value = event.currentTarget.valueAsNumber;
      if (Number.isFinite(value)) set(clamp(Math.round(value * SECOND), min, max));
      else event.currentTarget.value = String(time / SECOND);
    }}
    onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }} /></Field>;
}

export function Inspector({ tool, recipe, segment, asset, edit, end, changeClip, moveClip, mark, snap, captionsFile, exportFor, close }: {
  tool: Tool; recipe: Recipe; segment?: Segment; asset?: Asset; edit: Edit; end: () => void;
  changeClip: (patch: Partial<Clip>) => void; moveClip: (direction: -1 | 1) => void; mark: (side: 'in' | 'out') => void;
  snap: (side: 'in' | 'out') => void; captionsFile: () => void; exportFor: (kind: 'mp4' | 'wav' | 'gif' | 'png', small?: boolean) => void;
  close: () => void;
}) {
  const [overlayId, setOverlayId] = useState('');
  const overlay = recipe.overlays.find(({ id }) => id === overlayId) ?? recipe.overlays.at(-1);
  const patchOverlay = (patch: Partial<Overlay>, group?: string) => edit((current) => ({
    ...current, overlays: current.overlays.map((layer) => layer.id === overlay?.id ? { ...layer, ...patch } : layer),
  }), group);
  const frame = (patch: Partial<Recipe['framing']>, group?: string) => edit((current) => ({ ...current, framing: { ...current.framing, ...patch } }), group);
  const grade = (patch: Partial<Recipe['grade']>, group?: string) => edit((current) => ({ ...current, grade: { ...current.grade, ...patch } }), group);
  const caption = (patch: Partial<Recipe['captionStyle']>, group?: string) => edit((current) => ({ ...current, captionStyle: { ...current.captionStyle, ...patch } }), group);
  const audio = (patch: Partial<Recipe['audio']>, group?: string) => edit((current) => ({ ...current, audio: { ...current.audio, ...patch } }), group);

  return <aside className="vs-inspector" aria-label="Inspector">
    <header><div><span className="vs-eyebrow">INSPECTOR</span><h2>{TOOLS[tool].label}</h2></div><button className="vs-close-inspector" title="Close inspector" aria-label="Close inspector" onClick={close}><X size={17} /></button></header>
    <div className="vs-inspector-body">
      {tool === 'trim' && (segment && asset ? <>
        <div className="vs-source"><strong>{asset.file.name}</strong><span>{asset.info.width} × {asset.info.height} · {formatTime(asset.info.duration)}</span></div>
        <div className="vs-pair">
          <ClipTime label="Source in (s)" time={segment.clip.in} min={0} max={segment.clip.out - 1000} set={(value) => changeClip({ in: value })} />
          <ClipTime label="Source out (s)" time={segment.clip.out} min={segment.clip.in + 1000} max={asset.info.duration} set={(value) => changeClip({ out: value })} />
        </div>
        <div className="vs-pair"><button onClick={() => mark('in')}>Set In</button><button onClick={() => mark('out')}>Set Out</button></div>
        <div className="vs-pair"><button title="Snap start to nearest keyframe" onClick={() => snap('in')}>Snap In</button><button title="Snap end to nearest keyframe" onClick={() => snap('out')}>Snap Out</button></div>
        <Field label="Playback speed">
          <select value={segment.clip.speed} onChange={(event) => changeClip({ speed: Number(event.currentTarget.value) })}>
            {[.25, .5, .75, 1, 1.25, 1.5, 2, 3, 4].map((speed) => <option key={speed} value={speed}>{speed}×{speed === 1 ? ' · Original' : ''}</option>)}
          </select>
        </Field>
        <div className="vs-pair"><button title="Move clip earlier" onClick={() => moveClip(-1)}><ChevronLeft size={15} /> Move left</button><button title="Move clip later" onClick={() => moveClip(1)}>Move right <ChevronRight size={15} /></button></div>
      </> : <p className="vs-muted">Add a video to set trim points and clip speed.</p>)}
      {tool === 'frame' && <>
        <div className="vs-section-title">Aspect ratio</div>
        <div className="vs-ratios">{(Object.keys(RATIOS) as (keyof typeof RATIOS)[]).map((aspect) => <button key={aspect}
          aria-pressed={recipe.framing.aspect === aspect} onClick={() => frame({ aspect })}>{aspect === 'source' ? 'Source' : aspect}</button>)}</div>
        <div className="vs-section-title">Transform <small>{recipe.framing.rotation}°</small></div>
        <div className="vs-transform">
          <button title="Rotate left" aria-label="Rotate left" onClick={() => frame({ rotation: (recipe.framing.rotation + 270) % 360 })}><RotateCcw size={17} /></button>
          <button title="Rotate right" aria-label="Rotate right" onClick={() => frame({ rotation: (recipe.framing.rotation + 90) % 360 })}><RotateCw size={17} /></button>
          <button title="Flip horizontally" aria-label="Flip horizontally" aria-pressed={recipe.framing.flipX} onClick={() => frame({ flipX: !recipe.framing.flipX })}><FlipHorizontal2 size={17} /></button>
          <button title="Flip vertically" aria-label="Flip vertically" aria-pressed={recipe.framing.flipY} onClick={() => frame({ flipY: !recipe.framing.flipY })}><FlipVertical2 size={17} /></button>
        </div>
        <Slider title="Pan X" min={-1} value={recipe.framing.x} end={end} onChange={(x) => frame({ x }, 'pan x')} />
        <Slider title="Pan Y" min={-1} value={recipe.framing.y} end={end} onChange={(y) => frame({ y }, 'pan y')} />
        <button className="vs-wide" onClick={() => frame(initialRecipe.framing)}>Reset framing</button>
      </>}
      {tool === 'color' && <>
        <Slider title="Brightness" min={-.5} max={.5} value={recipe.grade.brightness} end={end} onChange={(brightness) => grade({ brightness }, 'brightness')} />
        <Slider title="Contrast" min={-.75} max={.75} value={recipe.grade.contrast} end={end} onChange={(contrast) => grade({ contrast }, 'contrast')} />
        <Slider title="Saturation" min={-1} value={recipe.grade.saturation} end={end} onChange={(saturation) => grade({ saturation }, 'saturation')} />
        <Field label="Film LUT"><select value={recipe.grade.look} onChange={(event) => grade({ look: event.currentTarget.value as Recipe['grade']['look'] })}>
          <option value="none">Original</option><option value="cinema">Cinema</option><option value="warm">Warm editorial</option><option value="mono">Silver monochrome</option>
        </select></Field>
        {recipe.grade.look !== 'none' && <Slider title="Look intensity" reset={1} value={recipe.grade.intensity} end={end} onChange={(intensity) => grade({ intensity }, 'look intensity')} />}
        <button className="vs-wide" onClick={() => grade(initialRecipe.grade)}>Reset color</button>
      </>}
      {tool === 'audio' && <>
        <label className="vs-toggle">Mute source audio<input type="checkbox" checked={recipe.audio.muted} onChange={(event) => audio({ muted: event.currentTarget.checked })} /></label>
        <Slider title="Volume" value={recipe.audio.volume} reset={1} end={end} onChange={(volume) => audio({ volume }, 'volume')} />
        <button className="vs-wide" disabled={!recipe.clips.length} onClick={() => exportFor('wav')}>Extract audio as WAV</button>
      </>}
      {tool === 'text' && <>
        <div className="vs-pair">{(['Title', 'Watermark'] as const).map((kind) => <button key={kind} disabled={recipe.overlays.length >= 8} onClick={() => {
          const layer: Overlay = { id: crypto.randomUUID(), text: kind, x: kind === 'Title' ? .5 : .82, y: kind === 'Title' ? .24 : .90, size: kind === 'Title' ? 8 : 4, color: '#ffffff', opacity: kind === 'Title' ? 1 : .65, background: false };
          setOverlayId(layer.id);
          edit((current) => ({ ...current, overlays: [...current.overlays, layer] }));
        }}>Add {kind.toLowerCase()}</button>)}</div>
        {overlay && <>
          <Field label="Layer"><select value={overlay.id} onChange={(event) => setOverlayId(event.currentTarget.value)}>
            {recipe.overlays.map((layer, index) => <option key={layer.id} value={layer.id}>{layer.text || 'Layer ' + (index + 1)}</option>)}
          </select></Field>
          <Field label="Text"><textarea value={overlay.text} maxLength={256} onBlur={end}
            onChange={(event) => patchOverlay({ text: event.currentTarget.value }, 'overlay text')} /></Field>
          <Field label="Text color"><input type="color" value={overlay.color} onBlur={end} onChange={(event) => patchOverlay({ color: event.currentTarget.value }, 'overlay color')} /></Field>
          <Slider title="Size" min={.02} max={.18} value={overlay.size / 100} reset={.08} end={end} onChange={(size) => patchOverlay({ size: size * 100 }, 'overlay size')} />
          <Slider title="X position" min={.1} max={.9} value={overlay.x} reset={.5} end={end} onChange={(x) => patchOverlay({ x }, 'overlay x')} />
          <Slider title="Y position" min={.08} max={.92} value={overlay.y} reset={.24} end={end} onChange={(y) => patchOverlay({ y }, 'overlay y')} />
          <Slider title="Opacity" value={overlay.opacity} reset={1} end={end} onChange={(opacity) => patchOverlay({ opacity }, 'overlay opacity')} />
          <label className="vs-toggle">Text background<input type="checkbox" checked={overlay.background} onChange={(event) => patchOverlay({ background: event.currentTarget.checked })} /></label>
          <button className="vs-wide" onClick={() => edit((current) => ({ ...current, overlays: current.overlays.filter(({ id }) => id !== overlay.id) }))}>Remove layer</button>
        </>}
      </>}
      {tool === 'captions' && <>
        <button className="vs-wide" onClick={captionsFile}>Import SRT or WebVTT</button>
        <p className="vs-muted">{recipe.captions.length ? recipe.captions.length + ' cues · sequence time' : 'Imported cues follow sequence time and render into your video.'}</p>
        <Slider title="Caption size" min={.02} max={.12} value={recipe.captionStyle.size / 100} reset={.05} end={end} onChange={(size) => caption({ size: size * 100 }, 'caption size')} />
        <Field label="Caption color"><input type="color" value={recipe.captionStyle.color} onBlur={end} onChange={(event) => caption({ color: event.currentTarget.value }, 'caption color')} /></Field>
        <label className="vs-toggle">Caption background<input type="checkbox" checked={recipe.captionStyle.background} onChange={(event) => caption({ background: event.currentTarget.checked })} /></label>
        {Boolean(recipe.captions.length) && <button className="vs-wide" onClick={() => edit((current) => ({ ...current, captions: [] }))}>Clear captions</button>}
      </>}
      {tool === 'compress' && <div className="vs-quick">
        <button disabled={!recipe.clips.length} onClick={() => exportFor('mp4', true)}><SlidersHorizontal size={17} /><span><strong>Compress video</strong><small>Smaller MP4 preset</small></span></button>
        <button disabled={!recipe.clips.length} onClick={() => exportFor('mp4')}><ScanLine size={17} /><span><strong>Convert video</strong><small>MP4 or WebM</small></span></button>
        <button disabled={!recipe.clips.length} onClick={() => exportFor('png')}><Aperture size={17} /><span><strong>Capture frame</strong><small>PNG at playhead</small></span></button>
        <button disabled={!recipe.clips.length} onClick={() => exportFor('gif')}><Crop size={17} /><span><strong>Make a GIF</strong><small>Up to six seconds</small></span></button>
      </div>}
    </div>
  </aside>;
}
