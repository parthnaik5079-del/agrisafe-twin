"""Shared fixed-step execution and result aggregation for both run modes."""
import math
import time
from concurrent.futures import ThreadPoolExecutor
from threading import Lock

from app.metrics import (grade_force_n, ideal_braking_distance_m, kinetic_energy_j,
                         reaction_distance_m, static_stability_factor)
from app.physics.engine import DT, PhysicsEngine

SAMPLE_STEPS = 12
# Bullet client creation, stepping and cleanup all run on the same worker thread.
PHYSICS_WORKER = ThreadPoolExecutor(max_workers=1, thread_name_prefix="bullet")
_clients=0
_client_lock=Lock()

def active_clients():
    with _client_lock:return _clients


class Run:
    def __init__(self, config):
        global _clients
        self.config = config
        self.world = PhysicsEngine(config)
        with _client_lock:_clients+=1
        self.events = []
        self.seen = set()
        self.last = None
        self.start_speed = self.max_roll = self.max_art = self.max_slip = 0.0
        self.max_lat = self.max_decel = 0.0
        self.min_safety = 100
        self.lift = self.samples = 0
        self.brake_start = self.stop_time = self.brake_distance = None
        self.stop_candidate = None
        self.lift_events = self.rollover_events = 0
        self._lift_units = set()
        self._rolled_units = set()
        self.started = time.perf_counter()

    def advance(self, blocks=1, controls=None):
        frames = []
        for _ in range(blocks):
            if self.world.time >= self.config.road.duration_s:
                break
            for _ in range(SAMPLE_STEPS):
                self.world.step(controls, measure=False)
            frame = self.world._measure()
            self.record(frame)
            frames.append(frame)
        return frames

    def record(self, x):
        t = x["time_s"]
        self.samples += 1
        self.min_safety=min(self.min_safety,x["safety_index"])
        self.max_roll = max(self.max_roll, *(abs(a["roll_deg"]) for a in x["angles"]))
        self.max_art = max(self.max_art, *(abs(a) for a in x["hitch_angles_deg"]), 0)
        self.max_slip = max(self.max_slip, *(abs(a) for a in x["wheel_slip"]), 0)
        self.max_lat = max(self.max_lat, x["lateral_accel_mps2"])
        self.lift = max(self.lift, sum(c < n for c, n in zip(x["wheel_contacts"], x["wheel_totals"])))
        lifted = {i for i,(c,n) in enumerate(zip(x["wheel_contacts"],x["wheel_totals"])) if c < n}
        rolled = {i for i,a in enumerate(x["angles"]) if abs(a["roll_deg"]) >= 90}
        self.lift_events += len(lifted - self._lift_units)
        self.rollover_events += len(rolled - self._rolled_units)
        self._lift_units, self._rolled_units = lifted, rolled
        if self.last:
            dt = t - self.last["time_s"]
            if dt > 0:
                self.max_decel = max(self.max_decel, (self.last["speed_mps"]-x["speed_mps"])/dt)
        trigger = self.config.road.braking_time_s
        if t < trigger:
            self.start_speed = max(self.start_speed, x["speed_mps"])
        if t >= trigger and self.brake_start is None:
            self.brake_start = x["distance_m"]
        if self.brake_distance is None:
            if t > trigger + .25 and x["speed_mps"] < .35:
                if self.stop_candidate is None:
                    self.stop_candidate = (t, x["distance_m"])
                if t - self.stop_candidate[0] >= .2 - 1e-8:
                    self.brake_distance = max(0, self.stop_candidate[1] - (self.brake_start or 0))
                    self.stop_time = self.stop_candidate[0] - trigger
            else:
                self.stop_candidate = None
        for event in x["events"]:
            key = (event["kind"], event["severity"])
            if key not in self.seen:
                self.seen.add(key)
                self.events.append({**event, "time_s": round(t, 3)})
        self.last = x

    def result(self):
        cfg = self.config
        speed = self.start_speed
        mass = cfg.vehicle.tractor_mass_kg + sum(t.total_mass_kg for t in cfg.vehicle.trailers)
        index = self.min_safety if self.last else None
        ideal = ideal_braking_distance_m(speed, cfg.road.mu * 9.81)
        return {"stopped": self.brake_distance is not None,
                "braking_distance_m": round(self.brake_distance, 2) if self.brake_distance is not None else None,
                "total_stopping_distance_m": round(self.brake_distance+reaction_distance_m(speed,cfg.road.reaction_time_s),2) if self.brake_distance is not None else None,
                "stopping_time_s": round(self.stop_time,2) if self.stop_time is not None else None,
                "max_deceleration_mps2": round(self.max_decel,2), "max_roll_deg": round(self.max_roll,2),
                "peak_lateral_accel_mps2": round(self.max_lat,2), "max_articulation_deg": round(self.max_art,2),
                "max_wheel_slip": round(self.max_slip,3), "wheel_lift_units": self.lift,
                "wheel_lift_events": self.lift_events, "rollover_events": self.rollover_events,
                "collision_events": None, "safety_index": index,
                "safety_class": ("low" if index >= 80 else "moderate" if index >= 60 else "high" if index >= 40 else "critical") if index is not None else "unavailable",
                "kinetic_energy_j": round(kinetic_energy_j(mass,speed),1),
                "ideal_braking_distance_m": round(ideal,2) if ideal is not None else None,
                "reaction_distance_m": round(reaction_distance_m(speed,cfg.road.reaction_time_s),2),
                "grade_force_n": round(grade_force_n(mass,cfg.road.slope_deg),1),
                "static_stability_factor": round(static_stability_factor(cfg.vehicle.track_width_m,cfg.vehicle.cg_height_m),3),
                "events": self.events, "samples": self.samples,
                "model_note": "Experimental rigid body model with simplified tyres and controllers. Metrics and events are sampled at 20 Hz. Obstacle collision detection is unavailable."}

    def close(self):
        global _clients
        self.world.close()
        with _client_lock:_clients-=1
