from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, Field, model_validator


class TrailerConfig(BaseModel):
    empty_mass_kg: float = Field(1800, ge=300, le=12000)
    cargo_mass_kg: float = Field(3500, ge=0, le=25000)
    length_m: float = Field(4.2, ge=2.5, le=8)
    width_m: float = Field(2.0, ge=1.2, le=3)
    axles: int = Field(2, ge=1, le=3)
    wheel_radius_m: float = Field(0.33, ge=0.22, le=0.55)
    wheel_width_m: float = Field(0.19, ge=0.12, le=0.32)
    cargo_height_m: float = Field(1.0, ge=0.1, le=3)
    cg_lateral_m: float = Field(0, ge=-1, le=1)
    cg_longitudinal_m: float = Field(0, ge=-1.5, le=1.5)
    brake_capacity_nm: float = Field(9000, ge=0, le=60000)
    hitch_force_limit_n: float = Field(90000, ge=10000, le=300000)
    front_load_fraction: float = Field(0.5, ge=0.1, le=0.9)
    left_load_fraction: float = Field(0.5, ge=0.1, le=0.9)

    @property
    def total_mass_kg(self) -> float:
        return self.empty_mass_kg + self.cargo_mass_kg


class VehicleConfig(BaseModel):
    tractor_mass_kg: float = Field(4200, ge=1500, le=12000)
    engine_power_kw: float = Field(55, ge=10, le=250)
    max_drive_force_n: float = Field(14000, ge=1000, le=50000)
    target_speed_kmh: float = Field(24, ge=5, le=50)
    wheelbase_m: float = Field(2.4, ge=1.5, le=4)
    track_width_m: float = Field(1.65, ge=1.2, le=2.5)
    tyre_radius_m: float = Field(0.38, ge=0.25, le=0.65)
    tyre_width_m: float = Field(0.24, ge=0.16, le=0.42)
    max_brake_torque_nm: float = Field(18000, ge=1000, le=80000)
    cg_height_m: float = Field(0.95, ge=0.4, le=2.5)
    steering_angle_deg: float = Field(18, ge=0, le=35)
    trailers: list[TrailerConfig] = Field(default_factory=lambda: [TrailerConfig()])

    @model_validator(mode="after")
    def at_most_three_trailers(self):
        if not 1 <= len(self.trailers) <= 3:
            raise ValueError("Configure one to three trailers.")
        return self


class RoadConfig(BaseModel):
    road_type: Literal["straight", "uphill", "downhill", "curved", "s-shaped", "cross-sloped"] = "straight"
    surface: Literal["dry asphalt", "wet asphalt", "gravel", "mud"] = "dry asphalt"
    slope_deg: float = Field(0, ge=-18, le=18)
    cross_slope_deg: float = Field(0, ge=-12, le=12)
    width_m: float = Field(6, ge=3, le=12)
    curve_radius_m: float = Field(30, ge=8, le=200)
    friction: float | None = Field(default=None, ge=0.12, le=1.2)
    braking_time_s: float = Field(3, ge=0.5, le=12)
    reaction_time_s: float = Field(0.8, ge=0, le=3)
    duration_s: float = Field(12, ge=3, le=40)

    @model_validator(mode="after")
    def infer_slope_direction(self):
        if self.road_type == "downhill" and self.slope_deg == 0:
            self.slope_deg = 6
        if self.road_type == "uphill" and self.slope_deg == 0:
            self.slope_deg = -6
        return self

    @property
    def mu(self) -> float:
        return self.friction if self.friction is not None else {
            "dry asphalt": 0.82, "wet asphalt": 0.48, "gravel": 0.42, "mud": 0.28,
        }[self.surface]


class SimulationConfig(BaseModel):
    name: str = Field("Untitled field test", min_length=1, max_length=100)
    braking_mode: Literal["tractor_only", "simultaneous", "proportional", "adaptive"] = "simultaneous"
    vehicle: VehicleConfig = Field(default_factory=VehicleConfig)
    road: RoadConfig = Field(default_factory=RoadConfig)
    scenario_key: str | None = None


class ControlInput(BaseModel):
    throttle: float = Field(0, ge=0, le=1)
    brake: float = Field(0, ge=0, le=1)
    steering: float = Field(0, ge=-1, le=1)


class ComparisonRequest(BaseModel):
    config: SimulationConfig
    methods: list[Literal["tractor_only", "simultaneous", "proportional", "adaptive"]] = Field(min_length=2, max_length=4)


SCENARIOS = [
    {"key":"normal", "name":"Normal driving", "description":"Balanced load on a level dry road.", "vehicle":{} ,"road":{}},
    {"key":"overloaded", "name":"Overloaded trailers", "description":"High cargo mass across three trailers.", "vehicle":{"trailers":[{"cargo_mass_kg":8500},{"cargo_mass_kg":8500},{"cargo_mass_kg":8500}]}, "road":{}},
    {"key":"downhill", "name":"Downhill emergency braking", "description":"Loaded trailers on a six degree descent.", "vehicle":{"target_speed_kmh":30}, "road":{"road_type":"downhill","slope_deg":6,"braking_time_s":2}},
    {"key":"sharp_turn", "name":"Sharp turn with heavy cargo", "description":"Heavy, high cargo while negotiating a curve.", "vehicle":{"target_speed_kmh":22,"trailers":[{"cargo_mass_kg":6000,"cargo_height_m":1.8}]}, "road":{"road_type":"curved","curve_radius_m":14}},
    {"key":"uneven", "name":"Uneven cargo distribution", "description":"Side-heavy load shifts the combined centre of gravity.", "vehicle":{"trailers":[{"cargo_mass_kg":5000,"cg_lateral_m":0.35,"left_load_fraction":0.72}]}, "road":{}},
    {"key":"wet", "name":"Wet road braking", "description":"Coordinated braking on wet asphalt.", "vehicle":{}, "road":{"surface":"wet asphalt"}},
    {"key":"jackknife", "name":"Multi-trailer articulation", "description":"Three loaded trailers with braking on a bend.", "vehicle":{"target_speed_kmh":28,"trailers":[{"cargo_mass_kg":5000},{"cargo_mass_kg":5000},{"cargo_mass_kg":5000}]}, "road":{"road_type":"curved","curve_radius_m":18,"braking_time_s":2.3}},
    {"key":"adaptive", "name":"Adaptive braking comparison", "description":"Experimental feedback braking on a loaded descent.", "vehicle":{"target_speed_kmh":28,"trailers":[{"cargo_mass_kg":4500},{"cargo_mass_kg":4500}]}, "road":{"road_type":"downhill","slope_deg":5,"surface":"wet asphalt"}},
]
