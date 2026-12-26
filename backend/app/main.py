from __future__ import annotations
import asyncio
import csv
import io
import json
import math
import logging
import os
import uuid
from time import perf_counter
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Any

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, Response
from sqlalchemy import select, delete

from app.database import Base, engine as db_engine, SessionLocal, Simulation, Telemetry, SafetyEvent, Comparison, ensure_indexes
from app.schemas import SimulationConfig, ControlInput, ComparisonRequest, SCENARIOS
from app.simulation import Run, PHYSICS_WORKER, active_clients
from app.reports import make_report, comparison_report
import psutil
DT=1/240
from app.metrics import kinetic_energy_j, ideal_braking_distance_m, reaction_distance_m, grade_force_n, static_stability_factor

Base.metadata.create_all(db_engine)
ensure_indexes()

@asynccontextmanager
async def lifespan(_):
    # A process restart cannot resume a Bullet world. Preserve its recorded data.
    with SessionLocal() as db:
        for row in db.scalars(select(Simulation).where(Simulation.status.in_(["initializing","running","paused"]))):
            row.status="error"
            row.result_json=_dump({"error":"Simulation interrupted by backend restart"})
        db.commit()
    yield
    for sid in tuple(TASKS):
        STOP[sid]=True
        if sid in PAUSES: PAUSES[sid].set()
    if TASKS: await asyncio.gather(*tuple(TASKS.values()),return_exceptions=True)

app = FastAPI(title="AgriSafe Twin API", version="0.1.0", lifespan=lifespan, description="Academic multi-trailer braking and stability simulation. Illustrative parameters; not for vehicle certification.")
origins=os.environ.get("AGRISAFE_ORIGINS","http://localhost:5173,http://127.0.0.1:5173").split(",")
app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["*"], allow_headers=["*"])

TASKS: dict[str, asyncio.Task] = {}
STOP: dict[str, bool] = {}
PAUSES: dict[str, asyncio.Event] = {}
CLIENTS: dict[str, set[WebSocket]] = {}
STATES: dict[str,str] = {}
RUN_METRICS: dict[str,dict] = {}
CONTROL: dict[str,dict] = {}
logger = logging.getLogger("agrisafe")
PROCESS = psutil.Process()

def _dump(obj: Any) -> str: return json.dumps(obj, separators=(",",":"), allow_nan=False)
def _get(session, sid: str) -> Simulation:
    item=session.get(Simulation,sid)
    if item is None: raise HTTPException(404,"Simulation not found")
    return item

async def _broadcast(sid: str, payload: dict):
    dead=[]
    for client in tuple(CLIENTS.get(sid,set())):
        try: await asyncio.wait_for(client.send_json(payload),timeout=0.15)
        except Exception: dead.append(client)
    for client in dead: CLIENTS.get(sid,set()).discard(client)

def _config_for_scenario(config: SimulationConfig) -> SimulationConfig:
    if not config.scenario_key: return config
    scenario=next((x for x in SCENARIOS if x["key"]==config.scenario_key),None)
    if scenario is None: raise HTTPException(400,"Unknown scenario key")
    data=config.model_dump()
    # Scenario values are authoritative; default nested items are replaced by the scenario's trailer list.
    for section in ("vehicle","road"):
        values=scenario.get(section,{})
        if values:
            if section=="vehicle" and "trailers" in values:
                defaults=data[section]
                defaults.update({k:v for k,v in values.items() if k!="trailers"})
                trailers=[]
                for t in values["trailers"]:
                    item=defaults["trailers"][0].copy(); item.update(t); trailers.append(item)
                defaults["trailers"]=trailers
            else: data[section].update(values)
    return SimulationConfig.model_validate(data)

@app.get("/api/health")
def health():
    return {"status":"ok","physics":"PyBullet DIRECT","version":app.version,
            "active_simulations":len(STATES),"active_physics_clients":active_clients()}

@app.get("/api/performance")
def performance():
    return {**health(),"backend_cpu_percent":PROCESS.cpu_percent(),"backend_memory_mb":round(PROCESS.memory_info().rss/1048576,2),
            "runs":list(RUN_METRICS.values())}

@app.get("/api/scenarios")
def scenarios(): return SCENARIOS

@app.get("/api/scenarios/{key}/config")
def scenario_config(key: str):
    return _config_for_scenario(SimulationConfig(scenario_key=key)).model_dump()

@app.post("/api/simulations")
def create_simulation(config: SimulationConfig):
    config=_config_for_scenario(config)
    sid=str(uuid.uuid4())
    with SessionLocal() as db:
        snapshot={**config.model_dump(),"software_version":app.version}
        record=Simulation(id=sid,name=config.name,status="created",config_json=_dump(snapshot))
        db.add(record); db.commit()
    return {"id":sid,"name":config.name,"status":"created","config":snapshot}

