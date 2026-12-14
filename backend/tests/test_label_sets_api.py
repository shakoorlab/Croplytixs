"""
/api/trials/{id}/label-sets (app/routers/label_sets.py): the requests, the
checks, the preview, the download and the duplicate rules at POST. The runner
is off here, so a set stays queued; tests/test_labelsets.py builds sets.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import pytest

from app import jobs, labelsets
from app.db import utcnow
from app.settings import settings

ACCOUNT = "uid-test"  # conftest's TEST_USER


def put_json(store, key, value):
    import io

    store.put(key, io.BytesIO(json.dumps(value).encode()))


def processed(repo, store, trial_id, flight_id="flt_a", *, plots, version=1, applied=None, account=ACCOUNT, date="2026-08-20"):
    """A flight whose current result is `version`, with these plots.json rows."""
    base = f"accounts/{account}/trials/{trial_id}/flights/{flight_id}"
    plots_key = f"{base}/results/v{version}/plots.json"
    put_json(store, plots_key, plots)
    result_id = f"{flight_id}:v{version}"
    repo.create_result(
        {
            "id": result_id,
            "flightId": flight_id,
            "accountId": account,
            "trialId": trial_id,
            "version": version,
            "model": {"id": "yam-canopy-unet-v1", "gsd_cm": 2.3},
            "files": {"plots": plots_key, "assignment": f"{base}/results/v{version}/assignment.tif"},
            "corrections": {"applied": applied or {}},
        }
    )
    flight = repo.get_flight_unscoped(flight_id)
    if flight:
        repo.update_flight(flight_id, {"result": {"id": result_id, "version": version}})
    else:
        repo.create_flight(
            {
                "id": flight_id,
                "accountId": account,
                "trialId": trial_id,
                "trialKey": f"{account}:{trial_id}",
                "flightDate": date,
                "status": "complete",
                "createdAt": "2026-08-20T10:00:00+00:00",
                "files": [],
                "result": {"id": result_id, "version": version},
            }
        )
    return flight_id


def row(plot_id, qc="pending", r=1, c=1, genotype="A", **fields):
    return {"plotId": plot_id, "label": 1, "row": r, "col": c, "genotype": genotype, "qc": qc, "areaCm2": 10.0, "cover": 5.0, **fields}


def corrected(plot_id, revision=1, **fields):
    return row(plot_id, "pending", corrected={"by": "a@b", "at": "2026-08-21T00:00:00+00:00", "revision": revision}, **fields)


def accept(repo, flight_id, plot_id, version=1, decision="accepted"):
    repo.put_decision({"id": f"{flight_id}:{plot_id}", "flightId": flight_id, "plotId": plot_id, "decision": decision, "version": version})


PLOTS = [corrected("1", r=1, c=1), corrected("2", r=1, c=2), row("3", r=1, c=3), row("4", r=2, c=1, genotype="nan"), row("5", r=2, c=2)]


@pytest.fixture
def flight(repo, store, trial):
    """flt_a: plots 1 and 2 corrected, 3 accepted, 4 blank, 5 rejected."""
    processed(repo, store, trial["id"], plots=PLOTS, applied={"1": 1, "2": 1})
    accept(repo, "flt_a", "3")
    accept(repo, "flt_a", "4")
    accept(repo, "flt_a", "5", decision="rejected")
    return "flt_a"


def url(trial, rest=""):
    return f"/api/trials/{trial['id']}/label-sets{rest}"


def submit(client, trial, flights=("flt_a",), **body):
    return client.post(url(trial), json={"kind": "submission", "flightIds": list(flights), "permission": True, **body})


# ---- create, list, get -------------------------------------------------------------
def test_an_export_is_queued_and_listed(client, trial, flight, repo):
    r = client.post(url(trial), json={"kind": "export", "flightIds": [flight, flight]})
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["id"].startswith("ls_") and body["status"] == "queued" and body["kind"] == "export"
    assert body["flightIds"] == ["flt_a"], "each flight once"
    assert body["counts"] == {"planned": 3}
    assert body["createdBy"] == "test@example.com"
    assert "accountId" not in body and "permission" not in body and "review" not in body
    assert [s["id"] for s in client.get(url(trial)).json()] == [body["id"]]
    assert client.get(url(trial, f"/{body['id']}")).json()["status"] == "queued"


def test_a_submission_records_permission_target_review_and_keeps_plot_keys_in_a_file(client, trial, flight, store, repo):
    body = submit(client, trial).json()
    assert body["permission"]["by"] == "test@example.com" and body["permission"]["at"]
    assert body["target"] == "yam-canopy-global" and body["review"] == {"state": "pending"}
    assert "plotKeys" not in body and body["files"] == {"plotKeys": f"labels/{ACCOUNT}/{body['id']}/plotkeys.json"}
    keys = json.loads(b"".join(store.open(body["files"]["plotKeys"])))
    assert [(k["plotId"], k["labelSource"], k["revision"], k["resultVersion"]) for k in keys] == [
        ("1", "corrected", 1, 1),
        ("2", "corrected", 1, 1),
        ("3", "accepted", None, 1),
    ]
    assert all("maskSha256" not in k for k in keys), "the job adds the mask hashes"


def test_the_list_is_newest_first(client, trial, flight, repo):
    first = client.post(url(trial), json={"kind": "export", "flightIds": [flight]}).json()
    repo.update_label_set(first["id"], {"createdAt": "2026-01-01T00:00:00+00:00"})
    second = client.post(url(trial), json={"kind": "export", "flightIds": [flight]}).json()
    assert [s["id"] for s in client.get(url(trial)).json()] == [second["id"], first["id"]]


def test_another_accounts_set_answers_404(client, trial, flight, repo):
    repo.create_label_set({"id": "ls_other", "accountId": "someone-else", "trialId": trial["id"], "kind": "export", "status": "complete", "createdAt": utcnow()})
    assert client.get(url(trial, "/ls_other")).status_code == 404
    assert client.get(url(trial, "/ls_other/download")).status_code == 404
    assert client.get(url(trial)).json() == []


def test_a_set_of_another_trial_answers_404(client, trial, flight):
    set_id = client.post(url(trial), json={"kind": "export", "flightIds": [flight]}).json()["id"]
    other = client.post("/api/trials", json={"name": "Other", "crop": "Yam", "site": "X", "season": "2026"}).json()
    assert client.get(f"/api/trials/{other['id']}/label-sets/{set_id}").status_code == 404


def test_a_missing_trial_answers_404(client):
    assert client.post("/api/trials/nope/label-sets", json={"kind": "export", "flightIds": ["f"]}).status_code == 404


# ---- refusals --------------------------------------------------------------------------
def test_refusals_are_422_and_store_nothing(client, trial, flight, repo, store):
    other = client.post("/api/trials", json={"name": "Other", "crop": "Yam", "site": "X", "season": "2026"}).json()
    processed(repo, store, other["id"], "flt_other", plots=PLOTS)
    repo.create_flight({"id": "flt_raw", "accountId": ACCOUNT, "trialId": trial["id"], "flightDate": "2026-09-01", "files": [], "createdAt": utcnow()})
    cases = [
        ({"kind": "export", "flightIds": []}, None),
        ({"kind": "export", "flightIds": ["flt_nope"]}, "Flight 'flt_nope' is not in this trial."),
        ({"kind": "export", "flightIds": ["flt_other"]}, "Flight 'flt_other' is not in this trial."),
        ({"kind": "export", "flightIds": ["flt_raw"]}, "The flight of 2026-09-01 has no result yet. Process it first."),
        ({"kind": "submission", "flightIds": [flight]}, "A submission needs your permission to use these plots to train the Global model."),
        ({"kind": "submission", "flightIds": [flight], "permission": False}, "A submission needs your permission"),
        ({"kind": "other", "flightIds": [flight]}, None),
        ({"kind": "export", "flightIds": [flight], "extra": 1}, None),
    ]
    for body, message in cases:
        r = client.post(url(trial), json=body)
        assert r.status_code == 422, body
        if message:
            assert r.json()["detail"].startswith(message), r.json()
    assert repo.list_label_sets(ACCOUNT, trial["id"]) == []


def test_a_submission_needs_a_yam_trial_but_an_empty_crop_is_allowed(client, repo, store):
    for trial_id, crop in (("cassava-t", "Cassava"), ("yam-t", " YAM "), ("blank-t", "")):
        repo.create_trial({"id": trial_id, "accountId": ACCOUNT, "name": trial_id, "crop": crop, "site": "S", "season": "2026", "plots": 0, "createdAt": utcnow()})
        processed(repo, store, trial_id, f"flt_{trial_id}", plots=[corrected("1")], applied={"1": 1})
    r = client.post("/api/trials/cassava-t/label-sets", json={"kind": "submission", "flightIds": ["flt_cassava-t"], "permission": True})
    assert r.status_code == 422 and r.json()["detail"] == "Only yam trials can be submitted to the Global model. This trial's crop is Cassava."
    assert client.post("/api/trials/cassava-t/label-sets", json={"kind": "export", "flightIds": ["flt_cassava-t"]}).status_code == 201
    for trial_id in ("yam-t", "blank-t"):
        r = client.post(f"/api/trials/{trial_id}/label-sets", json={"kind": "submission", "flightIds": [f"flt_{trial_id}"], "permission": True})
        assert r.status_code == 201, r.text


def test_a_set_with_no_confirmed_plot_is_refused(client, trial, repo, store):
    processed(repo, store, trial["id"], plots=[row("1"), row("2", "passed")])
    r = client.post(url(trial), json={"kind": "export", "flightIds": ["flt_a"]})
    assert r.status_code == 422 and r.json()["detail"] == labelsets.EMPTY


# ---- preview ----------------------------------------------------------------------------
def test_preview_counts_without_building(client, trial, flight, repo, store):
    processed(repo, store, trial["id"], "flt_b", plots=[row("9"), row("8", "passed")], date="2026-09-01")
    r = client.get(url(trial, "/preview"), params={"kind": "export", "flightIds": "flt_a,flt_b"})
    assert r.status_code == 200, r.text
    body = r.json()
    total = body["total"]
    assert total["included"] == {"corrected": 2, "accepted": 1, "total": 3}
    assert total["skipped"] == {"pendingStrokes": 0, "rejected": 1, "notReviewed": 2, "blank": 1, "unchanged": 0}
    assert total["split"]["train"] + total["split"]["test"] == 3
    assert [f["flightId"] for f in body["flights"]] == ["flt_a", "flt_b"]
    assert body["flights"][1]["counts"]["skipped"]["notReviewed"] == 2
    assert "submitted" not in body
    assert repo.list_label_sets(ACCOUNT, trial["id"]) == []
    repeated = client.get(url(trial, "/preview?kind=export&flightIds=flt_a&flightIds=flt_b")).json()
    assert repeated["total"] == total


def test_preview_refuses_what_post_refuses(client, trial, flight):
    assert client.get(url(trial, "/preview"), params={"kind": "export"}).status_code == 422
    assert client.get(url(trial, "/preview"), params={"kind": "export", "flightIds": "flt_nope"}).status_code == 422
    assert client.get(url(trial, "/preview"), params={"kind": "bad", "flightIds": "flt_a"}).status_code == 422


def test_pending_strokes_leave_a_plot_out(client, trial, flight, repo):
    repo.put_correction({"id": "flt_a:2", "flightId": "flt_a", "plotId": "2", "revision": 2, "strokes": [{"mode": "add"}]})
    body = client.get(url(trial, "/preview"), params={"kind": "export", "flightIds": "flt_a"}).json()
    assert body["total"]["included"]["corrected"] == 1 and body["total"]["skipped"]["pendingStrokes"] == 1


# ---- download ----------------------------------------------------------------------------
def test_download_only_when_complete(client, trial, flight, repo, store):
    set_id = client.post(url(trial), json={"kind": "export", "flightIds": [flight]}).json()["id"]
    r = client.get(url(trial, f"/{set_id}/download"))
    assert r.status_code == 409
    zip_key = f"labels/{ACCOUNT}/{set_id}/labels.zip"
    put_json(store, zip_key, {})
    repo.update_label_set(set_id, {"status": "complete", "files": {"zip": zip_key}})
    r = client.get(url(trial, f"/{set_id}/download"))
    assert r.status_code == 200, r.text
    assert r.json()["expiresInSeconds"] == 900 and r.json()["url"]
    assert r.headers["cache-control"] == "no-store"
    repo.update_label_set(set_id, {"status": "failed"})
    assert client.get(url(trial, f"/{set_id}/download")).status_code == 409


# ---- duplicates (submissions) -----------------------------------------------------------
def test_submitting_twice_is_409_and_keeps_one_record(client, trial, flight, repo):
    first = submit(client, trial)
    assert first.status_code == 201
    repo.update_label_set(first.json()["id"], {"status": "complete", "createdAt": "2026-03-04T05:06:07+00:00"})
    again = submit(client, trial)
    assert again.status_code == 409
    assert again.json()["detail"] == "These plots were already submitted on 2026-03-04 (pending). Nothing has changed since."
    assert len(repo.list_label_sets(ACCOUNT, trial["id"])) == 1


def test_a_new_correction_submits_only_that_plot(client, trial, flight, repo, store):
    submit(client, trial)
    plots = [corrected("1"), corrected("2", revision=2), row("3", c=3), row("4", r=2, genotype="nan"), row("5", r=2, c=2)]
    processed(repo, store, trial["id"], plots=plots, version=2, applied={"1": 1, "2": 2})
    for plot_id in ("1", "3"):
        accept(repo, "flt_a", plot_id, version=2)  # same plots, accepted again on version 2
    preview = client.get(url(trial, "/preview"), params={"kind": "submission", "flightIds": "flt_a"}).json()
    assert preview["submitted"] == {"new": 0, "changed": 3, "alreadySubmitted": 0}
    r = submit(client, trial)
    assert r.status_code == 201, "version 2 changes every fingerprint; the job's mask check does the rest"
    assert r.json()["counts"] == {"planned": 3}


def test_preview_tells_what_was_submitted(client, trial, flight, repo, store):
    before = client.get(url(trial, "/preview"), params={"kind": "submission", "flightIds": "flt_a"}).json()
    assert before["submitted"] == {"new": 3, "changed": 0, "alreadySubmitted": 0}
    submit(client, trial)
    accept(repo, "flt_a", "5")  # a new plot becomes accepted
    after = client.get(url(trial, "/preview"), params={"kind": "submission", "flightIds": "flt_a"}).json()
    assert after["submitted"] == {"new": 1, "changed": 0, "alreadySubmitted": 3}
    r = submit(client, trial)
    assert r.status_code == 201 and r.json()["counts"] == {"planned": 1}


def test_a_denied_or_failed_submission_does_not_block(client, trial, flight, repo):
    first = submit(client, trial).json()
    repo.update_label_set(first["id"], {"review": {"state": "denied"}})
    second = submit(client, trial)
    assert second.status_code == 201
    repo.update_label_set(second.json()["id"], {"status": "failed"})
    assert submit(client, trial).status_code == 201


def test_a_stalled_submission_reads_as_failed_and_does_not_block(client, trial, flight, repo):
    first = submit(client, trial).json()
    old = (datetime.now(timezone.utc) - timedelta(minutes=settings.PROCESS_TIMEOUT_MINUTES + 10)).isoformat()
    repo.update_label_set(first["id"], {"status": "running", "startedAt": old})
    shown = client.get(url(trial, f"/{first['id']}")).json()
    assert shown["status"] == "failed" and shown["error"] == labelsets.STALLED
    assert submit(client, trial).status_code == 201


def test_exports_are_never_blocked(client, trial, flight):
    assert submit(client, trial).status_code == 201
    for _ in range(2):
        assert client.post(url(trial), json={"kind": "export", "flightIds": ["flt_a"]}).status_code == 201


def test_a_large_submission_keeps_the_record_small(client, trial, repo, store):
    plots = [corrected(str(n), r=n // 100 + 1, c=n % 100 + 1) for n in range(5000)]
    processed(repo, store, trial["id"], plots=plots, applied={str(n): 1 for n in range(5000)})
    body = submit(client, trial).json()
    record = repo.get_label_set(ACCOUNT, body["id"])
    assert len(json.dumps(record)) < 4096, "the plot keys are not on the record"
    assert record["counts"] == {"planned": 5000}
    keys = json.loads(b"".join(store.open(record["files"]["plotKeys"])))
    assert len(keys) == 5000
    assert submit(client, trial).status_code == 409, "the duplicate check reads the file"


# ---- the job is started --------------------------------------------------------------------
def test_cloudrun_starts_the_process_job_with_the_label_task(client, trial, flight, repo, monkeypatch):
    calls = []
    monkeypatch.setattr(settings, "PROCESS_RUNNER", "cloudrun")
    monkeypatch.setattr(jobs, "run_cloud_job", lambda flight_id, **kw: calls.append((flight_id, kw)) or "operations/op")
    body = client.post(url(trial), json={"kind": "export", "flightIds": [flight]}).json()
    assert calls == [(None, {"job": settings.PROCESS_JOB, "env": {"TASK": "labels", "LABELSET_ID": body["id"]}})]
    assert body["status"] == "queued"


def test_a_job_that_cannot_start_fails_the_set(client, trial, flight, monkeypatch):
    monkeypatch.setattr(settings, "PROCESS_RUNNER", "cloudrun")

    def refuse(*args, **kwargs):
        raise jobs.JobStartError("Permission denied")

    monkeypatch.setattr(jobs, "run_cloud_job", refuse)
    body = client.post(url(trial), json={"kind": "export", "flightIds": [flight]}).json()
    assert body["status"] == "failed" and body["error"] == "Could not start the label-set job: Permission denied"


# ---- trial delete ----------------------------------------------------------------------------
def test_deleting_the_trial_deletes_its_label_sets(client, trial, flight, repo, store):
    set_id = client.post(url(trial), json={"kind": "export", "flightIds": [flight]}).json()["id"]
    r = client.delete(f"/api/trials/{trial['id']}")
    assert r.status_code == 409 and "label set" in r.json()["detail"]
    put_json(store, f"labels/{ACCOUNT}/{set_id}/labels.zip", {})
    put_json(store, f"labels/{ACCOUNT}/{set_id}/images/a.tif", {})
    repo.update_label_set(set_id, {"status": "complete"})
    keep = f"labels/{ACCOUNT}/ls_keep/labels.zip"
    put_json(store, keep, {})
    assert client.delete(f"/api/trials/{trial['id']}").status_code == 204
    assert repo.get_label_set_unscoped(set_id) is None
    assert store.list_keys(f"labels/{ACCOUNT}/{set_id}/") == []
    assert store.exists(keep), "only this trial's sets go"


# ---- the job's entry point ----------------------------------------------------------------------
def test_process_main_needs_a_label_set_id_and_a_known_task(monkeypatch):
    from app import process

    monkeypatch.setenv("TASK", "labels")
    monkeypatch.delenv("LABELSET_ID", raising=False)
    assert process.main([]) == 2
    monkeypatch.setenv("TASK", "nope")
    assert process.main(["flt_1"]) == 2


def test_process_main_builds_the_label_set(monkeypatch):
    from app import labelsets as module
    from app import process

    seen = []
    monkeypatch.setenv("TASK", "labels")
    monkeypatch.setenv("LABELSET_ID", "ls_1")
    monkeypatch.setattr(module, "build_label_set", lambda set_id, repo, store, source_dir=None: seen.append(set_id) or {"status": "complete"})
    assert process.main([]) == 0
    assert seen == ["ls_1"]
