import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  BarChart3,
  BookOpen,
  Check,
  ChevronDown,
  CircleHelp,
  CircleStop,
  Clock3,
  Compass,
  Download,
  FlaskConical,
  Gauge,
  History,
  Leaf,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Settings2,
  Shield,
  Square,
  Truck,
  Trash2,
  X,
} from "lucide-react";
const ChartCard = lazy(() => import("./ChartCard"));
import { useSimulationStream } from "./useSimulationStream";
import type { Quality, Frames } from "./Scene";
const Scene = lazy(() => import("./Scene"));
import type { Config, Result, Sample, Trailer } from "./types";
import { ComparisonChart, comparisonDelta } from "./ComparisonChart";

const API = import.meta.env.VITE_API_URL || "http://127.0.0.1:8000";

const freshTrailer = (): Trailer => ({
  empty_mass_kg: 1800,
  cargo_mass_kg: 3500,
  length_m: 4.2,
  width_m: 2,
  axles: 2,
  wheel_radius_m: 0.33,
  wheel_width_m: 0.19,
  cargo_height_m: 1,
  cg_lateral_m: 0,
  cg_longitudinal_m: 0,
  brake_capacity_nm: 9000,
  hitch_force_limit_n: 90000,
  front_load_fraction: 0.5,
  left_load_fraction: 0.5,
});
const initialConfig: Config = {
  name: "Wet descent · coordinated brakes",
  braking_mode: "simultaneous",
  scenario_key: null,
  vehicle: {
    tractor_mass_kg: 4200,
    engine_power_kw: 55,
    max_drive_force_n: 14000,
    target_speed_kmh: 24,
    wheelbase_m: 2.4,
    track_width_m: 1.65,
    tyre_radius_m: 0.38,
    tyre_width_m: 0.24,
    max_brake_torque_nm: 18000,
    cg_height_m: 0.95,
    steering_angle_deg: 18,
    trailers: [freshTrailer()],
  },
  road: {
    road_type: "downhill",
    surface: "wet asphalt",
    slope_deg: 6,
    cross_slope_deg: 0,
    width_m: 6,
    curve_radius_m: 30,
    friction: null,
    braking_time_s: 3,
    reaction_time_s: 0.8,
    duration_s: 12,
  },
};
const nav = [
  { label: "Overview", icon: BarChart3 },
  { label: "Simulator", icon: Activity },
  { label: "Compare systems", icon: FlaskConical },
  { label: "Test scenarios", icon: Shield },
  { label: "Simulation history", icon: History },
  { label: "Reports", icon: Download },
  { label: "Documentation", icon: BookOpen },
];
const methods = [
  ["tractor_only", "Tractor only"],
  ["simultaneous", "Coordinated"],
  ["proportional", "Load proportional"],
  ["adaptive", "Adaptive assist"],
];
const scenarioDefaults = [
  {
    key: "normal",
    name: "Normal driving",
    description: "Balanced cargo · level road",
  },
  {
    key: "overloaded",
    name: "Overloaded trailers",
    description: "Three heavily loaded trailers",
  },
  {
    key: "downhill",
    name: "Downhill braking",
    description: "Loaded descent · emergency stop",
  },
  {
    key: "sharp_turn",
    name: "Sharp turn",
    description: "Heavy cargo · tight curve",
  },
  {
    key: "uneven",
    name: "Uneven load",
    description: "Side-heavy cargo distribution",
  },
  { key: "wet", name: "Wet road", description: "Reduced surface friction" },
  {
    key: "jackknife",
    name: "Multi-trailer swing",
    description: "Articulation during a turn",
  },
  {
    key: "adaptive",
    name: "Adaptive braking",
    description: "Feedback brake comparison",
  },
];
async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(API + path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const detail = (await res.json()).detail;
      message = Array.isArray(detail)
        ? detail.map((x: any) => x.msg).join("; ")
        : detail || message;
    } catch {}
    throw new Error(message);
  }
  return res.json();
}
function labelFor(mode: string) {
  return methods.find(([k]) => k === mode)?.[1] || mode;
}
function sampleSeries(items: Sample[], limit: number) {
  if (items.length <= limit) return items;
  return Array.from(
    { length: limit },
    (_, i) => items[Math.round((i * (items.length - 1)) / (limit - 1))],
  );
}
export default function App() {
  const [page, setPage] = useState("Overview");
  const [config, setConfig] = useState<Config>(initialConfig);
  const [simId, setSimId] = useState<string | null>(null);
  const [status, setStatus] = useState("created");
  const [sample, setSample] = useState<Sample | null>(null);
  const [series, setSeries] = useState<Sample[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [compareRows, setCompareRows] = useState<any[]>([]);
  const [comparisonId, setComparisonId] = useState("");
  const [compareConfig, setCompareConfig] = useState<Config>(initialConfig);
  const [compareMethods, setCompareMethods] = useState<string[]>([
    "tractor_only",
    "simultaneous",
    "adaptive",
  ]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [camera, setCamera] = useState("Orbit");
  const [unit, setUnit] = useState<"km/h" | "m/s">("km/h");
  const [streamId, setStreamId] = useState<string | null>(null);
  const streamRevision = useRef(0);
  const acceptStream = useRef(false);
  const [quality, setQuality] = useState<Quality>("Balanced");
  const [mode, setMode] = useState<"interactive" | "fast">("interactive");
  const [monitor, setMonitor] = useState(false);
  const [perf, setPerf] = useState<any>(null);
  const [streamRate, setStreamRate] = useState(0);
  const chart = useMemo(
    () =>
      sampleSeries(series, 180).map((s) => ({
        time: Number(s.time_s.toFixed(2)),
        speed: Number((unit === "km/h" ? s.speed_kmh : s.speed_mps).toFixed(2)),
        roll: Number(
          Math.max(...s.angles.map((a) => Math.abs(a.roll_deg)), 0).toFixed(2),
        ),
        hitch: Number(
          Math.max(...s.hitch_angles_deg.map(Math.abs), 0).toFixed(2),
        ),
        slip: Number(Math.max(...s.wheel_slip.map(Math.abs), 0).toFixed(3)),
        safety: s.safety_index,
      })),
    [series, unit],
  );

  const updateVehicle = (key: string, value: number) =>
    setConfig((c) => ({
      ...c,
      scenario_key: null,
      vehicle: { ...c.vehicle, [key]: value },
    }));
  const updateRoad = (key: string, value: any) =>
    setConfig((c) => ({
      ...c,
      scenario_key: null,
      road: {
        ...c.road,
        [key]: value,
        ...(key === "surface" ? { friction: null } : {}),
      },
    }));
  const updateTrailer = (i: number, key: string, value: number) =>
    setConfig((c) => ({
      ...c,
      scenario_key: null,
      vehicle: {
        ...c.vehicle,
        trailers: c.vehicle.trailers.map((t, j) =>
          j === i ? { ...t, [key]: value } : t,
        ),
      },
    }));
  const loadHistory = useCallback(async () => {
    try {
      setHistory(await api<any[]>("/api/simulations"));
    } catch {}
  }, []);
  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);
  const displayRef = useRef<(s: Sample | null) => void>(() => {});
  const stream = useSimulationStream(
    streamId,
    API,
    (s, items) => {
      if (!acceptStream.current) return;
      setSample(s);
      setSeries(items);
    },
    (m) => {
      if (!acceptStream.current) return;
      if (m.status) {
        setStatus(m.status);
        if (m.result) setResult(m.result);
      }
      if (["completed", "stopped", "error"].includes(m.status)) {
        const revision = streamRevision.current;
        if (m.status !== "error" && simId)
          void api<Sample[]>("/api/simulations/" + simId + "/telemetry")
            .then((items) => {
              if (revision !== streamRevision.current) return;
              setSeries(items);
              if (items.length) displayRef.current(items[items.length - 1]);
            })
            .catch((e) => setError(String(e)));
        setStreamId(null);
        if (m.status === "error")
          setError(m.error || m.result?.error || "Simulation failed");
        void loadHistory();
      }
    },
  );
  const displaySample = useCallback(
    (s: Sample | null) => {
      setSample(s);
      stream.display(s);
    },
    [stream.display],
  );
  displayRef.current = displaySample;
  const [backendOnline, setBackendOnline] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    const check = () => {
      void fetch(API + "/api/health", { signal: AbortSignal.timeout(5000) })
        .then((r) => {
          if (alive) setBackendOnline(r.ok);
        })
        .catch(() => {
          if (alive) setBackendOnline(false);
        });
    };
    check();
    const timer = window.setInterval(check, 15000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    setStreamRate(stream.rate);
  }, [stream.rate]);
  useEffect(() => {
    if (!monitor) return;
    let alive = true;
    const poll = () => {
      const start = performance.now();
      void api<any>("/api/performance")
        .then((p) => {
          if (alive)
            setPerf({
              ...p,
              latency_ms: Math.round(performance.now() - start),
            });
        })
        .catch(() => {
          if (alive) setPerf(null);
        });
    };
    poll();
    const timer = window.setInterval(poll, 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [monitor]);
  const newRun = async () => {
    if (busy || ["initializing", "running", "paused"].includes(status)) return;
    setError("");
    setBusy(true);
    streamRevision.current++;
    acceptStream.current = true;
    setResult(null);
    setSample(null);
    setSeries([]);
    stream.clear();
    try {
      const reuse = simId && status === "created";
      const made = await api<any>(
        reuse ? "/api/simulations/" + simId + "/config" : "/api/simulations",
        {
          method: reuse ? "PUT" : "POST",
          body: JSON.stringify(config),
        },
      );
      setSimId(made.id);
      setStatus("initializing");
      if (mode === "interactive") setStreamId(made.id);
      await api("/api/simulations/" + made.id + "/start?mode=" + mode, {
        method: "POST",
      });
      if (mode === "interactive") setStatus("running");
      else {
        setStatus("running");
        setStreamId(made.id);
      }
    } catch (e) {
      setStatus("error");
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const action = useCallback(
    async (name: string) => {
      if (!simId) return;
      if (
        name === "reset" &&
        !window.confirm(
          "Reset this simulation and clear its recorded telemetry?",
        )
      )
        return;
      setError("");
      const previousAccept = acceptStream.current;
      if (name === "reset") {
        acceptStream.current = false;
        streamRevision.current++;
      }
      try {
        if (name === "automatic") {
          await api("/api/simulations/" + simId + "/controls/automatic", {
            method: "POST",
          });
          return;
        }
        await api("/api/simulations/" + simId + "/" + name, { method: "POST" });
        setStatus(
          name === "pause"
            ? "paused"
            : name === "resume"
              ? "running"
              : name === "reset"
                ? "created"
                : name === "stop"
                  ? "stopped"
                  : status,
        );
        if (name === "reset") {
          setStreamId(null);
          stream.clear();
          setSample(null);
          setSeries([]);
          setResult(null);
        }
      } catch (e) {
        if (name === "reset") acceptStream.current = previousAccept;
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [simId, status, stream.clear],
  );
  const sendControl = useCallback(
    (control: object) => {
      if (status !== "running" || !simId) return;
      if (stream.send(control)) return;
      void api("/api/simulations/" + simId + "/controls", {
        method: "POST",
        body: JSON.stringify(control),
      }).catch((e) => setError(String(e)));
    },
    [status, simId, stream.send],
  );
  useEffect(() => {
    if (page !== "Simulator" || (status !== "running" && status !== "paused"))
      return;
    const keys = new Set<string>();
    const apply = () =>
      sendControl({
        throttle: keys.has("w") ? 1 : 0,
        brake: keys.has("s") || keys.has(" ") ? 1 : 0,
        steering: (keys.has("d") ? 1 : 0) - (keys.has("a") ? 1 : 0),
      });
    const down = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLElement &&
        (e.target.matches("input,select,textarea") ||
          e.target.isContentEditable)
      )
        return;
      const k = e.key.toLowerCase();
      if (!["w", "s", "a", "d", " ", "p"].includes(k)) return;
      e.preventDefault();
      if (e.repeat) return;
      if (k === "p") {
        void action(status === "running" ? "pause" : "resume");
        return;
      }
      keys.add(k);
      apply();
    };
    const up = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (keys.delete(k)) {
        e.preventDefault();
        apply();
      }
    };
    const blur = () => {
      if (keys.size) {
        keys.clear();
        apply();
      }
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
      blur();
    };
  }, [page, status, action, sendControl]);
  const runComparison = async () => {
    setBusy(true);
    setError("");
    try {
      const data = await api<any>("/api/comparisons", {
        method: "POST",
        body: JSON.stringify({
          config: compareConfig,
          methods: compareMethods,
        }),
      });
      setCompareRows(data.methods);
      setComparisonId(data.id);
      setPage("Compare systems");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const loadSaved = async (id: string) => {
    if (["initializing", "running", "paused"].includes(status)) {
      setError("Stop the active simulation before loading a saved run.");
      return;
    }
    setError("");
    try {
      const data = await api<any>(`/api/simulations/${id}`);
      setSimId(id);
      setConfig(data.config);
      setStatus(data.status);
      setResult(data.result);
      const items = await api<Sample[]>(`/api/simulations/${id}/telemetry`);
      setSeries(items);
      stream.clear();
      displaySample(items.length ? items[items.length - 1] : null);
      setPage("Simulator");
    } catch (e) {
      setError(String(e));
    }
  };
  const deleteSaved = async (id: string) => {
    if (!window.confirm("Delete this saved simulation and its telemetry?"))
      return;
    try {
      await api(`/api/simulations/${id}`, { method: "DELETE" });
      await loadHistory();
    } catch (e) {
      setError(String(e));
    }
  };
  const download = (type: "csv" | "pdf") => {
    if (simId)
      window.open(
        `${API}/api/reports/${simId}/${type}`,
        "_blank",
        "noopener,noreferrer",
      );
  };

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">
            <Leaf size={21} />
          </div>
          <div>
            <strong>
              AgriSafe<span> Twin</span>
            </strong>
            <small>VEHICLE SAFETY LAB</small>
          </div>
        </div>
        <div className="workspace-label">
          WORKSPACE <span>LOCAL</span>
        </div>
        <nav>
          {nav.map((n) => (
            <button
              key={n.label}
              className={`nav-item ${page === n.label ? "active" : ""}`}
              onClick={() => setPage(n.label)}
            >
              <n.icon size={17} />
              <span>{n.label}</span>
              {n.label === "Simulator" && status === "running" && (
                <i className="nav-live" />
              )}
            </button>
          ))}
        </nav>
        <div className="side-bottom">
          <div className="system-ok">
            <span className="pulse-dot" />
            {streamId
              ? stream.connection.toUpperCase()
              : backendOnline === null
                ? "CHECKING API"
                : backendOnline
                  ? "API ONLINE"
                  : "API OFFLINE"}
          </div>
          <button className="nav-item" onClick={() => setPage("Settings")}>
            <Settings2 size={17} />
            <span>Model settings</span>
          </button>
          <div className="profile">
            <div className="profile-avatar">AT</div>
            <div>
              <strong>Academic prototype</strong>
              <small>Offline simulation</small>
            </div>
            <ChevronDown size={15} />
          </div>
        </div>
      </aside>
      <main className="main">
        <header className="topbar">
          <div className="breadcrumb">
            <span>AgriSafe Twin</span>
            <span className="slash">/</span>
            <strong>{page}</strong>
          </div>
          <div className="top-actions">
            <div className="date-chip">
              <Clock3 size={14} /> Session workspace
            </div>
            <div className="top-status">
              <span className="pulse-dot" />
              {streamId
                ? stream.connection
                : backendOnline === null
                  ? "Checking API"
                  : backendOnline
                    ? "Backend online"
                    : "Backend offline"}
            </div>
            <button
              className="icon-btn"
              title="Documentation"
              onClick={() => setPage("Documentation")}
            >
              <CircleHelp size={17} />
            </button>
          </div>
        </header>
        <div className="content">
          <div className="page-heading">
            <div>
              <div className="eyebrow">
                ENGINEERING SIMULATION PLATFORM <span>·</span> RESEARCH BUILD
                0.1
              </div>
              <h1>
                {page === "Overview"
                  ? "Vehicle safety, in a controlled world."
                  : page}
              </h1>
              <p>
                {page === "Overview"
                  ? "Explore braking performance and stability across multi-trailer configurations."
                  : "Configure an experiment, inspect the measured telemetry, and compare the outcome."}
              </p>
            </div>
            <div className="heading-actions">
              <span className="illustrative-chip">
                <Shield size={14} /> Illustrative model
              </span>
              {page === "Simulator" && (
                <button
                  className="btn btn-primary"
                  onClick={newRun}
                  disabled={
                    busy ||
                    ["initializing", "running", "paused"].includes(status)
                  }
                >
                  <Play size={15} fill="currentColor" />
                  {busy ? "Preparing…" : "New simulation"}
                </button>
              )}
            </div>
          </div>
          {error && (
            <div className="error-banner">
              <AlertTriangle size={17} />
              <span>{error}</span>
              <button onClick={() => setError("")}>
                <X size={16} />
              </button>
            </div>
          )}
          {page === "Overview" && (
            <Overview
              setPage={setPage}
              history={history}
              run={newRun}
              busy={busy}
              result={result}
              sample={sample}
            />
          )}
          {page === "Simulator" && (
            <Simulator
              frames={stream.frames}
              quality={quality}
              setQuality={setQuality}
              mode={mode}
              setMode={setMode}
              config={config}
              setConfig={setConfig}
              updateVehicle={updateVehicle}
              updateRoad={updateRoad}
              updateTrailer={updateTrailer}
              sample={sample}
              setSample={displaySample}
              series={series}
              chart={chart}
              result={result}
              status={status}
              simId={simId}
              action={action}
              sendControl={sendControl}
              camera={camera}
              setCamera={setCamera}
              unit={unit}
              setUnit={setUnit}
              download={download}
              busy={busy}
              run={newRun}
            />
          )}
          {page === "Compare systems" && (
            <Compare
              comparisonId={comparisonId}
              config={compareConfig}
              setConfig={setCompareConfig}
              selected={compareMethods}
              setSelected={setCompareMethods}
              rows={compareRows}
              run={runComparison}
              busy={busy}
            />
          )}
          {page === "Test scenarios" && (
            <Scenarios
              setPage={setPage}
              setConfig={(c) => {
                if (["initializing", "running", "paused"].includes(status)) {
                  setError(
                    "Stop the active simulation before loading a scenario.",
                  );
                  return;
                }
                setConfig(c);
              }}
              onError={setError}
            />
          )}
          {page === "Simulation history" && (
            <HistoryPage
              rows={history}
              load={loadSaved}
              remove={deleteSaved}
              refresh={loadHistory}
            />
          )}
          {page === "Reports" && (
            <Reports
              rows={history}
              simId={simId}
              result={result}
              download={download}
              load={loadSaved}
            />
          )}
          {page === "Documentation" && <Documentation />}
          {page === "Settings" && (
            <section className="card settings-card">
              <h2>Model settings</h2>
              <label>
                Graphics quality{" "}
                <select
                  value={quality}
                  onChange={(e) => setQuality(e.target.value as Quality)}
                >
                  {["Performance", "Balanced", "High"].map((q) => (
                    <option key={q}>{q}</option>
                  ))}
                </select>
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={monitor}
                  onChange={(e) => setMonitor(e.target.checked)}
                />{" "}
                Developer performance monitoring
              </label>
              {monitor && (
                <p>
                  {perf
                    ? `Backend CPU ${perf.backend_cpu_percent}% · RAM ${perf.backend_memory_mb} MB · API ${perf.latency_ms} ms · Active sessions ${perf.active_simulations} · Physics clients ${perf.active_physics_clients} · Physics ${perf.runs?.find((r: any) => r.id === simId)?.steps_per_second ?? "—"} steps/s · Speed ${perf.runs?.find((r: any) => r.id === simId)?.realtime_factor ?? "—"}× real time · Stream ${streamRate} Hz · Viewport ${stream.frames.current.fps ?? "—"} FPS · ${stream.frames.current.frameMs ?? "—"} ms · Dropped ${stream.frames.current.dropped} · Pending ${stream.frames.current.current && stream.frames.current.renderedTime !== stream.frames.current.current.time_s ? 1 : 0}`
                    : "Backend metrics unavailable"}
                </p>
              )}
            </section>
          )}
        </div>
        <footer className="footer">
          <span>
            AgriSafe Twin <b>0.1.0</b>
          </span>
          <span>
            Academic simulation prototype · Not certified for real vehicle
            operation
          </span>
          <span>
            PyBullet DIRECT <i className="pulse-dot" />
          </span>
        </footer>
      </main>
    </div>
  );
}

function Overview({
  setPage,
  history,
  sample,
}: {
  setPage: (s: string) => void;
  history: any[];
  run: () => void;
  busy: boolean;
  result: Result | null;
  sample: Sample | null;
}) {
  return (
    <>
      <div className="hero-grid">
        <div className="hero-card">
          <div className="hero-overlay" />
          <div className="hero-copy">
            <div className="hero-tag">
              <span className="pulse-dot" /> DIGITAL TWIN · LOCAL
            </div>
            <h2>
              Safety is built
              <br />
              before the road.
            </h2>
            <p>
              Test braking strategies and load conditions against a physics
              simulation, without putting people or equipment at risk.
            </p>
            <div className="hero-buttons">
              <button
                className="btn btn-primary"
                onClick={() => setPage("Simulator")}
              >
                <Play size={15} fill="currentColor" /> Open simulator
              </button>
              <button
                className="btn btn-ghost"
                onClick={() => setPage("Test scenarios")}
              >
                Explore scenarios <ArrowRight size={15} />
              </button>
            </div>
          </div>
          <div className="hero-side-note">
            <div className="hero-number">01—08</div>
            <span>
              PREDEFINED
              <br />
              FIELD TESTS
            </span>
          </div>
        </div>
        <div className="side-stack">
          <div className="info-card">
            <div className="card-kicker">
              <span className="kicker-icon">
                <Gauge size={15} />
              </span>
              SIMULATION STATE
            </div>
            <div className="info-main">
              {sample ? `${sample.speed_kmh.toFixed(1)} km/h` : "No active run"}
            </div>
            <div className="info-sub">
              {sample
                ? `${sample.distance_m.toFixed(1)} m traveled`
                : "PyBullet rigid-body engine"}
            </div>
            <div className="mini-meter">
              <span style={{ width: `${sample?.safety_index ?? 0}%` }} />
            </div>
            <div className="meter-label">
              <span>Safety index</span>
              <strong>
                {sample ? `${sample.safety_index} / 100` : "Awaiting run"}
              </strong>
            </div>
          </div>
          <div className="info-card recent-card">
            <div className="card-kicker">
              <span className="kicker-icon orange">
                <Activity size={15} />
              </span>
              RECENT EXPERIMENT
            </div>
            <div className="info-main small">
              {history[0]?.name || "Your first test starts here"}
            </div>
            <div className="info-sub">
              {history[0]
                ? new Date(history[0].created_at).toLocaleString()
                : "No simulations recorded yet"}
            </div>
            <button
              className="text-action"
              onClick={() => setPage("Simulation history")}
            >
              View history <ArrowRight size={14} />
            </button>
          </div>
        </div>
      </div>
      <div className="section-title-row">
        <div>
          <div className="eyebrow">THE WORKBENCH</div>
          <h2>Build a better stopping story.</h2>
        </div>
        <span className="subtle">
          A simulation-based digital twin prototype
        </span>
      </div>
      <div className="feature-grid">
        <button className="feature-card" onClick={() => setPage("Simulator")}>
          <div className="feature-icon green">
            <Truck size={19} />
          </div>
          <div className="feature-index">01 / CONFIGURE</div>
          <h3>Set your convoy</h3>
          <p>
            Adjust tractor mass, individual trailer loads, centre of gravity and
            brake capacity.
          </p>
          <span className="feature-link">
            Configure vehicle <ArrowRight size={14} />
          </span>
        </button>
        <button
          className="feature-card"
          onClick={() => setPage("Compare systems")}
        >
          <div className="feature-icon blue">
            <CircleStop size={19} />
          </div>
          <div className="feature-index">02 / COMPARE</div>
          <h3>Test brake strategies</h3>
          <p>
            Run identical conditions with tractor-only, coordinated,
            proportional or adaptive braking.
          </p>
          <span className="feature-link">
            Open comparison <ArrowRight size={14} />
          </span>
        </button>
        <button
          className="feature-card"
          onClick={() => setPage("Test scenarios")}
        >
          <div className="feature-icon amber">
            <ArrowDownRight size={19} />
          </div>
          <div className="feature-index">03 / INVESTIGATE</div>
          <h3>Probe the edge cases</h3>
          <p>
            Explore a wet descent, side-heavy cargo, overload or multi-trailer
            articulation.
          </p>
          <span className="feature-link">
            Browse scenarios <ArrowRight size={14} />
          </span>
        </button>
      </div>
      <div className="overview-bottom">
        <div className="callout-card">
          <div className="callout-symbol">
            <Shield size={20} />
          </div>
          <div>
            <strong>Measured motion, explainable risk.</strong>
            <p>
              Body pose, speed, wheel slip and trailer articulation come from
              the backend physics run. Risk indicators and thresholds are
              documented and experimental.
            </p>
          </div>
          <button className="icon-btn" onClick={() => setPage("Documentation")}>
            <ArrowRight size={17} />
          </button>
        </div>
        <div className="stat-strip">
          <div>
            <span>PHYSICS</span>
            <strong>PyBullet</strong>
            <small>Fixed 1/240 s step</small>
          </div>
          <div>
            <span>CONVOY SIZE</span>
            <strong>1 + 3</strong>
            <small>Tractor and trailers</small>
          </div>
          <div>
            <span>STRATEGIES</span>
            <strong>04</strong>
            <small>Brake controllers</small>
          </div>
        </div>
      </div>
    </>
  );
}

function Field({
  label,
  value,
  onChange,
  unit = "",
  min = 0,
  max = 100,
  step = 1,
  range = true,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  range?: boolean;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const n = Number(draft);
    const next =
      draft.trim() === "" || !Number.isFinite(n)
        ? value
        : Math.max(min, Math.min(max, n));
    setDraft(String(next));
    if (next !== value) onChange(next);
  };
  return (
    <label className="field" title={label + (unit ? " (" + unit + ")" : "")}>
      <span>
        {label}
        <em>{unit}</em>
      </span>
      <div className="field-control">
        <input
          type="number"
          min={min}
          max={max}
          step={step}
          value={draft}
          onChange={(e) => {
            const text = e.target.value;
            setDraft(text);
            const n = Number(text);
            if (text !== "" && Number.isFinite(n) && n >= min && n <= max)
              onChange(n);
          }}
          onBlur={commit}
        />
        {range && (
          <input
            className="range"
            aria-label={label + " slider"}
            type="range"
            min={min}
            max={max}
            step={step}
            value={value}
            onChange={(e) => onChange(Number(e.target.value))}
          />
        )}
      </div>
    </label>
  );
}

function SelectField({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: string[];
  onChange: (v: string) => void;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((x) => (
          <option key={x} value={x}>
            {x.replace(/_/g, " ").replace(/^./, (c: string) => c.toUpperCase())}
          </option>
        ))}
      </select>
    </label>
  );
}
function TractorAdvancedFields({
  config,
  update,
}: {
  config: Config;
  update: (k: string, v: number) => void;
}) {
  return (
    <div className="advanced-fields">
      <div className="config-section-title">
        <div>
          <span>01A</span>
          <strong>Geometry & controls</strong>
        </div>
      </div>
      <Field
        label="Maximum drive force"
        unit="N"
        min={1000}
        max={50000}
        step={500}
        value={config.vehicle.max_drive_force_n}
        onChange={(v) => update("max_drive_force_n", v)}
      />
      <Field
        label="Maximum brake torque"
        unit="N·m"
        min={1000}
        max={80000}
        step={500}
        value={config.vehicle.max_brake_torque_nm}
        onChange={(v) => update("max_brake_torque_nm", v)}
      />
      <Field
        label="Wheelbase"
        unit="m"
        min={1.5}
        max={4}
        step={0.05}
        value={config.vehicle.wheelbase_m}
        onChange={(v) => update("wheelbase_m", v)}
      />
      <Field
        label="Tyre radius"
        unit="m"
        min={0.25}
        max={0.65}
        step={0.01}
        value={config.vehicle.tyre_radius_m}
        onChange={(v) => update("tyre_radius_m", v)}
      />
      <Field
        label="Tyre width"
        unit="m"
        min={0.16}
        max={0.42}
        step={0.01}
        value={config.vehicle.tyre_width_m}
        onChange={(v) => update("tyre_width_m", v)}
      />
      <Field
        label="Maximum steering angle"
        unit="°"
        min={0}
        max={35}
        step={1}
        value={config.vehicle.steering_angle_deg}
        onChange={(v) => update("steering_angle_deg", v)}
      />
    </div>
  );
}
function AdvancedTrailerFields({
  config,
  setConfig,
}: {
  config: Config;
  setConfig: any;
}) {
  const [profiles, setProfiles] = useState<Record<number, string>>({});
  const apply = (i: number, key: string) => {
    const preset: Record<string, Partial<Trailer>> = {
      empty: {
        cargo_mass_kg: 0,
        cargo_height_m: 0.5,
        cg_lateral_m: 0,
        cg_longitudinal_m: 0,
        left_load_fraction: 0.5,
        front_load_fraction: 0.5,
      },
      partial: {
        cargo_mass_kg: 2000,
        cargo_height_m: 0.8,
        cg_lateral_m: 0,
        cg_longitudinal_m: 0,
        left_load_fraction: 0.5,
        front_load_fraction: 0.5,
      },
      full: {
        cargo_mass_kg: 5500,
        cargo_height_m: 1.1,
        cg_lateral_m: 0,
        cg_longitudinal_m: 0,
        left_load_fraction: 0.5,
        front_load_fraction: 0.5,
      },
      overloaded: {
        cargo_mass_kg: 9000,
        cargo_height_m: 1.5,
        cg_lateral_m: 0,
        cg_longitudinal_m: 0,
        left_load_fraction: 0.5,
        front_load_fraction: 0.5,
      },
      left: {
        cargo_mass_kg: 5000,
        cargo_height_m: 1.1,
        cg_lateral_m: 0.25,
        cg_longitudinal_m: 0,
        left_load_fraction: 0.75,
        front_load_fraction: 0.5,
      },
      right: {
        cargo_mass_kg: 5000,
        cargo_height_m: 1.1,
        cg_lateral_m: -0.25,
        cg_longitudinal_m: 0,
        left_load_fraction: 0.25,
        front_load_fraction: 0.5,
      },
      rear: {
        cargo_mass_kg: 5000,
        cargo_height_m: 1,
        cg_lateral_m: 0,
        cg_longitudinal_m: -0.45,
        left_load_fraction: 0.5,
        front_load_fraction: 0.32,
      },
      high: {
        cargo_mass_kg: 4500,
        cargo_height_m: 2.2,
        cg_lateral_m: 0,
        cg_longitudinal_m: 0,
        left_load_fraction: 0.5,
        front_load_fraction: 0.5,
      },
    };
    setProfiles((p) => ({ ...p, [i]: key }));
    setConfig((c: Config) => ({
      ...c,
      scenario_key: null,
      vehicle: {
        ...c.vehicle,
        trailers: c.vehicle.trailers.map((t, j) =>
          j === i ? { ...t, ...preset[key] } : t,
        ),
      },
    }));
  };
  const set = (i: number, key: keyof Trailer, value: number) =>
    setConfig((c: Config) => ({
      ...c,
      scenario_key: null,
      vehicle: {
        ...c.vehicle,
        trailers: c.vehicle.trailers.map((t, j) =>
          j === i ? { ...t, [key]: value } : t,
        ),
      },
    }));
  return (
    <div className="advanced-fields">
      <div className="config-section-title">
        <div>
          <span>02A</span>
          <strong>Load profile & trailer geometry</strong>
        </div>
      </div>
      {config.vehicle.trailers.map((t, i) => (
        <div className="advanced-trailer" key={i}>
          <div className="advanced-trailer-title">
            TRAILER {i + 1} <span>DETAILED PARAMETERS</span>
          </div>
          <SelectField
            label="Cargo profile"
            value={profiles[i] || "balanced"}
            options={[
              "balanced",
              "empty",
              "partial",
              "full",
              "overloaded",
              "left",
              "right",
              "rear",
              "high",
            ]}
            onChange={(v) =>
              v === "balanced"
                ? setProfiles((p) => ({ ...p, [i]: v }))
                : apply(i, v)
            }
          />
          <Field
            label="Empty trailer mass"
            unit="kg"
            min={300}
            max={12000}
            step={100}
            value={t.empty_mass_kg}
            onChange={(v) => set(i, "empty_mass_kg", v)}
          />
          <Field
            label="Trailer length"
            unit="m"
            min={2.5}
            max={8}
            step={0.1}
            value={t.length_m}
            onChange={(v) => set(i, "length_m", v)}
          />
          <Field
            label="Trailer width"
            unit="m"
            min={1.2}
            max={3}
            step={0.05}
            value={t.width_m}
            onChange={(v) => set(i, "width_m", v)}
          />
          <Field
            label="Axle count"
            unit="axles"
            min={1}
            max={3}
            step={1}
            value={t.axles}
            onChange={(v) => set(i, "axles", v)}
          />
          <Field
            label="Wheel radius"
            unit="m"
            min={0.22}
            max={0.55}
            step={0.01}
            value={t.wheel_radius_m}
            onChange={(v) => set(i, "wheel_radius_m", v)}
          />
          <Field
            label="Wheel width"
            unit="m"
            min={0.12}
            max={0.32}
            step={0.01}
            value={t.wheel_width_m}
            onChange={(v) => set(i, "wheel_width_m", v)}
          />
          <Field
            label="Front axle load fraction"
            unit="fraction"
            min={0.1}
            max={0.9}
            step={0.02}
            value={t.front_load_fraction}
            onChange={(v) => set(i, "front_load_fraction", v)}
          />
          <Field
            label="Left-side load fraction"
            unit="fraction"
            min={0.1}
            max={0.9}
            step={0.02}
            value={t.left_load_fraction}
            onChange={(v) => set(i, "left_load_fraction", v)}
          />
          <Field
            label="Longitudinal CG offset"
            unit="m"
            min={-1.5}
            max={1.5}
            step={0.05}
            value={t.cg_longitudinal_m}
            onChange={(v) => set(i, "cg_longitudinal_m", v)}
          />
          <Field
            label="Hitch force limit"
            unit="N"
            min={10000}
            max={300000}
            step={5000}
            value={t.hitch_force_limit_n}
            onChange={(v) => set(i, "hitch_force_limit_n", v)}
          />
        </div>
      ))}
    </div>
  );
}
function RoadAdvancedFields({
  config,
  update,
}: {
  config: Config;
  update: (k: string, v: number | null) => void;
}) {
  const mu =
    config.road.friction ??
    ({ "dry asphalt": 0.82, "wet asphalt": 0.48, gravel: 0.42, mud: 0.28 }[
      config.road.surface
    ] ||
      0.82);
  return (
    <div className="advanced-fields">
      <div className="config-section-title">
        <div>
          <span>03A</span>
          <strong>Road dimensions & surface</strong>
        </div>
      </div>
      <Field
        label="Cross slope"
        unit="°"
        min={-12}
        max={12}
        step={0.5}
        value={config.road.cross_slope_deg}
        onChange={(v) => update("cross_slope_deg", v)}
      />
      <Field
        label="Road width"
        unit="m"
        min={3}
        max={12}
        step={0.25}
        value={config.road.width_m}
        onChange={(v) => update("width_m", v)}
      />
      <Field
        label="Surface friction μ"
        min={0.12}
        max={1.2}
        step={0.02}
        value={mu}
        onChange={(v) => update("friction", v)}
      />
    </div>
  );
}
function Simulator({
  frames,
  quality,
  setQuality,
  mode,
  setMode,
  config,
  setConfig,
  updateVehicle,
  updateRoad,
  updateTrailer,
  sample,
  setSample,
  series,
  chart,
  result,
  status,
  simId,
  action,
  sendControl,
  camera,
  setCamera,
  unit,
  setUnit,
  download,
  busy,
  run,
}: {
  frames: React.MutableRefObject<Frames>;
  quality: Quality;
  setQuality: (q: Quality) => void;
  mode: "interactive" | "fast";
  setMode: (m: "interactive" | "fast") => void;
  config: Config;
  setConfig: any;
  updateVehicle: (k: string, v: number) => void;
  updateRoad: (k: string, v: any) => void;
  updateTrailer: (i: number, k: string, v: number) => void;
  sample: Sample | null;
  setSample: (s: Sample | null) => void;
  series: Sample[];
  chart: any[];
  result: Result | null;
  status: string;
  simId: string | null;
  action: (s: string) => void;
  sendControl: (x: object) => void;
  camera: string;
  setCamera: (s: string) => void;
  unit: "km/h" | "m/s";
  setUnit: (s: "km/h" | "m/s") => void;
  download: (x: "csv" | "pdf") => void;
  busy: boolean;
  run: () => void;
}) {
  const [panel, setPanel] = useState<"vehicle" | "road">("vehicle");
  const [speed, setSpeed] = useState(0);
  const [steer, setSteer] = useState(0);
  const [brake, setBrake] = useState(0);
  const [replayIndex, setReplayIndex] = useState(0);
  const [replaying, setReplaying] = useState(false);
  const [replayRate, setReplayRate] = useState(1);
  const currentSpeed = sample
    ? unit === "km/h"
      ? sample.speed_kmh
      : sample.speed_mps
    : 0;
  const stability = result?.safety_index ?? sample?.safety_index ?? null;
  const activeEvents = (sample?.events || []).filter(
    (e) => e.severity !== "normal",
  );
  useEffect(() => {
    if (!replaying) return;
    const timer = window.setInterval(
      () =>
        setReplayIndex((i) => {
          const n = i + 1;
          if (n >= series.length) {
            setReplaying(false);
            return Math.max(0, series.length - 1);
          }
          return n;
        }),
      Math.max(10, 50 / replayRate),
    );
    return () => window.clearInterval(timer);
  }, [replaying, replayRate, series.length]);
  useEffect(() => {
    if (
      status === "completed" &&
      replaying &&
      series.length &&
      replayIndex >= 0 &&
      replayIndex < series.length
    )
      setSample(series[replayIndex]);
  }, [replayIndex, replaying, status, series, setSample]);
  return (
    <div className="sim-layout">
      <aside className="config-panel">
        <div className="panel-tabs">
          <button
            className={panel === "vehicle" ? "selected" : ""}
            onClick={() => setPanel("vehicle")}
          >
            <Truck size={15} />
            Vehicle
          </button>
          <button
            className={panel === "road" ? "selected" : ""}
            onClick={() => setPanel("road")}
          >
            <ArrowDownRight size={15} />
            Road & load
          </button>
        </div>
        <fieldset
          className="config-scroll"
          disabled={["initializing", "running", "paused"].includes(status)}
        >
          {panel === "vehicle" ? (
            <>
              <div className="config-section-title">
                <div>
                  <span>01</span>
                  <strong>Tractor unit</strong>
                </div>
                <span className="tiny-muted">Illustrative values</span>
              </div>
              <Field
                label="Tractor mass"
                unit="kg"
                min={1500}
                max={12000}
                step={100}
                value={config.vehicle.tractor_mass_kg}
                onChange={(v) => updateVehicle("tractor_mass_kg", v)}
              />
              <Field
                label="Engine power"
                unit="kW"
                min={10}
                max={250}
                step={5}
                value={config.vehicle.engine_power_kw}
                onChange={(v) => updateVehicle("engine_power_kw", v)}
              />
              <Field
                label="Initial and target speed"
                unit="km/h"
                min={5}
                max={50}
                step={1}
                value={config.vehicle.target_speed_kmh}
                onChange={(v) => updateVehicle("target_speed_kmh", v)}
              />
              <Field
                label="Track width"
                unit="m"
                min={1.2}
                max={2.5}
                step={0.05}
                value={config.vehicle.track_width_m}
                onChange={(v) => updateVehicle("track_width_m", v)}
              />
              <Field
                label="Centre of gravity"
                unit="m"
                min={0.4}
                max={2.5}
                step={0.05}
                value={config.vehicle.cg_height_m}
                onChange={(v) => updateVehicle("cg_height_m", v)}
              />
              <TractorAdvancedFields config={config} update={updateVehicle} />
              <div className="config-section-title trailer-heading">
                <div>
                  <span>02</span>
                  <strong>Trailer units</strong>
                </div>
                <button
                  className="small-add"
                  disabled={config.vehicle.trailers.length >= 3}
                  onClick={() =>
                    setConfig((c: Config) => ({
                      ...c,
                      scenario_key: null,
                      vehicle: {
                        ...c.vehicle,
                        trailers: [...c.vehicle.trailers, freshTrailer()],
                      },
                    }))
                  }
                >
                  <Plus size={13} /> Add
                </button>
              </div>
              {config.vehicle.trailers.map((t, i) => (
                <div className="trailer-card" key={i}>
                  <div className="trailer-title">
                    <span className="trailer-number">T{i + 1}</span>
                    <strong>Trailer {i + 1}</strong>
                    <button
                      title="Remove trailer"
                      disabled={config.vehicle.trailers.length === 1}
                      onClick={() =>
                        setConfig((c: Config) => ({
                          ...c,
                          scenario_key: null,
                          vehicle: {
                            ...c.vehicle,
                            trailers: c.vehicle.trailers.filter(
                              (_: Trailer, j: number) => j !== i,
                            ),
                          },
                        }))
                      }
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                  <Field
                    label="Cargo mass"
                    unit="kg"
                    min={0}
                    max={25000}
                    step={250}
                    range={false}
                    value={t.cargo_mass_kg}
                    onChange={(v) => updateTrailer(i, "cargo_mass_kg", v)}
                  />
                  <Field
                    label="Cargo height"
                    unit="m"
                    min={0.1}
                    max={3}
                    step={0.1}
                    value={t.cargo_height_m}
                    onChange={(v) => updateTrailer(i, "cargo_height_m", v)}
                  />
                  <Field
                    label="Lateral CG offset"
                    unit="m"
                    min={-1}
                    max={1}
                    step={0.05}
                    value={t.cg_lateral_m}
                    onChange={(v) => updateTrailer(i, "cg_lateral_m", v)}
                  />
                  <Field
                    label="Trailer brakes"
                    unit="N·m"
                    min={0}
                    max={60000}
                    step={500}
                    value={t.brake_capacity_nm}
                    onChange={(v) => updateTrailer(i, "brake_capacity_nm", v)}
                  />
                </div>
              ))}
              <AdvancedTrailerFields config={config} setConfig={setConfig} />
            </>
          ) : (
            <>
              <div className="config-section-title">
                <div>
                  <span>03</span>
                  <strong>Road conditions</strong>
                </div>
                <span className="tiny-muted">SI units</span>
              </div>
              <SelectField
                label="Road geometry"
                value={config.road.road_type}
                options={[
                  "straight",
                  "uphill",
                  "downhill",
                  "curved",
                  "s-shaped",
                  "cross-sloped",
                ]}
                onChange={(v) => updateRoad("road_type", v)}
              />
              <SelectField
                label="Surface"
                value={config.road.surface}
                options={["dry asphalt", "wet asphalt", "gravel", "mud"]}
                onChange={(v) => updateRoad("surface", v)}
              />
              <Field
                label="Longitudinal slope"
                unit="°"
                min={-18}
                max={18}
                step={0.5}
                value={config.road.slope_deg}
                onChange={(v) => updateRoad("slope_deg", v)}
              />
              <Field
                label="Curve radius"
                unit="m"
                min={8}
                max={200}
                step={2}
                value={config.road.curve_radius_m}
                onChange={(v) => updateRoad("curve_radius_m", v)}
              />
              <Field
                label="Brake trigger time"
                unit="s"
                min={0.5}
                max={12}
                step={0.25}
                value={config.road.braking_time_s}
                onChange={(v) => updateRoad("braking_time_s", v)}
              />
              <Field
                label="Driver reaction time"
                unit="s"
                min={0}
                max={3}
                step={0.1}
                value={config.road.reaction_time_s}
                onChange={(v) => updateRoad("reaction_time_s", v)}
              />
              <Field
                label="Run duration"
                unit="s"
                min={3}
                max={40}
                step={1}
                value={config.road.duration_s}
                onChange={(v) => updateRoad("duration_s", v)}
              />
              <RoadAdvancedFields config={config} update={updateRoad} />
            </>
          )}
          <div className="config-section-title">
            <div>
              <span>04</span>
              <strong>Brake system</strong>
            </div>
          </div>
          <SelectField
            label="Strategy"
            value={config.braking_mode}
            options={methods.map((x) => x[0])}
            onChange={(v) =>
              setConfig((c: Config) => ({
                ...c,
                braking_mode: v,
                scenario_key: null,
              }))
            }
          />
          <div className="mode-note">
            <Shield size={14} />
            <span>
              {config.braking_mode === "adaptive"
                ? "Experimental rule-based assistance; not certified ABS or ESC."
                : "Controller applies forces through simulated wheel joints."}
            </span>
          </div>
        </fieldset>
        <div className="config-footer">
          <label className="mode-select">
            Execution{" "}
            <select
              disabled={["initializing", "running", "paused"].includes(status)}
              value={mode}
              onChange={(e) =>
                setMode(e.target.value as "interactive" | "fast")
              }
            >
              <option value="interactive">Interactive</option>
              <option value="fast">Fast analysis</option>
            </select>
          </label>
          <div className="weight-line">
            <span>Configured gross mass</span>
            <strong>
              {(
                config.vehicle.tractor_mass_kg +
                config.vehicle.trailers.reduce(
                  (s, t) => s + t.empty_mass_kg + t.cargo_mass_kg,
                  0,
                )
              ).toLocaleString()}{" "}
              kg
            </strong>
          </div>
          <button
            className="btn btn-primary full"
            onClick={run}
            disabled={
              busy || ["initializing", "running", "paused"].includes(status)
            }
          >
            <Play size={15} fill="currentColor" />
            {busy
              ? "Preparing simulation"
              : status === "running"
                ? "Simulation running"
                : "Run physics simulation"}
          </button>
          <span className="illustrative-note">
            Illustrative simulation parameters
          </span>
        </div>
      </aside>
      <section className="sim-workspace">
        <div className="simulation-stage">
          <div className="stage-top">
            <div>
              <div className="stage-title">
                <span
                  className={`status-pill ${status === "running" ? "live" : status === "completed" ? "done" : ""}`}
                >
                  <i />
                  {status}
                </span>
                <span className="stage-divider">/</span>
                <strong>{config.name || "Untitled field test"}</strong>
              </div>
              <div className="stage-sub">
                {config.road.surface} · {config.road.slope_deg}° grade ·{" "}
                {config.vehicle.trailers.length} trailer
                {config.vehicle.trailers.length === 1 ? "" : "s"}
              </div>
            </div>
            <div className="stage-tools">
              <select
                aria-label="Graphics quality"
                value={quality}
                onChange={(e) => setQuality(e.target.value as Quality)}
              >
                {["Performance", "Balanced", "High"].map((q) => (
                  <option key={q}>{q}</option>
                ))}
              </select>
              <button
                className="unit-toggle"
                title="Toggle fullscreen viewport"
                onClick={(e) => {
                  const el = e.currentTarget.closest(
                    ".simulation-stage",
                  ) as HTMLElement;
                  if (document.fullscreenElement)
                    void document.exitFullscreen();
                  else void el?.requestFullscreen();
                }}
              >
                Full
              </button>
              <select
                aria-label="Camera view"
                value={camera}
                onChange={(e) => setCamera(e.target.value)}
              >
                {[
                  "Orbit",
                  "Follow",
                  "Side",
                  "Top",
                  "Front",
                  "Rear",
                  "Driver",
                ].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
              <button
                className="unit-toggle"
                onClick={() => setUnit(unit === "km/h" ? "m/s" : "km/h")}
              >
                {unit}
              </button>
            </div>
          </div>
          <div className="scene-wrap">
            <Suspense
              fallback={
                <div className="scene-loading">Loading 3D viewport…</div>
              }
            >
              {mode === "fast" &&
              ["initializing", "running"].includes(status) ? (
                <div className="scene-loading">
                  Fast analysis is running. Replay is available when complete.
                </div>
              ) : (
                <Scene
                  frames={frames}
                  config={config}
                  view={camera}
                  quality={quality}
                />
              )}
            </Suspense>
            <div className="scene-watermark">
              <span className="pulse-dot" />
              3D WORLD · BACKEND TELEMETRY
            </div>
            <div className="scene-axis">
              <span>X</span>
              <span>Y</span>
              <span>Z</span>
            </div>
            {sample && (
              <div className="scene-hud">
                <span>
                  ROAD FRICTION <b>μ {sample.surface_mu?.toFixed(2) || "—"}</b>
                </span>
                <span>
                  TIMESTEP <b>1 / 240 s</b>
                </span>
              </div>
            )}
          </div>
          <div className="stage-livebar">
            <div>
              <span className="live-label">LIVE TELEMETRY</span>
              <strong>
                {currentSpeed.toFixed(1)} <small>{unit}</small>
              </strong>
            </div>
            <div>
              <span>DISTANCE</span>
              <strong>
                {sample ? sample.distance_m.toFixed(1) : "—"} <small>m</small>
              </strong>
            </div>
            <div>
              <span>MAX ROLL</span>
              <strong>
                {sample
                  ? Math.max(
                      ...sample.angles.map((a) => Math.abs(a.roll_deg)),
                    ).toFixed(1)
                  : "—"}{" "}
                <small>°</small>
              </strong>
            </div>
            <div>
              <span>HITCH ANGLE</span>
              <strong>
                {sample
                  ? Math.max(
                      ...sample.hitch_angles_deg.map(Math.abs),
                      0,
                    ).toFixed(1)
                  : "—"}{" "}
                <small>°</small>
              </strong>
            </div>
            <div>
              <span>SAFETY INDEX</span>
              <strong
                className={
                  stability !== null && stability < 60 ? "orange-text" : ""
                }
              >
                {stability ?? "—"} <small>/ 100</small>
              </strong>
            </div>
          </div>
        </div>
        <div className="control-row">
          <div className="transport">
            <button
              className="transport-primary"
              onClick={() =>
                status === "paused"
                  ? action("resume")
                  : status === "running"
                    ? action("pause")
                    : run()
              }
              title={status === "running" ? "Pause" : "Start / resume"}
              disabled={busy || status === "completed"}
            >
              {status === "running" ? (
                <Pause size={16} fill="currentColor" />
              ) : (
                <Play size={16} fill="currentColor" />
              )}
            </button>
            <button
              onClick={() => action("stop")}
              title="Stop"
              disabled={!simId || !["running", "paused"].includes(status)}
            >
              <Square size={14} fill="currentColor" />
            </button>
            <button
              onClick={() => action("reset")}
              title="Reset run"
              disabled={!simId}
            >
              <RotateCcw size={15} />
            </button>
            <span className="transport-sep" />
            <span className="control-time">
              {sample ? sample.time_s.toFixed(1) : "0.0"}
              <small> / {config.road.duration_s.toFixed(1)} s</small>
            </span>
          </div>
          <div className="manual-controls">
            <button
              className="unit-toggle"
              disabled={status !== "running"}
              onClick={() => {
                setSpeed(0);
                setSteer(0);
                setBrake(0);
                action("automatic");
              }}
            >
              Auto
            </button>
            <label>
              <span>
                <Gauge size={13} />
                Throttle
              </span>
              <input
                disabled={status !== "running"}
                type="range"
                min="0"
                max="1"
                step=".05"
                value={speed}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  setSpeed(n);
                  setBrake(0);
                  void sendControl({ throttle: n, brake: 0, steering: steer });
                }}
              />
            </label>
            <label>
              <span>
                <Compass size={13} />
                Steering
              </span>
              <input
                disabled={status !== "running"}
                type="range"
                min="-1"
                max="1"
                step=".05"
                value={steer}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  setSteer(n);
                  void sendControl({ throttle: speed, brake, steering: n });
                }}
              />
            </label>
            <label>
              <span>Brake</span>
              <input
                disabled={status !== "running"}
                type="range"
                min="0"
                max="1"
                step=".05"
                value={brake}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  setBrake(n);
                  setSpeed(0);
                  void sendControl({ throttle: 0, brake: n, steering: steer });
                }}
              />
            </label>
            <button
              className="emergency-btn"
              disabled={status !== "running"}
              onClick={() => {
                setSpeed(0);
                setBrake(1);
                void sendControl({ throttle: 0, brake: 1, steering: steer });
              }}
            >
              <AlertTriangle size={14} />
              Emergency brake
            </button>
          </div>
          <div className="replay-actions">
            {status === "completed" && series.length > 0 && (
              <>
                <button
                  onClick={() => {
                    if (replaying) {
                      setReplaying(false);
                    } else {
                      setReplayIndex(0);
                      setSample(series[0]);
                      setReplaying(true);
                    }
                  }}
                >
                  {replaying ? <Pause size={14} /> : <Play size={14} />}Replay
                </button>
                <input
                  aria-label="Replay timeline"
                  type="range"
                  min="0"
                  max={Math.max(0, series.length - 1)}
                  value={Math.min(replayIndex, Math.max(0, series.length - 1))}
                  onChange={(e) => {
                    const i = Number(e.target.value);
                    setReplayIndex(i);
                    setSample(series[i]);
                  }}
                />
                <select
                  value={replayRate}
                  onChange={(e) => setReplayRate(Number(e.target.value))}
                >
                  <option value="0.5">0.5×</option>
                  <option value="1">1×</option>
                  <option value="2">2×</option>
                </select>
              </>
            )}
          </div>
          <div className="quick-actions">
            <button
              disabled={!simId || status !== "completed"}
              onClick={() => download("csv")}
            >
              <Download size={15} />
              CSV
            </button>
            <button
              disabled={!simId || status !== "completed"}
              onClick={() => download("pdf")}
            >
              <Download size={15} />
              PDF
            </button>
          </div>
        </div>
        <Suspense
          fallback={<div className="scene-loading">Loading charts…</div>}
        >
          <div className="charts-grid">
            <ChartCard
              title="Speed profile"
              detail={`VELOCITY · ${unit}`}
              data={chart}
              x="time"
              y="speed"
              color="#79c69e"
              unit={unit}
              domain={[0, "auto"]}
            />
            <ChartCard
              title="Body roll"
              detail="ABSOLUTE ROLL · °"
              data={chart}
              x="time"
              y="roll"
              color="#e6a052"
              unit="°"
              domain={[0, "auto"]}
              reference={10}
            />
            <ChartCard
              title="Trailer articulation"
              detail="PEAK HITCH ANGLE · °"
              data={chart}
              x="time"
              y="hitch"
              color="#7ea8e8"
              unit="°"
              domain={[0, "auto"]}
            />
            <ChartCard
              title="Wheel slip"
              detail="MAXIMUM SLIP RATIO"
              data={chart}
              x="time"
              y="slip"
              color="#c394df"
              unit="ratio"
              domain={[0, "auto"]}
            />
          </div>
        </Suspense>
        <div className="lower-grid">
          <div className="telemetry-table card">
            <div className="card-head">
              <div>
                <h3>Measured system</h3>
                <span>Snapshot from latest physics step</span>
              </div>
              <span className="live-caption">
                <i className="pulse-dot" />
                LIVE
              </span>
            </div>
            <div className="telemetry-rows">
              <Metric
                label="Total vehicle mass"
                value={sample ? `${sample.mass_kg.toLocaleString()} kg` : "—"}
              />
              <Metric
                label="Tractor speed"
                value={sample ? `${sample.speed_mps.toFixed(2)} m/s` : "—"}
              />
              <Metric
                label="Load transfer ratio"
                value={
                  sample?.load_transfer_ratio
                    ? Math.max(
                        ...sample.load_transfer_ratio.map(Math.abs),
                      ).toFixed(3)
                    : "—"
                }
              />
              <Metric
                label="Hitch force"
                value={
                  sample?.hitch_force_n
                    ? `${Math.max(...sample.hitch_force_n).toFixed(0)} N`
                    : "—"
                }
              />
              <Metric
                label="Acceleration"
                value={
                  sample?.acceleration_mps2 != null
                    ? `${sample.acceleration_mps2.toFixed(2)} m/s²`
                    : "—"
                }
              />
              {sample?.unit_speeds_mps.slice(1).map((v, i) => (
                <Metric
                  key={i}
                  label={`Trailer ${i + 1} speed`}
                  value={`${v.toFixed(2)} m/s`}
                />
              ))}
              <Metric
                label="Brake force"
                value={
                  sample?.brake_force_n
                    ? `${sample.brake_force_n.reduce((a, b) => a + b, 0).toFixed(0)} N`
                    : "—"
                }
              />
              <Metric
                label="Lateral acceleration"
                value={
                  sample ? `${sample.lateral_accel_mps2.toFixed(2)} m/s²` : "—"
                }
              />
              <Metric
                label="Wheel slip · peak"
                value={
                  sample
                    ? Math.max(...sample.wheel_slip.map(Math.abs), 0).toFixed(3)
                    : "—"
                }
              />
              <Metric
                label="Brake effort"
                value={
                  sample ? `${(sample.brake_effort * 100).toFixed(0)}%` : "—"
                }
              />
              <Metric
                label="Road friction μ"
                value={sample ? sample.surface_mu.toFixed(2) : "—"}
              />
            </div>
          </div>
          <div className="safety-card card">
            <div className="card-head">
              <div>
                <h3>Stability watch</h3>
                <span>Explainable indicators</span>
              </div>
              <Shield size={17} className="card-head-icon" />
            </div>
            <div className="safety-score-line">
              <div
                className={`score-ring ${stability !== null && stability < 60 ? "score-warn" : ""}`}
              >
                <strong>{stability ?? "—"}</strong>
                <span>INDEX</span>
              </div>
              <div className="score-copy">
                <strong>
                  {stability === null
                    ? "No run measured"
                    : stability >= 80
                      ? "Low simulated risk"
                      : stability >= 60
                        ? "Moderate simulated risk"
                        : "Elevated simulated risk"}
                </strong>
                <small>Illustrative 0–100 index</small>
                <div className="score-bar">
                  <span style={{ width: `${stability ?? 0}%` }} />
                </div>
              </div>
            </div>
            <div className="alert-list">
              {activeEvents.length ? (
                activeEvents.slice(0, 3).map((e, i) => (
                  <div className={`alert-line ${e.severity}`} key={i}>
                    <AlertTriangle size={13} />
                    <span>{e.message}</span>
                  </div>
                ))
              ) : (
                <div className="clear-alert">
                  <Check size={14} />
                  No active stability alerts in latest sample
                </div>
              )}
            </div>
          </div>
        </div>
        {result && (
          <div className="results-card card">
            <div className="card-head">
              <div>
                <h3>Run result</h3>
                <span>
                  Measured physics results · {result.samples} telemetry samples
                </span>
              </div>
              <span className="result-badge">
                <Check size={14} /> COMPLETED
              </span>
            </div>
            <div className="result-grid">
              <ResultValue
                label="Simulated brake distance"
                value={
                  result.braking_distance_m === null
                    ? "Did not stop"
                    : `${result.braking_distance_m} m`
                }
              />
              <ResultValue
                label="Total stopping distance"
                value={
                  result.total_stopping_distance_m === null
                    ? "Not available"
                    : `${result.total_stopping_distance_m} m`
                }
              />
              <ResultValue
                label="Peak deceleration"
                value={`${result.max_deceleration_mps2} m/s²`}
              />
              <ResultValue
                label="Static stability factor"
                value={String(result.static_stability_factor)}
              />
              <ResultValue
                label="Theoretical reference¹"
                value={
                  result.ideal_braking_distance_m === null
                    ? "—"
                    : `${result.ideal_braking_distance_m} m`
                }
              />
            </div>
            <p className="result-note">
              ¹ Constant-deceleration estimate at μg. Simulation measurements
              use the articulated rigid-body model. {result.model_note}
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="metric-row">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
function ResultValue({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
function Compare({
  comparisonId,
  config,
  setConfig,
  selected,
  setSelected,
  rows,
  run,
  busy,
}: {
  comparisonId: string;
  config: Config;
  setConfig: any;
  selected: string[];
  setSelected: (x: string[]) => void;
  rows: any[];
  run: () => void;
  busy: boolean;
}) {
  const toggle = (m: string) =>
    setSelected(
      selected.includes(m) ? selected.filter((x) => x !== m) : [...selected, m],
    );
  const metricKeys = [
    ["braking_distance_m", "Brake distance", "m"],
    ["total_stopping_distance_m", "Total stopping distance", "m"],
    ["stopping_time_s", "Stopping time", "s"],
    ["max_roll_deg", "Max roll", "°"],
    ["peak_lateral_accel_mps2", "Peak lateral acceleration", "m/s²"],
    ["max_articulation_deg", "Max articulation", "°"],
    ["peak_wheel_slip", "Peak wheel slip", "ratio"],
    ["wheel_lift_events", "Wheel lift events", "count"],
    ["rollover_events", "Rollover events", "count"],
    ["collision_events", "Collision events", "count"],
    ["safety_index", "Experimental safety index", "/ 100"],
  ];
  return (
    <>
      <div className="intro-card">
        <div className="intro-icon">
          <FlaskConical size={18} />
        </div>
        <div>
          <strong>Same convoy. Same road. Different braking.</strong>
          <p>
            Each controller runs against the same configuration in an isolated
            PyBullet world. Results are specific to this illustrative model.
          </p>
        </div>
        <button
          className="btn btn-primary"
          onClick={run}
          disabled={busy || selected.length < 2}
        >
          <Play size={14} fill="currentColor" />
          {busy ? "Running comparisons…" : "Run comparison"}
        </button>
      </div>
      <div className="compare-config card">
        <div className="card-head">
          <div>
            <h3>Experiment inputs</h3>
            <span>Choose at least two braking strategies</span>
          </div>
          <span className="tiny-muted">
            {config.vehicle.trailers.length + 1} vehicle units ·{" "}
            {(
              config.vehicle.tractor_mass_kg +
              config.vehicle.trailers.reduce(
                (s, t) => s + t.empty_mass_kg + t.cargo_mass_kg,
                0,
              )
            ).toLocaleString()}{" "}
            kg gross
          </span>
        </div>
        <div className="method-picks">
          {methods.map(([id, name]) => (
            <button
              key={id}
              className={`method-pick ${selected.includes(id) ? "checked" : ""}`}
              onClick={() => toggle(id)}
            >
              <span className="check-box">
                {selected.includes(id) && <Check size={13} />}
              </span>
              <div>
                <strong>{name}</strong>
                <small>
                  {id === "tractor_only"
                    ? "Tractor wheels only"
                    : id === "simultaneous"
                      ? "Tractor and trailer brakes"
                      : id === "proportional"
                        ? "Trailer effort scaled by loaded mass"
                        : "Rule-based feedback controller"}
                </small>
              </div>
            </button>
          ))}
        </div>
        <div className="config-inline">
          <label>
            <span>Road surface</span>
            <select
              value={config.road.surface}
              onChange={(e) =>
                setConfig((c: Config) => ({
                  ...c,
                  road: { ...c.road, surface: e.target.value },
                }))
              }
            >
              {["dry asphalt", "wet asphalt", "gravel", "mud"].map((x) => (
                <option>{x}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Grade</span>
            <input
              type="number"
              min={-18}
              max={18}
              step=".5"
              value={config.road.slope_deg}
              onChange={(e) =>
                setConfig((c: Config) => ({
                  ...c,
                  road: { ...c.road, slope_deg: Number(e.target.value) },
                }))
              }
            />
          </label>
          <label>
            <span>Target speed · km/h</span>
            <input
              type="number"
              min={5}
              max={50}
              value={config.vehicle.target_speed_kmh}
              onChange={(e) =>
                setConfig((c: Config) => ({
                  ...c,
                  vehicle: {
                    ...c.vehicle,
                    target_speed_kmh: Number(e.target.value),
                  },
                }))
              }
            />
          </label>
          <label>
            <span>Brake trigger · s</span>
            <input
              type="number"
              min={0.5}
              max={12}
              step=".25"
              value={config.road.braking_time_s}
              onChange={(e) =>
                setConfig((c: Config) => ({
                  ...c,
                  road: { ...c.road, braking_time_s: Number(e.target.value) },
                }))
              }
            />
          </label>
        </div>
      </div>
      {rows.length ? (
        <div className="comparison-results card">
          <div className="card-head">
            <div>
              <h3>Measured comparison</h3>
              <span>
                Missing values mean the vehicle did not stop in the configured
                duration
              </span>
            </div>
            <span className="result-badge">
              <Check size={13} /> SAME CONFIGURATION
            </span>
          </div>
          <ComparisonChart rows={rows} label={labelFor} />
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Metric</th>
                  {rows.map((r: any) => (
                    <th key={r.method}>{labelFor(r.method)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {metricKeys.map(([key, name, unit]) => (
                  <tr key={key}>
                    <td>
                      {name}
                      <small>{unit}</small>
                    </td>
                    {rows.map((r: any, i: number) => (
                      <td key={r.method}>
                        {r[key] == null
                          ? key === "braking_distance_m" ||
                            key === "total_stopping_distance_m" ||
                            key === "stopping_time_s"
                            ? "Did not stop"
                            : "Unavailable"
                          : `${r[key]}${key === "safety_index" ? "" : unit === "count" ? "" : ` ${unit}`}`}
                        {i > 0 && (
                          <small>{comparisonDelta(r[key], rows[0][key])}</small>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="comparison-insight">
            {comparisonId &&
              (["csv", "pdf"] as const).map((f) => (
                <a
                  key={f}
                  className="btn btn-secondary"
                  href={
                    API + "/api/comparisons/" + comparisonId + "/report/" + f
                  }
                  target="_blank"
                  rel="noreferrer"
                >
                  Export {f.toUpperCase()}
                </a>
              ))}
            <Shield size={16} />
            <span>
              Values come from the same fixed-step model and configuration.
              Adaptive assistance is an experimental controller.
            </span>
          </div>
        </div>
      ) : (
        <div className="empty-state card">
          <div>
            <BarChart3 size={22} />
          </div>
          <h3>Comparison results will appear here</h3>
          <p>
            Select braking methods and run the same configuration through each
            controller.
          </p>
        </div>
      )}
    </>
  );
}

function Scenarios({
  setPage,
  setConfig,
  onError,
}: {
  setPage: (s: string) => void;
  setConfig: (c: Config) => void;
  onError: (s: string) => void;
}) {
  const choose = async (key: string) => {
    try {
      const cfg = await api<Config>("/api/scenarios/" + key + "/config");
      setConfig({
        ...cfg,
        scenario_key: null,
        name:
          scenarioDefaults.find((s) => s.key === key)?.name || "Scenario run",
      });
      setPage("Simulator");
    } catch (e) {
      onError(String(e));
    }
  };
  return (
    <>
      <div className="scenario-intro">
        <div>
          <div className="eyebrow">READY-TO-RUN RESEARCH CONDITIONS</div>
          <h2>Eight ways to challenge the convoy.</h2>
          <p>
            Each card loads a configuration into the physics engine. Parameters
            remain editable before starting.
          </p>
        </div>
        <div className="scenario-count">
          <strong>08</strong>
          <span>SCENARIOS</span>
        </div>
      </div>
      <div className="scenario-grid">
        {scenarioDefaults.map((s, i) => (
          <button
            className="scenario-card"
            key={s.key}
            onClick={() => choose(s.key)}
          >
            <div className={`scenario-visual scen-${i}`}>
              <span className="scenario-no">SCENARIO 0{i + 1}</span>
              <div className="scenario-glyph">
                {i === 0 ? (
                  <Truck size={24} />
                ) : i === 1 ? (
                  <ArrowDownRight size={24} />
                ) : i === 2 ? (
                  <CircleStop size={24} />
                ) : i === 3 ? (
                  <Compass size={24} />
                ) : i === 4 ? (
                  <Truck size={24} />
                ) : i === 5 ? (
                  <Activity size={24} />
                ) : i === 6 ? (
                  <AlertTriangle size={24} />
                ) : (
                  <Shield size={24} />
                )}
              </div>
              <span className="scenario-arrow">
                <ArrowRight size={16} />
              </span>
            </div>
            <div className="scenario-body">
              <h3>{s.name}</h3>
              <p>{s.description}</p>
              <div className="scenario-meta">
                <span>PYBULLET RUN</span>
                <span>EDITABLE CONFIG</span>
              </div>
            </div>
          </button>
        ))}
      </div>
      <div className="scenario-footnote">
        <AlertTriangle size={14} />
        <span>
          Results are experimental outputs from simplified rigid-body and tyre
          assumptions. They are not validated roadworthiness assessments.
        </span>
      </div>
    </>
  );
}

function HistoryPage({
  rows,
  load,
  remove,
  refresh,
}: {
  rows: any[];
  load: (id: string) => void;
  remove: (id: string) => void;
  refresh: () => void;
}) {
  return (
    <>
      <div className="list-toolbar">
        <div>
          <h2>Saved experiments</h2>
          <p>SQLite history stored locally on this machine.</p>
        </div>
        <button className="btn btn-secondary" onClick={refresh}>
          <RotateCcw size={14} />
          Refresh list
        </button>
      </div>
      {rows.length ? (
        <div className="history-list card">
          {rows.map((x) => (
            <div className="history-row" key={x.id}>
              <div className="history-mark">
                <FlaskConical size={17} />
              </div>
              <div className="history-name">
                <strong>{x.name}</strong>
                <span>
                  {new Date(x.created_at).toLocaleString()} · {x.id.slice(0, 8)}
                </span>
              </div>
              <span className={`history-status ${x.status}`}>{x.status}</span>
              <div className="history-result">
                <span>Safety index</span>
                <strong>{x.result?.safety_index ?? "—"}</strong>
              </div>
              <div className="history-result">
                <span>Brake distance</span>
                <strong>
                  {x.result?.braking_distance_m == null
                    ? "—"
                    : `${x.result.braking_distance_m} m`}
                </strong>
              </div>
              <button
                className="icon-btn"
                title="Load run / replay telemetry"
                onClick={() => load(x.id)}
              >
                <ArrowRight size={16} />
              </button>
              <button
                className="icon-btn danger-icon"
                title="Delete simulation"
                onClick={() => remove(x.id)}
              >
                <Trash2 size={15} />
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className="empty-state card">
          <div>
            <History size={22} />
          </div>
          <h3>No saved experiments yet</h3>
          <p>
            Start a simulation to add a configuration snapshot and measured
            telemetry to local history.
          </p>
        </div>
      )}
    </>
  );
}

function Reports({
  rows,
  simId,
  result,
}: {
  rows: any[];
  simId: string | null;
  result: Result | null;
  download: (x: "csv" | "pdf") => void;
  load: (id: string) => void;
}) {
  const [id, setId] = useState(simId || "");
  useEffect(() => {
    if (simId) setId(simId);
  }, [simId]);
  const current = rows.find((x) => x.id === id);
  return (
    <>
      <div className="report-hero card">
        <div className="report-mark">
          <Download size={22} />
        </div>
        <div className="report-heading">
          <div className="eyebrow">DETERMINISTIC EXPORTS</div>
          <h2>Take the results with you.</h2>
          <p>
            Generate a PDF summary or a CSV of the backend telemetry samples. No
            generated data is added to either file.
          </p>
        </div>
        <div className="report-select">
          <label>Simulation record</label>
          <select value={id} onChange={(e) => setId(e.target.value)}>
            <option value="">Choose a saved simulation</option>
            {rows.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name} · {x.status} ·{" "}
                {new Date(x.created_at).toLocaleDateString()}
              </option>
            ))}
          </select>
          {current?.status !== "completed" && (
            <small>Load a completed run to enable exports.</small>
          )}
        </div>
      </div>
      <div className="export-grid">
        <div className="export-card card">
          <div className="export-icon red">
            <Download size={18} />
          </div>
          <div className="export-text">
            <span>DOCUMENT REPORT</span>
            <h3>Simulation summary</h3>
            <p>
              Configuration snapshot, brake result, key stability metrics,
              assumptions and limitations.
            </p>
            <ul>
              <li>Vehicle and road parameters</li>
              <li>Measured and theoretical distances</li>
              <li>Safety events and index</li>
            </ul>
          </div>
          <button
            className="btn btn-secondary"
            disabled={!id || current?.status !== "completed"}
            onClick={() =>
              window.open(
                `${API}/api/reports/${id}/pdf`,
                "_blank",
                "noopener,noreferrer",
              )
            }
          >
            <Download size={14} />
            Export PDF
          </button>
        </div>
        <div className="export-card card">
          <div className="export-icon green">
            <BarChart3 size={18} />
          </div>
          <div className="export-text">
            <span>RAW TELEMETRY</span>
            <h3>Time-series data</h3>
            <p>
              Recorded backend samples ready for your own plots and deeper
              numerical review.
            </p>
            <ul>
              <li>Timestamp and vehicle speed</li>
              <li>Distance, roll, hitch and slip</li>
              <li>Safety index and brake effort</li>
            </ul>
          </div>
          <button
            className="btn btn-secondary"
            disabled={!id || current?.status !== "completed"}
            onClick={() =>
              window.open(
                `${API}/api/reports/${id}/csv`,
                "_blank",
                "noopener,noreferrer",
              )
            }
          >
            <Download size={14} />
            Export CSV
          </button>
        </div>
      </div>
      <div className="report-note">
        <Shield size={16} />
        <span>
          {result
            ? `Current loaded run: safety index ${result.safety_index} (${result.safety_class} simulated risk). `
            : ""}
          Exports describe an academic simulation and do not represent certified
          test data.
        </span>
      </div>
    </>
  );
}

function Documentation() {
  return (
    <>
      <div className="doc-hero">
        <div className="eyebrow">MODEL NOTES · VERSION 0.1.0</div>
        <h2>A transparent simulation, with visible assumptions.</h2>
        <p>
          This local research prototype models a tractor and one to three
          trailers as separate PyBullet rigid bodies. It does not synchronize
          with a physical vehicle.
        </p>
      </div>
      <div className="doc-grid">
        <section className="doc-card card">
          <div className="doc-num">01</div>
          <h3>Simulation pipeline</h3>
          <p>
            Configuration is validated by Pydantic, saved to SQLite, then
            instantiated in an isolated PyBullet DIRECT client. URDF-generated
            chassis and revolute wheel joints step at 1/240 second.
            Point-to-point hitch constraints allow articulation.
          </p>
          <div className="flow-list">
            <span>Validated parameters</span>
            <ArrowRight size={13} />
            <span>Fixed-step physics</span>
            <ArrowRight size={13} />
            <span>Measured telemetry</span>
          </div>
        </section>
        <section className="doc-card card">
          <div className="doc-num">02</div>
          <h3>Braking controllers</h3>
          <ul>
            <li>
              <b>Tractor only:</b> brake torque at tractor wheel joints.
            </li>
            <li>
              <b>Coordinated:</b> tractor and configured trailer brake
              capacities.
            </li>
            <li>
              <b>Load proportional:</b> trailer brake effort scales with loaded
              mass.
            </li>
            <li>
              <b>Adaptive:</b> rule-based reduction on measured slip, roll and
              articulation.
            </li>
          </ul>
          <p>
            All are experimental controller concepts. Adaptive assistance is not
            certified ABS or ESC.
          </p>
        </section>
        <section className="doc-card card">
          <div className="doc-num">03</div>
          <h3>Engineering references</h3>
          <div className="formula-list">
            <div>
              <code>KE = ½ m v²</code>
              <span>kinetic energy · joules</span>
            </div>
            <div>
              <code>d = v² / 2a</code>
              <span>ideal constant-deceleration reference</span>
            </div>
            <div>
              <code>Fgrade = m g sin(θ)</code>
              <span>gravity component along road grade</span>
            </div>
            <div>
              <code>ay = v² / R</code>
              <span>steady-turn lateral acceleration</span>
            </div>
            <div>
              <code>SSF = track / (2 · CG height)</code>
              <span>static stability factor</span>
            </div>
            <div>
              <code>slip = (v − ωr) / max(|v|, ε)</code>
              <span>longitudinal wheel-slip convention</span>
            </div>
          </div>
        </section>
        <section className="doc-card card">
          <div className="doc-num">04</div>
          <h3>Risk index</h3>
          <p>
            Index = 100 × (1 − risk), clipped to 0–100. Risk combines normalized
            peak roll (30%), units with fewer than four contacts (20%), hitch
            angle (25%) and wheel slip (25%). Normalizers: 28°, one unit, 60°
            and 0.5 slip ratio.
          </p>
          <p>
            Ranges 80–100 low, 60–79 moderate, 40–59 high and below 40 critical
            simulated risk. These categories are illustrative, not accident
            probabilities.
          </p>
        </section>
        <section className="doc-card card">
          <div className="doc-num">05</div>
          <h3>Interpretation limits</h3>
          <ul>
            <li>Rigid chassis and simplified wheel/tyre response.</li>
            <li>
              Illustrative mass, geometry and friction values; not manufacturer
              specifications.
            </li>
            <li>
              Road geometry is represented by a tilted plane; curved route is
              approximated by steering.
            </li>
            <li>
              No vehicle-specific validation data or live physical
              synchronization.
            </li>
            <li>
              Wheel contact and safety thresholds are research indicators.
            </li>
          </ul>
        </section>
        <section className="doc-card card">
          <div className="doc-num">06</div>
          <h3>Local run commands</h3>
          <pre>
            .\start.bat{`\n`}# or, in separate terminals{`\n`}cd backend{`\n`}
            python -m venv .venv{`\n`}pip install -r requirements.txt{`\n`}
            uvicorn app.main:app --reload{`\n`}cd frontend{`\n`}npm install
            {`\n`}npm run dev
          </pre>
          <p>
            Interactive API docs: <b>http://127.0.0.1:8000/docs</b>
          </p>
        </section>
      </div>
      <div className="reference-foot">
        <BookOpen size={15} />
        <span>
          Model reference: PyBullet is used as the open-source rigid-body
          dynamics engine. No external vehicle datasets, manufacturer
          specifications or fabricated experimental claims are included.
        </span>
      </div>
    </>
  );
}
