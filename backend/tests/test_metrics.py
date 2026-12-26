import math
from app.metrics import (kinetic_energy_j, ideal_braking_distance_m, reaction_distance_m,
                         grade_force_n, lateral_acceleration_mps2,
                         static_stability_factor, load_transfer_ratio,
                         combined_cg, wheel_slip, score_safety)

def test_basic_si_calculations():
    assert kinetic_energy_j(1000, 10) == 50000
    assert ideal_braking_distance_m(20, 10) == 20
    assert reaction_distance_m(20, 1.5) == 30
    assert math.isclose(grade_force_n(1000, 10), 1703.5, rel_tol=.01)
    assert lateral_acceleration_mps2(10, 20) == 5
    assert static_stability_factor(2, 1) == 1

def test_distribution_and_slip_helpers_are_bounded_and_finite():
    assert load_transfer_ratio(75,25) == .5
    assert combined_cg([(1,(0,0,0)),(3,(4,2,1))]) == (3,1.5,.75)
    assert math.isfinite(wheel_slip(0,0,.4))
    assert 0 <= score_safety(0,0,0,0) <= 100
    assert score_safety(30,4,70,.7) < score_safety(2,0,3,.01)
