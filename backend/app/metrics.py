"""Transparent SI helper calculations used in result summaries and reports."""
import math

def kinetic_energy_j(mass_kg: float, speed_mps: float) -> float:
    return 0.5 * mass_kg * speed_mps**2

def ideal_braking_distance_m(speed_mps: float, deceleration_mps2: float) -> float | None:
    return speed_mps**2 / (2*deceleration_mps2) if deceleration_mps2 > 0 else None

def reaction_distance_m(speed_mps: float, reaction_time_s: float) -> float:
    return speed_mps * reaction_time_s

def grade_force_n(mass_kg: float, slope_deg: float) -> float:
    return mass_kg * 9.81 * math.sin(math.radians(slope_deg))

def lateral_acceleration_mps2(speed_mps: float, radius_m: float) -> float:
    return speed_mps**2 / radius_m if radius_m > 0 else 0.0

def static_stability_factor(track_width_m: float, cg_height_m: float) -> float:
    return track_width_m/(2*cg_height_m) if cg_height_m > 0 else 0.0

def load_transfer_ratio(right_n: float, left_n: float) -> float:
    return (right_n-left_n)/max(abs(right_n)+abs(left_n),1e-9)

def combined_cg(items: list[tuple[float, tuple[float,float,float]]]) -> tuple[float,float,float]:
    total=sum(m for m,_ in items)
    if total <= 0: return (0.0,0.0,0.0)
    return tuple(sum(m*r[i] for m,r in items)/total for i in range(3))

def wheel_slip(speed_mps: float, wheel_angular_speed_rad_s: float, radius_m: float) -> float:
    return (speed_mps-wheel_angular_speed_rad_s*radius_m)/max(abs(speed_mps),1.0)

def score_safety(max_roll_deg: float, lift_units: int, articulation_deg: float,
                 max_slip: float, *, unit_count: int = 4) -> int:
    """Experimental index: weighted normalized indicators, not an accident probability."""
    risk=(.30*min(1,abs(max_roll_deg)/28)+.20*min(1,lift_units/max(1,unit_count))+
          .25*min(1,abs(articulation_deg)/60)+.25*min(1,abs(max_slip)/.5))
    return round(max(0,min(100,100*(1-risk))))
