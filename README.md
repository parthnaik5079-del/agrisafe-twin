# AgriSafe Twin

AgriSafe Twin is a local academic simulator for braking and stability experiments with a tractor and one to three trailers. React and Three.js display poses from a FastAPI service running PyBullet DIRECT. SQLite stores experiments, sampled telemetry and safety events.

**Research prototype.** The vehicle, tyres, controllers and safety index are illustrative and lack physical validation. Do not use the results for vehicle certification or to control real equipment.

## Features

- Interactive 3D tractor and trailer simulation with keyboard and on-screen controls
- Configurable loads, road surfaces, grades and braking strategies
- Fixed-step physics, live telemetry, stability indicators and replay
- Matched braking comparisons, SQLite history and PDF and CSV exports
- Fast analysis mode and adjustable graphics quality

## Technology and architecture

The frontend uses React, TypeScript, Vite, Three.js, React Three Fiber and Recharts. The backend uses Python, FastAPI, PyBullet DIRECT, SQLAlchemy and SQLite. ReportLab generates PDF exports.

```text
React / Three.js browser
        | REST and WebSocket
        v
FastAPI service ---- SQLite history
        |
        v
PyBullet physics worker
```

The browser renders measured poses from the physics worker. The service samples telemetry and stores it with each experiment. The frontend and backend can run separately or through Docker Compose.

## Install and run

Clone the repository and enter the project directory.

```sh
git clone https://github.com/parthnaik5079-del/agrisafe-twin.git
cd agrisafe-twin
```

Use Python 3.12 or 3.13 and Node.js 20 or newer. The backend uses the pybullet-arm64 distribution, which provides the `pybullet` import. Wheel availability depends on the platform.

On Windows, run `start.bat` from the project directory. It creates the virtual environment, installs dependencies and starts both servers.

For a manual installation in PowerShell

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
Set-Location frontend
npm ci
Set-Location ..
```

Start the backend and frontend in separate terminals

```powershell
Set-Location backend
..\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

```powershell
Set-Location frontend
npm run dev -- --host 127.0.0.1
```

Open [the simulator](http://127.0.0.1:5173) and [API documentation](http://127.0.0.1:8000/docs). On Linux, `start.sh` provides a launcher. Manual Linux commands use `.venv/bin/python` in place of the Windows interpreter path. Docker users can run `docker compose up --build`.

## Using the simulator

Configure the vehicle, trailers and road before starting. Interactive mode streams measured poses and accepts throttle, brake and steering inputs. Fast Analysis runs the same fixed-step model without continuous rendering and stores samples for replay. The road and vehicle configuration require a new run after changes.

Use W and S for throttle and brake, A and D for steering, Space for emergency braking and P to pause or resume. Releasing a key clears its input. Camera and graphics settings can change during a run. Balanced is the default quality. The performance panel is available in Model settings.

Compare systems runs the selected strategies with the same initial configuration. History and Reports provide stored results, replay and PDF or CSV exports. A stopping result appears only after speed remains below 0.35 m/s for at least 0.2 seconds after the brake trigger. A missing result means the threshold was not met during the recorded run.

## Validation

From the project root on Windows

```powershell
Set-Location backend
..\.venv\Scripts\python.exe -m pytest -q
..\.venv\Scripts\python.exe validate_physics.py
..\.venv\Scripts\python.exe validate_physics.py --soak 300 --realtime --output soak-results.json
..\.venv\Scripts\python.exe validate_recovery.py
..\.venv\Scripts\python.exe benchmark.py --steps 1200 --compare --output benchmark-results.json
Set-Location ../frontend
npm run lint
npm run build
npm run test:e2e
```

The browser tests require installed Google Chrome. They start separate test servers on ports 18000 and 15173 and use a separate SQLite database. The recovery test uses a temporary database and port 18010. See [PERFORMANCE_REPORT.md](PERFORMANCE_REPORT.md) for measured results and limitations.

## Model and storage

Physics advances at 1/240 second in PyBullet DIRECT. Wheel torques, steering joints, point-to-point hitches and contact forces determine motion. Telemetry is sampled at 20 Hz and persisted in batches. The frontend interpolates recorded poses using a render loop and updates the dashboard at a lower frequency. The backend uses a single physics worker to keep Bullet operations on the same thread.

The ground is a tilted plane. Curves use a steering command on that plane. The model omits calibrated tyre and suspension dynamics, obstacle classification and validated hitch compliance. Wheel contact and slip are approximations. Safety warnings and the index are experimental indicators sampled at 20 Hz. Rollover counts use sampled body roll of at least 90 degrees. Wheel lift events count transitions into reduced wheel contact per unit.

The default database is `backend/app/agrisafe.sqlite3`. Set `AGRISAFE_DB` to use a different SQLite file. Existing records are preserved. Schema additions and indexes are created without replacing records. A backend restart marks interrupted runs as errors and retains already persisted samples.

## API

| Route | Purpose |
|---|---|
| `GET /api/health`, `GET /api/performance` | Health and measured runtime metrics |
| `GET /api/scenarios`, `GET /api/scenarios/{key}/config` | Scenario definitions |
| `POST /api/simulations`, `GET /api/simulations` | Create and list experiments |
| `GET /api/simulations/{id}` | Configuration and result |
| `PUT /api/simulations/{id}/config` | Update a created or reset record |
| `POST /api/simulations/{id}/start?mode=interactive` | Start a run, or use `mode=fast` |
| `POST /api/simulations/{id}/pause`, `/resume`, `/stop`, `/reset` | Lifecycle controls |
| `GET /api/simulations/{id}/telemetry` | Recorded samples |
| `DELETE /api/simulations/{id}` | Delete a record |
| `POST /api/comparisons` | Run matched strategy comparisons |
| `GET /api/comparisons/{id}/report/{format}` | Comparison PDF or CSV |
| `GET /api/reports/{id}/pdf`, `/csv` | Experiment reports |
| `WS /ws/simulation/{id}` | Live telemetry and controls |

## Reference calculations

Kinetic energy is `0.5 m v²`. Ideal braking distance is `v² / (2 μg)` under constant deceleration. Reaction distance is `v × reaction time`. Grade force is `mg sin(θ)`. Static stability factor is `track width / (2 × CG height)`. The report distinguishes these reference calculations from measured simulation results.