@app.get("/api/simulations")
def list_simulations(q: str | None=None, limit: int=100):
    with SessionLocal() as db:
        stmt=select(Simulation).order_by(Simulation.created_at.desc()).limit(max(1,min(limit,500)))
        rows=db.scalars(stmt).all()
        if q: rows=[x for x in rows if q.casefold() in x.name.casefold()]
        return [{"id":x.id,"name":x.name,"status":x.status,"created_at":x.created_at.isoformat(),"result":json.loads(x.result_json) if x.result_json else None} for x in rows]

@app.get("/api/simulations/{sid}")
def get_simulation(sid: str):
    with SessionLocal() as db:
        x=_get(db,sid)
        return {"id":x.id,"name":x.name,"status":x.status,"created_at":x.created_at.isoformat(),"config":json.loads(x.config_json),"result":json.loads(x.result_json) if x.result_json else None}

@app.put("/api/simulations/{sid}/config")
def update_simulation_config(sid: str, config: SimulationConfig):
    config=_config_for_scenario(config)
    with SessionLocal() as db:
        record=_get(db,sid)
        if record.status != "created" or sid in TASKS:
            raise HTTPException(409,"Reset the simulation before changing its configuration")
        snapshot={**config.model_dump(),"software_version":app.version}
        record.name=config.name
        record.config_json=_dump(snapshot)
        db.commit()
    return {"id":sid,"name":config.name,"status":"created","config":snapshot}

async def _worker(fn, *args):
    return await asyncio.get_running_loop().run_in_executor(PHYSICS_WORKER, fn, *args)


def _persist_frames(sid, frames, events):
    with SessionLocal() as db:
        db.add_all(Telemetry(simulation_id=sid,time_s=f["time_s"],payload_json=_dump(f)) for f in frames)
        db.add_all(SafetyEvent(simulation_id=sid,time_s=e["time_s"],kind=e["kind"],
                              severity=e["severity"],message=e["message"]) for e in events)
        db.commit()


def _set_record(sid, status, result=None):
    with SessionLocal() as db:
        record=db.get(Simulation,sid)
        if record:
            record.status=status
            if result is not None: record.result_json=_dump(result)
            db.commit()


async def _run_simulation(sid, config, mode):
    run=None
    pending=[]
    events=[]
    saved_events=0
    started=perf_counter()
    try:
        run=await _worker(Run,config)
        started=perf_counter()
        await asyncio.to_thread(_set_record,sid,"running")
        STATES[sid]="running"
        await _broadcast(sid,{"type":"status","status":"running"})
        while run.world.time < config.road.duration_s and not STOP.get(sid,False):
            await PAUSES[sid].wait()
            if STOP.get(sid,False): break
            blocks=20 if mode=="fast" else 1
            control=CONTROL.get(sid)
            frames=await _worker(run.advance,blocks,control)
            elapsed=max(.001,perf_counter()-started)
            RUN_METRICS[sid]={"id":sid,"steps_per_second":round(run.world._steps/elapsed,1),
                              "realtime_factor":round(run.world.time/elapsed,2)}
            pending.extend(frames)
            events.extend(run.events[saved_events:])
            saved_events=len(run.events)
            if len(pending)>=20:
                await asyncio.to_thread(_persist_frames,sid,pending,events)
                pending=[]
                events=[]
            if mode=="interactive" and frames and STATES.get(sid)=="running":
                await _broadcast(sid,{"type":"frame",**frames[-1]})
                deadline=started+run.world.time
                await asyncio.sleep(max(0,deadline-perf_counter()))
            else:
                await asyncio.sleep(0)
        if pending or events:
            await asyncio.to_thread(_persist_frames,sid,pending,events)
        result=run.result()
        status="stopped" if STOP.get(sid,False) else "completed"
        await asyncio.to_thread(_set_record,sid,status,result)
        STATES[sid]=status
        await _broadcast(sid,{"type":"status","status":status,"result":result})
    except Exception as exc:
        logger.exception("Simulation %s failed",sid)
        STATES[sid]="error"
        await asyncio.to_thread(_set_record,sid,"error",{"error":str(exc)})
        await _broadcast(sid,{"type":"status","status":"error","error":str(exc)})
    finally:
        if run is not None: await _worker(run.close)
        STOP.pop(sid,None)
        PAUSES.pop(sid,None)
        TASKS.pop(sid,None)
        CONTROL.pop(sid,None)
        STATES.pop(sid,None)
        RUN_METRICS.pop(sid,None)


