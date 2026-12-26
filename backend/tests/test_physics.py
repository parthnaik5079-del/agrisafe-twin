import math
import pytest
from app.schemas import SimulationConfig

pybullet=pytest.importorskip("pybullet")
from app.physics.engine import PhysicsEngine, DT

def test_direct_world_builds_articulated_bodies_and_steps():
    cfg=SimulationConfig(road={"duration_s":3,"braking_time_s":2})
    world=PhysicsEngine(cfg)
    try:
        assert len(world.vehicles)==2
        assert len(world.constraints)==1
        assert len(world.vehicles[0].wheel_joints)==4
        initial=world._measure()
        assert len(initial["poses"])==2
        for _ in range(72): state=world.step()
        assert math.isfinite(state["speed_mps"])
        assert state["time_s"]==pytest.approx(72*DT)
        assert state["mass_kg"]==9500
    finally: world.close()

def test_downhill_slope_and_surface_change_physics_parameters():
    a=SimulationConfig(road={"road_type":"downhill","slope_deg":8,"surface":"wet asphalt"})
    b=SimulationConfig(road={"road_type":"uphill","slope_deg":-8,"surface":"dry asphalt"})
    ea,eb=PhysicsEngine(a),PhysicsEngine(b)
    try:
        assert a.road.mu < b.road.mu
        qa=pybullet.getBasePositionAndOrientation(ea.ground, physicsClientId=ea.client)[1]
        qb=pybullet.getBasePositionAndOrientation(eb.ground, physicsClientId=eb.client)[1]
        slope_a=pybullet.getEulerFromQuaternion(qa)[1]
        slope_b=pybullet.getEulerFromQuaternion(qb)[1]
        assert slope_a == pytest.approx(math.radians(8))
        assert slope_b == pytest.approx(math.radians(-8))
        friction_a=pybullet.getDynamicsInfo(ea.ground, -1, physicsClientId=ea.client)[1]
        friction_b=pybullet.getDynamicsInfo(eb.ground, -1, physicsClientId=eb.client)[1]
        assert friction_a < friction_b
        for _ in range(48): sa=ea.step(); sb=eb.step()
        assert math.isfinite(sa["speed_mps"]) and math.isfinite(sb["speed_mps"])
    finally: ea.close(); eb.close()
