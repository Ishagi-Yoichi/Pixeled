# Pixeled

Pixeled turns podcast and interview recordings into episode packs. Pick a cut, enter timed captions, and download a captioned MP4, cover image, post copy, and optional SRT. Creator accounts can save show templates and export vertical, square, and landscape variants.

## What runs where

- **Local video tools** trim, convert, compress, extract frames, and extract audio in the browser using ffmpeg.wasm. They operate on files up to 100 MiB and do not upload them.
- **Cloud image exports** use Sharp on a separate worker. The editing preview stays in the browser. The original is uploaded when you export.
- **Episode Studio** uploads footage directly to private object storage and runs native FFmpeg in the background. Sign in to reopen a project, check its status, or download a completed pack.

## Development

The React/Vite frontend is in `frontend/vite-project`. Use `npm ci` and `npm run dev` there. Set `VITE_CLERK_PUBLISHABLE_KEY` and `VITE_API_BASE_URL` for your environment.

The Express API and workers are in `backend`. See the [deployment guide](backend/README.md) for PostgreSQL migrations, RabbitMQ, object storage, native FFmpeg, Stripe, and the cloud feature flag.

Run `npm run build`, `npm run lint`, and `npm test` in each package.
