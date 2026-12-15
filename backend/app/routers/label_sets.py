"""
/api/trials/{trial_id}/label-sets

A label set is the confirmed plots of some of a trial's flights, written in
the lab's training format (app/labelsets.py has the job, app/labels.py the
rules). POST records it as queued and starts the job; GET reads it; download
gives a short link to its zip once it is complete. preview counts the plots a
set would hold, without building it.

A submission offers the plots to train the Global model. It needs the user's
permission, and plots already submitted are not sent again (409 when nothing
is new). Exports are never checked for duplicates.

Everything is scoped to the caller's account: another account's set answers
404 like a missing one.
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Response

from .. import labels, labelsets
from ..auth import User, current_account, current_user
from ..db import Repo, utcnow
from ..deps import get_repo, get_store
from ..ids import label_set_id
from ..jobs import start_label_set
from ..schemas import LabelSetCreate
from ..storage import ObjectStore, SigningUnavailable
from .flights import _require_trial

log = logging.getLogger("croplytix.labelsets")

router = APIRouter(prefix="/trials/{trial_id}/label-sets", tags=["label sets"])

DOWNLOAD_SECONDS = 15 * 60
NEEDS_PERMISSION = "A submission needs your permission to use these plots to train the Global model."
NOT_YAM = "Only yam trials can be submitted to the Global model. This trial's crop is {crop}."


def _out(record: dict) -> dict:
    """The record as the API shows it: as it really stands, without the account."""
    record = labelsets.settled(record)
    return {k: v for k, v in record.items() if k != "accountId"}


def _flight_ids(raw: list[str]) -> list[str]:
    """Ids in order, once each; "a,b" and repeated parameters both work."""
    ids: list[str] = []
    for item in raw:
        for part in item.split(","):
            part = part.strip()
            if part and part not in ids:
                ids.append(part)
    return ids


def _check_submission(trial: dict, permission: bool | None) -> None:
    if permission is not True:
        raise HTTPException(422, NEEDS_PERMISSION)
    crop = (trial.get("crop") or "").strip()
    if crop and crop.lower() != "yam":
        raise HTTPException(422, NOT_YAM.format(crop=crop))


def _selections(account: str, trial_id: str, flight_ids: list[str], repo: Repo, store: ObjectStore) -> list[labelsets.FlightSelection]:
    """Each flight's plots for a set. 422 when a flight is not in the trial or has no result."""
    if not flight_ids:
        raise HTTPException(422, "Choose at least one flight.")
    out = []
    for flight_id in flight_ids:
        flight = repo.get_flight(account, flight_id)
        if not flight or flight.get("trialId") != trial_id:
            raise HTTPException(422, f"Flight '{flight_id}' is not in this trial.")
        selection = labelsets.select_flight(flight, repo, store)
        if selection.result is None:
            raise HTTPException(422, f"The flight of {flight.get('flightDate') or flight_id} has no result yet. Process it first.")
        out.append(selection)
    return out


def _counts(selections: list[labelsets.FlightSelection], site: str) -> dict:
    total = labelsets.empty_counts()
    flights = []
    for selection in selections:
        counts = labelsets.selection_counts(selection, site)
        labelsets.add_counts(total, counts)
        flights.append(
            {"flightId": selection.flight["id"], "flightDate": selection.flight.get("flightDate"), "resultVersion": selection.result["version"], "counts": counts}
        )
    return {"total": total, "flights": flights}


def _earlier(account: str, trial_id: str, repo: Repo, store: ObjectStore) -> tuple[list[dict], list[dict]]:
    """The submissions that count, newest first, and every plot key they hold."""
    records = labelsets.counting_submissions(repo, account, trial_id)
    return records, labelsets.submitted_keys(store, records)


