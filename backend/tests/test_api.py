from app import main
from app.database import SessionLocal,Simulation
from app.schemas import SimulationConfig

def test_health_and_scenarios_api():
    assert main.health()['status']=='ok'
    scenarios=main.scenarios()
    assert len(scenarios)==8
    assert scenarios[2]['key']=='downhill'

def test_simulation_configuration_is_persisted():
    created=main.create_simulation(SimulationConfig(name="API test",road={"duration_s":3}))
    sid=created['id']
    item=main.get_simulation(sid)
    assert item['config']['name']=='API test'
    assert any(x['id']==sid for x in main.list_simulations(q='API test'))
    with SessionLocal() as db:
        db.delete(db.get(Simulation,sid)); db.commit()

def test_reset_record_can_be_reconfigured_without_duplicate():
    created=main.create_simulation(SimulationConfig(name="Original"))
    sid=created["id"]
    try:
        updated=main.update_simulation_config(sid,SimulationConfig(name="Reconfigured"))
        assert updated["id"]==sid
        assert main.get_simulation(sid)["config"]["name"]=="Reconfigured"
        with SessionLocal() as db:
            db.get(Simulation,sid).status="completed"
            db.commit()
        import pytest
        from fastapi import HTTPException
        with pytest.raises(HTTPException) as error:
            main.update_simulation_config(sid,SimulationConfig())
        assert error.value.status_code==409
    finally:
        with SessionLocal() as db:
            db.delete(db.get(Simulation,sid)); db.commit()
