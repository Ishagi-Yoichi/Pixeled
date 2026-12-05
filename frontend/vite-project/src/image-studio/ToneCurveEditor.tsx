import { useRef, useState, type PointerEvent } from "react";
import {
  clamp,
  channels,
  identityCurve,
  type Channel,
  type Point,
} from "./recipe";
const names = { master: "RGB", red: "Red", green: "Green", blue: "Blue" };
const colors = {
  master: "#d8d8ef",
  red: "#f47786",
  green: "#74d4ad",
  blue: "#8299ff",
};

export function ToneCurveEditor({
  curves,
  onChange,
  begin,
  end,
}: {
  curves: Record<Channel, Point[]>;
  onChange: (channel: Channel, points: Point[]) => void;
  begin: () => void;
  end: () => void;
}) {
  const [channel, setChannel] = useState<Channel>("master");
  const [selected, setSelected] = useState<number | null>(null);
  const active = useRef<number | null>(null);
  const points = curves[channel],
    color = colors[channel];
  const read = (event: PointerEvent<SVGSVGElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect();
    return [
      clamp((event.clientX - rect.left) / rect.width),
      clamp(1 - (event.clientY - rect.top) / rect.height),
    ];
  };
  const position = (i: number, [x, y]: Point) => {
    const left = points[i - 1],
      right = points[i + 1];
    return [
      !left ? 0 : !right ? 1 : clamp(x, left[0] + 0.012, right[0] - 0.012),
      y,
    ] as Point;
  };
  const remove = () => {
    if (selected !== null && selected > 0 && selected < points.length - 1) {
      onChange(
        channel,
        points.filter((_, i) => i !== selected),
      );
      setSelected(null);
    }
  };
  return (
    <div className="is-curve">
      <div className="is-segment">
        {channels.map((key) => (
          <button
            type="button"
            key={key}
            aria-pressed={channel === key}
            onClick={() => {
              setChannel(key);
              setSelected(null);
            }}
          >
            {names[key]}
          </button>
        ))}
      </div>
      <svg
        viewBox="0 0 200 200"
        tabIndex={0}
        role="group"
        aria-label={
          names[channel] +
          " tone curve. Click to add a point, then drag to edit."
        }
        onKeyDown={(e) => {
          if (e.key === "Delete" || e.key === "Backspace") {
            e.preventDefault();
            remove();
          }
          if (
            selected !== null &&
            points[selected] &&
            ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)
          ) {
            e.preventDefault();
            const [x, y] = points[selected],
              d = 0.01;
            onChange(
              channel,
              points.map((p, i) =>
                i === selected
                  ? position(i, [
                      x +
                        (e.key === "ArrowRight"
                          ? d
                          : e.key === "ArrowLeft"
                            ? -d
                            : 0),
                      clamp(
                        y +
                          (e.key === "ArrowUp"
                            ? d
                            : e.key === "ArrowDown"
                              ? -d
                              : 0),
                      ),
                    ])
                  : p,
              ),
            );
          }
        }}
        onPointerDown={(e) => {
          const click = read(e);
          let i = points.findIndex(
            ([x, y]) => Math.hypot(x - click[0], y - click[1]) < 0.044,
          );
          if (i < 0 && points.length >= 12) return;
          if (i < 0 && (click[0] < 0.014 || click[0] > 0.986)) return;
          if (i < 0 && points.some(([x]) => Math.abs(x - click[0]) < 0.015))
            return;
          begin();
          e.currentTarget.focus();
          e.currentTarget.setPointerCapture(e.pointerId);
          if (i < 0) {
            i = points.findIndex(([x]) => x > click[0]);
            onChange(channel, [
              ...points.slice(0, i),
              click,
              ...points.slice(i),
            ]);
          }
          active.current = i;
          setSelected(i);
        }}
        onPointerMove={(e) => {
          const i = active.current;
          if (i === null || !points[i]) return;
          onChange(
            channel,
            points.map((point, index) =>
              index === i ? position(i, read(e)) : point,
            ),
          );
        }}
        onPointerUp={() => {
          active.current = null;
          end();
        }}
        onPointerCancel={() => {
          active.current = null;
          end();
        }}
      >
        <path
          d="M50 0V200 M100 0V200 M150 0V200 M0 50H200 M0 100H200 M0 150H200"
          stroke="#262a37"
        />
        <path d="M0 200L200 0" stroke="#555865" strokeDasharray="3 5" />
        <polyline
          points={points
            .map(([x, y]) => [x * 200, (1 - y) * 200].join(","))
            .join(" ")}
          fill="none"
          stroke={color}
          strokeWidth="1.8"
        />
        {points.map(([x, y], i) => (
          <circle
            key={i}
            cx={x * 200}
            cy={(1 - y) * 200}
            r={selected === i ? 5 : 3.9}
            fill={selected === i ? color : "#14161b"}
            stroke={color}
            strokeWidth="1.5"
          />
        ))}
      </svg>
      <div className="is-row">
        <button
          type="button"
          className="is-subtle"
          disabled={
            selected === null ||
            selected === 0 ||
            selected === points.length - 1
          }
          onClick={remove}
        >
          Remove point
        </button>
        <button
          type="button"
          className="is-subtle"
          onClick={() => {
            onChange(channel, identityCurve);
            setSelected(null);
          }}
        >
          Reset curve
        </button>
      </div>
    </div>
  );
}