@router.post("", status_code=201)
def create_label_set(
    trial_id: str,
    body: LabelSetCreate,
    background: BackgroundTasks,
    user: User = Depends(current_user),
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """Records a label set as queued and starts its job."""
    trial = _require_trial(account, trial_id, repo)
    submission = body.kind == "submission"
    if submission:
        _check_submission(trial, body.permission)
    flight_ids = _flight_ids(body.flightIds)
    selections = _selections(account, trial_id, flight_ids, repo, store)
    planned = [key for s in selections for key in s.keys()]
    if not planned:
        raise HTTPException(422, labelsets.EMPTY)

    set_id = label_set_id()
    now = utcnow()
    by = user.email or user.uid
    record = {
        "id": set_id,
        "accountId": account,
        "trialId": trial_id,
        "kind": body.kind,
        "flightIds": flight_ids,
        "status": "queued",
        "counts": {"planned": len(planned)},
        "files": {},
        "createdBy": by,
        "createdAt": now,
        "startedAt": None,
        "finishedAt": None,
        "error": None,
    }
    if submission:
        # Check 1: keep only plots whose fingerprint was never submitted.
        records, earlier = _earlier(account, trial_id, repo, store)
        seen = {labels.fingerprint_key(k) for k in earlier}
        planned = [k for k in planned if labels.fingerprint_key(k) not in seen]
        if not planned:
            newest = records[0]
            raise HTTPException(
                409,
                f"These plots were already submitted on {(newest.get('createdAt') or '')[:10]} "
                f"({(newest.get('review') or {}).get('state')}). Nothing has changed since.",
            )
        record["counts"] = {"planned": len(planned)}
        record["files"] = {"plotKeys": labelsets.plot_keys_key(account, set_id)}
        record.update(permission={"by": by, "at": now}, target=labelsets.SUBMISSION_TARGET, review={"state": "pending"})
        # The plot keys go to a file, not the record: a Firestore document is at most 1 MiB.
        labelsets.write_plot_keys(store, record["files"]["plotKeys"], planned)
    repo.create_label_set(record)
    log.info("label set %s queued: account=%s trial=%s kind=%s flights=%d plots=%d by=%s", set_id, account, trial_id, body.kind, len(flight_ids), len(planned), by)
    record.update(start_label_set(set_id, repo, store, background))
    return _out(repo.get_label_set(account, set_id) or record)


@router.get("")
def list_label_sets(trial_id: str, account: str = Depends(current_account), repo: Repo = Depends(get_repo)):
    """The trial's label sets, newest first."""
    _require_trial(account, trial_id, repo)
    return [_out(r) for r in repo.list_label_sets(account, trial_id)]


# Declared before /{set_id}, so "preview" is not read as a set id.
@router.get("/preview")
def preview_label_set(
    trial_id: str,
    kind: str = Query(..., pattern="^(export|submission)$"),
    flightIds: list[str] = Query(default=[]),
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """What a set of these flights would hold, without building it. For a
    submission, also how the plots stand against earlier submissions: new,
    changed (submitted before from another result or correction) or
    alreadySubmitted."""
    trial = _require_trial(account, trial_id, repo)
    selections = _selections(account, trial_id, _flight_ids(flightIds), repo, store)
    body = {"kind": kind, **_counts(selections, trial.get("site") or "")}
    if kind == "submission":
        _, earlier = _earlier(account, trial_id, repo, store)
        body["submitted"] = labels.compare_keys([k for s in selections for k in s.keys()], earlier)
    return body


def _require_set(account: str, trial_id: str, set_id: str, repo: Repo) -> dict:
    record = repo.get_label_set(account, set_id)
    if not record or record.get("trialId") != trial_id:
        raise HTTPException(404, f"No label set '{set_id}' in trial '{trial_id}'.")
    return record


@router.get("/{set_id}")
def get_label_set(trial_id: str, set_id: str, account: str = Depends(current_account), repo: Repo = Depends(get_repo)):
    return _out(_require_set(account, trial_id, set_id, repo))


@router.get("/{set_id}/download")
def download_label_set(
    trial_id: str,
    set_id: str,
    response: Response,
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """A link to the set's labels.zip, good for 15 minutes. 409 until the set is complete."""
    record = labelsets.settled(_require_set(account, trial_id, set_id, repo))
    if record.get("status") != "complete":
        raise HTTPException(409, "This label set is not complete, so there is nothing to download.")
    try:
        url = store.signed_url(record["files"]["zip"], DOWNLOAD_SECONDS)
    except SigningUnavailable as exc:
        log.warning("label set %s download: %s", set_id, exc)  # never the link itself
        raise HTTPException(503, str(exc)) from exc
    # The link is a credential: no cache between here and the browser may keep it.
    response.headers["Cache-Control"] = "no-store"
    return {"url": url, "expiresInSeconds": DOWNLOAD_SECONDS}
