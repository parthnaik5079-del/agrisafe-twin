import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  ReferenceLine,
} from "recharts";
import { Activity } from "lucide-react";

export default function ChartCard({
  title,
  detail,
  data,
  x,
  y,
  color,
  unit,
  domain,
  reference,
}: {
  title: string;
  detail: string;
  data: any[];
  x: string;
  y: string;
  color: string;
  unit: string;
  domain: any;
  reference?: number;
}) {
  return (
    <div className="chart-card card">
      <div className="chart-head">
        <div>
          <h3>{title}</h3>
          <span>{detail}</span>
        </div>
        <div className="chart-legend">
          <i style={{ background: color }} />
          LIVE
        </div>
      </div>
      <div className="chart-area">
        {data.length ? (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={data}
              margin={{ top: 9, right: 8, bottom: 0, left: -16 }}
            >
              <CartesianGrid
                stroke="#263238"
                strokeDasharray="3 4"
                vertical={false}
              />
              <XAxis
                dataKey={x}
                tick={{ fill: "#798990", fontSize: 10 }}
                tickLine={false}
                axisLine={false}
                tickFormatter={(v) => `${v}s`}
              />
              <YAxis
                domain={domain}
                tick={{ fill: "#798990", fontSize: 10 }}
                tickLine={false}
                axisLine={false}
                tickCount={4}
              />
              <Tooltip
                contentStyle={{
                  background: "#162128",
                  border: "1px solid #304047",
                  borderRadius: 7,
                  color: "#edf2ee",
                  fontSize: 11,
                }}
                labelFormatter={(v) => `Time · ${v}s`}
                formatter={(v: any) => [
                  `${Number(v).toFixed(2)} ${unit}`,
                  title,
                ]}
              />
              {reference !== undefined && (
                <ReferenceLine
                  y={reference}
                  stroke="#e89c4f"
                  strokeDasharray="4 4"
                />
              )}
              <Line
                type="monotone"
                dataKey={y}
                stroke={color}
                strokeWidth={2}
                dot={false}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <div className="empty-chart">
            <Activity size={18} />
            <span>Telemetry appears when the physics run starts</span>
          </div>
        )}
      </div>
      <div className="chart-foot">
        <span>Simulation time · s</span>
        <span>{data.length ? `${data.length} pts` : "No samples"}</span>
      </div>
    </div>
  );
}
