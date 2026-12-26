import { useState } from "react";

const metrics = [
  ["braking_distance_m", "Braking distance", "m"],
  ["stopping_time_s", "Stopping time", "s"],
  ["max_roll_deg", "Maximum roll", "°"],
  ["max_articulation_deg", "Maximum articulation", "°"],
  ["peak_wheel_slip", "Peak wheel slip", "ratio"],
  ["safety_index", "Experimental safety index", "/ 100"],
];

export function ComparisonChart({
  rows,
  label,
}: {
  rows: any[];
  label: (mode: string) => string;
}) {
  const [metric, setMetric] = useState(metrics[0][0]);
  const selected = metrics.find((m) => m[0] === metric)!;
  const max = Math.max(
    0,
    ...rows.map((r) => (typeof r[metric] === "number" ? r[metric] : 0)),
  );
  return (
    <section className="comparison-chart">
      <label>
        Chart metric{" "}
        <select value={metric} onChange={(e) => setMetric(e.target.value)}>
          {metrics.map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <div role="img" aria-label={selected[1] + " by braking strategy"}>
        {rows.map((r) => (
          <div className="comparison-bar" key={r.method}>
            <span>{label(r.method)}</span>
            <div>
              <i
                style={{
                  width:
                    (max && typeof r[metric] === "number"
                      ? (100 * r[metric]) / max
                      : 0) + "%",
                }}
              />
            </div>
            <strong>
              {r[metric] == null
                ? "Unavailable"
                : r[metric] + " " + selected[2]}
            </strong>
          </div>
        ))}
      </div>
    </section>
  );
}

export function comparisonDelta(value: unknown, baseline: unknown) {
  if (
    typeof value !== "number" ||
    typeof baseline !== "number" ||
    baseline === 0
  )
    return "";
  const delta = (100 * (value - baseline)) / Math.abs(baseline);
  return " (" + (delta > 0 ? "+" : "") + delta.toFixed(1) + "%)";
}
