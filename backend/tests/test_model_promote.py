"""
The Model manager's actions on training runs (app/model_actions.py, through
/api/model-runs): Promote, Reject and Delete, each as a dry run, a real run and
a refusal. The candidate here is a few bytes with their SHA-256, not a model:
the actions copy and check files, they never load them.
"""

from __future__ import annotations

import copy
import hashlib
import io
import logging
import secrets

import pytest

from app import auth, model_actions
from app.db import utcnow
from app.main import app
from app.model_actions import ForwardStream, copy_object
from app.model_registry import BASE_V1_ID, GLOBAL_V1_ID, current_global, resolve
from app.storage import UnsafeDelete, check_model_prefix, check_run_prefix
from app.training import runs
from tests.test_model_requests import MANAGER

V2 = "yam-canopy-global-v2"
BODY_KEYS = {"action", "target", "allowed", "changes", "blockedBy", "warnings", "message"}


@pytest.fixture
def manager(client):
    app.dependency_overrides[auth.current_user] = lambda: MANAGER
    return client


def everything(repo, store) -> dict:
    """Every record and every stored file, to show that nothing changed."""
    return {"repo": copy.deepcopy(vars(repo)), "store": {k: b"".join(store.open(k)) for k in store.list_keys("")}}


def complete_run(repo, store, run_id=None, *, passes=True, reason="The IoU held at all 2 counted sites.", parent=None, **fields):
    """A complete training run with its candidate and snapshot files, started from `parent` (the current Global by default)."""
    run_id = run_id or f"tr_{secrets.token_hex(6)}"
    data = f"weights of {run_id}".encode()
    key = f"models/global/candidates/{run_id}/model.pt"
    store.put(key, io.BytesIO(data))
    store.put(f"training/snapshots/{run_id}/snapshot.json", io.BytesIO(b"{}"))
    store.put(f"training/snapshots/{run_id}/images/p1.tif", io.BytesIO(b"tif"))
    record = {
        **runs.new_record(run_id, parent or current_global(repo), by="m@example.com"),
        "status": "complete",
        "startedAt": utcnow(),
        "finishedAt": utcnow(),
        "candidate": {"weightsKey": key, "sha256": hashlib.sha256(data).hexdigest()},
        "counts": {"sets": 2, "train": {"corrected": 10, "accepted": 22, "total": 32}, "test": {"corrected": 3, "accepted": 5, "total": 8}},
        "report": {
            "passes": passes,
            "reason": reason,
            "overall": {"testPlots": 8, "emptyLabelPlots": 0, "candidate": {"iou": 0.712, "dice": 0.8, "coverMae": 4.25}},
        },
        **fields,
    }
    repo.create_training_run(record)
    return run_id


def promote(repo, store, run_id=None) -> str:
    """Promotes a new complete run without going through HTTP. Returns the new version's id."""
    run_id = complete_run(repo, store, run_id)
    status, body = model_actions.perform(model_actions.plan_promote(run_id, repo, store, "m@example.com"), dry_run=False, repo=repo, by="m@example.com")
    assert status == 200, body
    return current_global(repo).id


# A report as the job writes it now: R², and the parent's and Base's figures on the same test plots.
SCORED_REPORT = {
    "passes": True,
    "reason": "The IoU held at the counted site.",
    "sites": [
        {"site": "Bouaké", "trainPlots": 8, "testPlots": 0, "emptyLabelPlots": 0, "counted": False, "candidate": None, "parent": None, "base": None},
        {"site": "Godet", "trainPlots": 30, "testPlots": 20, "emptyLabelPlots": 1, "counted": True},
        {"site": "Roujol A", "trainPlots": 9, "testPlots": 4, "emptyLabelPlots": 0, "counted": False},
    ],
    "overall": {
        "testPlots": 24,
        "emptyLabelPlots": 1,
        "candidate": {"iou": 0.898, "dice": 0.94, "coverMae": 3.31, "r2": 0.874},
        "parent": {"iou": 0.883, "dice": 0.93, "coverMae": 6.62, "r2": 0.71},
        "base": {"iou": 0.883, "dice": 0.93, "coverMae": 6.62, "r2": 0.71},
    },
}


