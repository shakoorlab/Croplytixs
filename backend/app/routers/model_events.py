"""
/api/model-events: the audit trail of the Model manager's actions
(app/model_actions.py), newest first. One event per real action; a dry run
writes none. Model manager only; a member gets 403.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends

from ..auth import User, require_model_manager
from ..db import Repo
from ..deps import get_repo

router = APIRouter(prefix="/model-events", tags=["model events"])


@router.get("")
def list_events(user: User = Depends(require_model_manager), repo: Repo = Depends(get_repo)) -> list[dict]:
    return repo.list_model_events()
