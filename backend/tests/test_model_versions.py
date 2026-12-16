"""
Global versions after v1 (app/model_registry.py with a repo) and the Model
manager's actions on them (app/model_actions.py, through /api/models):
Activate (Roll back), Archive, Unarchive, Delete, Reset Global, and the audit
trail. Versions are made the real way, by promoting a run
(tests/test_model_promote.py), unless a test needs a bare document.
"""

from __future__ import annotations

import pytest

from app import auth, model_actions
from app.db import utcnow
from app.jobs import process_after_ingest
from app.main import app
from app.model_registry import (
    BASE_V1_ID,
    GLOBAL_V1_ID,
    UnknownModel,
    active_models,
    all_models,
    current_global,
    last_number,
    resolve,
)
from app.process import process_flight
from app.settings import settings
from app.training import runs
from tests.conftest import start_flight
from tests.test_model_promote import BODY_KEYS, V2, complete_run, everything, promote
from tests.test_model_requests import MANAGER
from tests.test_results_api import ready

V3 = "yam-canopy-global-v3"


@pytest.fixture
def manager(client):
    app.dependency_overrides[auth.current_user] = lambda: MANAGER
    return client


def ids(rows) -> list[str]:
    return [r["id"] for r in rows]


def act(client, method, path, dry=False):
    return client.request(method, f"/api/models{path}", params={"dryRun": "true"} if dry else None)


def roll_back_to_v1(repo, store) -> None:
    """Global v2 exists and Global v1 is current again."""
    promote(repo, store)
    status, body = model_actions.perform(model_actions.plan_activate(GLOBAL_V1_ID, repo, store, "m@example.com"), dry_run=False, repo=repo, by="m@example.com")
    assert status == 200, body


# ---- the registry with a repo --------------------------------------------------------------------
def test_with_no_stored_versions_the_registry_is_as_before(repo):
    assert [s.id for s in all_models(repo)] == [BASE_V1_ID, GLOBAL_V1_ID]
    assert current_global(repo).id == GLOBAL_V1_ID == current_global().id
    assert last_number(repo) == 1


def test_a_stored_version_resolves_only_with_a_repo(repo, store):
    promote(repo, store)
    assert resolve(V2, repo).label == "Global v2"
    with pytest.raises(UnknownModel, match=f"Model {V2} is not available."):
        resolve(V2)
    assert [s.id for s in all_models(repo)] == [BASE_V1_ID, GLOBAL_V1_ID, V2]
    assert current_global(repo).id == V2 and current_global().id == GLOBAL_V1_ID
    assert last_number(repo) == 2


def test_a_document_without_a_sha256_is_not_a_model(repo):
    repo.put_model_version({"id": V3, "number": 3, "family": "global", "label": "Global v3"})
    with pytest.raises(UnknownModel):
        resolve(V3, repo)
    assert V3 not in [s.id for s in all_models(repo)]
    assert last_number(repo) == 1


def test_global_v1s_state_document_archives_it_and_is_not_a_second_model(repo):
    repo.put_model_version({"id": GLOBAL_V1_ID, "state": "archived"})
    spec = resolve(GLOBAL_V1_ID, repo)
    assert spec.state == "archived" and spec.label == "Global v1" and spec.sha256
    assert [s.id for s in all_models(repo)] == [BASE_V1_ID, GLOBAL_V1_ID]
    assert [s.id for s in active_models(repo)] == [BASE_V1_ID]
    assert resolve(GLOBAL_V1_ID).state == "active", "with no repo, the code's state"


# ---- the lists -------------------------------------------------------------------------------------
def test_the_model_list_marks_the_current_global(client, repo, store):
    assert [m["current"] for m in client.get("/api/models").json()] == [False, True]
    promote(repo, store)
    models = client.get("/api/models").json()
    assert ids(models) == [BASE_V1_ID, GLOBAL_V1_ID, V2]
    assert [m["current"] for m in models] == [False, False, True]
    assert [m["default"] for m in models] == [True, False, False], "Base stays the default"


