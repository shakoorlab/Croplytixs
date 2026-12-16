"""
/api/model-requests: the Model manager's queue of submissions to the Global model.

A submission is a label set of kind "submission" (app/labelsets.py) made by a
member of any account. The Model manager reads the queue, downloads a set to
check it, and approves or denies it. Approving or denying writes only the
set's `review`; its files never change. A denied submission no longer blocks
the same plots from being submitted again.

The manager can also revoke an approved submission, with a reason. Its plots
leave the next training run (the pool reads approved sets only) and can be
submitted again. Runs already made keep them in their snapshots. Revoke is
refused while a training run is working, because the job reads the pool when
it starts and the run must not change under it.

Every route needs the Model manager role (auth.require_model_manager); a
member gets 403. Rows never carry the account id or the set's files.
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from .. import labelsets
from ..auth import User, require_model_manager
from ..db import Repo, utcnow
from ..deps import get_repo, get_store
from ..schemas import DenyRequest, RevokeRequest
from ..storage import ObjectStore, SigningUnavailable
from ..training import runs

log = logging.getLogger("croplytix.model_requests")

router = APIRouter(prefix="/model-requests", tags=["model requests"])

DOWNLOAD_SECONDS = 15 * 60
STATES = ("pending", "approved", "denied", "revoked")
RUN_WORKING = "A training run is working. Revoke after it finishes."


def _require_submission(set_id: str, repo: Repo) -> dict:
    record = repo.get_label_set_unscoped(set_id)
    if not record or record.get("kind") != "submission":
        raise HTTPException(404, f"No request '{set_id}'.")
    return labelsets.settled(record)


def _counts(record: dict) -> dict:
    """Included by source and test against train once the set is built; the planned count before that."""
    counts = record.get("counts") or {}
    total = counts.get("total")
    if total:
        return {"included": total.get("included"), "split": total.get("split")}
    return {"planned": counts.get("planned")}


class _Reader:
    """Trials and flights read once per request, however many rows name them."""

    def __init__(self, repo: Repo):
        self.repo = repo
        self.trials: dict[tuple, dict | None] = {}
        self.flights: dict[str, dict | None] = {}

    def trial(self, account_id: str, trial_id: str) -> dict:
        key = (account_id, trial_id)
        if key not in self.trials:
            self.trials[key] = self.repo.get_trial(account_id, trial_id)
        return self.trials[key] or {}

    def flight_dates(self, record: dict) -> list[str]:
        built = (record.get("counts") or {}).get("flights")
        if built:
            return [f.get("flightDate") for f in built if f.get("flightDate")]
        dates = []
        for flight_id in record.get("flightIds") or []:
            if flight_id not in self.flights:
                self.flights[flight_id] = self.repo.get_flight_unscoped(flight_id)
            flight = self.flights[flight_id]
            if flight and flight.get("accountId") == record.get("accountId") and flight.get("flightDate"):
                dates.append(flight["flightDate"])
        return dates


def _row(record: dict, reader: _Reader) -> dict:
    """One request as the queue shows it. Built field by field, so the account
    id and the bucket keys never leave the API."""
    trial = reader.trial(record.get("accountId"), record.get("trialId"))
    return {
        "id": record["id"],
        "trialId": record.get("trialId"),
        "trialName": trial.get("name"),
        "site": trial.get("site"),
        "crop": trial.get("crop"),
        "flightDates": reader.flight_dates(record),
        "createdBy": record.get("createdBy"),
        "createdAt": record.get("createdAt"),
        "status": record.get("status"),
        "error": record.get("error"),
        "counts": _counts(record),
        "review": record.get("review") or {},
    }


@router.get("")
def list_requests(
    state: str = Query("pending", pattern="^(pending|approved|denied|revoked|all)$"),
    user: User = Depends(require_model_manager),
    repo: Repo = Depends(get_repo),
):
    """Submissions of every account, newest first, by review state (pending by default, or all)."""
    reader = _Reader(repo)
    records = repo.list_submissions(None if state == "all" else state)
    return [_row(labelsets.settled(r), reader) for r in records]


@router.get("/{set_id}/download")
def download_request(
    set_id: str,
    response: Response,
    user: User = Depends(require_model_manager),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """A link to the submission's labels.zip, good for 15 minutes. 409 until it is complete."""
    record = _require_submission(set_id, repo)
    if record.get("status") != "complete":
        raise HTTPException(409, "This request is not complete, so there is nothing to download.")
    try:
        url = store.signed_url(record["files"]["zip"], DOWNLOAD_SECONDS)
    except SigningUnavailable as exc:
        log.warning("request %s download: %s", set_id, exc)  # never the link itself
        raise HTTPException(503, str(exc)) from exc
    log.info("request %s downloaded by %s", set_id, user.email or user.uid)
    response.headers["Cache-Control"] = "no-store"
    return {"url": url, "expiresInSeconds": DOWNLOAD_SECONDS}


@router.post("/{set_id}/approve")
def approve_request(set_id: str, user: User = Depends(require_model_manager), repo: Repo = Depends(get_repo)):
    """Approve a complete submission that is still pending."""
    record = _require_submission(set_id, repo)
    review = record.get("review") or {}
    if record.get("status") != "complete":
        raise HTTPException(409, "Only a complete request can be approved.")
    if review.get("state") != "pending":
        raise HTTPException(409, f"This request is already {review.get('state')}.")
    fields = {"review": {"state": "approved", "by": user.email or user.uid, "at": utcnow()}}
    repo.update_label_set(set_id, fields)
    log.info("request %s approved by %s", set_id, fields["review"]["by"])
    return _row({**record, **fields}, _Reader(repo))


@router.post("/{set_id}/deny")
def deny_request(set_id: str, body: DenyRequest, user: User = Depends(require_model_manager), repo: Repo = Depends(get_repo)):
    """Deny a pending submission, with the reason the member will see."""
    record = _require_submission(set_id, repo)
    review = record.get("review") or {}
    if review.get("state") != "pending":
        raise HTTPException(409, f"This request is already {review.get('state')}.")
    fields = {"review": {"state": "denied", "by": user.email or user.uid, "at": utcnow(), "reason": body.reason}}
    repo.update_label_set(set_id, fields)
    log.info("request %s denied by %s", set_id, fields["review"]["by"])
    return _row({**record, **fields}, _Reader(repo))


@router.post("/{set_id}/revoke")
def revoke_request(set_id: str, body: RevokeRequest, user: User = Depends(require_model_manager), repo: Repo = Depends(get_repo)):
    """Revoke an approved submission, with the reason the member will see.
    Who approved it and when stay on the review. Its files are kept."""
    record = _require_submission(set_id, repo)
    review = record.get("review") or {}
    if review.get("state") != "approved":
        raise HTTPException(409, f"Only an approved request can be revoked. This one is {review.get('state')}.")
    if any(runs.is_active(run) for run in repo.list_training_runs()):
        raise HTTPException(409, RUN_WORKING)
    fields = {
        "review": {
            "state": "revoked",
            "by": user.email or user.uid,
            "at": utcnow(),
            "reason": body.reason,
            "approvedBy": review.get("by"),
            "approvedAt": review.get("at"),
        }
    }
    repo.update_label_set(set_id, fields)
    log.info("request %s revoked by %s", set_id, fields["review"]["by"])
    return _row({**record, **fields}, _Reader(repo))
