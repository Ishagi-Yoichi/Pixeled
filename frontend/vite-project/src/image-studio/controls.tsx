import { useId, useState, type ReactNode } from "react";
import { LockKeyhole } from "lucide-react";

export function Slider({
  label,
  value,
  min = -100,
  max = 100,
  step = 1,
  reset = 0,
  suffix = "",
  onChange,
  onBegin,
  onEnd,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  reset?: number;
  suffix?: string;
  onChange: (value: number) => void;
  onBegin?: () => void;
  onEnd?: () => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null && draft.trim() && Number.isFinite(Number(draft)))
      onChange(Math.min(max, Math.max(min, Number(draft))));
    setDraft(null);
    onEnd?.();
  };
  return (
    <div className="is-slider-row">
      <label
        htmlFor={id}
        onDoubleClick={() => onChange(reset)}
        title="Double-click to reset"
      >
        {label}
      </label>
      <div className="is-number">
        <input
          aria-label={label + " precise value"}
          inputMode="decimal"
          value={draft ?? value}
          onFocus={(event) => {
            setDraft(String(value));
            event.currentTarget.select();
            onBegin?.();
          }}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
        {suffix && <span>{suffix}</span>}
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onDoubleClick={() => onChange(reset)}
        onPointerDown={() => onBegin?.()}
        onPointerUp={() => onEnd?.()}
        onPointerCancel={() => onEnd?.()}
        onKeyDown={(e) => {
          if (
            [
              "Left",
              "Right",
              "ArrowLeft",
              "ArrowRight",
              "ArrowUp",
              "ArrowDown",
              "Home",
              "End",
              "PageUp",
              "PageDown",
            ].includes(e.key)
          )
            onBegin?.();
        }}
        onKeyUp={() => onEnd?.()}
        onBlur={() => onEnd?.()}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </div>
  );
}

export function Group({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="is-group">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

export function Locked({ label }: { label: string }) {
  return (
    <div className="is-locked">
      <LockKeyhole size={16} />
      <p>{label} is included with Creator.</p>
      <a href="/pricing">View plans</a>
    </div>
  );
}
