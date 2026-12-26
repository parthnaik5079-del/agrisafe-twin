"""Run reproducible physics checks and optional continuous simulation soak."""
import argparse
import json
import time
from pathlib import Path
import psutil

from app.physics.engine import DT, PhysicsEngine
from app.schemas import SimulationConfig, TrailerConfig
from app.simulation import Run


def config(trailers=1, **road):
    return SimulationConfig(vehicle={"trailers":[TrailerConfig() for _ in range(trailers)]},
                            road={"duration_s":4,"braking_time_s":2,**road})


def experiment(name, cfg):
    run=Run(cfg)
    try:
        while run.world.time < cfg.road.duration_s: run.advance(4)
        result=run.result()
        return {"scenario":name,"steps":run.world._steps,
                "final_speed_mps":round(run.last["speed_mps"],3),
                "distance_m":round(run.last["distance_m"],3),
                "final_hitch_deg":run.last["hitch_angles_deg"],
                "final_contacts":run.last["wheel_contacts"],
                **{k:result[k] for k in ("stopped","braking_distance_m","max_roll_deg",
                    "max_articulation_deg","max_wheel_slip","wheel_lift_units","safety_index")}}
    finally:run.close()


def scenarios():
    cases=[("normal",config()),("two trailers",config(2)),("three trailers",config(3)),
           ("downhill",config(2,road_type="downhill",slope_deg=8)),
           ("emergency",config(braking_time_s=.5)),
           ("uneven cargo",config()),("curve",config(2,road_type="curved",curve_radius_m=14)),
           ("dry",config()),("low friction",config(surface="mud"))]
    cases[5][1].vehicle.trailers[0].left_load_fraction=.8
    for mode in ("tractor_only","simultaneous","proportional","adaptive"):
        cfg=config(2,road_type="downhill",slope_deg=6,surface="wet asphalt")
        cfg.braking_mode=mode
        cases.append(("strategy "+mode,cfg))
    results=[experiment(name,cfg) for name,cfg in cases]
    resets=[]
    for _ in range(10):
        world=PhysicsEngine(config())
        try:
            for i in range(12):world.step(measure=False)
        finally:world.close()
        resets.append(world.client)
    return {"scenarios":results,"reset_clients_after_close":resets}


def soak(seconds, realtime=False):
    process=psutil.Process()
    world=PhysicsEngine(config())
    start=time.perf_counter()
    samples=[]
    try:
        for i in range(round(seconds/DT)):
            # Alternate actual controls to exercise the same fixed-step world.
            control={"throttle":.35 if i%2400<1500 else 0,
                     "brake":.2 if i%2400>=1500 else 0,"steering":0}
            frame=world.step(control,measure=i%12==11)
            if realtime and i%12==11:
                time.sleep(max(0,start+world.time-time.perf_counter()))
            if i%2400==2399:
                samples.append({"sim_seconds":round(world.time,2),
                                "rss_mb":round(process.memory_info().rss/1048576,2),
                                "cpu_percent":process.cpu_percent(),
                                "elapsed_s":round(time.perf_counter()-start,2),
                                "speed_mps":round(frame["speed_mps"],3)})
        return {"sim_seconds":round(world.time,2),"wall_seconds":round(time.perf_counter()-start,2),
                "samples":samples}
    finally:world.close()


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--soak",type=float,default=0)
    parser.add_argument("--realtime",action="store_true")
    parser.add_argument("--output",default="validation-results.json")
    args=parser.parse_args()
    result=soak(args.soak,args.realtime) if args.soak else scenarios()
    Path(args.output).write_text(json.dumps(result,indent=2),encoding="utf-8")
    print(json.dumps(result if not args.soak else {k:v for k,v in result.items() if k!="samples"},indent=2))
