"""
/api/models: the models a flight can be processed with (app/model_registry.py).
Read-only: Base v1 and Global v1. Only active models are listed; an archived
model still resolves, so old results that name it keep working.
"""

from __future__ import annotations

from fastapi import APIRouter

from ..model_registry import DEFAULT_MODEL_ID, active_models

router = APIRouter(prefix="/models", tags=["models"])


@router.get("")
def list_models() -> list[dict]:
    return [{**spec.record(), "default": spec.id == DEFAULT_MODEL_ID} for spec in active_models()]
