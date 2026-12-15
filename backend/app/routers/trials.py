"""
/api/trials

A trial is the long-lived thing: it owns a plot roster and accumulates flights
across a season. Creating one is a single Firestore write. Listing them is a
read of the caller's trials plus, per trial, its flights — that N+1 is fine
at this scale and keeps the "derived from flights" columns honest. If it ever
shows up in a profiler, the fix is to keep counters on the trial document and
update them in the same transaction that creates a flight.

Everything is scoped to the caller's account: a trial id is unique within an
account, and another account's trial answers 404 like a missing one.

A trial's details can be edited (PATCH; the id never changes), and a trial is
deleted with all of its flights (DELETE), one flight at a time
(flights.delete_flight_data), and with its label sets (records and files).

A trial can have one field map (plot roster): PUT, GET and DELETE
/trials/{id}/roster. The browser parses the file (frontend fieldMap.js) and
sends the entries; the API checks and stores them. The trial's `plots` is the
field map's entry count, and `rosterFile` its file name.
"""

from __future__ import annotations

import json
import logging

from fastapi import APIRouter, Depends, HTTPException, Response

from .. import labelsets
from ..auth import User, current_account, current_user
from ..db import Repo, utcnow
from ..deps import get_repo, get_store
from ..ids import slugify, unique_slug
from ..schemas import RosterIn, Trial, TrialCreate, TrialUpdate
from ..storage import ObjectStore
from .flights import delete_flight_data, is_busy

log = logging.getLogger("croplytix.trials")

router = APIRouter(prefix="/trials", tags=["trials"])

# Firestore keeps a document under 1 MiB. Below that, with room for field names.
ROSTER_MAX_BYTES = 900_000


def _name_taken(repo: Repo, account: str, name: str, ignore: str | None = None) -> bool:
    """Name uniqueness is enforced here, not only in the dialog: the UI check
    only knows about trials it has loaded. Unique within the account."""
    return any(t["name"].lower() == name.lower() and t["id"] != ignore for t in repo.list_trials(account))


def _grid_plots(flights: list[dict]) -> int:
    """Plots in the newest flight's plot grid (by flight date), 0 with no grid.

    A trial created without a roster still has a size once a flight brings
    its grid; each date can have its own grid, so the newest one stands.
    """
    gridded = [f for f in flights if (f.get("plots") or 0) > 0]
    if not gridded:
        return 0
    newest = max(gridded, key=lambda f: (f.get("flightDate") or "", f.get("createdAt") or ""))
    return newest["plots"]


def _with_stats(trial: dict, flights: list[dict]) -> Trial:
    complete = [f for f in flights if f.get("status") == "complete"]
    last = max([trial["createdAt"], *[f["createdAt"] for f in flights]])
    return Trial(
        **trial,
        gridPlots=_grid_plots(flights),
        flightDates=len(flights),
        processed=sum(f.get("plots", 0) for f in complete),
        expected=sum(f.get("plots", 0) for f in flights),
        flagged=sum(f.get("flagged") or 0 for f in flights),
        lastActivity=last,
    )


@router.get("", response_model=list[Trial])
def list_trials(account: str = Depends(current_account), repo: Repo = Depends(get_repo)):
    return [_with_stats(t, repo.list_flights(account, t["id"])) for t in repo.list_trials(account)]


@router.post("", response_model=Trial, status_code=201)
def create_trial(
    body: TrialCreate,
    user: User = Depends(current_user),
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
):
    if _name_taken(repo, account, body.name):
        raise HTTPException(409, f"A trial named '{body.name}' already exists.")

    doc = {
        "id": unique_slug(slugify(f"{body.name}-{body.season}"), lambda slug: repo.trial_exists(account, slug)),
        "accountId": account,
        **body.model_dump(),
        "createdBy": user.email or user.uid,
        "createdAt": utcnow(),
    }
    repo.create_trial(doc)
    return _with_stats(doc, [])


@router.get("/{trial_id}", response_model=Trial)
def get_trial(trial_id: str, account: str = Depends(current_account), repo: Repo = Depends(get_repo)):
    trial = repo.get_trial(account, trial_id)
    if not trial:
        raise HTTPException(404, f"No trial with id '{trial_id}'.")
    return _with_stats(trial, repo.list_flights(account, trial_id))


@router.patch("/{trial_id}", response_model=Trial)
def update_trial(body: TrialUpdate, trial_id: str, account: str = Depends(current_account), repo: Repo = Depends(get_repo)):
    """Changes a trial's name, crop, site or season. Only the fields sent change;
    the id never does."""
    trial = repo.get_trial(account, trial_id)
    if not trial:
        raise HTTPException(404, f"No trial with id '{trial_id}'.")
    fields = body.model_dump(exclude_none=True)
    if "name" in fields and _name_taken(repo, account, fields["name"], ignore=trial_id):
        raise HTTPException(409, f"A trial named '{fields['name']}' already exists.")
    if fields:
        repo.update_trial(account, trial_id, fields)
    return _with_stats({**trial, **fields}, repo.list_flights(account, trial_id))


