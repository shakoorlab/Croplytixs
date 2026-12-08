"""
Deleting a flight, deleting a trial with its flights, and editing a trial.

A delete removes only the flight's own bucket folder (storage.check_flight_prefix
guards every folder delete), then its decisions, corrections, results and the
flight record. Nothing is removed while a job may still write to the flight.
"""

from __future__ import annotations

import io
from datetime import datetime, timedelta, timezone

import pytest

from app import auth
from app.auth import account_id_for
from app.main import app
from app.routers.flights import flight_folder
from app.storage import UnsafeDelete, check_flight_prefix
from tests.conftest import TEST_USER, upload_flight

OTHER_USER = auth.User(uid="uid-other", email="other@example.com")
ACCOUNT = account_id_for(TEST_USER.uid)


def flight_url(trial, flight=None):
    return f"/api/trials/{trial['id']}/flights" + (f"/{flight['id']}" if flight else "")


def finished(client, repo, store, trial, **fields):
    """An uploaded flight with built map copies, one stored result, a review
    decision, a brush correction and files under results/, as process.py and
    the review routes leave them."""
    flight = upload_flight(client, trial)
    fid = flight["id"]
    base = repo.get_flight_unscoped(fid)["storagePrefix"]
    store.put(f"{base}/derived/cog.tif", io.BytesIO(b"cog"))
    store.put(f"{base}/results/v1/plots.json", io.BytesIO(b"[]"))
    store.put(f"{base}/results/v1/canopy.csv", io.BytesIO(b"file\n"))
    repo.update_flight(fid, {"status": "complete", "ingest": {"state": "complete"}, "processing": {"state": "complete"}, **fields})
    repo.create_result({"id": f"{fid}:v1", "flightId": fid, "version": 1})
    repo.put_decision({"id": f"{fid}:1-1", "flightId": fid, "plotId": "1-1"})
    repo.put_correction({"id": f"{fid}:1-1", "flightId": fid, "plotId": "1-1"})
    return repo.get_flight_unscoped(fid)


def everything_of(repo, store, flight) -> dict:
    fid = flight["id"]
    return {
        "objects": store.list_keys(flight_folder(flight)),
        "results": repo.list_results(fid),
        "decisions": repo.list_decisions(fid),
        "corrections": repo.list_corrections(fid),
        "flight": repo.get_flight_unscoped(fid),
    }


def ago(minutes: int) -> str:
    return (datetime.now(timezone.utc) - timedelta(minutes=minutes)).isoformat()


@pytest.fixture
def as_other():
    def switch(user=OTHER_USER):
        app.dependency_overrides[auth.current_user] = lambda: user

    return switch


# ---------------------------------------------------------------------------
# the folder guard
# ---------------------------------------------------------------------------
FLIGHT = {"id": "f1", "accountId": "acc", "trialId": "t1", "storagePrefix": "accounts/acc/trials/t1/flights/f1"}


def test_the_guard_accepts_only_the_flights_own_folder():
    check_flight_prefix("accounts/acc/trials/t1/flights/f1/", FLIGHT)
    check_flight_prefix("trials/t1/flights/f1/", FLIGHT)  # a flight from before accounts


@pytest.mark.parametrize(
    "prefix",
    [
        "",
        "/",
        "models/",
        "models/yam-canopy-unet-v1/",
        "accounts/acc/trials/t1/flights/f2/",  # another flight
        "accounts/acc/trials/t1/flights/",  # no flight id: every flight of the trial
        "accounts/acc/trials/t1/",
        "accounts/acc/trials/t1/flights/f1",  # no trailing "/": would reach f10, f1-old
        "accounts/other/trials/t1/flights/f1/",  # another account, with the right flight id
        "accounts/acc/trials/t2/flights/f1/",  # another trial, with the right flight id
        "trials/t2/flights/f1/",  # an older folder in another trial
        "accounts/acc/trials/t1/flights/f1/../f2/",
        "accounts/acc/trials/t1/flights/f1/derived/",
    ],
)
def test_the_guard_refuses_anything_else(prefix):
    with pytest.raises(UnsafeDelete):
        check_flight_prefix(prefix, FLIGHT)


@pytest.mark.parametrize("bad", [{"id": ""}, {"id": ".."}, {"trialId": ""}, {"trialId": "a/b"}])
def test_the_guard_refuses_a_flight_with_no_usable_id_or_trial(bad):
    flight = {**FLIGHT, **bad}
    with pytest.raises(UnsafeDelete):
        check_flight_prefix(f"trials/{flight['trialId']}/flights/{flight['id']}/", flight)


