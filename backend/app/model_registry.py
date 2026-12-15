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

This module is where a run looks a model up. Stage 2 adds Global versions kept
in Firestore here, with the same fields.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field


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


class UnknownModel(LookupError):
    pass


def resolve(model_id: str | None) -> ModelSpec:
    """The model with this id, or the default with none. Any known model,
    active or archived: an archived model is no longer offered (GET /api/models
    lists active ones only), but it stays usable so old results can be read
    and rerun. Stage 2 adds the Firestore-backed Global versions here."""
    spec = MODELS.get(model_id or DEFAULT_MODEL_ID)
    if spec is None:
        raise UnknownModel(f"Model {model_id} is not available.")
    return spec


def current_global() -> ModelSpec:
    """The Global model a training run starts from: the active Global with the
    highest number. Today that is Global v1, from code. Task 2.2 adds the Global
    versions kept in Firestore here."""
    globals_ = [s for s in MODELS.values() if s.family == "global" and s.state == "active"]
    if not globals_:
        raise UnknownModel("There is no active Global model.")
    return max(globals_, key=lambda s: s.number)


def active_models() -> list[ModelSpec]:
    """The models a flight can be processed with now, Base first, then Global."""
    order = {"base": 0, "global": 1}
    return sorted((s for s in MODELS.values() if s.state == "active"), key=lambda s: (order.get(s.family, 9), s.number))
