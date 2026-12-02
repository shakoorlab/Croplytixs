"""
Brush corrections through the API (app/corrections.py): saving a plot's
strokes, which plots wait for the next run, and how a run's corrected plots
read in results and the CSV (app/review.py).
"""

from __future__ import annotations

from tests.conftest import TEST_USER
from tests.test_results_api import path, ready
from tests.test_review_api import FLAGGED, PASSED, decide, processed, store_version

DAB = {"mode": "add", "widthM": 0.2, "points": [1.4567891, 1.2]}
WIPE = {"mode": "erase", "widthM": 0.35, "points": [1.0, 1.1, 1.5, 1.1, 1.9, 1.15]}


def save(client, trial, flight, plot_id, strokes):
    return client.put(path(trial, flight, f"/corrections/{plot_id}"), json={"strokes": strokes})


def listed(client, trial, flight):
    r = client.get(path(trial, flight, "/corrections"))
    assert r.status_code == 200, r.text
    return r.json()


def test_saved_strokes_wait_for_the_next_run(client, repo, store, trial):
    flight = processed(client, repo, store, trial)
    r = save(client, trial, flight, "1-1", [DAB, WIPE])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["plot"]["revision"] == 1 and body["plot"]["pending"] and body["plot"]["by"] == TEST_USER.email
    assert body["plot"]["strokes"][0]["points"] == [1.457, 1.2]  # to the millimetre
    assert body["pending"] == ["1-1"]
    assert save(client, trial, flight, "A/2", [WIPE]).json()["pending"] == ["1-1", "A/2"]  # a slash in the id is fine

    every = listed(client, trial, flight)
    assert every["version"] == 1 and every["pending"] == ["1-1", "A/2"]
    assert [p["plotId"] for p in every["plots"]] == ["1-1", "A/2"]
    assert len(every["plots"][0]["strokes"]) == 2


def test_a_run_that_applied_them_clears_pending_and_later_edits_bring_it_back(client, repo, store, trial):
    flight = processed(client, repo, store, trial)
    save(client, trial, flight, "1-1", [DAB])
    store_version(
        repo,
        store,
        flight,
        2,
        [{**FLAGGED, "corrected": {"by": TEST_USER.email, "at": "2026-11-16T10:00:00+00:00", "revision": 1}}, PASSED],
        applied={"1-1": 1},
    )
    assert listed(client, trial, flight)["pending"] == []

    assert save(client, trial, flight, "1-1", [DAB, WIPE]).json()["pending"] == ["1-1"]  # one more stroke
    cleared = save(client, trial, flight, "1-1", []).json()  # clearing what v2 applied needs a run too
    assert cleared["plot"]["revision"] == 3 and cleared["pending"] == ["1-1"]


def test_clearing_strokes_no_run_has_used_leaves_nothing(client, repo, store, trial):
    flight = processed(client, repo, store, trial)
    save(client, trial, flight, "1-1", [DAB])
    assert save(client, trial, flight, "1-1", []).json()["pending"] == []
    assert listed(client, trial, flight)["plots"] == []


def test_only_real_plots_of_a_processed_flight_take_strokes(client, repo, store, trial):
    bare = ready(client, repo, trial)
    assert save(client, trial, bare, "1-1", [DAB]).status_code == 409
    flight = processed(client, repo, store, trial)
    assert save(client, trial, flight, "9-9", [DAB]).status_code == 404
    for bad in (
        {**DAB, "points": [1.0, 2.0, 3.0]},  # not pairs
        {**DAB, "widthM": 5},  # a 5 m brush
        {**DAB, "widthM": 0},
        {**DAB, "mode": "paint"},
        {**DAB, "points": []},
    ):
        assert save(client, trial, flight, "1-1", [bad]).status_code == 422, bad
    assert save(client, trial, flight, "1-1", [DAB] * 201).status_code == 422


def test_another_accounts_flight_cant_be_corrected(client, repo, store, trial):
    flight = processed(client, repo, store, trial)
    repo.update_flight(flight["id"], {"accountId": "someone-else"})
    assert save(client, trial, flight, "1-1", [DAB]).status_code == 404
    assert client.get(path(trial, flight, "/corrections")).status_code == 404


def test_a_corrected_plot_reads_as_accepted_with_an_edit(client, repo, store, trial):
    flight = processed(client, repo, store, trial)
    decide(client, trial, flight, 1, "1-1", "rejected")  # on the model's numbers
    corrected = {**FLAGGED, "cover": 12.5, "areaCm2": 5000.0, "corrected": {"by": "painter@example.com", "at": "2026-11-16T10:00:00+00:00", "revision": 1}}
    store_version(repo, store, flight, 2, [corrected, PASSED], applied={"1-1": 1})

    results = client.get(path(trial, flight, "/results")).json()
    plot = next(p for p in results["plots"] if p["plotId"] == "1-1")
    assert plot["qc"] == "accepted" and plot["decision"]["edited"] and plot["decision"]["source"] == "correction"
    assert plot["decision"]["by"] == "painter@example.com" and plot["decision"]["version"] == 2  # the old rejection saw other numbers
    assert results["summary"]["pending"] == 0 and results["summary"]["accepted"] == 1 and results["summary"]["edited"] == 1

    csv_lines = client.get(path(trial, flight, "/results/csv")).text.strip().splitlines()
    assert ",corrected,painter@example.com,2026-11-16T10:00:00+00:00" in csv_lines[1]

    # a decision on the corrected numbers stands
    rejected = decide(client, trial, flight, 2, "1-1", "rejected").json()
    assert rejected["plot"]["qc"] == "rejected" and rejected["plot"]["decision"]["source"] == "review"
    assert rejected["summary"]["edited"] == 0 and rejected["summary"]["rejected"] == 1
    accepted = decide(client, trial, flight, 2, "1-1", "accepted").json()
    assert accepted["plot"]["decision"]["edited"] and accepted["summary"]["edited"] == 1
    back = decide(client, trial, flight, 2, "1-1").json()  # clearing it: the correction speaks again
    assert back["plot"]["qc"] == "accepted" and back["plot"]["decision"]["source"] == "correction"