def test_a_refused_folder_delete_removes_nothing(store):
    store.put("models/m.pt", io.BytesIO(b"weights"))
    store.put("accounts/acc/trials/t1/flights/f2/a.tif", io.BytesIO(b"x"))
    for prefix in ("models/", "accounts/acc/trials/t1/flights/f2/", "accounts/acc/trials/t1/"):
        with pytest.raises(UnsafeDelete):
            store.delete_flight_folder(prefix, FLIGHT)
    assert store.exists("models/m.pt") and store.exists("accounts/acc/trials/t1/flights/f2/a.tif")


def test_a_folder_delete_leaves_a_flight_whose_id_starts_the_same(store):
    store.put("accounts/acc/trials/t1/flights/f1/a.tif", io.BytesIO(b"x"))
    store.put("accounts/acc/trials/t1/flights/f10/a.tif", io.BytesIO(b"x"))
    assert store.delete_flight_folder("accounts/acc/trials/t1/flights/f1/", FLIGHT) == 1
    assert store.list_keys("accounts/acc/trials/t1/flights/") == ["accounts/acc/trials/t1/flights/f10/a.tif"]


# ---------------------------------------------------------------------------
# deleting a flight
# ---------------------------------------------------------------------------
def test_deleting_a_complete_flight_removes_everything_of_it_and_nothing_else(client, repo, store, trial):
    flight = finished(client, repo, store, trial)
    other = finished(client, repo, store, trial)
    store.put("models/yam.pt", io.BytesIO(b"weights"))
    before = everything_of(repo, store, flight)
    assert any("/results/v1/" in key for key in before["objects"]) and before["results"] and before["decisions"] and before["corrections"]

    assert client.delete(flight_url(trial, flight)).status_code == 204
    assert everything_of(repo, store, flight) == {"objects": [], "results": [], "decisions": [], "corrections": [], "flight": None}
    left = everything_of(repo, store, other)
    assert len(left["objects"]) == len(before["objects"]) and left["results"] and left["decisions"] and left["corrections"] and left["flight"]
    assert store.exists("models/yam.pt")
    assert client.get(flight_url(trial, flight)).status_code == 404


@pytest.mark.parametrize(
    "fields",
    [
        {"status": "uploaded", "ingest": {"state": "running", "startedAt": ago(1)}},
        {"status": "uploaded", "ingest": {"state": "queued"}},
        {"status": "running", "processing": {"state": "running", "startedAt": ago(1)}},
        {"status": "queued", "processing": {"state": "queued"}},
    ],
)
def test_a_flight_a_job_is_working_on_cannot_be_deleted(client, repo, store, trial, fields):
    flight = finished(client, repo, store, trial, **fields)
    before = everything_of(repo, store, flight)
    r = client.delete(flight_url(trial, flight))
    assert r.status_code == 409 and r.json()["detail"] == "This flight is still being processed. Wait until it finishes, then delete it."
    after = everything_of(repo, store, flight)
    assert after["objects"] == before["objects"] and after["results"] and after["decisions"] and after["corrections"] and after["flight"]


def test_an_overdue_run_no_longer_blocks_the_delete(client, repo, store, trial):
    flight = finished(client, repo, store, trial, status="running", processing={"state": "running", "startedAt": ago(24 * 60)})
    assert client.delete(flight_url(trial, flight)).status_code == 204
    assert repo.get_flight_unscoped(flight["id"]) is None


def test_a_flight_from_before_accounts_is_deleted_under_trials(client, repo, store, trial):
    flight = finished(client, repo, store, trial)
    legacy = f"trials/{trial['id']}/flights/{flight['id']}"
    repo.update_flight(flight["id"], {"storagePrefix": None})
    store.put(f"{legacy}/derived/cog.tif", io.BytesIO(b"cog"))
    store.put(f"{legacy}/results/v1/plots.json", io.BytesIO(b"[]"))
    assert client.delete(flight_url(trial, flight)).status_code == 204
    assert store.list_keys(f"{legacy}/") == []
    # the accounts/ folder is not this flight's any more, so it was not touched
    assert store.list_keys(f"{flight['storagePrefix']}/")


def test_a_delete_through_another_trial_is_404_and_removes_nothing(client, repo, store, trial):
    flight = finished(client, repo, store, trial)
    second = client.post("/api/trials", json={"name": "Other", "crop": "Yam", "site": "S", "season": "2026"}).json()
    before = everything_of(repo, store, flight)
    assert client.delete(f"/api/trials/{second['id']}/flights/{flight['id']}").status_code == 404
    assert everything_of(repo, store, flight) == before


def test_a_failed_delete_can_be_made_again(client, repo, store, trial, monkeypatch):
    flight = finished(client, repo, store, trial)

    def broken(flight_id):
        raise RuntimeError("Firestore unavailable")

    monkeypatch.setattr(repo, "delete_results", broken)
    with pytest.raises(RuntimeError):
        client.delete(flight_url(trial, flight))
    assert repo.get_flight_unscoped(flight["id"])  # the record goes last, so the flight can be found again
    monkeypatch.undo()
    assert client.delete(flight_url(trial, flight)).status_code == 204
    assert everything_of(repo, store, flight)["flight"] is None


