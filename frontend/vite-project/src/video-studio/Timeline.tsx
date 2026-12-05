import { useEffect, useRef, type PointerEvent } from 'react';
import { ChevronLeft, ChevronRight, Pause, Play, Scissors, SkipBack, SkipForward, Trash2 } from 'lucide-react';
import { SECOND, formatTime, type Segment } from './recipe';
import type { Playback } from './playback';

export function Timeline({ player, sequence, selected, select, split, remove, step }: {
  player: Playback; sequence: Segment[]; selected?: string; select: (id: string) => void;
  split: () => void; remove: () => void; step: (direction: -1 | 1) => void;
}) {
  const elapsed = useRef<HTMLSpanElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const play = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const scrubbing = useRef(false);
  const duration = sequence.at(-1)?.end ?? 0;
  useEffect(() => player.subscribe(({ time, playing }) => {
    if (elapsed.current) elapsed.current.textContent = formatTime(time);
    if (playhead.current) playhead.current.style.left = (duration ? Math.min(100, time / duration * 100) : 0) + '%';
    if (play.current) {
      play.current.dataset.playing = String(playing);
      play.current.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    }
    if (track.current) {
      track.current.setAttribute('aria-valuenow', (time / SECOND).toFixed(2));
      track.current.setAttribute('aria-valuetext', formatTime(time));
    }
  }), [player, duration]);

  function scrub(event: PointerEvent<HTMLDivElement>) {
    const bounds = content.current?.getBoundingClientRect();
    if (bounds && bounds.width) player.seek((event.clientX - bounds.left) / bounds.width * duration, false);
  }

  return <section className="vs-timeline" aria-label="Timeline">
    <div className="vs-transport">
      <div className="vs-transport-edit">
        <button title="Split at playhead (S)" aria-label="Split at playhead" disabled={!duration} onClick={split}><Scissors size={15} /><span>Split</span></button>
        <button title="Cut selected clip" aria-label="Cut selected clip" disabled={!selected} onClick={remove}><Trash2 size={15} /></button>
      </div>
      <div className="vs-transport-play">
        <button title="Go to beginning" aria-label="Go to beginning" disabled={!duration} onClick={() => { player.pause(); player.seek(0); }}><SkipBack size={15} /></button>
        <button title="Previous frame (←)" aria-label="Previous frame" disabled={!duration} onClick={() => step(-1)}><ChevronLeft size={15} /></button>
        <button ref={play} className="vs-play" title="Play or pause (Space)" aria-label="Play" disabled={!duration} onClick={player.toggle}>
          <Play size={16} className="vs-play-icon" fill="currentColor" /><Pause size={16} className="vs-pause-icon" fill="currentColor" />
        </button>
        <button title="Next frame (→)" aria-label="Next frame" disabled={!duration} onClick={() => step(1)}><ChevronRight size={15} /></button>
        <button title="Go to end" aria-label="Go to end" disabled={!duration} onClick={() => { player.pause(); player.seek(duration); }}><SkipForward size={15} /></button>
      </div>
      <div className="vs-time"><span ref={elapsed}>00:00.00</span><span> / {formatTime(duration)}</span></div>
    </div>
    <div className="vs-tracks">
      <div className="vs-track-label"><span>TIME</span><strong>V1</strong></div>
      <div className="vs-track-content" ref={content}>
        <div ref={track} className="vs-ruler" aria-label="Timeline playhead" role="slider" aria-valuemin={0} aria-valuemax={duration / SECOND} aria-valuenow={0}
          tabIndex={duration ? 0 : -1}
          onPointerDown={(event) => {
            if (!duration || event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            scrubbing.current = true;
            player.beginScrub();
            scrub(event);
          }}
          onPointerMove={(event) => { if (scrubbing.current) scrub(event); }}
          onPointerUp={(event) => { if (scrubbing.current) { scrub(event); scrubbing.current = false; player.endScrub(); } }}
          onPointerCancel={() => { scrubbing.current = false; player.endScrub(); }}
          onLostPointerCapture={() => { if (scrubbing.current) { scrubbing.current = false; player.endScrub(); } }}
          onKeyDown={(event) => {
            if (!['Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            if (event.key === 'Home' || event.key === 'End') { player.pause(); player.seek(event.key === 'Home' ? 0 : duration); }
            else step(event.key === 'ArrowLeft' ? -1 : 1);
          }}>
          {Array.from({ length: 9 }, (_, index) => <span key={index} style={{ left: (index * 12.5) + '%' }}>{formatTime(duration * index / 8, duration && duration < 8 * SECOND ? 1 : 0)}</span>)}
        </div>
        <div className="vs-clip-track">
          {sequence.length ? sequence.map(({ clip, start, end }, index) => <button key={clip.id} type="button" className="vs-clip" aria-pressed={selected === clip.id}
            aria-label={'Select clip ' + (index + 1)} style={{ flexGrow: end - start }} onClick={() => { select(clip.id); player.pause(); player.seek(start); }}>
            <span>Clip {String(index + 1).padStart(2, '0')}</span><small>{formatTime(end - start)}{clip.speed !== 1 ? ' · ' + clip.speed + '×' : ''}</small>
          </button>) : <span className="vs-empty-track">Your clips appear here</span>}
        </div>
        {Boolean(duration) && <div className="vs-playhead" ref={playhead} aria-hidden="true" />}
      </div>
    </div>
  </section>;
}
