/// <reference lib="webworker" />
import { adjacentFrame, nearestKeyframe, openMedia, samplePicture, videoSamples, type Media } from './media';
import { SECOND } from './recipe';
import type { Reply, Request } from './protocol';

const scope = self as DedicatedWorkerGlobalScope;
let active: { id: string; media: Media; sink: ReturnType<typeof videoSamples> } | undefined;

async function imageFor(request: Extract<Request, { kind: 'frame' }>, media: Media, sink: ReturnType<typeof videoSamples>) {
  const sample = await sink.getSample(media.zero + request.time / SECOND);
  if (!sample) throw new Error('No decoded frame is available there.');
  try {
    const picture = samplePicture(sample);
    const scale = Math.min(1, request.limit / Math.max(picture.width, picture.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(picture.width * scale)), Math.max(1, Math.round(picture.height * scale)));
    picture.paint(canvas.getContext('2d')!, 0, 0, canvas.width, canvas.height);
    return { image: canvas.transferToImageBitmap(), time: Math.round((sample.timestamp - media.zero) * SECOND) };
  } finally { sample.close(); }
}

scope.onmessage = async ({ data }: MessageEvent<Request>) => {
  const id = data.id;
  const send = (reply: Reply, transfers?: Transferable[]) => scope.postMessage(reply, transfers ?? []);
  try {
    if (data.kind === 'inspect') {
      const media = await openMedia(data.file);
      try { send({ id, result: { kind: 'inspect', info: media.info } }); }
      finally { media.input.dispose(); }
    } else if (data.kind === 'export') {
      const { exportMedia } = await import('./exporter');
      const blob = await exportMedia(data.assets, data.recipe, data.options, (phase, progress) => send({ id, phase, progress }));
      send({ id, result: { kind: 'export', blob } });
    } else if (data.kind === 'check') {
      const { checkLossless } = await import('./exporter');
      const check = await checkLossless(data.assets, data.recipe, data.options);
      send({ id, result: { kind: 'check', ...check } });
    } else if ('asset' in data) {
      if (active?.id !== data.asset.id) {
        active?.media.input.dispose();
        active = undefined;
        const media = await openMedia(data.asset.file);
        active = { id: data.asset.id, media, sink: videoSamples(media) };
      }
      if (data.kind === 'frame') {
        const frame = await imageFor(data, active.media, active.sink);
        send({ id, result: { kind: 'frame', ...frame } }, [frame.image]);
      } else {
        const time = data.kind === 'step'
          ? await adjacentFrame(active.media, data.time, data.direction)
          : await nearestKeyframe(active.media, data.time);
        send({ id, result: { kind: data.kind, time } });
      }
    }
  } catch (error) {
    send({ id, error: error instanceof Error ? error.message : 'The local media operation could not finish.' });
  }
};
