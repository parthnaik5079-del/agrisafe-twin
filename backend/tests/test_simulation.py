import math
import pytest
from app.physics.engine import PhysicsEngine, DT
from app.schemas import SimulationConfig, TrailerConfig
from app.simulation import Run
from app.reports import make_report


def test_sparse_measurements_preserve_physics():
    cfg=SimulationConfig(road={"duration_s":3})
    worlds=[PhysicsEngine(cfg),PhysicsEngine(cfg)]
    try:
        for i in range(120):
            worlds[0].step()
            worlds[1].step(measure=i%12==11)
        a,b=[w._measure() for w in worlds]
        assert a["poses"][0]["position"] == pytest.approx(b["poses"][0]["position"],abs=1e-7)
        assert b["speed_mps"] > .1
        assert b["time_s"] == pytest.approx(120*DT)
    finally:
        for world in worlds:world.close()


@pytest.mark.parametrize("count",[1,2,3])
def test_connected_units_and_wheel_contacts(count):
    cfg=SimulationConfig(vehicle={"trailers":[TrailerConfig() for _ in range(count)]})
    world=PhysicsEngine(cfg)
    try:
        state=world._measure()
        assert len(state["poses"])==count+1
        assert len(state["hitch_force_n"])==count
        assert all(math.isfinite(x) for x in state["hitch_force_n"])
        assert all(c>0 for c in state["wheel_contacts"])
    finally:world.close()


def test_brake_commands_differ_by_strategy():
    commands={}
    for mode in ("tractor_only","simultaneous","proportional","adaptive"):
        world=PhysicsEngine(SimulationConfig(braking_mode=mode))
        try:
            calls=[]
            original=world._apply_torque
            def capture(body,drive,brake,forward):
                calls.append(brake)
                return original(body,drive,brake,forward)
            world._apply_torque=capture
            world.step({"throttle":0,"brake":1,"steering":0})
            commands[mode]=calls
        finally:world.close()
    assert commands["tractor_only"][1]==0
    assert commands["simultaneous"][1]>0
    assert commands["proportional"]!=commands["simultaneous"]


def test_recorded_report_is_pdf():
    cfg=SimulationConfig(road={"duration_s":3})
    run=Run(cfg)
    try:
        frames=run.advance(2)
        pdf=make_report(cfg.name,cfg.model_dump(),run.result(),frames)
        assert pdf.read(4)==b"%PDF"
    finally:run.close()


def test_loaded_trailers_follow_a_turn():
    cfg=SimulationConfig(vehicle={"trailers":[TrailerConfig(),TrailerConfig()]},
                         road={"road_type":"curved","curve_radius_m":14,"braking_time_s":3.5})
    world=PhysicsEngine(cfg)
    peak=0
    try:
        for i in range(480):
            state=world.step(measure=i%12==11)
            if state:
                peak=max(peak,*(abs(a) for a in state["hitch_angles_deg"]))
        assert 20 < state["angles"][0]["yaw_deg"] < 65
        assert state["angles"][1]["yaw_deg"] > 10
        assert state["angles"][2]["yaw_deg"] > 0
        assert peak < 40
    finally:world.close()
