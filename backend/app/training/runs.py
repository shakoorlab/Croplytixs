"""
Training runs: the record's rules, and the job that runs one.

The record, trainingRuns/{runId} (app/db.py):

    status      queued, running, scoring, then complete; or failed
    parent      {id, sha256}: the Global the run starts from, fixed when the
                run is made, so a later Promote does not change a queued run
    snapshotId  the run id: the snapshot is training/snapshots/{runId}/
    settings    the TRAIN_* values, fixed when the run is made
    counts      plots by split, source and site, per epoch; sets used and skipped
    progress    {epoch, epochs}, written at most every 10 seconds while it trains
    candidate   {weightsKey, sha256}, written as soon as the file is saved
    report      small: per-site metrics, overall means, passes, warnings.
                report.json in the snapshot has everything.
    decision    the Model manager's, once made (app/model_actions.py):
                {action: promoted, modelId, by, at} or {action: rejected, by, at}
    note, error, createdBy, createdAt, startedAt, finishedAt

A job that is stopped (out of memory, or past its time limit) cannot write
that it failed. So a run still working 5 minutes past TRAIN_TIMEOUT_MINUTES
reads as failed (settled). Nothing is written.

Only a queued run starts. The job never makes a model active.
"""

from __future__ import annotations

import csv
import importlib
import io
import json
import logging
import sys
import tempfile
import time
from pathlib import Path, PurePosixPath
from typing import Any

from .. import labels
from ..db import Repo, utcnow
from ..labelsets import _overdue
from ..model_registry import DEFAULT_MODEL_ID, ModelSpec, UnknownModel, resolve
from ..storage import ObjectStore
from .pool import Pool, TrainingPoolError, build_pool
from .train import IMG_SIZE, TrainingError

log = logging.getLogger("croplytix.training")

ACTIVE_STATES = ("queued", "running", "scoring")
PROGRESS_SECONDS = 10

STALLED = "The training job stopped without finishing. Start a new run."
CRASHED = "The training run crashed; the job's logs have the details."
OUT_OF_MEMORY = "The training run ran out of memory. Give the job more memory (docs/gcp-setup.md, step 13), then start a new run."
PARENT_CHANGED = "The weights of the parent model changed after the run was made. Start a new run."
NEEDS_LIBRARIES = "Training needs PyTorch, segmentation_models_pytorch and albumentations (requirements-process.txt): {error}"

SNAPSHOT_COLUMNS = ["stem", "sourceStem", "setId", "weight", *[c for c in labels.MANIFEST_COLUMNS if c != "stem"]]


# ---------------------------------------------------------------------------
# records and files
# ---------------------------------------------------------------------------
def snapshot_prefix(run_id: str) -> str:
    """The bucket folder of a run's snapshot and report, with the trailing slash."""
    return f"training/snapshots/{run_id}/"


def candidate_key(run_id: str) -> str:
    return f"models/global/candidates/{run_id}/model.pt"


def settled(record: dict) -> dict:
    """The record as it really stands: a run still working well past its time
    limit reads as failed. Nothing is written."""
    from ..settings import settings

    if record.get("status") in ACTIVE_STATES and _overdue(record.get("startedAt") or record.get("createdAt"), settings.TRAIN_TIMEOUT_MINUTES):
        return {**record, "status": "failed", "error": STALLED}
    return record


def is_active(record: dict) -> bool:
    """The run is queued or its job is still working: no second run may start."""
    return settled(record).get("status") in ACTIVE_STATES


def current_settings() -> dict:
    """The TRAIN_* values, as a run records them."""
    from ..settings import settings

    return {
        "epochs": settings.TRAIN_EPOCHS,
        "lr": settings.TRAIN_LR,
        "batch": settings.TRAIN_BATCH,
        "correctedWeight": settings.TRAIN_CORRECTED_WEIGHT,
        "acceptedMaxShare": settings.TRAIN_ACCEPTED_MAX_SHARE,
        "minTestPlots": settings.TRAIN_MIN_TEST_PLOTS,
        "passToleranceIou": settings.TRAIN_PASS_TOLERANCE_IOU,
        "timeoutMinutes": settings.TRAIN_TIMEOUT_MINUTES,
        "seed": settings.TRAIN_SEED,
        "imgSize": IMG_SIZE,
    }


