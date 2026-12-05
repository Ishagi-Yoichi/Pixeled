import { lazy, Suspense } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

const Studio = lazy(() => import('../video-studio/VideoStudio'));
const ClassicTools = lazy(() => import('../../components/VideoArena.jsx'));

export function VideoEditor() {
  const [params] = useSearchParams();
  return <Suspense fallback={<p role="status">Loading video workspace…</p>}>
    {params.get('mode') === 'legacy' ? <>
      <Link className="inline-flex m-4 px-4 py-2 rounded-md border border-neutral-700" to="/editor/video">Open Video Studio</Link>
      <ClassicTools />
    </> : <Studio />}
  </Suspense>;
}