@app.post("/api/simulations/{sid}/start")
async def start_simulation(sid: str, mode: str="interactive"):
    if mode not in ("interactive","fast"): raise HTTPException(422,"Unknown execution mode")
    if sid in TASKS: raise HTTPException(409,"Simulation is already active")
    with SessionLocal() as db:
        record=_get(db,sid)
        config=SimulationConfig.model_validate_json(record.config_json)
        if record.status in ("completed","stopped","error"):
            raise HTTPException(409,"Reset the simulation before starting it again")
        record.status="initializing"
        db.commit()
    STOP[sid]=False
    PAUSES[sid]=asyncio.Event()
    PAUSES[sid].set()
    STATES[sid]="initializing"
    TASKS[sid]=asyncio.create_task(_run_simulation(sid,config,mode))
    return {"id":sid,"status":"initializing","mode":mode}


@app.post("/api/simulations/{sid}/pause")
async def pause_simulation(sid: str):
    if STATES.get(sid)!="running": raise HTTPException(409,"Simulation is not running")
    PAUSES[sid].clear()
    STATES[sid]="paused"
    await asyncio.to_thread(_set_record,sid,"paused")
    await _broadcast(sid,{"type":"status","status":"paused"})
    return {"status":"paused"}


@app.post("/api/simulations/{sid}/resume")
async def resume_simulation(sid: str):
    if STATES.get(sid)!="paused": raise HTTPException(409,"Simulation is not paused")
    STATES[sid]="running"
    PAUSES[sid].set()
    await asyncio.to_thread(_set_record,sid,"running")
    await _broadcast(sid,{"type":"status","status":"running"})
    return {"status":"running"}


@app.post("/api/simulations/{sid}/stop")
async def stop_simulation(sid: str):
    if sid not in TASKS: raise HTTPException(409,"Simulation is not active")
    STOP[sid]=True
    PAUSES[sid].set()
    await TASKS[sid]
    return {"status":"stopped"}


@app.post("/api/simulations/{sid}/reset")
async def reset_simulation(sid: str):
    if sid in TASKS: await stop_simulation(sid)
    with SessionLocal() as db:
        record=_get(db,sid)
        db.execute(delete(Telemetry).where(Telemetry.simulation_id==sid))
        db.execute(delete(SafetyEvent).where(SafetyEvent.simulation_id==sid))
        record.status="created"
        record.result_json=None
        db.commit()
    return {"status":"created"}


@app.post("/api/simulations/{sid}/controls")
async def controls(sid: str, controls: ControlInput):
    if STATES.get(sid)!="running": raise HTTPException(409,"Simulation is not running")
    CONTROL[sid]=controls.model_dump()
    return {"accepted":True,"controls":CONTROL[sid]}

@app.post("/api/simulations/{sid}/controls/automatic")
async def automatic_controls(sid: str):
    if STATES.get(sid)!="running": raise HTTPException(409,"Simulation is not running")
    CONTROL.pop(sid,None)
    return {"accepted":True,"mode":"automatic"}


@app.get("/api/simulations/{sid}/results")
def results(sid: str):
    with SessionLocal() as db:
        record=_get(db,sid)
        if not record.result_json: raise HTTPException(409,"Results are not available yet")
        return json.loads(record.result_json)

@app.get("/api/simulations/{sid}/telemetry")
def get_telemetry(sid: str, limit: int=10000):
    with SessionLocal() as db:
        _get(db,sid)
        rows=db.scalars(select(Telemetry).where(Telemetry.simulation_id==sid).order_by(Telemetry.time_s).limit(max(1,min(limit,10000)))).all()
        return [json.loads(x.payload_json) for x in rows]

@app.delete("/api/simulations/{sid}")
async def delete_simulation(sid: str):
    if sid in TASKS: await stop_simulation(sid)
    with SessionLocal() as db:
        record=_get(db,sid)
        db.execute(delete(Telemetry).where(Telemetry.simulation_id==sid))
        db.execute(delete(SafetyEvent).where(SafetyEvent.simulation_id==sid))
        db.delete(record); db.commit()
    return {"deleted":sid}