def url(run_id, action=""):
    return f"/api/model-runs/{run_id}" + (f"/{action}" if action else "")


# ---- promote -------------------------------------------------------------------------------
def test_a_promote_dry_run_says_what_it_would_do_and_writes_nothing(manager, repo, store):
    run_id = complete_run(repo, store)
    before = everything(repo, store)
    r = manager.post(url(run_id, "promote"), params={"dryRun": "true"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert set(body) == BODY_KEYS
    assert body["action"] == "promote" and body["target"] == run_id and body["allowed"] is True
    assert body["changes"] == [
        f"Copy the candidate's weights to models/global/{V2}/model.pt and check their SHA-256.",
        f"Add Global v2 ({V2}), made from Global v1.",
        f"Mark run {run_id} as promoted to Global v2.",
        "Make Global v2 the current Global in place of Global v1.",
    ]
    assert body["blockedBy"] == [] and body["warnings"] == [] and body["message"] == model_actions.DRY_RUN
    assert everything(repo, store) == before


def test_promote_makes_global_v2_current(manager, repo, store):
    run_id = complete_run(repo, store)
    planned = manager.post(url(run_id, "promote"), params={"dryRun": "true"}).json()
    r = manager.post(url(run_id, "promote"))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["changes"] == planned["changes"], "the real run does what the dry run said"
    assert body["message"] == "Global v2 is now the current Global."

    # the new version: listed, current, resolvable
    models = manager.get("/api/models").json()
    assert [m["id"] for m in models] == ["yam-canopy-unet-v1", GLOBAL_V1_ID, V2]
    assert [m["current"] for m in models] == [False, False, True]
    v2 = models[2]
    assert "weights_key" not in v2
    assert v2["label"] == "Global v2" and v2["number"] == 2 and v2["version"] == "2" and v2["parent"] == GLOBAL_V1_ID
    assert v2["run_id"] == run_id and v2["state"] == "active" and v2["family"] == "global" and v2["scope"] == "global"
    scores = {k: v2["scores"][k] for k in ("iou", "dice", "coverMae", "r2", "method")}
    assert scores == {"iou": 0.712, "dice": 0.8, "coverMae": 4.25, "r2": None, "method": f"Run {run_id}, held-out test plots"}, "a run scored before R² gives r2 None"
    assert v2["trained_on"] == f"Run {run_id}: 32 training plots (10 corrected, 22 accepted) from 2 approved submissions."
    assert resolve(V2, repo).sha256 == repo.get_training_run(run_id)["candidate"]["sha256"]
    assert current_global(repo).id == V2

    # the weights, the decision, the config and the audit event
    copied = b"".join(store.open(f"models/global/{V2}/model.pt"))
    assert hashlib.sha256(copied).hexdigest() == resolve(V2, repo).sha256
    decision = repo.get_training_run(run_id)["decision"]
    assert decision["action"] == "promoted" and decision["modelId"] == V2 and decision["by"] == MANAGER.email
    config = repo.get_config("globalActive")
    assert config["modelId"] == V2 and config["lastNumber"] == 2 and config["updatedBy"] == MANAGER.email
    events = repo.list_model_events()
    assert len(events) == 1 and events[0]["action"] == "promote" and events[0]["target"] == run_id and events[0]["changes"] == body["changes"]
    assert store.exists(f"models/global/candidates/{run_id}/model.pt"), "the candidate stays with its run"


def test_promote_stores_r2_and_the_comparison_on_the_same_test_plots(manager, repo, store):
    run_id = complete_run(repo, store, report=copy.deepcopy(SCORED_REPORT))
    assert manager.post(url(run_id, "promote")).status_code == 200
    v2 = next(m for m in manager.get("/api/models").json() if m["id"] == V2)
    base = resolve(BASE_V1_ID)
    old = {"iou": 0.883, "dice": 0.93, "coverMae": 6.62, "r2": 0.71}
    assert v2["scores"] == {
        "iou": 0.898,
        "dice": 0.94,
        "coverMae": 3.31,
        "r2": 0.874,
        "method": f"Run {run_id}, held-out test plots",
        "compared": {
            "testPlots": 24,
            "sites": ["Godet", "Roujol A"],  # every site with test plots, counted or not; Bouaké has none
            "parent": {"id": GLOBAL_V1_ID, "label": "Global v1", "sha256": base.sha256, **old},
            "base": {"id": BASE_V1_ID, "label": "Base v1", "sha256": base.sha256, **old},
        },
    }
    assert resolve(V2, repo).scores == v2["scores"], "the stored version keeps the same scores"

    # Global v3 starts from Global v2: other weights than Base's, so the card names Base too.
    run3 = complete_run(repo, store, report=copy.deepcopy(SCORED_REPORT))
    assert manager.post(url(run3, "promote")).status_code == 200
    v3 = next(m for m in manager.get("/api/models").json() if m["id"] == "yam-canopy-global-v3")
    compared = v3["scores"]["compared"]
    assert compared["parent"]["id"] == V2 and compared["parent"]["label"] == "Global v2"
    assert compared["parent"]["sha256"] == resolve(V2, repo).sha256 != compared["base"]["sha256"] == base.sha256

def test_promote_writes_the_decision_before_the_config(manager, repo, store, monkeypatch):
    order = []
    for name in ("put_model_version", "update_training_run", "set_config", "add_model_event"):
        method = getattr(repo, name)
        monkeypatch.setattr(repo, name, lambda *a, _m=method, _n=name: (order.append(_n), _m(*a))[1])
    manager.post(url(complete_run(repo, store), "promote"))
    assert order == ["put_model_version", "update_training_run", "set_config", "add_model_event"]


def test_a_run_cannot_be_promoted_twice(manager, repo, store):
    run_id = complete_run(repo, store)
    manager.post(url(run_id, "promote"))
    before = everything(repo, store)
    r = manager.post(url(run_id, "promote"))
    assert r.status_code == 409
    body = r.json()
    assert body["allowed"] is False and body["changes"] == [] and body["message"] == model_actions.BLOCKED
    assert "The run was already promoted as Global v2." in body["blockedBy"]
    assert everything(repo, store) == before


def test_a_run_whose_parent_is_no_longer_current_is_blocked(manager, repo, store):
    first, second = complete_run(repo, store), complete_run(repo, store)
    manager.post(url(first, "promote"))
    r = manager.post(url(second, "promote"))
    assert r.status_code == 409
    assert r.json()["blockedBy"] == ["The current Global changed after this run started. Start a new run."]


def test_a_run_whose_parent_was_deleted_is_blocked_not_an_error(manager, repo, store):
    run_id = complete_run(repo, store)
    repo.update_training_run(run_id, {"parent": {"id": "yam-canopy-global-v7", "sha256": "0" * 64}})
    r = manager.post(url(run_id, "promote"))
    assert r.status_code == 409
    assert r.json()["blockedBy"] == ["The model this run started from (yam-canopy-global-v7) no longer exists. Start a new run."]


@pytest.mark.parametrize("passes,said", [(False, "did not pass"), (None, "gave no decision")])
def test_a_check_that_did_not_pass_is_a_warning_not_a_block(manager, repo, store, passes, said):
    run_id = complete_run(repo, store, passes=passes, reason="The IoU fell by more than 0.01 at Godet.")
    body = manager.post(url(run_id, "promote"), params={"dryRun": "true"}).json()
    assert body["allowed"] is True
    assert body["warnings"] == [f"The per-site check {said}: The IoU fell by more than 0.01 at Godet."]
    assert manager.post(url(run_id, "promote")).status_code == 200


def test_only_a_complete_run_with_its_candidate_can_be_promoted(manager, repo, store):
    failed = complete_run(repo, store, status="failed")
    assert manager.post(url(failed, "promote")).json()["blockedBy"] == ["The run is failed. Only a complete run can be promoted."]
    gone = complete_run(repo, store)
    store.delete(f"models/global/candidates/{gone}/model.pt")
    r = manager.post(url(gone, "promote"))
    assert r.status_code == 409 and r.json()["blockedBy"] == ["The candidate's weights file is missing."]
    assert manager.post(url("tr_nope", "promote")).status_code == 404
    assert repo.list_model_versions() == [] and repo.list_model_events() == []


def test_a_copy_with_the_wrong_sha256_is_deleted_and_nothing_else_is_written(manager, repo, store, monkeypatch, caplog):
    run_id = complete_run(repo, store)
    monkeypatch.setattr(model_actions, "copy_object", lambda s, source, target: s.put(target, io.BytesIO(b"damaged")))
    before = everything(repo, store)
    with caplog.at_level(logging.ERROR, logger="croplytix.model_actions"):
        r = manager.post(url(run_id, "promote"))
    assert r.status_code == 500
    body = r.json()
    assert set(body) == BODY_KEYS and body["allowed"] is False and body["changes"] == []
    assert "SHA-256" in body["blockedBy"][0] and "The copy was deleted." in body["blockedBy"][0]
    assert everything(repo, store) == before, "no copy, no models doc, no config, no decision, no event"
    assert any(r.levelno == logging.ERROR and run_id in r.getMessage() for r in caplog.records)


# ---- reject ---------------------------------------------------------------------------------
def test_reject_dry_run_real_run_and_refusals(manager, repo, store):
    run_id = complete_run(repo, store)
    before = everything(repo, store)
    dry = manager.post(url(run_id, "reject"), params={"dryRun": "true"}).json()
    assert dry["allowed"] is True and dry["changes"] == [f"Mark run {run_id} as rejected. Its files are kept."]
    assert everything(repo, store) == before

    r = manager.post(url(run_id, "reject"))
    assert r.status_code == 200 and r.json()["changes"] == dry["changes"]
    decision = repo.get_training_run(run_id)["decision"]
    assert decision["action"] == "rejected" and decision["by"] == MANAGER.email
    assert store.exists(f"models/global/candidates/{run_id}/model.pt"), "files are kept"
    assert [e["action"] for e in repo.list_model_events()] == ["reject"]

    before = everything(repo, store)
    again = manager.post(url(run_id, "reject"))
    assert again.status_code == 409 and again.json()["blockedBy"] == ["The run was already rejected."]
    assert manager.post(url(run_id, "promote")).json()["blockedBy"] == ["The run was already rejected."]
    assert everything(repo, store) == before


def test_only_a_complete_run_can_be_rejected(manager, repo, store):
    run_id = complete_run(repo, store, status="scoring")
    r = manager.post(url(run_id, "reject"))
    assert r.status_code == 409 and r.json()["blockedBy"] == ["The run is scoring. Only a complete run can be rejected."]


# ---- delete a run ---------------------------------------------------------------------------
@pytest.mark.parametrize("status", ["queued", "running", "scoring"])
def test_a_working_run_cannot_be_deleted(manager, repo, store, status):
    run_id = complete_run(repo, store, status=status)
    before = everything(repo, store)
    r = manager.delete(url(run_id))
    assert r.status_code == 409 and r.json()["blockedBy"] == [f"The run is {status}. Wait for it to finish."]
    assert everything(repo, store) == before


def test_delete_run_removes_its_two_folders_and_its_record(manager, repo, store):
    run_id = complete_run(repo, store, status="failed")
    keep = complete_run(repo, store)
    before = everything(repo, store)
    dry = manager.delete(url(run_id), params={"dryRun": "true"}).json()
    assert dry["changes"] == [
        f"Delete the run's snapshot: 2 files under training/snapshots/{run_id}/.",
        f"Delete the run's candidate: 1 file under models/global/candidates/{run_id}/.",
        f"Delete the record of run {run_id}.",
    ]
    assert everything(repo, store) == before

    r = manager.delete(url(run_id))
    assert r.status_code == 200 and r.json()["changes"] == dry["changes"]
    assert store.list_keys(f"training/snapshots/{run_id}/") == [] and store.list_keys(f"models/global/candidates/{run_id}/") == []
    assert repo.get_training_run(run_id) is None
    assert repo.get_training_run(keep) and store.exists(f"models/global/candidates/{keep}/model.pt"), "another run is untouched"
    assert [e["action"] for e in repo.list_model_events()] == ["delete-run"]
    assert manager.delete(url(run_id)).status_code == 404


def test_deleting_a_promoted_run_keeps_its_global_version_working(manager, repo, store):
    run_id = complete_run(repo, store)
    manager.post(url(run_id, "promote"))
    r = manager.delete(url(run_id))
    assert r.status_code == 200
    assert r.json()["warnings"] == ["Global v2 keeps working: Promote copied its weights."]
    assert resolve(V2, repo).id == V2 and current_global(repo).id == V2
    assert store.exists(f"models/global/{V2}/model.pt")


# ---- the folder guards and the copy -----------------------------------------------------------------
def test_a_run_delete_reaches_only_that_runs_two_folders():
    check_run_prefix("training/snapshots/tr_abc123/", "tr_abc123")
    check_run_prefix("models/global/candidates/tr_abc123/", "tr_abc123")
    for prefix, run_id in [
        ("training/snapshots/", "tr_abc123"),
        ("training/snapshots/tr_abc123", "tr_abc123"),
        ("training/snapshots/tr_abc1234/", "tr_abc123"),
        ("models/global/candidates/", "tr_abc123"),
        ("models/global/tr_abc123/", "tr_abc123"),
        ("training/snapshots/../", ".."),
        ("training/snapshots/x/", "x"),
    ]:
        with pytest.raises(UnsafeDelete):
            check_run_prefix(prefix, run_id)


def test_a_version_delete_reaches_only_that_versions_folder():
    check_model_prefix(f"models/global/{V2}/", V2)
    for prefix, model_id in [
        (f"models/global/{GLOBAL_V1_ID}/", GLOBAL_V1_ID),
        ("models/base/yam-canopy-unet-v1/", "yam-canopy-unet-v1"),
        ("models/global/candidates/", "candidates"),
        ("models/global/", V2),
        (f"models/global/{V2}", V2),
        ("models/global/yam-canopy-global-v3/", V2),
    ]:
        with pytest.raises(UnsafeDelete):
            check_model_prefix(prefix, model_id)


def test_the_copy_stream_reads_whole_pieces_and_seeks_back_only_a_little():
    data = bytes(range(256)) * 40
    stream = ForwardStream([data[i : i + 1000] for i in range(0, len(data), 1000)])
    stream.KEEP = 3000
    assert stream.seek(0) == 0, "a rewind at the start is fine"
    assert stream.read(2500) == data[:2500], "a read spans chunks and is never short"
    assert stream.tell() == 2500
    assert stream.seek(1000) == 1000 and stream.read(1500) == data[1000:2500]
    with pytest.raises(io.UnsupportedOperation):
        stream.seek(0, io.SEEK_END)
    with pytest.raises(io.UnsupportedOperation):
        stream.seek(4000)
    assert stream.read(5000) == data[2500:7500]
    with pytest.raises(io.UnsupportedOperation):
        stream.seek(1000)
    assert stream.read() == data[7500:] and stream.read(10) == b""


def test_copy_object_copies_every_byte(store):
    data = secrets.token_bytes(3 * 1024 * 1024 + 17)
    store.put("a/model.pt", io.BytesIO(data))
    copy_object(store, "a/model.pt", "b/model.pt")
    assert b"".join(store.open("b/model.pt")) == data