def test_an_archived_version_leaves_the_list_but_still_resolves(manager, repo, store):
    roll_back_to_v1(repo, store)
    assert act(manager, "POST", f"/{V2}/archive").status_code == 200
    assert ids(manager.get("/api/models").json()) == [BASE_V1_ID, GLOBAL_V1_ID]
    assert resolve(V2, repo).state == "archived"


def test_the_full_list_is_for_model_managers_and_shows_archived_versions(manager, repo, store):
    roll_back_to_v1(repo, store)
    act(manager, "POST", f"/{V2}/archive")
    rows = manager.get("/api/models/all").json()
    assert ids(rows) == [BASE_V1_ID, GLOBAL_V1_ID, V2]
    assert [r["state"] for r in rows] == ["active", "active", "archived"]
    assert [r["current"] for r in rows] == [False, True, False]
    assert rows[2]["created_by"] == "m@example.com" and rows[2]["created_at"]
    assert rows[0]["created_by"] is None and rows[1]["created_at"] is None
    assert all("weights_key" not in r for r in rows)


# ---- Activate: Roll back and Make active ---------------------------------------------------------
def test_roll_back_to_global_v1(manager, repo, store):
    promote(repo, store)
    before = everything(repo, store)
    dry = act(manager, "POST", f"/{GLOBAL_V1_ID}/activate", dry=True).json()
    assert set(dry) == BODY_KEYS and dry["allowed"] is True
    assert dry["changes"] == ["Make Global v1 the current Global in place of Global v2."]
    assert everything(repo, store) == before

    r = act(manager, "POST", f"/{GLOBAL_V1_ID}/activate")
    assert r.status_code == 200 and r.json()["message"] == "Global v1 is now the current Global."
    assert current_global(repo).id == GLOBAL_V1_ID
    config = repo.get_config("globalActive")
    assert config["modelId"] == GLOBAL_V1_ID and config["lastNumber"] == 2 and config["updatedBy"] == MANAGER.email
    assert [m["current"] for m in manager.get("/api/models").json()] == [False, True, False]

    back = act(manager, "POST", f"/{V2}/activate")
    assert back.status_code == 200 and current_global(repo).id == V2


@pytest.mark.parametrize(
    "target,blocked_by",
    [
        (BASE_V1_ID, "Base v1 is not a Global version. Only a Global version can be made current."),
        (GLOBAL_V1_ID, "Global v1 is already the current Global."),
        (V2, "Global v2 is archived. Unarchive it first."),
    ],
)
def test_activate_refuses_base_the_current_global_and_an_archived_version(manager, repo, store, target, blocked_by):
    roll_back_to_v1(repo, store)
    act(manager, "POST", f"/{V2}/archive")
    before = everything(repo, store)
    r = act(manager, "POST", f"/{target}/activate")
    assert r.status_code == 409
    body = r.json()
    assert body["allowed"] is False and body["changes"] == [] and body["blockedBy"] == [blocked_by]
    assert body["message"] == model_actions.BLOCKED
    assert everything(repo, store) == before, "no change and no audit event"


def test_an_unknown_model_is_404(manager):
    for method, path in [("POST", "/nope/activate"), ("POST", "/nope/archive"), ("POST", "/nope/unarchive"), ("DELETE", "/nope")]:
        r = act(manager, method, path)
        assert r.status_code == 404 and r.json()["detail"] == "No model 'nope'."


