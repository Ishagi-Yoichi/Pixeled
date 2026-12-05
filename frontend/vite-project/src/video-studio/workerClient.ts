import type { MediaRequest, MediaResult, Reply, Request } from './protocol';

type Kind = MediaRequest['kind'];
type ResultFor<K extends Kind> = Extract<MediaResult, { kind: K }> extends never
  ? K extends 'keyframe' | 'step' ? { kind: K; time: number } : never
  : Extract<MediaResult, { kind: K }>;
type Report = (phase: string, progress?: number) => void;
type Pending = {
  resolve: (value: MediaResult) => void;
  reject: (error: Error) => void;
  progress?: Report;
};

export function createMediaClient() {
  const worker = new Worker(new URL('./media.worker.ts', import.meta.url), { type: 'module' });
  let counter = 0;
  const pending = new Map<number, Pending>();
  worker.onmessage = ({ data }: MessageEvent<Reply>) => {
    const task = pending.get(data.id);
    if (!task) {
      if ('result' in data && data.result.kind === 'frame') data.result.image.close();
      return;
    }
    if ('phase' in data) { task.progress?.(data.phase, data.progress); return; }
    pending.delete(data.id);
    if ('error' in data) task.reject(new Error(data.error));
    else task.resolve(data.result);
  };
  function fail(error: Error) {
    pending.forEach(({ reject }) => reject(error));
    pending.clear();
  }
  worker.onerror = (event) => fail(new Error(event.message || 'The browser could not start the media worker.'));
  worker.onmessageerror = () => fail(new Error('The media worker returned an unreadable response.'));
  return {
    request<K extends Kind>(request: MediaRequest & { kind: K }, progress?: Report): Promise<ResultFor<K>> {
      return new Promise<MediaResult>((resolve, reject) => {
        const id = ++counter;
        pending.set(id, { resolve, reject, progress });
        try { worker.postMessage({ ...request, id } satisfies Request); }
        catch (error) { pending.delete(id); reject(error); }
      }) as Promise<ResultFor<K>>;
    },
    dispose() {
      worker.terminate();
      fail(new DOMException('The media task was canceled.', 'AbortError'));
    },
  };
}

export type MediaClient = ReturnType<typeof createMediaClient>;
