"""
/api/model-runs: training runs of the Global model (app/training).

A run fine-tunes the current Global on the plots of approved submissions, then
scores the candidate per site against the current Global and Base. POST
records a run as queued and starts its job; GET reads runs. Only one run may
be queued or running at a time.

Creating a run makes no model active. Promote makes a complete run's
candidate the next Global version and the current one; Reject records that it
will not be used; Delete removes a run that is not working, with its files.
These three take ?dryRun=true, and their rules are in app/model_actions.py.
Archive, roll back, delete a version and reset are on /api/models.

Two routes only read: /pool says what a run started now would train on, and
/{run_id}/report serves a complete run's full report (report.json).

Every route needs the Model manager role (auth.require_model_manager); a
member gets 403 and nothing changes.
"""

from __future__ import annotations

import json
import logging

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException

from .. import model_actions
from ..auth import User, require_model_manager
from ..deps import get_repo, get_store
from ..db import Repo
from ..ids import training_run_id
from ..jobs import start_training_run
from ..model_registry import current_global
from ..schemas import ModelRunCreate
from ..settings import settings
from ..storage import ObjectStore
from ..training import runs
from ..training.pool import TrainingPoolError, build_pool
from .models import DryRun, act

log = logging.getLogger("croplytix.model_runs")

router = APIRouter(prefix="/model-runs", tags=["model runs"])

ALREADY_RUNNING = "A training run is already queued or running. Wait for it to finish."


def _build_pool(repo: Repo, store: ObjectStore):
    """The plots a run started now would use, with the TRAIN_* settings."""
    return build_pool(repo, store, corrected_weight=settings.TRAIN_CORRECTED_WEIGHT, accepted_max_share=settings.TRAIN_ACCEPTED_MAX_SHARE)


@router.post("", status_code=201)
def create_run(
    background: BackgroundTasks,
    body: ModelRunCreate | None = None,
    user: User = Depends(require_model_manager),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """Records a training run as queued and starts its job. 409 while another
    run is queued or running; 422 when no approved plot can train."""
    if any(runs.is_active(r) for r in repo.list_training_runs()):
        raise HTTPException(409, ALREADY_RUNNING)
    try:
        pool = _build_pool(repo, store)
    except TrainingPoolError as exc:
        raise HTTPException(422, str(exc)) from exc
    by = user.email or user.uid
    record = runs.new_record(training_run_id(), current_global(repo), by=by, note=body.note if body else None, counts=pool.counts())
    repo.create_training_run(record)
    log.info("training run %s queued by %s: parent=%s train=%d test=%d", record["id"], by, record["parent"]["id"], len(pool.train), len(pool.test))
    record.update(start_training_run(record["id"], repo, store, background))
    return runs.settled(repo.get_training_run(record["id"]) or record)


@router.get("")
def list_runs(user: User = Depends(require_model_manager), repo: Repo = Depends(get_repo)):
    """Every training run, newest first."""
    return [runs.settled(r) for r in repo.list_training_runs()]


@router.get("/pool")
def get_pool(user: User = Depends(require_model_manager), repo: Repo = Depends(get_repo), store: ObjectStore = Depends(get_store)):
    """What a run started now would train on, and the current Global it would
    start from. Always 200: when no plot can train, `ready` is false and
    `reason` says why. Writes nothing. Declared before /{run_id}, so "pool" is
    not read as a run id."""
    current = current_global(repo)
    answer = {"currentGlobal": {"id": current.id, "label": current.label}}
    try:
        pool = _build_pool(repo, store)
    except TrainingPoolError as exc:
        return {"ready": False, "reason": str(exc), "warnings": [], **answer}
    return {"ready": True, "warnings": list(pool.warnings), **answer, **pool.counts()}


@router.get("/{run_id}")
def get_run(run_id: str, user: User = Depends(require_model_manager), repo: Repo = Depends(get_repo)):
    record = repo.get_training_run(run_id)
    if not record:
        raise HTTPException(404, f"No training run '{run_id}'.")
    return runs.settled(record)


@router.post("/{run_id}/promote")
def promote_run(
    run_id: str, dry_run: bool = DryRun, user: User = Depends(require_model_manager), repo: Repo = Depends(get_repo), store: ObjectStore = Depends(get_store)
):
    """Make a complete run's candidate the next Global version, and the current Global."""
    by = user.email or user.uid
    return act(lambda: model_actions.plan_promote(run_id, repo, store, by), dry_run=dry_run, repo=repo, user=user)


@router.post("/{run_id}/reject")
def reject_run(
    run_id: str, dry_run: bool = DryRun, user: User = Depends(require_model_manager), repo: Repo = Depends(get_repo), store: ObjectStore = Depends(get_store)
):
    """Record that a complete run's candidate will not be used. Its files are kept."""
    by = user.email or user.uid
    return act(lambda: model_actions.plan_reject(run_id, repo, store, by), dry_run=dry_run, repo=repo, user=user)


@router.delete("/{run_id}")
def delete_run(
    run_id: str, dry_run: bool = DryRun, user: User = Depends(require_model_manager), repo: Repo = Depends(get_repo), store: ObjectStore = Depends(get_store)
):
    """Delete a run that is not queued, running or scoring: its snapshot, its candidate and its record."""
    by = user.email or user.uid
    return act(lambda: model_actions.plan_delete_run(run_id, repo, store, by), dry_run=dry_run, repo=repo, user=user)


@router.get("/{run_id}/report")
def get_report(run_id: str, user: User = Depends(require_model_manager), repo: Repo = Depends(get_repo), store: ObjectStore = Depends(get_store)):
    """A complete run's full report (training/snapshots/{run_id}/report.json):
    the per-site table, one row per test plot and the loss curve. Writes nothing."""
    record = repo.get_training_run(run_id)
    if not record:
        raise HTTPException(404, f"No training run '{run_id}'.")
    status = runs.settled(record).get("status")
    if status != "complete":
        raise HTTPException(404, f"Run {run_id} has no report: it is {status}.")
    key = runs.snapshot_prefix(run_id) + "report.json"
    if not store.exists(key):
        raise HTTPException(404, f"The report of run {run_id} is missing from the bucket.")
    return json.loads(b"".join(store.open(key)))
