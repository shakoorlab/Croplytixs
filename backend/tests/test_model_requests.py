"""
/api/model-requests (app/routers/model_requests.py): the Model manager's
queue of submissions, and approve, deny and revoke. A member gets 403 and
nothing changes.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import pytest

from app import auth, labelsets
from app.db import utcnow
from app.main import app
from app.model_registry import current_global
from app.settings import settings
from app.training import pool, runs
from tests.conftest import TEST_USER
from tests.test_label_sets_api import ACCOUNT, PLOTS, accept, processed, put_json, submit

MANAGER = auth.User(uid="uid-manager", email="manager@example.com", role=auth.MODEL_MANAGER)


@pytest.fixture
def flight(repo, store, trial):
    processed(repo, store, trial["id"], plots=PLOTS, applied={"1": 1, "2": 1})
    accept(repo, "flt_a", "3")
    return "flt_a"


@pytest.fixture
def as_manager():
    """Switches the signed-in user: a Model manager by default, or the user given."""

    def switch(user=MANAGER):
        app.dependency_overrides[auth.current_user] = lambda: user

    return switch


def complete(repo, store, set_id, account=ACCOUNT):
    """Marks a set built, with a zip in the bucket."""
    key = f"labels/{account}/{set_id}/labels.zip"
    put_json(store, key, {})
    record = repo.get_label_set_unscoped(set_id)
    repo.update_label_set(
        set_id,
        {
            "status": "complete",
            "files": {**record["files"], "zip": key},
            "counts": {
                "total": {"included": {"corrected": 2, "accepted": 1, "total": 3}, "split": {"train": 2, "test": 1}, "skipped": {}},
                "flights": [{"flightId": "flt_a", "flightDate": "2026-08-20"}],
            },
        },
    )
    return set_id


def other_account_submission(repo, store):
    """A queued submission of another account, in a yam trial of theirs."""
    repo.create_trial({"id": "their-trial", "accountId": "acct-2", "name": "Their Trial", "crop": "Yam", "site": "Godet", "season": "2026", "plots": 0, "createdAt": utcnow()})
    repo.create_flight({"id": "flt_their", "accountId": "acct-2", "trialId": "their-trial", "flightDate": "2026-07-01", "files": []})
    repo.create_label_set(
        {
            "id": "ls_their",
            "accountId": "acct-2",
            "trialId": "their-trial",
            "kind": "submission",
            "flightIds": ["flt_their"],
            "status": "queued",
            "counts": {"planned": 4},
            "files": {"plotKeys": "labels/acct-2/ls_their/plotkeys.json"},
            "createdBy": "them@example.com",
            "createdAt": "2026-07-02T00:00:00+00:00",
            "review": {"state": "pending"},
        }
    )


# ---- members ------------------------------------------------------------------------
def test_a_member_gets_403_on_every_route_and_nothing_changes(client, trial, flight, repo, store):
    set_id = complete(repo, store, submit(client, trial).json()["id"])
    before = repo.get_label_set_unscoped(set_id)
    files = store.list_keys("labels/")
    calls = [
        client.get("/api/model-requests"),
        client.get(f"/api/model-requests/{set_id}/download"),
        client.post(f"/api/model-requests/{set_id}/approve"),
        client.post(f"/api/model-requests/{set_id}/deny", json={"reason": "no"}),
        client.post(f"/api/model-requests/{set_id}/revoke", json={"reason": "no"}),
    ]
    assert [r.status_code for r in calls] == [403, 403, 403, 403, 403]
    assert calls[0].json()["detail"] == "Only a Model manager can do this."
    assert repo.get_label_set_unscoped(set_id) == before
    assert store.list_keys("labels/") == files


# ---- the queue ------------------------------------------------------------------------
def test_the_manager_sees_every_accounts_submissions_and_never_exports(client, trial, flight, repo, store, as_manager):
    mine = complete(repo, store, submit(client, trial).json()["id"])
    client.post(f"/api/trials/{trial['id']}/label-sets", json={"kind": "export", "flightIds": ["flt_a"]})
    other_account_submission(repo, store)
    as_manager()
    rows = client.get("/api/model-requests").json()
    assert [r["id"] for r in rows] == [mine, "ls_their"], "newest first"
    first, theirs = rows
    assert first == {
        "id": mine,
        "trialId": trial["id"],
        "trialName": "Guadeloupe Yam",
        "site": "Guadeloupe",
        "crop": "Yam",
        "flightDates": ["2026-08-20"],
        "createdBy": "test@example.com",
        "createdAt": first["createdAt"],
        "status": "complete",
        "error": None,
        "counts": {"included": {"corrected": 2, "accepted": 1, "total": 3}, "split": {"train": 2, "test": 1}},
        "review": {"state": "pending"},
    }
    assert theirs["trialName"] == "Their Trial" and theirs["flightDates"] == ["2026-07-01"] and theirs["counts"] == {"planned": 4}
    text = json.dumps(rows)
    assert "accountId" not in text and "plotKeys" not in text and "acct-2" not in text


def test_the_state_filter(client, trial, flight, repo, store, as_manager):
    set_id = complete(repo, store, submit(client, trial).json()["id"])
    other_account_submission(repo, store)
    as_manager()
    client.post(f"/api/model-requests/{set_id}/approve")
    ids = lambda state: [r["id"] for r in client.get("/api/model-requests", params={"state": state}).json()]  # noqa: E731
    assert ids("pending") == ["ls_their"]
    assert ids("approved") == [set_id]
    assert ids("denied") == []
    assert ids("all") == [set_id, "ls_their"]
    assert client.get("/api/model-requests", params={"state": "other"}).status_code == 422


def test_a_stalled_request_shows_as_failed(client, trial, flight, repo, as_manager):
    set_id = submit(client, trial).json()["id"]
    old = (datetime.now(timezone.utc) - timedelta(minutes=settings.PROCESS_TIMEOUT_MINUTES + 10)).isoformat()
    repo.update_label_set(set_id, {"status": "running", "startedAt": old})
    as_manager()
    row = client.get("/api/model-requests").json()[0]
    assert row["status"] == "failed" and row["error"] == labelsets.STALLED


def test_an_unknown_id_or_an_export_is_404(client, trial, flight, repo, store, as_manager):
    export = client.post(f"/api/trials/{trial['id']}/label-sets", json={"kind": "export", "flightIds": ["flt_a"]}).json()["id"]
    complete(repo, store, export)
    as_manager()
    for set_id in ("ls_nope", export):
        assert client.get(f"/api/model-requests/{set_id}/download").status_code == 404
        assert client.post(f"/api/model-requests/{set_id}/approve").status_code == 404
        assert client.post(f"/api/model-requests/{set_id}/deny", json={"reason": "x"}).status_code == 404


# ---- download ---------------------------------------------------------------------------
def test_download_only_when_complete(client, trial, flight, repo, store, as_manager):
    set_id = submit(client, trial).json()["id"]
    as_manager()
    assert client.get(f"/api/model-requests/{set_id}/download").status_code == 409
    complete(repo, store, set_id)
    r = client.get(f"/api/model-requests/{set_id}/download")
    assert r.status_code == 200 and r.json()["url"] and r.json()["expiresInSeconds"] == 900
    assert r.headers["cache-control"] == "no-store"


# ---- approve and deny ------------------------------------------------------------------------
def test_approve_needs_a_complete_pending_request(client, trial, flight, repo, store, as_manager):
    set_id = submit(client, trial).json()["id"]
    as_manager()
    r = client.post(f"/api/model-requests/{set_id}/approve")
    assert r.status_code == 409 and r.json()["detail"] == "Only a complete request can be approved."
    complete(repo, store, set_id)
    files = store.list_keys("labels/")
    r = client.post(f"/api/model-requests/{set_id}/approve")
    assert r.status_code == 200, r.text
    review = repo.get_label_set_unscoped(set_id)["review"]
    assert review["state"] == "approved" and review["by"] == "manager@example.com" and review["at"]
    assert r.json()["review"] == review
    assert store.list_keys("labels/") == files, "files never change"
    again = client.post(f"/api/model-requests/{set_id}/approve")
    assert again.status_code == 409 and again.json()["detail"] == "This request is already approved."
    assert client.post(f"/api/model-requests/{set_id}/deny", json={"reason": "late"}).status_code == 409


def test_deny_needs_a_reason_and_a_pending_request(client, trial, flight, repo, store, as_manager):
    set_id = submit(client, trial).json()["id"]
    as_manager()
    for body in ({}, {"reason": ""}, {"reason": "   "}, {"reason": "x" * 501}, {"reason": "ok", "extra": 1}):
        assert client.post(f"/api/model-requests/{set_id}/deny", json=body).status_code == 422, body
    assert repo.get_label_set_unscoped(set_id)["review"] == {"state": "pending"}
    files = store.list_keys("labels/")
    r = client.post(f"/api/model-requests/{set_id}/deny", json={"reason": "  Masks miss the vine edges.  "})
    assert r.status_code == 200, r.text
    review = repo.get_label_set_unscoped(set_id)["review"]
    assert review["state"] == "denied" and review["reason"] == "Masks miss the vine edges." and review["by"] == "manager@example.com"
    assert store.list_keys("labels/") == files
    assert client.post(f"/api/model-requests/{set_id}/deny", json={"reason": "again"}).status_code == 409
    assert client.post(f"/api/model-requests/{set_id}/approve").status_code == 409


def test_the_member_sees_the_reason_and_can_submit_again(client, trial, flight, repo, store, as_manager):
    set_id = complete(repo, store, submit(client, trial).json()["id"])
    assert submit(client, trial).status_code == 409, "a pending request blocks"
    as_manager()
    client.post(f"/api/model-requests/{set_id}/deny", json={"reason": "Blurry flight."})
    as_manager(TEST_USER)
    mine = client.get(f"/api/trials/{trial['id']}/label-sets").json()[0]
    assert mine["review"]["state"] == "denied" and mine["review"]["reason"] == "Blurry flight."
    assert submit(client, trial).status_code == 201, "a denied request no longer blocks"


# ---- revoke ------------------------------------------------------------------------
def revoke(client, set_id, reason="The plot ids were shifted."):
    return client.post(f"/api/model-requests/{set_id}/revoke", json={"reason": reason})


def test_revoke_keeps_who_approved_it_and_the_files(client, trial, flight, repo, store, as_manager):
    set_id = complete(repo, store, submit(client, trial).json()["id"])
    as_manager()
    client.post(f"/api/model-requests/{set_id}/approve")
    approved = repo.get_label_set_unscoped(set_id)["review"]
    files = store.list_keys("labels/")
    r = revoke(client, set_id, "  The plot ids were shifted.  ")
    assert r.status_code == 200, r.text
    review = repo.get_label_set_unscoped(set_id)["review"]
    assert review == {
        "state": "revoked",
        "by": MANAGER.email,
        "at": review["at"],
        "reason": "The plot ids were shifted.",
        "approvedBy": approved["by"],
        "approvedAt": approved["at"],
    }
    assert review["at"]
    assert r.json()["review"] == review
    assert store.list_keys("labels/") == files, "files never change"
    ids = lambda state: [r["id"] for r in client.get("/api/model-requests", params={"state": state}).json()]  # noqa: E731
    assert ids("revoked") == [set_id] and ids("approved") == []
    again = revoke(client, set_id)
    assert again.status_code == 409 and again.json()["detail"] == "Only an approved request can be revoked. This one is revoked."
    assert client.post(f"/api/model-requests/{set_id}/approve").status_code == 409
    assert client.post(f"/api/model-requests/{set_id}/deny", json={"reason": "late"}).status_code == 409


def test_revoke_needs_an_approved_request_and_a_reason(client, trial, flight, repo, store, as_manager):
    set_id = complete(repo, store, submit(client, trial).json()["id"])
    other_account_submission(repo, store)
    as_manager()
    r = revoke(client, "ls_their")
    assert r.status_code == 409 and r.json()["detail"] == "Only an approved request can be revoked. This one is pending."
    client.post("/api/model-requests/ls_their/deny", json={"reason": "Blurry."})
    r = revoke(client, "ls_their")
    assert r.status_code == 409 and r.json()["detail"] == "Only an approved request can be revoked. This one is denied."
    assert revoke(client, "ls_nope").status_code == 404
    client.post(f"/api/model-requests/{set_id}/approve")
    approved = repo.get_label_set_unscoped(set_id)["review"]
    for body in ({}, {"reason": ""}, {"reason": "   "}, {"reason": "x" * 501}, {"reason": "ok", "extra": 1}):
        assert client.post(f"/api/model-requests/{set_id}/revoke", json=body).status_code == 422, body
    assert repo.get_label_set_unscoped(set_id)["review"] == approved


@pytest.mark.parametrize("status", ["queued", "running", "scoring"])
def test_revoke_waits_for_a_working_training_run(status, client, trial, flight, repo, store, as_manager):
    set_id = complete(repo, store, submit(client, trial).json()["id"])
    as_manager()
    client.post(f"/api/model-requests/{set_id}/approve")
    repo.create_training_run({**runs.new_record("tr_busy", current_global(repo), by="m@example.com"), "status": status, "startedAt": utcnow()})
    before = repo.get_label_set_unscoped(set_id)
    r = revoke(client, set_id)
    assert r.status_code == 409 and r.json()["detail"] == "A training run is working. Revoke after it finishes."
    assert repo.get_label_set_unscoped(set_id) == before
    repo.update_training_run("tr_busy", {"status": "complete"})
    assert revoke(client, set_id).status_code == 200, "a finished run does not block"


def test_a_revoked_request_leaves_the_pool_and_its_plots_can_be_submitted_again(client, trial, flight, repo, store, as_manager):
    set_id = complete(repo, store, submit(client, trial).json()["id"])
    as_manager()
    client.post(f"/api/model-requests/{set_id}/approve")
    assert [r["id"] for r in pool.approved_sets(repo)] == [set_id]
    as_manager(TEST_USER)
    assert submit(client, trial).status_code == 409, "an approved request blocks"
    as_manager()
    assert revoke(client, set_id).status_code == 200
    assert pool.approved_sets(repo) == [], "the next training run leaves it out"
    as_manager(TEST_USER)
    mine = client.get(f"/api/trials/{trial['id']}/label-sets").json()[0]
    assert mine["review"]["state"] == "revoked" and mine["review"]["reason"] == "The plot ids were shifted."
    assert submit(client, trial).status_code == 201, "a revoked request no longer blocks"


def test_list_submissions_filters_by_kind_and_review(repo):
    for n, (kind, state) in enumerate((("submission", "pending"), ("export", None), ("submission", "denied"))):
        doc = {"id": f"ls_{n}", "accountId": "a", "trialId": "t", "kind": kind, "createdAt": f"2026-01-0{n + 1}"}
        if state:
            doc["review"] = {"state": state}
        repo.create_label_set(doc)
    assert [d["id"] for d in repo.list_submissions()] == ["ls_2", "ls_0"]
    assert [d["id"] for d in repo.list_submissions("pending")] == ["ls_0"]