# ---- Archive and Unarchive -------------------------------------------------------------------------------
def test_archive_and_unarchive_global_v1(manager, repo, store):
    promote(repo, store)
    before = everything(repo, store)
    dry = act(manager, "POST", f"/{GLOBAL_V1_ID}/archive", dry=True).json()
    assert dry["changes"] == ["Archive Global v1: it leaves the model list, but results made with it still open and run again."]
    assert everything(repo, store) == before

    assert act(manager, "POST", f"/{GLOBAL_V1_ID}/archive").json()["message"] == "Global v1 is archived."
    assert repo.get_model_version(GLOBAL_V1_ID) == {"id": GLOBAL_V1_ID, "state": "archived"}
    assert ids(manager.get("/api/models").json()) == [BASE_V1_ID, V2]
    again = act(manager, "POST", f"/{GLOBAL_V1_ID}/archive")
    assert again.status_code == 409 and again.json()["blockedBy"] == ["Global v1 is already archived."]

    r = act(manager, "POST", f"/{GLOBAL_V1_ID}/unarchive")
    assert r.status_code == 200 and r.json()["message"] == "Global v1 is back in the model list."
    assert ids(manager.get("/api/models").json()) == [BASE_V1_ID, GLOBAL_V1_ID, V2]
    again = act(manager, "POST", f"/{GLOBAL_V1_ID}/unarchive")
    assert again.status_code == 409 and again.json()["blockedBy"] == ["Global v1 is not archived."]


def test_an_archived_stored_version_keeps_its_fields(manager, repo, store):
    roll_back_to_v1(repo, store)
    doc = repo.get_model_version(V2)
    act(manager, "POST", f"/{V2}/archive")
    assert repo.get_model_version(V2) == {**doc, "state": "archived"}
    act(manager, "POST", f"/{V2}/unarchive")
    assert repo.get_model_version(V2) == doc


@pytest.mark.parametrize(
    "action,target,blocked_by",
    [
        ("archive", BASE_V1_ID, "Base v1 is not a Global version. It is never archived."),
        ("unarchive", BASE_V1_ID, "Base v1 is not a Global version. It is never archived."),
        ("archive", GLOBAL_V1_ID, "Global v1 is the current Global. Make another version current first."),
    ],
)
def test_base_and_the_current_global_are_never_archived(manager, repo, store, action, target, blocked_by):
    before = everything(repo, store)
    r = act(manager, "POST", f"/{target}/{action}")
    assert r.status_code == 409 and r.json()["blockedBy"] == [blocked_by]
    assert everything(repo, store) == before


# ---- Delete a version ---------------------------------------------------------------------------
def test_delete_a_version_nothing_uses(manager, repo, store):
    roll_back_to_v1(repo, store)
    complete_run(repo, store, parent=resolve(V2, repo), status="failed")  # a run that is not working does not block
    before = everything(repo, store)
    dry = act(manager, "DELETE", f"/{V2}", dry=True).json()
    assert dry["allowed"] is True
    assert dry["changes"] == [
        f"Delete Global v2's weights: 1 file under models/global/{V2}/.",
        "Delete the record of Global v2. The number 2 is not used again.",
    ]
    assert everything(repo, store) == before

    r = act(manager, "DELETE", f"/{V2}")
    assert r.status_code == 200 and r.json()["message"] == "Global v2 is deleted."
    assert store.list_keys(f"models/global/{V2}/") == [] and repo.get_model_version(V2) is None
    with pytest.raises(UnknownModel):
        resolve(V2, repo)
    assert ids(manager.get("/api/models/all").json()) == [BASE_V1_ID, GLOBAL_V1_ID]
    promoted = next(r for r in repo.list_training_runs() if (r.get("decision") or {}).get("modelId") == V2)
    assert store.exists(promoted["candidate"]["weightsKey"]), "the run's candidate is not touched"

    # the next promote takes number 3: 2 is never used again
    assert promote(repo, store) == V3
    assert resolve(V3, repo).label == "Global v3"


def _result(repo):
    repo.create_result({"id": "flt_u:v1", "flightId": "flt_u", "version": 1, "model": {"id": V2, "label": "Global v2"}})


def _upload_choice(repo):
    repo.create_flight({"id": "flt_u", "accountId": "a", "trialId": "t", "modelId": V2})


def _processing_choice(repo):
    repo.create_flight({"id": "flt_u", "accountId": "a", "trialId": "t", "modelId": None, "processing": {"state": "failed", "modelId": V2}})


def _working_run(repo):
    record = {**runs.new_record("tr_busy", resolve(V2, repo), by="m@example.com"), "status": "running", "startedAt": utcnow()}
    repo.create_training_run(record)


