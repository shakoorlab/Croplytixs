"""
/api/model-runs: training runs of the Global model (app/training).

A run fine-tunes the current Global on the plots of approved submissions, then
scores the candidate per site against the current Global and Base. POST
records a run as queued and starts its job; GET reads runs. Only one run may
be queued or running at a time.

Nothing here makes a model active. Promote, reject, roll back, archive,
delete and reset come in task 2.2.

Every route needs the Model manager role (auth.require_model_manager); a
member gets 403 and nothing changes.
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException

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

log = logging.getLogger("croplytix.model_runs")

router = APIRouter(prefix="/model-runs", tags=["model runs"])

ALREADY_RUNNING = "A training run is already queued or running. Wait for it to finish."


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
        pool = build_pool(repo, store, corrected_weight=settings.TRAIN_CORRECTED_WEIGHT, accepted_max_share=settings.TRAIN_ACCEPTED_MAX_SHARE)
    except TrainingPoolError as exc:
        raise HTTPException(422, str(exc)) from exc
    by = user.email or user.uid
    record = runs.new_record(training_run_id(), current_global(), by=by, note=body.note if body else None, counts=pool.counts())
    repo.create_training_run(record)
    log.info("training run %s queued by %s: parent=%s train=%d test=%d", record["id"], by, record["parent"]["id"], len(pool.train), len(pool.test))
    record.update(start_training_run(record["id"], repo, store, background))
    return runs.settled(repo.get_training_run(record["id"]) or record)


@router.get("")
def list_runs(user: User = Depends(require_model_manager), repo: Repo = Depends(get_repo)):
    """Every training run, newest first."""
    return [runs.settled(r) for r in repo.list_training_runs()]


@router.get("/{run_id}")
def get_run(run_id: str, user: User = Depends(require_model_manager), repo: Repo = Depends(get_repo)):
    record = repo.get_training_run(run_id)
    if not record:
        raise HTTPException(404, f"No training run '{run_id}'.")
    return runs.settled(record)