def new_record(run_id: str, parent: ModelSpec, *, by: str, note: str | None = None, counts: dict | None = None) -> dict:
    """A queued run that starts from `parent`, with the settings as they are now."""
    return {
        "id": run_id,
        "status": "queued",
        "parent": {"id": parent.id, "sha256": parent.sha256},
        "snapshotId": run_id,
        "settings": current_settings(),
        "counts": counts or {},
        "progress": None,
        "candidate": None,
        "report": None,
        "note": note,
        "error": None,
        "createdBy": by,
        "createdAt": utcnow(),
        "startedAt": None,
        "finishedAt": None,
    }


# ---------------------------------------------------------------------------
# the job
# ---------------------------------------------------------------------------
def run_training(run_id: str, repo: Repo, store: ObjectStore, *, source_dir: str | None = None) -> dict:
    """Runs one training run recorded as queued and records the outcome on it.
    Returns the record. Never raises for a bad run."""
    from ..settings import settings

    record = repo.get_training_run(run_id)
    if not record:
        raise LookupError(f"No training run '{run_id}'.")
    if record.get("status") != "queued":
        log.info("training run %s is %s; nothing to do", run_id, record.get("status"))
        return record
    config = {**current_settings(), **(record.get("settings") or {})}
    started = {"status": "running", "startedAt": utcnow(), "error": None, "progress": {"epoch": 0, "epochs": int(config["epochs"])}}
    repo.update_training_run(run_id, started)
    record.update(started)
    source_dir = source_dir if source_dir is not None else settings.INGEST_SOURCE_DIR
    try:
        fields = _run(record, config, repo, store, source_dir)
        fields.update(status="complete", finishedAt=utcnow(), error=None)
        repo.update_training_run(run_id, fields)
        record.update(fields)
        log.info("training run %s: complete, passes=%s", run_id, fields["report"]["passes"])
        return record
    except (TrainingError, TrainingPoolError) as exc:
        log.warning("training run %s failed: %s", run_id, exc)
        message = str(exc)
    except MemoryError:
        log.exception("training run %s ran out of memory", run_id)
        message = OUT_OF_MEMORY
    except Exception:
        log.exception("training run %s crashed", run_id)
        message = CRASHED
    failed = {"status": "failed", "finishedAt": utcnow(), "error": message}
    repo.update_training_run(run_id, failed)
    record.update(failed)
    return record


class _Progress:
    """Writes the epoch to the record at most every PROGRESS_SECONDS; Firestore
    allows about one write a second to a document."""

    def __init__(self, repo: Repo, run_id: str):
        self.repo, self.run_id, self.last = repo, run_id, time.monotonic()

    def epoch(self, epoch: int, epochs: int, loss: float) -> None:
        now = time.monotonic()
        if now - self.last >= PROGRESS_SECONDS:
            self.repo.update_training_run(self.run_id, {"progress": {"epoch": epoch, "epochs": epochs}})
            self.last = now


def _spec(model_id: str, repo: Repo) -> ModelSpec:
    """The model with this id, Global versions in Firestore included."""
    try:
        return resolve(model_id, repo)
    except UnknownModel as exc:
        raise TrainingError(str(exc)) from exc


def _check_libraries() -> None:
    try:
        for name in ("torch", "segmentation_models_pytorch", "albumentations"):
            importlib.import_module(name)
    except ImportError as exc:
        raise TrainingError(NEEDS_LIBRARIES.format(error=exc)) from exc


