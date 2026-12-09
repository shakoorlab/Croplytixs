"""
A trial's field map (plot roster): PUT, GET and DELETE /trials/{id}/roster.
The browser parses the file; the API checks the entries, stores them, and keeps
the trial's plot count and file name in step.
"""

import pytest

from app import auth
from app.main import app
from app.routers import trials as trials_router

OTHER_USER = auth.User(uid="uid-other", email="other@example.com")

MATRIX = {
    "fileName": "Godet25.csv",
    "format": "matrix",
    "key": "position",
    "entries": [
        {"row": 1, "col": 3, "genotype": "224"},
        {"row": 9, "col": 33, "genotype": "223"},
        {"row": 2, "col": 1, "genotype": "75"},
    ],
}
TABLE = {
    "fileName": "roster.csv",
    "format": "table",
    "key": "plot",
    "entries": [{"plotId": "101", "genotype": "A", "rep": "1"}, {"plotId": "102", "genotype": "B", "rep": "1"}],
}


def url(trial: dict) -> str:
    return f"/api/trials/{trial['id']}/roster"


@pytest.fixture
def as_other():
    def switch(user=OTHER_USER):
        app.dependency_overrides[auth.current_user] = lambda: user

    return switch


def test_put_stores_the_field_map_and_answers_a_summary(client, trial):
    r = client.put(url(trial), json=MATRIX)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["fileName"] == "Godet25.csv"
    assert body["format"] == "matrix"
    assert body["key"] == "position"
    assert body["entries"] == 3
    assert body["uploadedBy"] == "test@example.com"
    assert body["uploadedAt"]


def test_get_answers_the_stored_entries_without_empty_fields(client, trial):
    client.put(url(trial), json=MATRIX)
    doc = client.get(url(trial)).json()
    assert doc["fileName"] == "Godet25.csv"
    assert doc["entries"][0] == {"row": 1, "col": 3, "genotype": "224"}
    assert doc["trialId"] == trial["id"]


def test_get_without_a_field_map_is_404(client, trial):
    assert client.get(url(trial)).status_code == 404


def test_put_replaces_the_old_field_map(client, trial):
    client.put(url(trial), json=MATRIX)
    client.put(url(trial), json=TABLE)
    doc = client.get(url(trial)).json()
    assert doc["fileName"] == "roster.csv"
    assert [e["plotId"] for e in doc["entries"]] == ["101", "102"]


def test_put_sets_the_trial_plots_and_file_and_delete_resets_them(client, trial):
    client.put(url(trial), json=MATRIX)
    stored = client.get(f"/api/trials/{trial['id']}").json()
    assert stored["plots"] == 3
    assert stored["rosterFile"] == "Godet25.csv"

    assert client.delete(url(trial)).status_code == 204
    reset = client.get(f"/api/trials/{trial['id']}").json()
    assert reset["plots"] == 0
    assert reset["rosterFile"] is None
    assert client.get(url(trial)).status_code == 404
    assert client.delete(url(trial)).status_code == 204, "a second delete does no harm"


def test_another_account_gets_404(client, trial, as_other):
    client.put(url(trial), json=MATRIX)
    as_other()
    assert client.get(url(trial)).status_code == 404
    assert client.put(url(trial), json=TABLE).status_code == 404
    assert client.delete(url(trial)).status_code == 404


def test_a_missing_trial_is_404(client):
    assert client.put("/api/trials/nope/roster", json=MATRIX).status_code == 404


def test_key_plot_needs_a_plot_id_on_every_entry(client, trial):
    body = {**TABLE, "entries": [{"plotId": "101", "genotype": "A"}, {"genotype": "B"}, {"plotId": " ", "genotype": "C"}]}
    r = client.put(url(trial), json=body)
    assert r.status_code == 422
    assert r.json()["detail"] == "These entries have no plot ID: 2, 3."


def test_key_position_needs_row_and_column_on_every_entry(client, trial):
    body = {**MATRIX, "entries": [{"row": 1, "col": 1, "genotype": "A"}, {"row": 2, "genotype": "B"}]}
    r = client.put(url(trial), json=body)
    assert r.status_code == 422
    assert r.json()["detail"] == "These entries have no row and column: 2."


def test_a_matrix_must_be_keyed_by_position(client, trial):
    assert client.put(url(trial), json={**TABLE, "format": "matrix"}).status_code == 422


def test_repeated_plots_are_refused_naming_up_to_three(client, trial):
    entries = [{"row": r, "col": 1, "genotype": g} for r in (1, 2, 3, 4) for g in ("A", "B")]
    r = client.put(url(trial), json={**MATRIX, "entries": entries})
    assert r.status_code == 422
    assert r.json()["detail"] == "Some plots are listed more than once: r1_c1, r2_c1, r3_c1 and 1 more."


def test_more_than_10000_entries_are_refused(client, trial):
    entries = [{"row": n // 100 + 1, "col": n % 100 + 1, "genotype": "A"} for n in range(10_001)]
    assert client.put(url(trial), json={**MATRIX, "entries": entries}).status_code == 422


def test_an_empty_field_map_is_refused(client, trial):
    assert client.put(url(trial), json={**MATRIX, "entries": []}).status_code == 422


@pytest.mark.parametrize(
    "body",
    [
        {**MATRIX, "extra": 1},
        {**MATRIX, "entries": [{"row": 1, "col": 1, "genotype": "A", "note": "x"}]},
        {**MATRIX, "entries": [{"row": 0, "col": 1, "genotype": "A"}]},
        {**MATRIX, "entries": [{"row": 1, "col": 1, "genotype": ""}]},
        {**MATRIX, "format": "sheet"},
    ],
)
def test_bad_fields_are_refused(client, trial, body):
    assert client.put(url(trial), json=body).status_code == 422


def test_a_field_map_too_large_to_store_is_413(client, trial, monkeypatch):
    monkeypatch.setattr(trials_router, "ROSTER_MAX_BYTES", 100)
    r = client.put(url(trial), json=MATRIX)
    assert r.status_code == 413
    assert "too large to store" in r.json()["detail"]
    assert client.get(url(trial)).status_code == 404


def test_deleting_the_trial_removes_its_field_map(client, repo, trial):
    client.put(url(trial), json=MATRIX)
    assert len(repo._rosters) == 1
    assert client.delete(f"/api/trials/{trial['id']}").status_code == 204
    assert repo._rosters == {}
