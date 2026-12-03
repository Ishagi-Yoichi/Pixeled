import { Link } from "react-router-dom";

export default function PricingPage() {
  return (
    <main className="min-h-screen bg-background px-6 py-16 text-foreground">
      <div className="mx-auto max-w-xl">
        <Link to="/" className="text-sm text-muted-foreground hover:text-foreground">
          Pixeled home
        </Link>
        <h1 className="mt-10 text-4xl font-bold tracking-tight">Pricing</h1>

        <section className="mt-8 rounded-3xl border border-border bg-card p-8">
          <h2 className="text-2xl font-semibold">Free</h2>
          <p className="mt-3 text-muted-foreground">
            Use local video tools without an account. Sign in to export edited images from the cloud.
          </p>
          <ul className="mt-5 list-inside list-disc space-y-2 text-sm">
            <li>Video trimming, frame extraction, WebM conversion, compression, and audio extraction</li>
            <li>Image resize, rotation, filters, and JPEG, PNG, or WebP export</li>
          </ul>
          <div className="mt-8 flex flex-wrap gap-4">
            <Link to="/editor/video" className="rounded-full bg-primary px-5 py-2 text-sm font-semibold text-primary-foreground">
              Open Video Tools
            </Link>
            <Link to="/editor/image" className="rounded-full border border-border px-5 py-2 text-sm">
              Open Image Editor
            </Link>
          </div>
        </section>
      </div>
    </main>
  );
}