@app.websocket("/ws/simulation/{sid}")
async def websocket_simulation(ws: WebSocket, sid: str):
    with SessionLocal() as db:
        if db.get(Simulation,sid) is None: await ws.close(code=4404); return
    await ws.accept(); CLIENTS.setdefault(sid,set()).add(ws)
    try:
        await ws.send_json({"type":"connected","id":sid})
        while True:
            try:
                message=await asyncio.wait_for(ws.receive_json(),timeout=15)
            except asyncio.TimeoutError:
                await ws.send_json({"type":"heartbeat"})
                continue
            if isinstance(message,dict) and "controls" in message and STATES.get(sid)=="running":
                CONTROL[sid]=ControlInput.model_validate(message["controls"]).model_dump()
    except WebSocketDisconnect: pass
    except (ValueError, RuntimeError):
        logger.info("Invalid or disconnected simulation stream %s",sid)
    finally:
        CLIENTS.get(sid,set()).discard(ws)
        if not CLIENTS.get(sid): CLIENTS.pop(sid,None)

@app.post("/api/comparisons")
async def compare(req: ComparisonRequest):
    if len(set(req.methods))!=len(req.methods): raise HTTPException(400,"Braking methods must be unique")
    config=_config_for_scenario(req.config)
    rows=[]
    for method in req.methods:
        cfg=config.model_copy(deep=True)
        cfg.braking_mode=method
        run=await _worker(Run,cfg)
        try:
            while run.world.time < cfg.road.duration_s:
                await _worker(run.advance,20)
            r=run.result()
            rows.append({"method":method,**r,"peak_wheel_slip":r["max_wheel_slip"]})
        finally:
            await _worker(run.close)
    cid=str(uuid.uuid4())
    def save():
        with SessionLocal() as db:
            db.add(Comparison(id=cid,config_json=_dump(config.model_dump()),result_json=_dump(rows)))
            db.commit()
    await asyncio.to_thread(save)
    return {"id":cid,"methods":rows,"note":"Each method uses the same configuration and fixed timestep."}

@app.get("/api/comparisons/{cid}/report/{format}")
def comparison_export(cid: str, format: str):
    with SessionLocal() as db:
        row=db.get(Comparison,cid)
        if row is None: raise HTTPException(404,"Comparison not found")
        config=json.loads(row.config_json); results=json.loads(row.result_json)
    if format=="pdf":
        return StreamingResponse(comparison_report(config,results),media_type="application/pdf",
                                 headers={"Content-Disposition":f'attachment; filename="comparison-{cid[:8]}.pdf"'})
    if format=="csv":
        out=io.StringIO(); keys=["method","braking_distance_m","stopping_time_s","max_roll_deg","max_articulation_deg","peak_wheel_slip","wheel_lift_events","rollover_events","safety_index"]
        writer=csv.DictWriter(out,fieldnames=keys,extrasaction="ignore");writer.writeheader();writer.writerows(results)
        return Response(out.getvalue(),media_type="text/csv",headers={"Content-Disposition":f'attachment; filename="comparison-{cid[:8]}.csv"'})
    raise HTTPException(404,"Unknown report format")
@app.get("/api/reports/{sid}/csv")
def report_csv(sid: str):
    with SessionLocal() as db:
        record=_get(db,sid); rows=db.scalars(select(Telemetry).where(Telemetry.simulation_id==sid).order_by(Telemetry.time_s)).all()
        out=io.StringIO(); writer=csv.writer(out); writer.writerow(["time_s","speed_mps","speed_kmh","distance_m","safety_index","lateral_accel_mps2","brake_effort","max_roll_deg","max_articulation_deg","max_wheel_slip"])
        for item in rows:
            x=json.loads(item.payload_json); writer.writerow([x["time_s"],x["speed_mps"],x["speed_kmh"],x["distance_m"],x["safety_index"],x["lateral_accel_mps2"],x["brake_effort"],max(abs(a["roll_deg"]) for a in x["angles"]),max([abs(a) for a in x["hitch_angles_deg"]]+[0]),max([abs(a) for a in x["wheel_slip"]]+[0])])
        return StreamingResponse(iter([out.getvalue()]),media_type="text/csv",headers={"Content-Disposition":f'attachment; filename="agrisafe-{sid[:8]}.csv"'})

@app.get("/api/reports/{sid}/pdf")
def report_pdf(sid: str):
    with SessionLocal() as db:
        item=_get(db,sid)
        if not item.result_json: raise HTTPException(409,"Run the simulation before exporting a report")
        result=json.loads(item.result_json)
        if "error" in result: raise HTTPException(409,"Simulation failed")
        cfg=json.loads(item.config_json)
        samples=[json.loads(x.payload_json) for x in db.scalars(select(Telemetry).where(Telemetry.simulation_id==sid).order_by(Telemetry.time_s))]
        name=item.name
    return StreamingResponse(make_report(name,cfg,result,samples),media_type="application/pdf",
                             headers={"Content-Disposition":f'attachment; filename="agrisafe-{sid[:8]}.pdf"'})
