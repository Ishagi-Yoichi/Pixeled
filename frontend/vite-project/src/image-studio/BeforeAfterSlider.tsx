import { Columns2 } from "lucide-react";

export function BeforeAfterSlider({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="is-compare">
      <div className="is-compare-line" style={{ left: value + "%" }}>
        <span>
          <Columns2 size={14} />
        </span>
      </div>
      <span className="is-compare-tag is-before">ORIGINAL</span>
      <span className="is-compare-tag is-after">EDITED</span>
      <input
        aria-label="Before and after split position"
        type="range"
        min={0}
        max={100}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </div>
  );
}
