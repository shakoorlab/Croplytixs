"""
/api/models: the models a flight can be processed with (app/model_registry.py),
and the Model manager's actions on Global versions (app/model_actions.py).

GET /api/models is for every signed-in user: Base v1, then every Global version
that is not archived, by number, with `current` on the current Global. An
archived version still resolves, so old results that name it keep working.

Everything else needs the Model manager role (auth.require_model_manager); a
member gets 403 and nothing changes. Each action takes ?dryRun=true, which
says what it would do and writes nothing. No answer carries weights_key.
"""

from __future__ import annotations

from typing import Callable

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse

from .. import model_actions
from ..auth import User, require_model_manager
from ..db import Repo
from ..deps import get_repo, get_store
from ..model_registry import DEFAULT_MODEL_ID, active_models, all_models, current_global
from ..storage import ObjectStore

router = APIRouter(prefix="/models", tags=["models"])


def _row(spec, current_id: str) -> dict:
    return {**spec.record(), "default": spec.id == DEFAULT_MODEL_ID, "current": spec.family == "global" and spec.id == current_id}


def act(make_plan: Callable[[], model_actions.Plan], *, dry_run: bool, repo: Repo, user: User) -> JSONResponse:
    """Runs one action's rules, then the dry run or the real run (app/model_actions.py)."""
    try:
        plan = make_plan()
    except model_actions.NotFound as exc:
        raise HTTPException(404, str(exc)) from exc
    status, body = model_actions.perform(plan, dry_run=dry_run, repo=repo, by=user.email or user.uid)
    return JSONResponse(status_code=status, content=body)


DryRun = Query(False, alias="dryRun", description="Say what the action would do, and change nothing.")


@router.get("")
def list_models(repo: Repo = Depends(get_repo)) -> list[dict]:
    current = current_global(repo).id
    return [_row(spec, current) for spec in active_models(repo)]


@router.get("/all")
def list_all_models(user: User = Depends(require_model_manager), repo: Repo = Depends(get_repo)) -> list[dict]:
    """Every Base and Global version, archived ones too, with who made each stored version and when."""
    current = current_global(repo).id
    stored = {d["id"]: d for d in repo.list_model_versions()}
    return [
        {**_row(spec, current), "created_by": stored.get(spec.id, {}).get("created_by"), "created_at": stored.get(spec.id, {}).get("created_at")}
        for spec in all_models(repo)
    ]


@router.post("/reset-global")
def reset_global(
    dry_run: bool = DryRun, user: User = Depends(require_model_manager), repo: Repo = Depends(get_repo), store: ObjectStore = Depends(get_store)
):
    """Make Global v1 current again (unarchived if need be) and archive every other Global version. Deletes nothing."""
    by = user.email or user.uid
    return act(lambda: model_actions.plan_reset_global(repo, store, by), dry_run=dry_run, repo=repo, user=user)


@router.post("/{model_id}/activate")
def activate_model(
    model_id: str, dry_run: bool = DryRun, user: User = Depends(require_model_manager), repo: Repo = Depends(get_repo), store: ObjectStore = Depends(get_store)
):
    """Make a Global version that is not archived the current Global: Roll back and Make active."""
    by = user.email or user.uid
    return act(lambda: model_actions.plan_activate(model_id, repo, store, by), dry_run=dry_run, repo=repo, user=user)


@router.post("/{model_id}/archive")
def archive_model(
    model_id: str, dry_run: bool = DryRun, user: User = Depends(require_model_manager), repo: Repo = Depends(get_repo), store: ObjectStore = Depends(get_store)
):
    """Leave a Global version out of the model list. Not Base, not the current Global."""
    by = user.email or user.uid
    return act(lambda: model_actions.plan_archive(model_id, repo, store, by), dry_run=dry_run, repo=repo, user=user)


@router.post("/{model_id}/unarchive")
def unarchive_model(
    model_id: str, dry_run: bool = DryRun, user: User = Depends(require_model_manager), repo: Repo = Depends(get_repo), store: ObjectStore = Depends(get_store)
):
    by = user.email or user.uid
    return act(lambda: model_actions.plan_unarchive(model_id, repo, store, by), dry_run=dry_run, repo=repo, user=user)


@router.delete("/{model_id}")
def delete_model(
    model_id: str, dry_run: bool = DryRun, user: User = Depends(require_model_manager), repo: Repo = Depends(get_repo), store: ObjectStore = Depends(get_store)
):
    """Delete a Global version from v2 up that is not current and that no result, flight or working run uses."""
    by = user.email or user.uid
    return act(lambda: model_actions.plan_delete_version(model_id, repo, store, by), dry_run=dry_run, repo=repo, user=user)