@pytest.mark.parametrize(
    "use,blocked_by",
    [
        (_result, "1 result was made with Global v2."),
        (_upload_choice, "1 flight names Global v2 as its model, chosen at upload or for a processing run."),
        (_processing_choice, "1 flight names Global v2 as its model, chosen at upload or for a processing run."),
        (_working_run, "Training run tr_busy starts from Global v2 and is still running."),
    ],
)
def test_a_version_in_use_is_not_deleted(manager, repo, store, use, blocked_by):
    roll_back_to_v1(repo, store)
    use(repo)
    before = everything(repo, store)
    r = act(manager, "DELETE", f"/{V2}")
    assert r.status_code == 409 and r.json()["blockedBy"] == [blocked_by]
    assert everything(repo, store) == before


def test_a_long_use_count_stops_at_the_limit(manager, repo, store, monkeypatch):
    monkeypatch.setattr(model_actions, "USE_LIMIT", 2)
    roll_back_to_v1(repo, store)
    for n in range(3):
        repo.create_result({"id": f"flt_u:v{n}", "flightId": "flt_u", "version": n, "model": {"id": V2}})
    assert act(manager, "DELETE", f"/{V2}").json()["blockedBy"] == ["2 or more results were made with Global v2."]


@pytest.mark.parametrize(
    "target,blocked_by",
    [
        (BASE_V1_ID, "Base v1 is never deleted."),
        (GLOBAL_V1_ID, "Global v1 is never deleted. Archive it instead."),
        (V2, "Global v2 is the current Global. Make another version current first."),
    ],
)
def test_base_global_v1_and_the_current_global_are_never_deleted(manager, repo, store, target, blocked_by):
    promote(repo, store)
    before = everything(repo, store)
    r = act(manager, "DELETE", f"/{target}")
    assert r.status_code == 409 and r.json()["blockedBy"] == [blocked_by]
    assert everything(repo, store) == before


# ---- Reset Global -----------------------------------------------------------------------------------
def test_reset_global_makes_v1_current_and_archives_the_rest(manager, repo, store):
    promote(repo, store)
    promote(repo, store)
    act(manager, "POST", f"/{GLOBAL_V1_ID}/archive")
    before = everything(repo, store)
    dry = manager.post("/api/models/reset-global", params={"dryRun": "true"}).json()
    assert dry["target"] == "yam-canopy-global" and dry["allowed"] is True
    assert dry["changes"] == [
        "Unarchive Global v1.",
        "Make Global v1 the current Global in place of Global v3.",
        "Archive Global v2.",
        "Archive Global v3.",
    ]
    assert everything(repo, store) == before

    r = manager.post("/api/models/reset-global")
    assert r.status_code == 200 and r.json()["changes"] == dry["changes"]
    assert current_global(repo).id == GLOBAL_V1_ID
    assert [(m["id"], m["current"]) for m in manager.get("/api/models").json()] == [(BASE_V1_ID, False), (GLOBAL_V1_ID, True)]
    assert [r["state"] for r in manager.get("/api/models/all").json()] == ["active", "active", "archived", "archived"]
    assert resolve(V3, repo).sha256, "nothing is deleted"
    assert last_number(repo) == 3

    again = manager.post("/api/models/reset-global")
    assert again.status_code == 409
    assert again.json()["blockedBy"] == ["Global v1 is already the current Global and no other version is active."]


def test_reset_global_with_nothing_to_change_is_blocked(manager, repo, store):
    before = everything(repo, store)
    r = manager.post("/api/models/reset-global")
    assert r.status_code == 409 and r.json()["changes"] == []
    assert everything(repo, store) == before


# ---- Global v2 where a model is looked up ------------------------------------------------------------------
def test_a_flight_can_be_uploaded_with_global_v2(client, repo, store, trial):
    promote(repo, store)
    r = start_flight(client, trial, meta={"modelId": V2, "modelLabel": "made up"})
    assert r.status_code == 201, r.text
    flight = r.json()["flight"]
    assert flight["modelId"] == V2 and flight["modelLabel"] == "Global v2"