# ---------------------------------------------------------------------------
# deleting a trial
# ---------------------------------------------------------------------------
def test_deleting_a_trial_removes_its_flights_and_the_trial(client, repo, store, trial):
    flights = [finished(client, repo, store, trial), finished(client, repo, store, trial)]
    assert client.delete(f"/api/trials/{trial['id']}").status_code == 204
    for flight in flights:
        assert everything_of(repo, store, flight) == {"objects": [], "results": [], "decisions": [], "corrections": [], "flight": None}
    assert client.get(f"/api/trials/{trial['id']}").status_code == 404
    assert client.get("/api/trials").json() == []


def test_a_trial_with_a_busy_flight_is_not_deleted(client, repo, store, trial):
    idle = finished(client, repo, store, trial)
    finished(client, repo, store, trial, status="running", processing={"state": "running", "startedAt": ago(1)})
    r = client.delete(f"/api/trials/{trial['id']}")
    assert r.status_code == 409 and r.json()["detail"].startswith("1 flight in this trial is still being processed.")
    assert everything_of(repo, store, idle)["flight"] and repo.get_trial(ACCOUNT, trial["id"])


def test_a_trial_delete_stops_at_a_flight_that_fails_and_a_second_call_finishes(client, repo, store, trial, monkeypatch):
    finished(client, repo, store, trial)
    finished(client, repo, store, trial)
    original = repo.delete_corrections
    calls = []

    def fails_once(flight_id):
        calls.append(flight_id)
        if len(calls) == 2:
            raise RuntimeError("Firestore unavailable")
        original(flight_id)

    monkeypatch.setattr(repo, "delete_corrections", fails_once)
    r = client.delete(f"/api/trials/{trial['id']}")
    assert r.status_code == 500 and calls[1] in r.json()["detail"] and "Try again" in r.json()["detail"]
    assert repo.get_trial(ACCOUNT, trial["id"])  # the trial is kept
    assert [f["id"] for f in repo.list_flights(ACCOUNT, trial["id"])] == [calls[1]]  # the first flight is gone, the second kept
    assert client.delete(f"/api/trials/{trial['id']}").status_code == 204
    assert repo.list_flights(ACCOUNT, trial["id"]) == [] and repo.get_trial(ACCOUNT, trial["id"]) is None


# ---------------------------------------------------------------------------
# editing a trial
# ---------------------------------------------------------------------------
def test_a_trial_is_renamed_without_changing_its_id(client, trial):
    r = client.patch(f"/api/trials/{trial['id']}", json={"name": "Guadeloupe Yam 2", "site": "Roujol"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["id"] == trial["id"] and body["name"] == "Guadeloupe Yam 2" and body["site"] == "Roujol" and body["crop"] == "Yam"
    assert client.get(f"/api/trials/{trial['id']}").json() == body
    # its own name, in other letters, is not a duplicate
    assert client.patch(f"/api/trials/{trial['id']}", json={"name": "guadeloupe yam 2"}).status_code == 200


def test_a_duplicate_name_is_refused(client, trial):
    client.post("/api/trials", json={"name": "Roujol A", "crop": "Yam", "site": "Roujol", "season": "2026"})
    r = client.patch(f"/api/trials/{trial['id']}", json={"name": "Roujol A"})
    assert r.status_code == 409 and r.json()["detail"] == "A trial named 'Roujol A' already exists."


@pytest.mark.parametrize("body", [{"id": "new-id"}, {"plots": 10}, {"name": ""}, {"owner": "x"}])
def test_an_unknown_field_or_a_blank_name_is_refused(client, trial, body):
    assert client.patch(f"/api/trials/{trial['id']}", json=body).status_code == 422
    assert client.get(f"/api/trials/{trial['id']}").json()["name"] == trial["name"]


# ---------------------------------------------------------------------------
# another account
# ---------------------------------------------------------------------------
def test_another_account_gets_404_and_changes_nothing(client, repo, store, trial, as_other):
    flight = finished(client, repo, store, trial)
    before = everything_of(repo, store, flight)
    as_other()
    assert client.delete(flight_url(trial, flight)).status_code == 404
    assert client.delete(f"/api/trials/{trial['id']}").status_code == 404
    assert client.patch(f"/api/trials/{trial['id']}", json={"name": "Taken over"}).status_code == 404
    assert everything_of(repo, store, flight) == before
    assert repo.get_trial(ACCOUNT, trial["id"])["name"] == trial["name"]
