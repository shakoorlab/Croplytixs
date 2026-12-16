"""
/api/model-runs (app/routers/model_runs.py): who may start a run, one run at
a time, 422 with nothing to train on, the stalled rule, the Cloud Run start
with its time limit, and the job's entry point. The runner is off here, so a
run stays queued; tests/test_training_job.py runs one.
"""

from __future__ import annotations

import copy
import io
import json

import pytest

from app import auth, jobs
from app.main import app
from app.model_registry import MODELS, current_global
from app.settings import settings
from app.training import runs
from app.training.pool import ACCEPTED_ONLY
from tests.conftest import TEST_USER
from tests.test_model_requests import MANAGER
from tests.test_training_pool import add_set, plot_ids, row

LONG_AGO = "2026-01-01T00:00:00+00:00"


@pytest.fixture
def manager(client):
    app.dependency_overrides[auth.current_user] = lambda: MANAGER
    return client


@pytest.fixture
def approved(repo, store):
    train, test = plot_ids("train", 3), plot_ids("test", 1)
    add_set(repo, store, "ls_1", [row(train[0], "corrected"), row(train[1]), row(train[2]), row(test[0], "corrected")])


def a_run(repo, run_id, status="queued", created_at=None, **fields):
    record = {**runs.new_record(run_id, current_global(), by="m@example.com"), "status": status, **fields}
    if created_at:
        record["createdAt"] = created_at
    repo.create_training_run(record)
    return record


# ---- who ----------------------------------------------------------------------------------
def test_a_member_gets_403_and_nothing_is_created(client, repo, approved):
    app.dependency_overrides[auth.current_user] = lambda: TEST_USER
    assert client.post("/api/model-runs", json={}).status_code == 403
    assert client.get("/api/model-runs").status_code == 403
    a_run(repo, "tr_1")
    assert client.get("/api/model-runs/tr_1").status_code == 403
    assert [r["id"] for r in repo.list_training_runs()] == ["tr_1"]


# ---- create --------------------------------------------------------------------------------
def test_a_run_is_queued_with_its_parent_settings_and_counts(manager, repo, approved):
    r = manager.post("/api/model-runs", json={"note": "  after the Godet batch  "})
    assert r.status_code == 201, r.text
    run = r.json()
    assert run["id"].startswith("tr_") and run["status"] == "queued"
    assert run["parent"] == {"id": "yam-canopy-global-v1", "sha256": MODELS["yam-canopy-global-v1"].sha256}
    assert run["snapshotId"] == run["id"]
    assert run["settings"]["epochs"] == settings.TRAIN_EPOCHS == 40 and run["settings"]["lr"] == 1e-4
    assert run["counts"]["train"] == {"corrected": 1, "accepted": 2, "total": 3}
    assert run["counts"]["test"]["total"] == 1
    assert run["note"] == "after the Godet batch" and run["createdBy"] == MANAGER.email
    assert run["candidate"] is None and run["report"] is None
    assert manager.get(f"/api/model-runs/{run['id']}").json()["id"] == run["id"]


def test_a_run_needs_no_body(manager, approved):
    r = manager.post("/api/model-runs")
    assert r.status_code == 201, r.text
    assert r.json()["note"] is None


def test_422_with_no_approved_training_plots(manager, repo, store):
    r = manager.post("/api/model-runs", json={})
    assert r.status_code == 422 and "no approved plots to train on" in r.json()["detail"]
    add_set(repo, store, "ls_test_only", [row(plot_ids("test", 1)[0], "corrected")])
    assert manager.post("/api/model-runs", json={}).status_code == 422
    add_set(repo, store, "ls_pending", [row(plot_ids("train", 1)[0], "corrected")], review="pending")
    assert manager.post("/api/model-runs", json={}).status_code == 422
    assert repo.list_training_runs() == []


def test_the_note_is_checked(manager, approved):
    assert manager.post("/api/model-runs", json={"note": "x" * 501}).status_code == 422
    assert manager.post("/api/model-runs", json={"other": 1}).status_code == 422


# ---- one at a time ---------------------------------------------------------------------------
@pytest.mark.parametrize("status", ["queued", "running", "scoring"])
def test_409_while_a_run_is_active(manager, repo, approved, status):
    a_run(repo, "tr_busy", status, startedAt=None)
    r = manager.post("/api/model-runs", json={})
    assert r.status_code == 409 and "already queued or running" in r.json()["detail"]
    assert len(repo.list_training_runs()) == 1


