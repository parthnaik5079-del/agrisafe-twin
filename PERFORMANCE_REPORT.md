# AgriSafe Twin performance and verification report

## Scope

The existing React, Three.js, FastAPI and PyBullet application was repaired in place. All motion and safety readings originate in the local physics model. The model is illustrative and has no physical validation.

## Baseline and profiling

The initial profiled run used 120 fixed steps and measured telemetry every step. The profiler showed about 0.60 s in Bullet stepping and 0.16 s in the measurement routine within a 1.16 s profile. The measurement path made 10,800 individual joint-state calls.

| Trailers | Original profiled steps/s | Final dense steps/s | Final sampled steps/s |
|---|---:|---:|---:|
| 1 | 799.6 | 2,036.9 | 2,634.8 |
| 2 | 652.8 | 1,379.8 | 1,677.2 |
| 3 | 393.6 | 904.8 | 1,247.6 |

The original figures include profiler overhead and use 120 steps. The final figures use 1,200 steps without profiling. They are useful observations, and do not establish a controlled end-to-end speedup. Physics and steering were also corrected between versions.

The final dense and sampled runs use identical configurations and 1,200 physics steps. Sampling every 12 steps reduced elapsed time by 22.7%, 17.7% and 27.5% for one, two and three trailers respectively. Their final tractor positions matched exactly in the recorded runs. Both retain the 1/240 s physics timestep. See `backend/benchmark-results.json`.

The initial production JavaScript bundle was 1,470.24 KB (403.75 KB gzip). The final entry chunk was 218.14 KB (66.67 KB gzip). The scene and chart chunks were 844.65 KB (226.99 KB gzip) and 408.66 KB (111.75 KB gzip). These lazy chunks still load when needed. Vite warns about the scene chunk size.

## Graphics measurements

Headless Chrome with SwiftShader, 1280 × 720, device pixel ratio 1, idle viewport.

| Mode | Measured FPS |
|---|---:|
| Performance | 27 |
| Balanced | 31 |
| High | 30 |

Earlier runs measured 32/27/27 and 28/24/25 FPS respectively. The final run occurred alongside local verification work. These measurements do not establish performance on an Intel i5 laptop with integrated graphics. Balanced 45–60 FPS remains unverified. The last measurement is saved in `frontend/graphics-benchmark.json`.

## Physics scenarios

Each scenario ran the actual engine for four simulated seconds. Braking begins at 2 s unless stated otherwise. A stop requires speed below 0.35 m/s for 0.2 s. Distances below are model outputs and are sensitive to the simplified tyres and short test duration.

| Scenario | Stopped | Braking distance (m) | Final speed (m/s) | Peak articulation (°) |
|---|---|---:|---:|---:|
| Normal | Yes | 2.00 | 0.00 | 0.01 |
| Two trailers | Yes | 1.96 | 0.00 | 0.00 |
| Three trailers | Yes | 1.98 | 0.00 | 0.00 |
| Downhill | Yes | 4.13 | 0.01 | 0.01 |
| Emergency, trigger at 0.5 s | Yes | 2.63 | 0.00 | 0.01 |
| Uneven cargo | Yes | 2.07 | 0.00 | 0.24 |
| Curve, 14 m radius | Yes | 2.01 | 0.00 | 20.49 |
| Dry road | Yes | 2.00 | 0.00 | 0.01 |
| Mud | Yes | 3.65 | 0.00 | 0.00 |

The strategy comparison used two trailers, a 6° descent and wet asphalt. Tractor-only and adaptive braking did not meet the stopping threshold within four seconds. Simultaneous and proportional braking recorded 4.74 m and 4.88 m respectively. Adaptive feedback reduced effort under measured slip and did not outperform the other methods in this case. Full results and ten reset checks are in `backend/validation-results.json`. All ten physics clients were disconnected.

The turning regression also ran two seconds without braking on a 14 m curve. Tractor heading changed by about 40°, and both trailers turned. Peak articulation stayed below 40° in the automated test.

