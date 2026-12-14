"""
The models a flight can be processed with (app/model_registry.py): Base v1 and
Global v1, the model chosen at upload, and the model used after ingest.
"""

import pytest

from app.jobs import process_after_ingest
from app.model_registry import DEFAULT_MODEL_ID, MODELS, UnknownModel, resolve
from app.settings import settings
from tests.conftest import start_flight

BASE_ID = "yam-canopy-unet-v1"
GLOBAL_ID = "yam-canopy-global-v1"


# ---- the list --------------------------------------------------------------------
def test_models_lists_base_then_global_and_base_is_the_default(client):
    models = client.get("/api/models").json()
    assert [m["id"] for m in models] == [BASE_ID, GLOBAL_ID]
    base, glob = models
    assert base["default"] is True and glob["default"] is False
    assert base["label"] == "Base v1" and base["family"] == "base" and base["number"] == 1 and base["parent"] is None
    assert glob["label"] == "Global v1" and glob["family"] == "global" and glob["scope"] == "global"
    assert glob["parent"] == BASE_ID
    assert glob["sha256"] == base["sha256"]
    assert glob["scores"] == base["scores"]
    assert all(m["state"] == "active" and m["crop"] == "yam" and m["visibility"] == "shared" for m in models)
    assert all("weights_key" not in m for m in models)


def test_base_v1_keeps_its_id_weights_and_scores():
    base = MODELS[BASE_ID]
    assert DEFAULT_MODEL_ID == BASE_ID
    assert base.weights_key == "models/base/yam-canopy-unet-v1/unet_canopy_full.pt"
    assert base.sha256 == "416dfd6c05ffba5e9383d7810df580a6c39aae014877990b5540d6a7c37a5043"
    assert MODELS[GLOBAL_ID].weights_key == base.weights_key


def test_an_archived_model_still_resolves_but_is_not_listed(client, monkeypatch):
    from dataclasses import replace

    archived = replace(MODELS[GLOBAL_ID], state="archived")
    monkeypatch.setitem(MODELS, GLOBAL_ID, archived)
    assert resolve(GLOBAL_ID) is archived
    assert [m["id"] for m in client.get("/api/models").json()] == [BASE_ID]


def test_an_unknown_model_does_not_resolve():
    with pytest.raises(UnknownModel, match="Model nope is not available."):
        resolve("nope")


# ---- the model chosen at upload -------------------------------------------------------
def test_create_flight_with_an_unknown_model_is_422_and_stores_nothing(client, repo, trial):
    r = start_flight(client, trial, meta={"modelId": "nope", "modelLabel": "Nope"})
    assert r.status_code == 422
    assert r.json()["detail"] == "Model nope is not available."
    assert client.get(f"/api/trials/{trial['id']}/flights").json() == []


def test_create_flight_with_global_stores_the_registry_label(client, trial):
    r = start_flight(client, trial, meta={"modelId": GLOBAL_ID, "modelLabel": "Something the browser made up"})
    assert r.status_code == 201, r.text
    flight = r.json()["flight"]
    assert flight["modelId"] == GLOBAL_ID
    assert flight["modelLabel"] == "Global v1"
    assert flight["model"] == "Global v1"


def test_create_flight_without_a_model_leaves_it_unset(client, trial):
    flight = start_flight(client, trial, meta={"modelLabel": "ignored"}).json()["flight"]
    assert flight["modelId"] is None and flight["modelLabel"] is None and flight["model"] is None


# ---- the model used after ingest --------------------------------------------------------
@pytest.fixture
def gridded(repo, monkeypatch):
    """Stores a flight with a plot grid and returns a function that sets its modelId."""
    monkeypatch.setattr(settings, "PROCESS_RUNNER", "off")

    def make(**fields):
        repo.create_flight(
            {
                "id": "flt_1",
                "accountId": "u1",
                "trialId": "t1",
                "trialKey": "u1:t1",
                "flightDate": "2026-08-20",
                "status": "uploaded",
                "createdAt": "2026-08-20T10:00:00+00:00",
                "files": [{"role": "shapefile", "name": "plots.shp"}],
                **fields,
            }
        )
        return "flt_1"

    return make


def test_after_ingest_the_flights_own_model_is_queued(repo, store, gridded):
    flight_id = gridded(modelId=GLOBAL_ID)
    assert process_after_ingest(flight_id, repo, store) is True
    assert repo.get_flight_unscoped(flight_id)["processing"]["modelId"] == GLOBAL_ID


def test_after_ingest_a_flight_without_a_model_queues_base(repo, store, gridded):
    flight_id = gridded()
    assert process_after_ingest(flight_id, repo, store) is True
    assert repo.get_flight_unscoped(flight_id)["processing"]["modelId"] == BASE_ID


def test_after_ingest_an_unknown_model_fails_the_run_and_does_not_fall_back(repo, store, gridded):
    flight_id = gridded(modelId="gone-v9")
    assert process_after_ingest(flight_id, repo, store) is False
    flight = repo.get_flight_unscoped(flight_id)
    assert flight["status"] == "failed"
    assert flight["error"] == "Model gone-v9 is not available."
    assert flight["processing"]["state"] == "failed"
    assert flight["processing"]["modelId"] == "gone-v9"
    assert flight.get("resultCount") is None, "no result version is used"