@router.delete("/{trial_id}", status_code=204)
def delete_trial(
    trial_id: str,
    user: User = Depends(current_user),
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """Deletes a trial and all of its flights. Nothing is removed while a job is
    still working on any of them (409). The flights go one at a time; if one
    fails, the delete stops there, keeps the trial and the flights not yet
    deleted, and names that flight. Calling it again finishes the job."""
    if not repo.get_trial(account, trial_id):
        raise HTTPException(404, f"No trial with id '{trial_id}'.")
    flights = repo.list_flights(account, trial_id)
    busy = [f for f in flights if is_busy(f)]
    if busy:
        count = len(busy)
        raise HTTPException(
            409,
            f"{count} flight{'' if count == 1 else 's'} in this trial {'is' if count == 1 else 'are'} still being processed. "
            "Wait until they finish, then delete the trial.",
        )
    sets = repo.list_label_sets(account, trial_id)
    if any(labelsets.is_busy(s) for s in sets):
        raise HTTPException(409, "A label set of this trial is still being built. Wait until it finishes, then delete the trial.")
    by = user.email or user.uid
    for flight in flights:
        try:
            removed = delete_flight_data(flight, repo, store)
        except Exception as exc:
            log.exception("trial delete stopped: account=%s trial=%s flight=%s by=%s", account, trial_id, flight["id"], by)
            raise HTTPException(
                500,
                f"The trial could not be deleted completely: flight {flight.get('flightDate') or ''} ({flight['id']}) "
                f"could not be removed ({type(exc).__name__}). Try again to finish the delete.",
            ) from exc
        log.info("flight deleted: account=%s trial=%s flight=%s objects=%d by=%s", account, trial_id, flight["id"], removed, by)
    for record in sets:
        removed = labelsets.delete_label_set_data(record, repo, store)
        log.info("label set deleted: account=%s trial=%s set=%s objects=%d by=%s", account, trial_id, record["id"], removed, by)
    repo.delete_roster(account, trial_id)
    repo.delete_trial(account, trial_id)
    log.info("trial deleted: account=%s trial=%s flights=%d by=%s", account, trial_id, len(flights), by)
    return Response(status_code=204)


# ---------------------------------------------------------------------------
# field map (plot roster)
# ---------------------------------------------------------------------------
def _entry_name(entry: dict, key: str) -> str:
    """How the pages name a plot: r{row}_c{col}, or its plot ID."""
    return entry["plotId"] if key == "plot" else f"r{entry['row']}_c{entry['col']}"


def _refuse(problem: str, names: list[str]) -> None:
    more = f" and {len(names) - 3} more" if len(names) > 3 else ""
    raise HTTPException(422, f"{problem}: {', '.join(names[:3])}{more}.")


def _check_roster(body: RosterIn) -> list[dict]:
    """The entries to store, without empty fields. 422 when the key does not
    fit the entries or a plot is listed twice."""
    if body.format == "matrix" and body.key != "position":
        raise HTTPException(422, "A matrix field map lists plots by row and column (key 'position').")
    entries = [e.model_dump(exclude_none=True) for e in body.entries]
    if body.key == "plot":
        lacking = [str(n + 1) for n, e in enumerate(entries) if not (e.get("plotId") or "").strip()]
        if lacking:
            _refuse("These entries have no plot ID", lacking)
    else:
        lacking = [str(n + 1) for n, e in enumerate(entries) if "row" not in e or "col" not in e]
        if lacking:
            _refuse("These entries have no row and column", lacking)
    seen: set[str] = set()
    repeated: list[str] = []
    for entry in entries:
        name = _entry_name(entry, body.key)
        if name in seen and name not in repeated:
            repeated.append(name)
        seen.add(name)
    if repeated:
        _refuse("Some plots are listed more than once", repeated)
    return entries


def _roster_summary(doc: dict) -> dict:
    return {
        "fileName": doc["fileName"],
        "format": doc["format"],
        "key": doc["key"],
        "entries": len(doc["entries"]),
        "uploadedAt": doc["uploadedAt"],
        "uploadedBy": doc["uploadedBy"],
    }


def _owned_trial(repo: Repo, account: str, trial_id: str) -> dict:
    trial = repo.get_trial(account, trial_id)
    if not trial:
        raise HTTPException(404, f"No trial with id '{trial_id}'.")
    return trial


@router.put("/{trial_id}/roster")
def put_roster(
    body: RosterIn,
    trial_id: str,
    user: User = Depends(current_user),
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
):
    """Stores the trial's field map, replacing an old one. The trial's plot count
    becomes the field map's entry count. Answers a summary, without the entries."""
    _owned_trial(repo, account, trial_id)
    entries = _check_roster(body)
    doc = {
        "accountId": account,
        "trialId": trial_id,
        "fileName": body.fileName,
        "format": body.format,
        "key": body.key,
        "entries": entries,
        "uploadedAt": utcnow(),
        "uploadedBy": user.email or user.uid,
    }
    size = len(json.dumps(doc).encode())
    if size > ROSTER_MAX_BYTES:
        raise HTTPException(
            413, f"This field map is too large to store ({size // 1000} KB). The limit is about {ROSTER_MAX_BYTES // 1000} KB."
        )
    repo.set_roster(doc)
    repo.update_trial(account, trial_id, {"plots": len(entries), "rosterFile": body.fileName})
    log.info("field map stored: account=%s trial=%s entries=%d by=%s", account, trial_id, len(entries), doc["uploadedBy"])
    return _roster_summary(doc)


@router.get("/{trial_id}/roster")
def get_roster(trial_id: str, account: str = Depends(current_account), repo: Repo = Depends(get_repo)):
    """The trial's field map with its entries, or 404 when it has none."""
    _owned_trial(repo, account, trial_id)
    doc = repo.get_roster(account, trial_id)
    if not doc:
        raise HTTPException(404, f"Trial '{trial_id}' has no field map.")
    return doc


@router.delete("/{trial_id}/roster", status_code=204)
def delete_roster(trial_id: str, account: str = Depends(current_account), repo: Repo = Depends(get_repo)):
    """Removes the trial's field map and sets its plot count back to 0. Calling it
    again does no harm."""
    _owned_trial(repo, account, trial_id)
    repo.delete_roster(account, trial_id)
    repo.update_trial(account, trial_id, {"plots": 0, "rosterFile": None})
    return Response(status_code=204)
