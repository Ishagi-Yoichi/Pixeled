import type { Histograms } from "./render";

export function Histogram({ bins }: { bins: Histograms | null }) {
  const colors = ["#f47786", "#73d4ad", "#849aff", "#e6e6ec"];
  const maximum = bins
    ? Math.max(1, ...bins.flatMap((channel) => Array.from(channel)))
    : 1;
  return (
    <div className="is-histogram">
      <svg
        viewBox="0 0 256 72"
        preserveAspectRatio="none"
        role="img"
        aria-label="Live red, green, blue and luminance histogram"
      >
        <path
          d="M64 0V72 M128 0V72 M192 0V72 M0 36H256"
          stroke="#282b36"
          fill="none"
        />
        {bins?.map((channel, i) => {
          const line = Array.from(
            channel,
            (n, x) =>
              String((256 * x) / (channel.length - 1)) +
              " " +
              String(71 - 67 * Math.sqrt(n / maximum)),
          ).join(" L");
          return (
            <path
              key={colors[i]}
              d={"M0 72 L" + line + " L256 72Z"}
              fill={colors[i]}
              fillOpacity={i === 3 ? 0.055 : 0.13}
              stroke={colors[i]}
              strokeWidth=".75"
            />
          );
        })}
      </svg>
      <div className="is-hist-legend">
        {["R", "G", "B", "LUMA"].map((label, i) => (
          <span key={label} style={{ color: colors[i] }}>
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}
