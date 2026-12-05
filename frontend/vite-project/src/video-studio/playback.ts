import { createCompositor, type Picture } from './compositor';
import { SECOND, atTime, clamp, ratioFor, segmentsFor, sourceTime, type Asset, type Recipe, type Segment } from './recipe';
import { createMediaClient, type MediaClient } from './workerClient';

type FrameRequest = { asset: Asset; time: number; token: number };

export function createPlayback() {
  let video: HTMLVideoElement | undefined;
  let canvas: HTMLCanvasElement | undefined;
  let compositor: ReturnType<typeof createCompositor> | undefined;
  let recipe: Recipe | undefined;
  let assets: Map<string, Asset> = new Map();
  let segments: Segment[] = [];
  let active: Segment | undefined;
  let input: Asset | undefined;
  let url = '';
  let duration = 0;
  let time = 0;
  let pendingSeek = 0;
  let playing = false;
  let dragging = false;
  let drawHandle = 0;
  let frameHandle = 0;
  let seekHandle = 0;
  let lastPaint: number | undefined;
  let exactImage: ImageBitmap | undefined;
  let mediaClient: MediaClient | undefined;
  let exactToken = 0;
  let requestedFrame: FrameRequest | undefined;
  let decodingFrame = false;
  let reportError: (message: string) => void = () => {};
  const listeners = new Set<(state: { time: number; playing: boolean }) => void>();

  const notify = () => listeners.forEach((listener) => listener({ time, playing }));

  function paint() {
    drawHandle = 0;
    if (!canvas || !compositor || !recipe || !input) return;
    const image = exactImage;
    const media = video;
    if (!image && (!media || media.readyState < 2 || !media.videoWidth)) return;
    const picture: Picture = image
      ? { width: image.width, height: image.height, paint: (ctx, x, y, w, h) => ctx.drawImage(image, x, y, w, h) }
      : { width: media!.videoWidth, height: media!.videoHeight, paint: (ctx, x, y, w, h) => ctx.drawImage(media!, x, y, w, h) };
    const ratio = ratioFor(recipe, assets.get(segments[0]?.clip.assetId)?.info);
    const limit = Math.min(1180, Math.max(360, Math.ceil(Math.max(canvas.clientWidth, canvas.clientHeight) * (window.devicePixelRatio || 1))));
    const width = Math.max(1, Math.round(ratio >= 1 ? limit : limit * ratio));
    const height = Math.max(1, Math.round(ratio >= 1 ? limit / ratio : limit));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    compositor.draw(picture, recipe, time);
  }

  function scheduleDraw() {
    if (!drawHandle) drawHandle = requestAnimationFrame(paint);
  }

  function clearExact() {
    exactToken++;
    requestedFrame = undefined;
    exactImage?.close();
    exactImage = undefined;
  }

  async function decodeExact() {
    if (decodingFrame || !requestedFrame) return;
    const request = requestedFrame;
    requestedFrame = undefined;
    decodingFrame = true;
    try {
      const client = mediaClient ??= createMediaClient();
      const result = await client.request({ kind: 'frame', asset: request.asset, time: request.time, limit: 1180 });
      if (request.token !== exactToken || playing || dragging) result.image.close();
      else {
        exactImage?.close();
        exactImage = result.image;
        scheduleDraw();
      }
    } catch {
      // Native video still presents a usable seek preview if WebCodecs can't decode the track.
    } finally {
      decodingFrame = false;
      if (requestedFrame) void decodeExact();
    }
  }

  function requestExact() {
    if (playing || dragging || !input || !active || typeof OffscreenCanvas !== 'function' || typeof VideoDecoder !== 'function') return;
    requestedFrame = { asset: input, time: sourceTime(active, time), token: ++exactToken };
    void decodeExact();
  }

  function updateAudio() {
    if (!video || !recipe || !active) return;
    video.playbackRate = active.clip.speed;
    video.preservesPitch = false;
    video.muted = recipe.audio.muted;
    video.volume = recipe.audio.volume;
  }

  function startVideo() {
    if (!video || !playing || video.readyState < 1) return;
    const element = video;
    void element.play().catch((error: DOMException) => {
      if (video === element && playing && error.name !== 'AbortError') {
        pause();
        reportError('Playback could not start. Try pressing Play again or open a browser-compatible video.');
      }
    });
  }

  function seekNative() {
    if (!video || video.readyState === 0 || !input) return;
    if (Math.abs(video.currentTime - pendingSeek) > .00001) video.currentTime = pendingSeek;
    else { scheduleDraw(); startVideo(); }
  }

  function loadAt(value: number) {
    const segment = atTime(segments, value);
    active = segment;
    if (!segment || !video) return;
    const asset = assets.get(segment.clip.assetId);
    if (!asset) return;
    pendingSeek = sourceTime(segment, value) / SECOND;
    if (input?.id !== asset.id) {
      if (url) URL.revokeObjectURL(url);
      input = asset;
      url = URL.createObjectURL(asset.file);
      video.src = url;
      video.load();
    } else seekNative();
    updateAudio();
  }

  function queueSeek() {
    if (seekHandle) return;
    seekHandle = requestAnimationFrame(() => {
      seekHandle = 0;
      loadAt(time);
    });
  }

  function seek(value: number, precise = true) {
    clearExact();
    time = clamp(Math.round(value), 0, duration);
    if (precise) {
      if (seekHandle) cancelAnimationFrame(seekHandle);
      seekHandle = 0;
      loadAt(time);
      requestExact();
    } else queueSeek();
    notify();
  }

  function tick(sourceSeconds: number) {
    if (!active || !video || !playing || video.seeking) return;
    const { clip, start, end } = active;
    const source = Math.round(sourceSeconds * SECOND);
    if (source + 1000 >= clip.out) {
      if (end >= duration) {
        pause();
        seek(duration);
      } else seek(end, true);
      return;
    }
    time = clamp(start + Math.round((source - clip.in) / clip.speed), start, end);
    notify();
  }

  function scheduleFrames() {
    if (!video) return;
    if (typeof video.requestVideoFrameCallback === 'function') {
      frameHandle = video.requestVideoFrameCallback((_now, metadata) => {
        tick(metadata.mediaTime);
        if (!video?.seeking) scheduleDraw();
        scheduleFrames();
      });
    } else {
      frameHandle = requestAnimationFrame(() => {
        if (!video) return;
        tick(video.currentTime);
        if (lastPaint !== video.currentTime) {
          lastPaint = video.currentTime;
          scheduleDraw();
        }
        scheduleFrames();
      });
    }
  }

  function pause() {
    playing = false;
    video?.pause();
    notify();
  }

  const onMetadata = () => { seekNative(); updateAudio(); startVideo(); };
  const onSeeked = () => { scheduleDraw(); startVideo(); };
  const onEnded = () => {
    if (!playing || !active) return;
    if (active.end < duration) seek(active.end);
    else { pause(); seek(duration); }
  };
  const onError = () => {
    pause();
    reportError('This browser could not play the source directly. Frame stepping and export depend on local codec support.');
    requestExact();
  };

  return {
    attach(element: HTMLVideoElement, surface: HTMLCanvasElement, error: typeof reportError) {
      video = element;
      canvas = surface;
      reportError = error;
      compositor = createCompositor(surface);
      element.addEventListener('loadedmetadata', onMetadata);
      element.addEventListener('loadeddata', onSeeked);
      element.addEventListener('seeked', onSeeked);
      element.addEventListener('ended', onEnded);
      element.addEventListener('error', onError);
      const resize = new ResizeObserver(scheduleDraw);
      resize.observe(surface);
      scheduleFrames();
      return () => {
        resize.disconnect();
        element.removeEventListener('loadedmetadata', onMetadata);
        element.removeEventListener('loadeddata', onSeeked);
        element.removeEventListener('seeked', onSeeked);
        element.removeEventListener('ended', onEnded);
        element.removeEventListener('error', onError);
        if (typeof element.cancelVideoFrameCallback === 'function') element.cancelVideoFrameCallback(frameHandle);
        else cancelAnimationFrame(frameHandle);
        cancelAnimationFrame(drawHandle);
        cancelAnimationFrame(seekHandle);
        drawHandle = seekHandle = 0;
        element.pause();
        element.removeAttribute('src');
        element.load();
        if (url) URL.revokeObjectURL(url);
        url = '';
        input = undefined;
        video = canvas = undefined;
        clearExact();
        mediaClient?.dispose();
        mediaClient = undefined;
        compositor?.dispose();
        compositor = undefined;
      };
    },
    configure(next: Recipe, sourceAssets: Map<string, Asset>) {
      const changed = recipe?.clips !== next.clips;
      recipe = next;
      assets = sourceAssets;
      if (changed) {
        segments = segmentsFor(next.clips);
        duration = segments.at(-1)?.end ?? 0;
        if (!duration) {
          pause();
          input = undefined;
          active = undefined;
          video?.removeAttribute('src');
          video?.load();
          if (url) URL.revokeObjectURL(url);
          url = '';
        }
        seek(Math.min(time, duration));
      } else {
        updateAudio();
        scheduleDraw();
      }
    },
    seek,
    beginScrub() { pause(); dragging = true; },
    endScrub() { dragging = false; seek(time); },
    toggle() {
      if (!duration) return;
      if (playing) { pause(); requestExact(); return; }
      setPlaying();
    },
    pause,
    getTime: () => time,
    subscribe(listener: (state: { time: number; playing: boolean }) => void) {
      listeners.add(listener);
      listener({ time, playing });
      return () => { listeners.delete(listener); };
    },
  };

  function setPlaying() {
    playing = true;
    clearExact();
    if (time >= duration) seek(0);
    if (!input && segments.length) loadAt(time);
    startVideo();
    notify();
  }
}

export type Playback = ReturnType<typeof createPlayback>;