def _run(record: dict, config: dict, repo: Repo, store: ObjectStore, source_dir: str | None) -> dict:
    from ..pipeline.detect import load_model
    from ..process import _sha256
    from . import score, train

    run_id = record["id"]
    began = time.time()
    timings: dict[str, float] = {}
    _check_libraries()
    parent = _spec(record["parent"]["id"], repo)
    if parent.sha256 != record["parent"].get("sha256"):
        raise TrainingError(PARENT_CHANGED)
    base = _spec(DEFAULT_MODEL_ID, repo)
    pool = build_pool(repo, store, corrected_weight=float(config["correctedWeight"]), accepted_max_share=float(config["acceptedMaxShare"]))
    counts = pool.counts()
    train.use_every_core()

    with tempfile.TemporaryDirectory(prefix="train-") as tmp:
        work = Path(tmp)
        # The weights first: a wrong file fails the run before anything is copied.
        parent_path = weights_path(parent, store, work, source_dir)
        base_path = parent_path if base.sha256 == parent.sha256 else weights_path(base, store, work, source_dir)

        t0 = time.time()
        chips = write_snapshot(record, config, pool, counts, parent, base, store, work)
        timings["snapshotSeconds"] = round(time.time() - t0, 1)
        repo.update_training_run(run_id, {"counts": counts, "snapshotId": run_id})

        # smp.Unet with a ResNet34 encoder, no ImageNet weights, then the parent's state_dict
        candidate = load_model(parent_path)
        t0 = time.time()
        epochs = int(config["epochs"])
        losses = train.fine_tune(
            candidate,
            pool.train,
            chips,
            epochs=epochs,
            lr=float(config["lr"]),
            batch=int(config["batch"]),
            accepted_max_share=float(config["acceptedMaxShare"]),
            seed=int(config["seed"]),
            on_epoch=_Progress(repo, run_id).epoch,
        )
        timings["trainSeconds"] = round(time.time() - t0, 1)

        model_path = work / "model.pt"
        train.save_state_dict(candidate, model_path)
        saved = {"weightsKey": candidate_key(run_id), "sha256": _sha256(model_path)}
        with model_path.open("rb") as f:
            store.put(saved["weightsKey"], f, content_type="application/octet-stream")
        repo.update_training_run(run_id, {"status": "scoring", "candidate": saved, "progress": {"epoch": epochs, "epochs": epochs}})

        t0 = time.time()
        parent_model = load_model(parent_path)
        base_model = parent_model if base_path == parent_path else load_model(base_path)
        rows = score.score_plots({"candidate": candidate, "parent": parent_model, "base": base_model}, pool.test, chips)
        report = score.build_report(rows, min_test_plots=int(config["minTestPlots"]), tolerance=float(config["passToleranceIou"]), sites=counts["sites"])
        timings["scoreSeconds"] = round(time.time() - t0, 1)
    timings["totalSeconds"] = round(time.time() - began, 1)

    small = {**report, "warnings": list(pool.warnings)}
    full = {
        "runId": run_id,
        "createdAt": utcnow(),
        "parent": record["parent"],
        "base": {"id": base.id, "sha256": base.sha256},
        "candidate": saved,
        "settings": config,
        "counts": counts,
        **small,
        "lossCurve": [{"epoch": i + 1, "loss": round(loss, 5)} for i, loss in enumerate(losses)],
        "timings": timings,
        "plots": [_rounded_row(row) for row in rows],
        "software": _software(),
    }
    _put_json(store, snapshot_prefix(run_id) + "report.json", full)
    return {"counts": counts, "candidate": saved, "report": small, "progress": {"epoch": epochs, "epochs": epochs}}


