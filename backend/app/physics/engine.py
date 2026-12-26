from __future__ import annotations

import math
import os
import tempfile
from dataclasses import dataclass

import pybullet as pb
import pybullet_data

from app.schemas import SimulationConfig
from app.metrics import score_safety, wheel_slip

DT = 1 / 240
G = 9.81
SURFACE_MU = {"dry asphalt": 0.82, "wet asphalt": 0.48, "gravel": 0.42, "mud": 0.28}


def _inertia(mass: float, x: float, y: float, z: float) -> tuple[float, float, float]:
    """Box inertia about its centre, kg m²."""
    return (mass * (y*y + z*z) / 12, mass * (x*x + z*z) / 12, mass * (x*x + y*y) / 12)


def _vehicle_urdf(name: str, mass: float, length: float, width: float, height: float,
                  cg: tuple[float, float, float], wheelbase: float, track: float,
                  radius: float, wheel_width: float, front_steers: bool,
                  axle_count: int, inertia: tuple[float,float,float] | None = None) -> str:
    ix, iy, iz = inertia or _inertia(mass, length, width, height)
    xml = [f'''<?xml version="1.0"?>
<robot name="{name}">
  <link name="chassis">
    <inertial><origin xyz="{cg[0]} {cg[1]} {cg[2]}"/><mass value="{mass}"/><inertia ixx="{ix}" ixy="0" ixz="0" iyy="{iy}" iyz="0" izz="{iz}"/></inertial>
    <visual><origin xyz="0 0 0"/><geometry><box size="{length} {width} {height}"/></geometry><material name="paint"><color rgba="0.22 0.42 0.18 1"/></material></visual>
    <collision><origin xyz="0 0 0"/><geometry><box size="{length} {width} {height}"/></geometry></collision>
  </link>''']
    index=0
    for axle in range(axle_count):
        x=(wheelbase/2 if axle==0 else -wheelbase/2) if front_steers else (
            -length*.17 + ((axle_count-1)/2-axle)*min(.95,length*.24))
        for y in (track/2,-track/2):
            i=index; index+=1
            steerable = front_steers and axle == 0
            wheel_z=-(height/2 + radius*0.45)
            xml.append(f'''<link name="knuckle{i}"><inertial><mass value="5"/><inertia ixx="0.1" ixy="0" ixz="0" iyy="0.1" iyz="0" izz="0.1"/></inertial></link>
  <joint name="steer{i}" type="{'revolute' if steerable else 'fixed'}"><parent link="chassis"/><child link="knuckle{i}"/><origin xyz="{x} {y} {wheel_z}"/><axis xyz="0 0 1"/>{'<limit lower="-0.65" upper="0.65" effort="10000" velocity="2"/>' if steerable else ''}</joint>
  <link name="wheel{i}"><inertial><mass value="28"/><inertia ixx="{28*(3*radius**2+wheel_width**2)/12}" ixy="0" ixz="0" iyy="{14*radius**2}" iyz="0" izz="{28*(3*radius**2+wheel_width**2)/12}"/></inertial>
    <visual><origin rpy="1.5707963 0 0"/><geometry><cylinder radius="{radius}" length="{wheel_width}"/></geometry><material name="rubber"><color rgba="0.07 0.08 0.09 1"/></material></visual>
    <collision><geometry><sphere radius="{radius}"/></geometry></collision></link>
  <joint name="wheel_joint{i}" type="continuous"><parent link="knuckle{i}"/><child link="wheel{i}"/><origin xyz="0 0 0"/><axis xyz="0 1 0"/><limit effort="50000" velocity="250"/></joint>''')
    xml.append('</robot>')
    return '\n'.join(xml)


@dataclass
class VehicleBody:
    body_id: int
    name: str
    mass: float
    wheel_joints: list[int]
    steer_joints: list[int]
    wheel_links: list[int]
    brake_limit_nm: float
    driven: bool
    radius: float
    cg: tuple[float, float, float]


