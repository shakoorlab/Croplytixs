"""
The models a flight can be processed with.

Two families:
 - Base: the lab's yam canopy U-Net from the model handoff. It never changes.
 - Global: the shared model. Global v1 is a copy of Base v1; later versions
   improve from approved plots.

The weights live in the bucket (they are the lab's and stay out of this public
repository); the runbook's step 12 uploads them. The SHA-256 pins the exact
file, so a result always names the weights that made it, and a job refuses a
file that isn't them. Global v1 uses the same file as Base v1.

This module is where a run looks a model up.

Where each model lives:
 - Base v1 and Global v1 are defined here, in code. Base v1 is never stored,
   archived or deleted.
 - Global v2 and later are documents in Firestore, models/{modelId}, with the
   same fields (app/model_actions.py writes them when a training run is
   promoted). Their weights are at models/global/{modelId}/model.pt.
 - A document models/yam-canopy-global-v1 may hold only {id, state}: it
   archives or unarchives Global v1.
 - config/globalActive names the current Global: {modelId, lastNumber,
   updatedBy, updatedAt}. With no such document, Global v1 is current and the
   last number made is 1. A number is never used twice, even after a delete.

Every lookup takes an optional repo. With no repo it reads only the models in
code, as before; with one it also reads Firestore. An archived model still
resolves, so old results and "Run again" keep working; it is only left out of
the picker.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field, fields, replace
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .db import Repo


@dataclass(frozen=True)
class ModelSpec:
    id: str
    version: str
    label: str
    scope: str  # base | private | global
    architecture: str
    weights_key: str  # object key in the bucket
    sha256: str
    gsd_cm: float  # the pixel size it was trained at
    bands: str
    trained_on: str
    scores: dict = field(default_factory=dict)
    family: str = "base"  # base | global
    number: int = 1  # the version number within the family: "Global v3" is 3
    crop: str = "yam"
    visibility: str = "shared"
    parent: str | None = None  # the model id this one was made from
    state: str = "active"  # active | archived: an archived model is not offered, but old results still name it
    run_id: str | None = None  # the training run a Global version was promoted from

    def record(self) -> dict:
        """What a result stores about the model that made it."""
        return {k: v for k, v in asdict(self).items() if k != "weights_key"}


_BASE_V1 = ModelSpec(
    id="yam-canopy-unet-v1",
    version="1",
    label="Base v1",
    scope="base",
    architecture="U-Net, ResNet34 encoder (segmentation_models_pytorch 0.5), RGB in, canopy out",
    weights_key="models/base/yam-canopy-unet-v1/unet_canopy_full.pt",
    sha256="416dfd6c05ffba5e9383d7810df580a6c39aae014877990b5540d6a7c37a5043",
    gsd_cm=2.3,
    bands="RGB",
    trained_on="75 hand-labelled Roujol A yam plots, flown 12 Dec 2024 at 12 m (2.3 cm)",
    scores={"iou": 0.68, "dice": 0.79, "coverMaePoints": 5.7, "r2": 0.91, "method": "5-fold cross-validation, out of fold"},
    family="base",
    number=1,
    parent=None,
)

_GLOBAL_V1 = ModelSpec(
    id="yam-canopy-global-v1",
    version="1",
    label="Global v1",
    scope="global",
    architecture=_BASE_V1.architecture,
    weights_key=_BASE_V1.weights_key,
    sha256=_BASE_V1.sha256,
    gsd_cm=_BASE_V1.gsd_cm,
    bands=_BASE_V1.bands,
    trained_on="Copy of Base v1. Improves from approved plots.",
    scores=dict(_BASE_V1.scores),
    family="global",
    number=1,
    parent=_BASE_V1.id,
)

# Base first, then Global: the order the picker lists them in.
MODELS: dict[str, ModelSpec] = {spec.id: spec for spec in [_BASE_V1, _GLOBAL_V1]}
DEFAULT_MODEL_ID = _BASE_V1.id
BASE_V1_ID = _BASE_V1.id
GLOBAL_V1_ID = _GLOBAL_V1.id
GLOBAL_PREFIX = "yam-canopy-global-v"  # a Global version's id is this and its number
ACTIVE_CONFIG = "globalActive"  # config/globalActive


class UnknownModel(LookupError):
    pass


def global_id(number: int) -> str:
    return f"{GLOBAL_PREFIX}{number}"


def _order(spec: ModelSpec) -> tuple:
    return ({"base": 0, "global": 1}.get(spec.family, 9), spec.number)


def from_doc(doc: dict) -> ModelSpec:
    """A Global version from its Firestore document. Fields ModelSpec does not
    have (created_by, created_at) stay on the document."""
    names = {f.name for f in fields(ModelSpec)}
    return ModelSpec(**{k: v for k, v in doc.items() if k in names})


def _code_model(model_id: str, repo: "Repo | None") -> ModelSpec | None:
    """A model defined in code, with Global v1's stored state when there is one."""
    spec = MODELS.get(model_id)
    if spec is None or repo is None or model_id != GLOBAL_V1_ID:
        return spec
    override = repo.get_model_version(GLOBAL_V1_ID)
    return replace(spec, state=override["state"]) if override and override.get("state") else spec


def resolve(model_id: str | None, repo: "Repo | None" = None) -> ModelSpec:
    """The model with this id, or the default with none. Any known model,
    active or archived: an archived model is no longer offered (GET /api/models
    lists active ones only), but it stays usable so old results can be read
    and rerun. With a repo, Global versions kept in Firestore resolve too."""
    model_id = model_id or DEFAULT_MODEL_ID
    spec = _code_model(model_id, repo)
    if spec is None and repo is not None:
        doc = repo.get_model_version(model_id)
        if doc and doc.get("sha256") and model_id != GLOBAL_V1_ID:
            spec = from_doc(doc)
    if spec is None:
        raise UnknownModel(f"Model {model_id} is not available.")
    return spec


def all_models(repo: "Repo | None" = None) -> list[ModelSpec]:
    """Every model, archived ones too: Base first, then Global by number."""
    specs = [_code_model(model_id, repo) for model_id in MODELS]
    if repo is not None:
        specs += [from_doc(d) for d in repo.list_model_versions() if d.get("id") not in MODELS and d.get("sha256")]
    return sorted(specs, key=_order)


def current_global(repo: "Repo | None" = None) -> ModelSpec:
    """The Global model a training run starts from. With a repo, the one
    config/globalActive names, or Global v1 when there is no such document.
    With no repo, the active Global with the highest number in code."""
    if repo is not None:
        config = repo.get_config(ACTIVE_CONFIG) or {}
        return resolve(config.get("modelId") or GLOBAL_V1_ID, repo)
    globals_ = [s for s in MODELS.values() if s.family == "global" and s.state == "active"]
    if not globals_:
        raise UnknownModel("There is no active Global model.")
    return max(globals_, key=lambda s: s.number)


def last_number(repo: "Repo") -> int:
    """The highest Global number ever made. Numbers are never used twice."""
    config = repo.get_config(ACTIVE_CONFIG) or {}
    stored = [int(d.get("number") or 0) for d in repo.list_model_versions() if d.get("sha256")]
    return max([int(config.get("lastNumber") or 1), 1, *stored])


def active_models(repo: "Repo | None" = None) -> list[ModelSpec]:
    """The models a flight can be processed with now, Base first, then Global by number."""
    return [s for s in all_models(repo) if s.state == "active"]