def test_process_queues_global_v2_even_when_it_is_archived(client, repo, store, trial):
    roll_back_to_v1(repo, store)
    repo.put_model_version({**repo.get_model_version(V2), "state": "archived"})
    flight = ready(client, repo, trial)
    r = client.post(f"/api/trials/{trial['id']}/flights/{flight['id']}/process", json={"modelId": V2})
    assert r.status_code == 202, r.text
    assert r.json()["processing"]["modelId"] == V2


def test_after_ingest_a_flight_with_global_v2_is_queued(repo, store, monkeypatch):
    monkeypatch.setattr(settings, "PROCESS_RUNNER", "off")
    promote(repo, store)
    repo.create_flight({"id": "flt_1", "accountId": "u1", "trialId": "t1", "status": "uploaded", "modelId": V2, "files": [{"role": "shapefile", "name": "plots.shp"}]})
    assert process_after_ingest("flt_1", repo, store) is True
    assert repo.get_flight_unscoped("flt_1")["processing"]["modelId"] == V2


def test_the_process_job_finds_global_v2(repo, store):
    """The job gets past the model lookup and stops at the next check: the map copies."""
    promote(repo, store)
    repo.create_flight({"id": "flt_1", "accountId": "u1", "trialId": "t1", "processing": {"state": "queued", "version": 1, "modelId": V2}})
    record = process_flight("flt_1", repo, store)
    assert record["state"] == "failed" and record["modelId"] == V2
    assert "map copies" in record["error"]


def test_a_training_run_can_start_from_global_v2(repo, store):
    promote(repo, store)
    assert runs._spec(V2, repo).id == V2
    with pytest.raises(runs.TrainingError, match="Model yam-canopy-global-v9 is not available."):
        runs._spec("yam-canopy-global-v9", repo)


# ---- the audit trail --------------------------------------------------------------------------------------------
def test_one_event_per_real_action_newest_first(manager, repo, store):
    run_id = complete_run(repo, store)
    manager.post(f"/api/model-runs/{run_id}/promote")
    act(manager, "POST", f"/{GLOBAL_V1_ID}/activate", dry=True)
    act(manager, "POST", f"/{GLOBAL_V1_ID}/activate")
    act(manager, "POST", f"/{V2}/archive", dry=True)
    act(manager, "POST", f"/{V2}/archive")
    act(manager, "POST", f"/{GLOBAL_V1_ID}/activate")  # blocked: already current
    events = manager.get("/api/model-events").json()
    assert [(e["action"], e["target"]) for e in events] == [("archive", V2), ("activate", GLOBAL_V1_ID), ("promote", run_id)]
    assert all(e["id"].startswith("ev_") and e["by"] == MANAGER.email and e["at"] and e["changes"] for e in events)
    assert events[1]["changes"] == ["Make Global v1 the current Global in place of Global v2."]


# ---- members ----------------------------------------------------------------------------------------------------
def test_a_member_gets_403_on_every_manager_route_and_nothing_changes(client, repo, store):
    run_id = complete_run(repo, store)
    before = everything(repo, store)
    calls = [
        ("GET", "/api/models/all"),
        ("POST", "/api/models/reset-global"),
        ("POST", f"/api/models/{GLOBAL_V1_ID}/activate"),
        ("POST", f"/api/models/{GLOBAL_V1_ID}/archive"),
        ("POST", f"/api/models/{GLOBAL_V1_ID}/unarchive"),
        ("DELETE", f"/api/models/{GLOBAL_V1_ID}"),
        ("POST", f"/api/model-runs/{run_id}/promote"),
        ("POST", f"/api/model-runs/{run_id}/reject"),
        ("DELETE", f"/api/model-runs/{run_id}"),
        ("GET", "/api/model-events"),
    ]
    for method, path in calls:
        for params in (None, {"dryRun": "true"}):
            assert client.request(method, path, params=params).status_code == 403, (method, path)
    assert everything(repo, store) == before
    assert client.get("/api/models").status_code == 200, "the model list is for everyone"