## Continuous run

A real-time, fixed-step simulation ran for 300.00 simulated seconds and 300.01 wall seconds. It exercised alternating throttle and brake controls. Thirty samples at ten-second intervals recorded process RSS from 62.85 to 62.96 MB. Average sampled process CPU after the first interval was 9.01%, with a maximum of 17.7%. This single-process test showed no progressive memory growth. It does not establish leak freedom for long browser sessions or multiple concurrent runs. See `backend/soak-results.json`.

## Repairs

- Corrected wheel torque direction, hitch anchor coordinates, neighbouring collision filtering and relative trailer articulation.
- Moved trailer axles into a rear group and limited steering actuator velocity to address excessive turning instability.
- Used cargo mass distribution and inertia in the rigid-body model and added measured wheel contact, slip, hitch and load transfer readings.
- Separated fixed-step physics from API handling, batched database writes and used SQLite WAL and indexes.
- Added explicit run states, fast analysis, lifecycle controls, keyboard release handling and reconnection with backoff.
- Interpolated backend poses in the render loop, reused scene resources and limited dashboard updates and chart history.
- Added graphics settings, viewport fullscreen, measured performance indicators and clearer error states.
- Preserved unavailable stopping results, corrected comparison event counts and expanded PDF and CSV exports.
- Preserved existing SQLite records and marked interrupted runs as errors on restart.
- Reused reset records on rerun and guarded the interface against stale responses after reset.

## Verification

- All 17 pytest tests passed, covering formulas, schemas, initialization, connected units, braking commands, turning, report generation and API persistence.
- All five Playwright tests passed, covering navigation, scenario loading, configuration validation, manual and keyboard controls, fast analysis, exports, replay, comparisons, reconnection and graphics settings.
- TypeScript checking and the Vite production build passed.
- The recovery script interrupted and restarted a separate backend against a temporary database, verified the retained error record and reconnected its stream.

## Modified files

- Backend core and data `backend/app/physics/engine.py`, `backend/app/metrics.py`, `backend/app/simulation.py`, `backend/app/main.py`, `backend/app/database.py`, `backend/app/reports.py`.
- Backend tests and measurements `backend/tests/test_simulation.py`, `backend/tests/test_metrics.py`, `backend/tests/test_api.py`, `backend/benchmark.py`, `backend/validate_physics.py`, `backend/validate_recovery.py`, and the three results JSON files.
- Frontend `frontend/src/App.tsx`, `Scene.tsx`, `useSimulationStream.ts`, `types.ts`, `ChartCard.tsx`, `ComparisonChart.tsx`, `styles.css` and `main.tsx` under `frontend/src`.
- Graphics measurement `frontend/graphics-benchmark.json`.
- Tooling and installation `backend/requirements.txt`, `frontend/package.json`, `frontend/package-lock.json`, `frontend/tsconfig.json`, `frontend/vite.config.ts`, `frontend/playwright.config.ts`, both `frontend/e2e` specs, `start.bat`, `.gitignore`, `README.md` and `PERFORMANCE_REPORT.md`.

## Remaining limitations

- No measured vehicle data, detailed suspension, tyre relaxation, compliant hitches or certified brake controller. Sphere contact geometry approximates tyres.
- The road is an infinite tilted plane. Curved and S-shaped driving use steering commands on that plane. The visual road does not constrain the physics.
- Safety indices, wheel lift, roll and rollover counts use 20 Hz sampled values. Short events between samples may be missed. Wheel lift may reflect contact solver variation.
- The system has no obstacle collision classification. Collision counts are unavailable.
- SQLite stores 20 Hz samples. The full 240 Hz physics trace is not retained.
- The single physics worker serializes Bullet work. Concurrent comparisons can delay other runs.
- Hardware-specific FPS targets, multi-hour browser memory behaviour and exhaustive manual testing of every input remain unverified.