class PhysicsEngine:
    """Deterministic PyBullet DIRECT model with wheel and articulated hitch joints.

    Chassis and wheel positions come from rigid-body dynamics. Propulsion/braking
    are wheel-joint torques and steering is a front knuckle angle. The geometry
    and tyre model are intentionally simplified research parameters.
    """
    steering_rate_rad_s = 0.55

    def __init__(self, config: SimulationConfig):
        self.config = config
        self.client = pb.connect(pb.DIRECT)
        pb.setAdditionalSearchPath(pybullet_data.getDataPath(), physicsClientId=self.client)
        pb.setGravity(0, 0, -G, physicsClientId=self.client)
        pb.setTimeStep(DT, physicsClientId=self.client)
        pb.setPhysicsEngineParameter(fixedTimeStep=DT, numSolverIterations=80,
                                     deterministicOverlappingPairs=1, physicsClientId=self.client)
        mu = config.road.mu
        slope = math.radians(config.road.slope_deg)
        cross = math.radians(config.road.cross_slope_deg)
        road_orn = pb.getQuaternionFromEuler([cross, slope, 0])
        self.ground = pb.loadURDF("plane.urdf", [0, 0, 0], road_orn, physicsClientId=self.client)
        pb.changeDynamics(self.ground, -1, lateralFriction=mu, spinningFriction=0.02,
                          rollingFriction=0.003, restitution=0, physicsClientId=self.client)
        self.vehicles: list[VehicleBody] = []
        self.constraints: list[int] = []
        self._temporary: list[str] = []
        self.time = 0.0
        self.distance = 0.0
        self._steer_target = None
        self._steps = 0
        self._wheel_loads = {}
        self._braking_motors = set()
        self._manual = False
        self.controls = {"throttle": 0.0, "brake": 0.0, "steering": 0.0}
        self.brake_effort = 0.0
        try:
            self._make_vehicle_bodies()
            self._settle()
            self._initialize_motion()
        except Exception:
            self.close()
            raise
        self.starts = [pb.getBasePositionAndOrientation(v.body_id, physicsClientId=self.client)[0]
                       for v in self.vehicles]
        self._prev_tractor_velocity = pb.getBaseVelocity(self.vehicles[0].body_id,
                                                         physicsClientId=self.client)[0]
        self._last_measure_time = 0.0

    def _load_body(self, name: str, mass: float, length: float, width: float, height: float,
                   cg: tuple[float,float,float], wheelbase: float, track: float, radius: float,
                   wheel_width: float, xyz: tuple[float,float,float], brake_nm: float, driven: bool,
                   axle_count: int = 2, inertia: tuple[float,float,float] | None = None,
                   orientation=(0,0,0,1)) -> VehicleBody:
        wheel_count=axle_count*2
        base_mass=mass-wheel_count*33
        urdf = _vehicle_urdf(name, base_mass, length, width, height, cg, wheelbase, track,
                             radius, wheel_width, driven, axle_count, inertia)
        tmp = tempfile.NamedTemporaryFile(mode="w", suffix=".urdf", delete=False, encoding="utf-8")
        tmp.write(urdf); tmp.close(); self._temporary.append(tmp.name)
        body = pb.loadURDF(tmp.name, xyz, baseOrientation=orientation, flags=pb.URDF_USE_INERTIA_FROM_FILE,
                           physicsClientId=self.client)
        wheels, steers, links = [], [], []
        for j in range(pb.getNumJoints(body, physicsClientId=self.client)):
            ji = pb.getJointInfo(body, j, physicsClientId=self.client)
            nm = ji[1].decode()
            if nm.startswith("wheel_joint"):
                wheels.append(j); links.append(j)
                pb.setJointMotorControl2(body, j, pb.VELOCITY_CONTROL, targetVelocity=0,
                                         force=0, physicsClientId=self.client)
                pb.changeDynamics(body, j, lateralFriction=1.0,
                                  spinningFriction=0.02, rollingFriction=0.004,
                                  restitution=0, physicsClientId=self.client)
            if nm.startswith("steer") and ji[2] == pb.JOINT_REVOLUTE:
                steers.append(j)
            if nm.startswith("steer"):
                pb.setJointMotorControl2(body, j, pb.VELOCITY_CONTROL, targetVelocity=0,
                                         force=0, physicsClientId=self.client)
        return VehicleBody(body, name, mass, wheels, steers, links, brake_nm, driven, radius, cg)

    def _make_vehicle_bodies(self):
        v = self.config.vehicle
        tcg = (0, 0, v.cg_height_m - 0.36)
        slope=math.radians(self.config.road.slope_deg)
        tractor_z=.31+1.45*v.tyre_radius_m
        road_orientation=pb.getQuaternionFromEuler([math.radians(self.config.road.cross_slope_deg),slope,0])
        tractor = self._load_body("tractor", v.tractor_mass_kg, 2.7, v.track_width_m, 0.62,
                                  tcg, v.wheelbase_m, v.track_width_m, v.tyre_radius_m,
                                  v.tyre_width_m, (0,0,tractor_z), v.max_brake_torque_nm, True,
                                  orientation=road_orientation)
        self.vehicles.append(tractor)
        prev = tractor
        prev_height=tractor_z
        back = -3.4
        for i, trailer in enumerate(v.trailers):
            mass = trailer.total_mass_kg
            length = trailer.length_m
            wheel_mass=trailer.axles*2*33
            chassis_mass=max(1,trailer.empty_mass_kg-wheel_mass)
            cargo_x=trailer.cg_longitudinal_m+(trailer.front_load_fraction-0.5)*0.6*length
            cargo_y=trailer.cg_lateral_m+(trailer.left_load_fraction-0.5)*0.6*trailer.width_m
            cargo_z=-0.36+trailer.cargo_height_m/2
            total_base=chassis_mass+trailer.cargo_mass_kg
            cg=(trailer.cargo_mass_kg*cargo_x/total_base,
                trailer.cargo_mass_kg*cargo_y/total_base,
                trailer.cargo_mass_kg*cargo_z/total_base)
            empty_i=_inertia(chassis_mass,length,trailer.width_m,0.72)
            cargo_i=_inertia(trailer.cargo_mass_kg,length*.9,trailer.width_m*.9,
                             max(.1,trailer.cargo_height_m))
            dx,dy,dz=cargo_x-cg[0],cargo_y-cg[1],cargo_z-cg[2]
            ex,ey,ez=-cg[0],-cg[1],-cg[2]
            inertia=(empty_i[0]+chassis_mass*(ey*ey+ez*ez)+cargo_i[0]+trailer.cargo_mass_kg*(dy*dy+dz*dz),
                     empty_i[1]+chassis_mass*(ex*ex+ez*ez)+cargo_i[1]+trailer.cargo_mass_kg*(dx*dx+dz*dz),
                     empty_i[2]+chassis_mass*(ex*ex+ey*ey)+cargo_i[2]+trailer.cargo_mass_kg*(dx*dx+dy*dy))
            trailer_z=.36+1.45*trailer.wheel_radius_m
            xyz,_=pb.multiplyTransforms([0,0,tractor_z],road_orientation,
                                        [back,0,trailer_z-tractor_z],[0,0,0,1])
            body = self._load_body(f"trailer_{i+1}", mass, length, trailer.width_m, 0.72,
                                   cg, min(2.4, length*0.62), trailer.width_m*0.78,
                                   trailer.wheel_radius_m, trailer.wheel_width_m,
                                   xyz, trailer.brake_capacity_nm,
                                   False,trailer.axles,inertia,road_orientation)
            self.vehicles.append(body)
            # Point-to-point hitch leaves relative yaw and pitch free.
            prev_anchor=-1.3 if i==0 else -v.trailers[i-1].length_m/2
            hitch = pb.createConstraint(prev.body_id, -1, body.body_id, -1,
                                        pb.JOINT_POINT2POINT, [0,0,0],
                                        [prev_anchor-prev.cg[0],-prev.cg[1],tractor_z+.06-prev_height-prev.cg[2]],
                                        [length/2-body.cg[0],-body.cg[1],tractor_z+.06-trailer_z-body.cg[2]],
                                        physicsClientId=self.client)
            pb.changeConstraint(hitch, maxForce=trailer.hitch_force_limit_n, erp=0.18, physicsClientId=self.client)
            # Hitch neighbours share a coupling envelope. Their wheel and chassis
            # collision shapes otherwise fight the hitch at the coupling point.
            for a in range(-1,pb.getNumJoints(prev.body_id,physicsClientId=self.client)):
                for b in range(-1,pb.getNumJoints(body.body_id,physicsClientId=self.client)):
                    pb.setCollisionFilterPair(prev.body_id,body.body_id,a,b,0,physicsClientId=self.client)
            self.constraints.append(hitch)
            back -= (length/2 + (v.trailers[i+1].length_m/2 if i+1 < len(v.trailers) else length/2))
            prev = body
            prev_height=trailer_z

    def _settle(self):
        for _ in range(120):
            pb.stepSimulation(physicsClientId=self.client)

    def _initialize_motion(self):
        # Set the experiment's initial velocity once, after the stationary settle.
        road=self.config.road
        orientation=pb.getQuaternionFromEuler([math.radians(road.cross_slope_deg),math.radians(road.slope_deg),0])
        direction=pb.rotateVector(orientation,[1,0,0])
        speed=self.config.vehicle.target_speed_kmh/3.6
        for body in self.vehicles:
            pb.resetBaseVelocity(body.body_id,linearVelocity=[speed*d for d in direction],
                                 angularVelocity=[0,0,0],physicsClientId=self.client)
            for joint in body.wheel_joints:
                pb.resetJointState(body.body_id,joint,targetValue=0,targetVelocity=speed/body.radius,
                                   physicsClientId=self.client)

    def set_controls(self, throttle: float | None = None, brake: float | None = None,
                     steering: float | None = None):
        if throttle is not None: self.controls["throttle"] = max(0.0,min(1.0,throttle))
        if brake is not None: self.controls["brake"] = max(0.0,min(1.0,brake))
        if steering is not None: self.controls["steering"] = max(-1.0,min(1.0,steering))

    def _yaw(self, body: VehicleBody) -> float:
        return pb.getEulerFromQuaternion(pb.getBasePositionAndOrientation(body.body_id, physicsClientId=self.client)[1])[2]

    def _refresh_wheel_loads(self):
        for vehicle in self.vehicles:
            loads={j:0.0 for j in vehicle.wheel_joints}
            for contact in pb.getContactPoints(bodyA=vehicle.body_id,bodyB=self.ground,physicsClientId=self.client):
                if contact[3] in loads: loads[contact[3]] += max(0,contact[9])
            self._wheel_loads[vehicle.body_id]=loads

    def _apply_torque(self, vehicle: VehicleBody, drive_nm: float, brake_nm: float, forward: float):
        states = (pb.getJointStates(vehicle.body_id, vehicle.wheel_joints, physicsClientId=self.client)
                  if drive_nm else None)
        for idx, joint in enumerate(vehicle.wheel_joints):
            omega = states[idx][1] if states else 0
            loads=self._wheel_loads.get(vehicle.body_id,{})
            total_load=sum(loads.values())
            share=loads.get(joint,0)/total_load if total_load else 0
            traction_limit=self.config.road.mu*loads.get(joint,0)*vehicle.radius
            if brake_nm > 0:
                # Limit motor torque while braking to avoid reversing a stopped wheel.
                pb.setJointMotorControl2(vehicle.body_id,joint,pb.VELOCITY_CONTROL,
                    targetVelocity=0,force=brake_nm/len(vehicle.wheel_joints),physicsClientId=self.client)
                self._braking_motors.add((vehicle.body_id,joint))
            else:
                key=(vehicle.body_id,joint)
                if key in self._braking_motors:
                    pb.setJointMotorControl2(vehicle.body_id,joint,pb.VELOCITY_CONTROL,force=0,physicsClientId=self.client)
                    self._braking_motors.remove(key)
                target_omega=(forward+max(.15,abs(forward)*.12))/vehicle.radius
                inertia=14*vehicle.radius**2
                slip_limit=max(0,traction_limit*.55 + inertia*(target_omega-omega)/.04)
                drive=min(drive_nm*share,traction_limit,slip_limit) if vehicle.driven else 0
                pb.setJointMotorControl2(vehicle.body_id,joint,pb.TORQUE_CONTROL,
                    force=drive,physicsClientId=self.client)

    def _measure(self) -> dict:
        vehicle = self.config.vehicle
        road = self.config.road
        poses, wheel_angles, steer_angles, angles, contacts, wheel_totals, slips, speeds, forces = [], [], [], [], [], [], [], [], []
        transfers, brake_forces = [], []
        tractor_lateral_accel = 0.0
        longitudinal_accel = 0.0
        hitch_angles = []
        for i, body in enumerate(self.vehicles):
            pos, orn = pb.getBasePositionAndOrientation(body.body_id, physicsClientId=self.client)
            roll,pitch,yaw = pb.getEulerFromQuaternion(orn)
            vel, angvel = pb.getBaseVelocity(body.body_id, physicsClientId=self.client)
            forward = (math.cos(yaw)*vel[0] + math.sin(yaw)*vel[1])
            if i == 0:
                interval=max(DT,self.time-self._last_measure_time)
                dvx=(vel[0]-self._prev_tractor_velocity[0])/interval
                dvy=(vel[1]-self._prev_tractor_velocity[1])/interval
                tractor_lateral_accel=-math.sin(yaw)*dvx+math.cos(yaw)*dvy
                longitudinal_accel=math.cos(yaw)*dvx+math.sin(yaw)*dvy
                self._prev_tractor_velocity=vel
                self._last_measure_time=self.time
            vms = math.sqrt(vel[0]**2 + vel[1]**2 + vel[2]**2)
            contact_pts = pb.getContactPoints(bodyA=body.body_id, bodyB=self.ground, physicsClientId=self.client)
            wheel_contact_links = set()
            normal_force = 0.0
            left_force=right_force=0.0
            for cp in contact_pts:
                normal_force += cp[9]
                lateral=-(cp[5][0]-pos[0])*math.sin(yaw)+(cp[5][1]-pos[1])*math.cos(yaw)
                if lateral>=0: left_force+=cp[9]
                else: right_force+=cp[9]
                if cp[3] in body.wheel_links and cp[9]>10: wheel_contact_links.add(cp[3])
            transfers.append((right_force-left_force)/max(right_force+left_force,1))
            wheel_slips=[]
            unit_angles=[]
            motor_force=0.0
            for joint, joint_state in zip(body.wheel_joints,pb.getJointStates(body.body_id, body.wheel_joints, physicsClientId=self.client)):
                omega = joint_state[1]
                unit_angles.append(joint_state[0])
                if self.brake_effort>0: motor_force+=abs(joint_state[3])/body.radius
                if joint in wheel_contact_links:
                    wheel_slips.append(wheel_slip(forward,omega,body.radius))
            mean_slip = max(wheel_slips,key=abs,default=0)
            # Convert Bullet Z-up state to the Three.js Y-up world: (x,z,-y).
            link_pos, _ = pb.multiplyTransforms(pos, orn, [-x for x in body.cg], [0,0,0,1])
            ui_pos = [link_pos[0],link_pos[2],-link_pos[1]]
            qmap = pb.getQuaternionFromEuler([-math.pi/2,0,0])
            qinv = [-qmap[0],-qmap[1],-qmap[2],qmap[3]]
            _, ui_q = pb.multiplyTransforms([0,0,0], qmap, [0,0,0], orn)
            _, ui_q = pb.multiplyTransforms([0,0,0], ui_q, [0,0,0], qinv)
            poses.append({"position":ui_pos,"orientation":[ui_q[0],ui_q[1],ui_q[2],ui_q[3]],"yaw_rad":yaw})
            wheel_angles.append(unit_angles)
            steer_angles.append([s[0] for s in pb.getJointStates(body.body_id,body.steer_joints,physicsClientId=self.client)] if body.steer_joints else [])
            angles.append({"roll_deg":math.degrees(roll),"pitch_deg":math.degrees(pitch),"yaw_deg":math.degrees(yaw)})
            contacts.append(len(wheel_contact_links))
            wheel_totals.append(len(body.wheel_joints))
            slips.append(mean_slip)
            brake_forces.append(motor_force)
            speeds.append(vms)
            forces.append(normal_force)
            if i > 0:
                previous_yaw=math.radians(angles[i-1]["yaw_deg"])
                hitch_angles.append(math.degrees(math.atan2(math.sin(yaw-previous_yaw), math.cos(yaw-previous_yaw))))
        tractor_pos = poses[0]["position"]
        dist = self.distance
        lateral_acc = abs(tractor_lateral_accel)
        max_roll = max(abs(a["roll_deg"]) for a in angles)
        max_hitch = max((abs(a) for a in hitch_angles),default=0)
        lift_count = sum(1 for c,total in zip(contacts,wheel_totals) if c < total)
        slip = max((abs(x) for x in slips),default=0)
        safety = score_safety(max_roll,lift_count,max_hitch,slip,unit_count=len(contacts))
        events=[]
        if max_roll > 18: events.append({"kind":"rollover_risk","severity":"critical" if max_roll>28 else "warning","message":f"Body roll reached {max_roll:.1f}°."})
        if lift_count: events.append({"kind":"wheel_lift","severity":"warning","message":f"Reduced wheel contact detected on {lift_count} vehicle unit(s)."})
        if max_hitch > 42: events.append({"kind":"jackknife_risk","severity":"critical" if max_hitch>60 else "warning","message":f"Peak trailer articulation reached {max_hitch:.1f}°."})
        elif max_hitch > 25: events.append({"kind":"trailer_swing","severity":"warning","message":f"Trailer articulation reached {max_hitch:.1f}°."})
        if max((abs(t) for t in transfers),default=0)>.75:
            events.append({"kind":"load_imbalance","severity":"warning","message":"High measured lateral load transfer."})
        if slip > 0.22: events.append({"kind":"wheel_slip","severity":"warning","message":f"Peak measured wheel slip reached {slip:.2f}."})
        return {"time_s":self.time,"status":"running","poses":poses,"wheel_angles":wheel_angles,"steer_angles":steer_angles,"angles":angles,
                "speed_mps":speeds[0],"speed_kmh":speeds[0]*3.6,"unit_speeds_mps":speeds,
                "distance_m":dist,"brake_effort":self.brake_effort,"wheel_slip":slips,
                "wheel_contacts":contacts,"wheel_totals":wheel_totals,"normal_forces_n":forces,"lateral_accel_mps2":lateral_acc,
                "load_transfer_ratio":transfers,"brake_force_n":brake_forces,
                "acceleration_mps2":longitudinal_accel,
                "hitch_force_n":[math.sqrt(sum(f*f for f in pb.getConstraintState(c,physicsClientId=self.client))) for c in self.constraints],
                "hitch_angles_deg":hitch_angles,"safety_index":safety,"events":events,
                "surface_mu":road.mu,"mass_kg":vehicle.tractor_mass_kg+sum(t.total_mass_kg for t in vehicle.trailers)}

    def step(self, control_override: dict | None = None, *, measure: bool = True) -> dict | None:
        cfg, road = self.config, self.config.road
        if self._steps % 4 == 0: self._refresh_wheel_loads()
        if control_override is None and self._manual:
            self.controls={"throttle":0.0,"brake":0.0,"steering":0.0}
        self._manual=control_override is not None
        if control_override is not None:
            self.set_controls(**control_override)
        tractor = self.vehicles[0]
        pos, orn = pb.getBasePositionAndOrientation(tractor.body_id, physicsClientId=self.client)
        vel, _ = pb.getBaseVelocity(tractor.body_id, physicsClientId=self.client)
        yaw = pb.getEulerFromQuaternion(orn)[2]
        speed = math.sqrt(vel[0]**2+vel[1]**2)
        auto_brake = self.time >= road.braking_time_s and control_override is None
        throttle = self.controls["throttle"]
        if control_override is None and not auto_brake and self.controls["brake"] == 0:
            # Full engine force up to the selected target speed, then coast.
            throttle = max(throttle, min(1.0,max(0.0,(cfg.vehicle.target_speed_kmh/3.6-speed)*1.5)))
        brake = max(self.controls["brake"],1.0 if auto_brake else 0.0)
        steer = self.controls["steering"]
        if control_override is None and road.road_type in ("curved","s-shaped") and not self.controls["steering"]:
            steer = min(1,max(-1, math.degrees(math.atan(cfg.vehicle.wheelbase_m/max(road.curve_radius_m,1)))/
                               max(cfg.vehicle.steering_angle_deg,1)))
            if road.road_type=="s-shaped": steer*=math.cos(self.time*2*math.pi/6)
        requested=steer*math.radians(cfg.vehicle.steering_angle_deg)
        previous=self._steer_target or 0.0
        # Model finite steering actuator speed instead of a step in wheel angle.
        rate_step=self.steering_rate_rad_s*DT
        target=previous+max(-rate_step,min(rate_step,requested-previous))
        if target != self._steer_target:
            for j in tractor.steer_joints:
                pb.setJointMotorControl2(tractor.body_id,j,pb.POSITION_CONTROL,
                                         targetPosition=target, force=1200,positionGain=0.03,
                                         velocityGain=0.7,maxVelocity=0.35,physicsClientId=self.client)
            self._steer_target=target
        mode = cfg.braking_mode
        total_mass = sum(v.mass for v in self.vehicles)
        force_limit = cfg.vehicle.max_drive_force_n
        power_force = cfg.vehicle.engine_power_kw*1000/max(speed,2.0)
        drive_nm = min(force_limit,power_force)*cfg.vehicle.tyre_radius_m*throttle
        adaptive = 1.0
        if mode == "adaptive":
            forward=math.cos(yaw)*vel[0]+math.sin(yaw)*vel[1]
            peak_slip=max((abs(forward-s[1]*tractor.radius)/max(abs(forward),0.5)
                           for s in pb.getJointStates(tractor.body_id,tractor.wheel_joints,physicsClientId=self.client)),default=0)
            max_roll = abs(pb.getEulerFromQuaternion(orn)[0])
            yaws=[yaw]+[self._yaw(b) for b in self.vehicles[1:]]
            max_hitch=max((abs(math.atan2(math.sin(b-a),math.cos(b-a))) for a,b in zip(yaws,yaws[1:])),default=0)
            if peak_slip > 0.22: adaptive *= max(0.35, 1 - (peak_slip-0.22)*1.7)
            if max_roll > 0.14: adaptive *= max(0.45, 1 - (max_roll-0.14)*0.8)
            if max_hitch > 0.4: adaptive *= max(0.4, 1 - (max_hitch-0.4)*0.6)
        brake_effort = brake*adaptive
        self.brake_effort = brake_effort
        total_capacity=sum(b.brake_limit_nm for b in self.vehicles)
        for i, body in enumerate(self.vehicles):
            amount=0.0
            if mode == "proportional":
                amount=min(body.brake_limit_nm,total_capacity*brake_effort*body.mass/max(total_mass,1))
            elif i == 0 or mode in ("simultaneous","adaptive"):
                amount=body.brake_limit_nm*brake_effort
            if i>0: drive=0
            else: drive=drive_nm
            if body.wheel_joints:
                forward=math.cos(yaw)*vel[0]+math.sin(yaw)*vel[1] if i==0 else 0
                self._apply_torque(body,drive,amount,forward)
        pb.stepSimulation(physicsClientId=self.client)
        self._steps += 1
        self.time = self._steps * DT
        self.distance += math.sqrt(sum(v*v for v in vel))*DT
        return self._measure() if measure else None

    def close(self):
        if self.client >= 0:
            pb.disconnect(self.client)
            self.client = -1
        for path in self._temporary:
            try: os.remove(path)
            except OSError: pass