@pytest.mark.parametrize("status", ["complete", "failed"])
def test_a_finished_run_does_not_block(manager, repo, approved, status):
    a_run(repo, "tr_done", status)
    assert manager.post("/api/model-runs", json={}).status_code == 201


def test_a_stalled_run_reads_as_failed_and_does_not_block(manager, repo, approved):
    a_run(repo, "tr_stuck", "running", created_at=LONG_AGO, startedAt=LONG_AGO)
    stuck = manager.get("/api/model-runs/tr_stuck").json()
    assert stuck["status"] == "failed" and stuck["error"] == runs.STALLED
    assert repo.get_training_run("tr_stuck")["status"] == "running", "nothing is written"
    assert manager.post("/api/model-runs", json={}).status_code == 201


def test_the_stalled_rule_uses_the_training_time_limit(monkeypatch):
    from datetime import datetime, timedelta, timezone

    started = (datetime.now(timezone.utc) - timedelta(minutes=100)).isoformat(timespec="seconds")
    record = {"status": "scoring", "startedAt": started}
    assert runs.settled(record)["status"] == "scoring", "100 minutes is inside 240"
    monkeypatch.setattr(settings, "TRAIN_TIMEOUT_MINUTES", 60)
    assert runs.settled(record)["status"] == "failed"
    assert runs.settled({"status": "complete", "startedAt": LONG_AGO})["status"] == "complete"


# ---- read ------------------------------------------------------------------------------------
def test_the_list_is_newest_first_and_an_unknown_run_is_404(manager, repo):
    a_run(repo, "tr_old", "complete", created_at="2026-09-01T00:00:00+00:00")
    a_run(repo, "tr_new", "failed", created_at="2026-09-02T00:00:00+00:00")
    assert [r["id"] for r in manager.get("/api/model-runs").json()] == ["tr_new", "tr_old"]
    r = manager.get("/api/model-runs/tr_nope")
    assert r.status_code == 404 and r.json()["detail"] == "No training run 'tr_nope'."


def test_current_global_is_the_highest_active_global():
    assert current_global().id == "yam-canopy-global-v1"


# ---- the pool and the report: read only ------------------------------------------------------------
def test_a_member_gets_403_on_the_pool_and_the_report(client, repo, approved):
    app.dependency_overrides[auth.current_user] = lambda: TEST_USER
    a_run(repo, "tr_1", "complete")
    assert client.get("/api/model-runs/pool").status_code == 403
    assert client.get("/api/model-runs/tr_1/report").status_code == 403


def test_the_pool_says_what_a_run_would_train_on_and_writes_nothing(manager, repo, store, approved):
    before, keys = copy.deepcopy(vars(repo)), store.list_keys("")
    r = manager.get("/api/model-runs/pool")
    assert r.status_code == 200, r.text
    pool = r.json()
    assert pool["ready"] is True and pool["warnings"] == []
    assert pool["currentGlobal"] == {"id": "yam-canopy-global-v1", "label": "Global v1"}
    assert pool["train"] == {"corrected": 1, "accepted": 2, "total": 3} and pool["test"]["total"] == 1
    assert pool["sets"] == 1 and pool["perEpoch"]["corrected"] == 1
    assert [s["site"] for s in pool["sites"]] == ["Godet"]
    assert vars(repo) == before and store.list_keys("") == keys
    assert repo.list_training_runs() == [], "'pool' is not read as a run id, and no run is made"


def test_a_pool_of_accepted_plots_only_carries_its_warning(manager, repo, store):
    add_set(repo, store, "ls_acc", [row(i) for i in plot_ids("train", 2)])
    pool = manager.get("/api/model-runs/pool").json()
    assert pool["ready"] is True and pool["warnings"] == [ACCEPTED_ONLY]


def test_a_pool_that_cannot_train_is_200_with_the_reason(manager, repo, store):
    r = manager.get("/api/model-runs/pool")
    assert r.status_code == 200
    pool = r.json()
    assert pool["ready"] is False and "no approved plots to train on" in pool["reason"]
    assert pool["warnings"] == [] and pool["currentGlobal"]["label"] == "Global v1"
    assert "train" not in pool


def test_the_report_of_a_complete_run(manager, repo, store):
    a_run(repo, "tr_done", "complete")
    report = {"runId": "tr_done", "plots": [{"plotId": "7", "candidate": {"iou": 0.8}}], "lossCurve": [{"epoch": 1, "loss": 0.3}]}
    store.put(runs.snapshot_prefix("tr_done") + "report.json", io.BytesIO(json.dumps(report).encode()))
    keys = store.list_keys("")
    r = manager.get("/api/model-runs/tr_done/report")
    assert r.status_code == 200, r.text
    assert r.json() == report
    assert store.list_keys("") == keys