def weights_path(spec: ModelSpec, store: ObjectStore, work: Path, source_dir: str | None) -> Path:
    """The model's weights as a local file, checked against its SHA-256, the
    same way processing finds them (app/process.py, _model)."""
    from ..process import _local, _sha256

    if not store.exists(spec.weights_key):
        raise TrainingError(f"The weights for {spec.label} aren't in the bucket at {spec.weights_key}. Upload them first (docs/gcp-setup.md, step 12).")
    folder = work / "model"
    folder.mkdir(exist_ok=True)
    path = _local(store, spec.weights_key, PurePosixPath(spec.weights_key).name, folder, source_dir)
    digest = _sha256(path)
    if spec.sha256 and digest != spec.sha256:
        raise TrainingError(f"The weights at {spec.weights_key} aren't {spec.label}'s (SHA-256 {digest[:12]}…, expected {spec.sha256[:12]}…).")
    return path


# ---------------------------------------------------------------------------
# the snapshot
# ---------------------------------------------------------------------------
def write_snapshot(record: dict, config: dict, pool: Pool, counts: dict, parent: ModelSpec, base: ModelSpec, store: ObjectStore, work: Path) -> dict:
    """Copies every chip the run uses into its snapshot, with a manifest and
    snapshot.json, so later edits or deletes do not change this run. Returns
    the chips, loaded, by their name in the snapshot."""
    from .train import load_chip

    prefix = snapshot_prefix(record["id"])
    out = work / "snapshot"
    (out / "images").mkdir(parents=True)
    (out / "masks").mkdir()
    chips: dict[str, Any] = {}
    rows: list[dict] = []
    for plot in pool.train + pool.test:
        image_name, mask_name = f"images/{plot.name}.tif", f"masks/{plot.name}_mask.png"
        _copy(store, plot.image_key, out / image_name, prefix + image_name, "image/tiff")
        _copy(store, plot.mask_key, out / mask_name, prefix + mask_name, "image/png")
        chips[plot.name] = load_chip(out / image_name, out / mask_name)
        row = {column: plot.row.get(column, "") for column in labels.MANIFEST_COLUMNS}
        row.update(stem=plot.name, sourceStem=plot.row.get("stem", ""), setId=plot.set_id, weight=plot.weight, image=image_name, mask=mask_name, split=plot.split)
        rows.append(row)

    manifest = io.StringIO()
    writer = csv.DictWriter(manifest, fieldnames=SNAPSHOT_COLUMNS, lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    store.put(prefix + "manifest.csv", io.BytesIO(manifest.getvalue().encode("utf-8")), content_type="text/csv")
    info = {
        "runId": record["id"],
        "createdAt": utcnow(),
        "sets": pool.set_ids,
        "skippedSets": pool.skipped_sets,
        "counts": counts,
        "settings": config,
        "parent": {"id": parent.id, "sha256": parent.sha256},
        "base": {"id": base.id, "sha256": base.sha256},
        "split": "labels.split_of(site, trialId, plotId); the sets' own split column is not used",
        "software": _software(),
    }
    _put_json(store, prefix + "snapshot.json", info)
    return chips


def _copy(store: ObjectStore, source: str, local: Path, target: str, content_type: str) -> None:
    with local.open("wb") as f:
        for chunk in store.open(source):
            f.write(chunk)
    with local.open("rb") as f:
        store.put(target, f, content_type=content_type)


def _put_json(store: ObjectStore, key: str, value: Any) -> None:
    store.put(key, io.BytesIO(json.dumps(value, indent=2).encode("utf-8")), content_type="application/json")


def _rounded_row(row: dict) -> dict:
    out = {k: v for k, v in row.items() if k != "siteKey"}
    for role in ("candidate", "parent", "base"):
        if role in out:
            m = out[role]
            out[role] = {"iou": round(m["iou"], 3), "dice": round(m["dice"], 3), "truePct": round(float(m["truePct"]), 1), "predPct": round(float(m["predPct"]), 1)}
    return out


def _software() -> dict:
    versions = {"python": sys.version.split()[0]}
    for name in ("torch", "segmentation_models_pytorch", "albumentations", "numpy", "PIL"):
        module = sys.modules.get(name)
        if module is not None:
            versions[name] = getattr(module, "__version__", "?")
    return versions
