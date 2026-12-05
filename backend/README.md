# Pixeled deployment

## Database

Use Node 22.12 or newer and PostgreSQL. From this directory, run `npm ci`, `npm run build`, and `npm run db:deploy` before starting the API and workers. Set `DATABASE_URL` for all three processes.

For an existing database created outside Prisma Migrate, inspect its schema and migration history first. If the initial image schema is already present and the matching migration has no history entry, baseline it with `npx prisma migrate resolve --applied 20260407095841_init_image_schema` after confirming the schema matches. Then deploy the remaining migrations. The reconciliation migration preserves existing account and image-edit fields. Image rows without a verified Clerk owner stay inaccessible until ownership can be established from trusted records.

## API and workers

- Run `npm start` for the API, `npm run worker` for Sharp, and `npm run worker:episodes` for native video. The API accepts `PORT`.
- Set `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, and `FRONTEND_ORIGINS` on the API. Use a comma-separated list of exact origins, without a trailing slash.
- Set `RABBITMQ_CONNECTION` on the API and workers. Watch the image dead-letter queue (`image_tasks.dead`) for failed jobs.
- Set `FILEBASE_ACCESS_KEY`, `FILEBASE_SECRET_KEY`, and `FILEBASE_BUCKET` for existing image storage. The episode pipeline can set `EPISODE_BUCKET`, `EPISODE_S3_ENDPOINT`, `EPISODE_S3_REGION`, `EPISODE_S3_ACCESS_KEY`, and `EPISODE_S3_SECRET_KEY` separately. Give the API and episode worker compatible episode storage configuration.
- Install FFmpeg with H.264, AAC, and libass support, FFprobe, and DejaVu Sans in the episode worker image. Set `FFMPEG_PATH` and `FFPROBE_PATH` if they are outside the worker's PATH. Give the worker a writable temporary volume and bound its memory, CPU, and scratch space.
- Configure the private episode bucket for multipart PUTs from the frontend origins. Allow the headers your browser sends, including `Content-Type` if present. Apply an incomplete multipart upload lifecycle rule so parts from interrupted processes are reclaimed. Verify multipart completion, streaming reads, deletion, and signed downloads against your endpoint before enabling `EPISODE_ENABLED=true` on the API.
- Run the episode worker continuously to process queued jobs and delete expired media. Free projects retain media for one day, paid projects for 30 days. `EPISODE_DAILY_TRIAL_LIMIT` defaults to 25 attempted renders. `EPISODE_PRIORITY_SCHEDULING=true` lets the dispatcher prefer paid work waiting in the database once there is real queue contention.
- Configure `VITE_CLERK_PUBLISHABLE_KEY` and `VITE_API_BASE_URL` at frontend build time under `frontend/vite-project`.

## Video Studio cloud export

Deploy the migration and update the episode worker before enabling `VIDEO_STUDIO_CLOUD_ENABLED=true` on the API. The existing `EPISODE_ENABLED=true` setting, private multipart storage, and continuously running episode worker are also required. Cloud WebM requires FFmpeg with VP9 (`libvpx-vp9`) and Opus (`libopus`) alongside the existing H.264/AAC and libass support.

The free launch allowance covers two attempted Video Studio exports per account in a rolling 24-hour window. Set `VIDEO_STUDIO_DAILY_RENDER_LIMIT` to cap attempts across accounts (default 15). A Studio export accepts one SDR source up to 250 MiB or ten minutes and produces up to three minutes from four clips. Studio-source projects expire after 24 hours. Episode packs continue to use the existing Episode Studio access and billing rules.

## Stripe

Set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_CREATOR_PRICE_ID`, and `STRIPE_TOPUP_PRICE_ID` on the API. Configure a $15 USD monthly Creator price and a $9 USD one-time price for 60 credits. Use separate secrets and prices for test and live modes. Enable the customer portal.

Point a Stripe webhook at `POST /billing/webhook` for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `invoice.paid`, and the `customer.subscription.created`, `customer.subscription.updated`, and `customer.subscription.deleted` events. Check that delivery is verified and grants appear only once. Failed or canceled render jobs release their credits. Reconcile payment refunds and disputes separately.

## Verification

Run `npm run build`, `npm run lint`, and `npm test` in the backend. Native rendering tests run when FFmpeg and FFprobe are installed. Validate the complete upload, render, download, expiry, and Stripe test-mode flow before making cloud rendering publicly available.