@pytest.mark.parametrize(
    "run_id,status,detail",
    [
        ("tr_nope", None, "No training run 'tr_nope'."),
        ("tr_failed", "failed", "Run tr_failed has no report: it is failed."),
        ("tr_running", "running", "Run tr_running has no report: it is running."),
        ("tr_lost", "complete", "The report of run tr_lost is missing from the bucket."),
    ],
)
def test_no_report_is_404(manager, repo, run_id, status, detail):
    if status:
        a_run(repo, run_id, status, startedAt=None)
    r = manager.get(f"/api/model-runs/{run_id}/report")
    assert r.status_code == 404 and r.json()["detail"] == detail


# ---- starting the job ----------------------------------------------------------------------------
def test_cloudrun_starts_the_process_job_with_the_train_task_and_time_limit(manager, repo, approved, monkeypatch):
    monkeypatch.setattr(settings, "PROCESS_RUNNER", "cloudrun")
    calls = []
    monkeypatch.setattr(jobs, "run_cloud_job", lambda flight_id, **kw: calls.append((flight_id, kw)) or "operations/op")
    run = manager.post("/api/model-runs", json={}).json()
    assert calls == [(None, {"job": "croplytix-process", "env": {"TASK": "train", "RUN_ID": run["id"]}, "timeout": 240 * 60})]
    assert run["status"] == "queued"


def test_with_the_override_off_no_time_limit_is_sent(manager, approved, monkeypatch):
    monkeypatch.setattr(settings, "PROCESS_RUNNER", "cloudrun")
    monkeypatch.setattr(settings, "TRAIN_TIMEOUT_OVERRIDE", False)
    calls = []
    monkeypatch.setattr(jobs, "run_cloud_job", lambda flight_id, **kw: calls.append(kw) or "operations/op")
    manager.post("/api/model-runs", json={})
    assert calls[0]["timeout"] is None


def test_a_refused_start_fails_the_run_and_names_both_steps(manager, repo, approved, monkeypatch):
    monkeypatch.setattr(settings, "PROCESS_RUNNER", "cloudrun")
    monkeypatch.setattr(settings, "INGEST_REGION", "us-central1")

    def refuse(flight_id, **kw):
        raise jobs.JobStartError("Cloud Run refused to start croplytix-process (400): timeout is invalid")

    monkeypatch.setattr(jobs, "run_cloud_job", refuse)
    run = manager.post("/api/model-runs", json={}).json()
    assert run["status"] == "failed"
    assert "Could not start the training job" in run["error"]
    assert "gcloud run jobs update croplytix-process --region us-central1 --task-timeout 4h" in run["error"]
    assert "TRAIN_TIMEOUT_OVERRIDE=false" in run["error"]
    assert manager.post("/api/model-runs", json={}).status_code == 201, "a failed run does not block"


def test_a_refused_start_without_the_override_names_no_fallback(manager, approved, monkeypatch):
    monkeypatch.setattr(settings, "PROCESS_RUNNER", "cloudrun")
    monkeypatch.setattr(settings, "TRAIN_TIMEOUT_OVERRIDE", False)

    def refuse(flight_id, **kw):
        raise jobs.JobStartError("Cloud Run refused to start croplytix-process (403): denied")

    monkeypatch.setattr(jobs, "run_cloud_job", refuse)
    run = manager.post("/api/model-runs", json={}).json()
    assert run["status"] == "failed" and "TRAIN_TIMEOUT_OVERRIDE" not in run["error"]


# ---- the job's entry point --------------------------------------------------------------------------
def test_process_main_needs_a_run_id(monkeypatch):
    from app import process

    monkeypatch.setenv("TASK", "train")
    monkeypatch.delenv("RUN_ID", raising=False)
    assert process.main([]) == 2


def test_process_main_runs_the_training_run(monkeypatch):
    from app import process

    seen = []
    monkeypatch.setenv("TASK", "train")
    monkeypatch.setenv("RUN_ID", "tr_1")
    monkeypatch.setattr(runs, "run_training", lambda run_id, repo, store, source_dir=None: seen.append(run_id) or {"status": "complete"})
    assert process.main([]) == 0
    assert seen == ["tr_1"]
    monkeypatch.setattr(runs, "run_training", lambda run_id, repo, store, source_dir=None: {"status": "failed", "error": "x"})
    assert process.main([]) == 1
