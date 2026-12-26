import pytest
from pydantic import ValidationError
from app.schemas import SimulationConfig, VehicleConfig, RoadConfig

def test_default_configuration_and_documented_friction():
    config=SimulationConfig()
    assert len(config.vehicle.trailers)==1
    assert RoadConfig(surface="wet asphalt").mu == .48
    assert RoadConfig(road_type="downhill").slope_deg == 6

def test_rejects_unsafe_or_unavailable_trailer_count():
    with pytest.raises(ValidationError): VehicleConfig(trailers=[])
    with pytest.raises(ValidationError): VehicleConfig(trailers=[{}, {}, {}, {}])
    with pytest.raises(ValidationError): RoadConfig(slope_deg=45)

def test_vehicle_mass_calculation():
    config=VehicleConfig()
    assert config.tractor_mass_kg + sum(x.total_mass_kg for x in config.trailers) == 9500
