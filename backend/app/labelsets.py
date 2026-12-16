"""
Label sets: the job that writes them, and the helpers the API shares with it.

A label set is the confirmed plots of some flights of one trial, in the lab's
training format (app/labels.py has the rules). There are two kinds:

    export       for the user to download and keep
    submission   the same files, offered to train the Global model; it needs
                 the user's permission and is reviewed before use

Bucket layout, under labels/{accountId}/{setId}/:

    images/<stem>.tif         RGBA GeoTIFF, alpha 255 inside the plot where there is data
    masks/<stem>_mask.png     mode L, 255 canopy
    manifest.csv              one line per plot (labels.MANIFEST_COLUMNS)
    labelset.json             counts, flights, result versions, model ids, software
    labels.zip                images/, masks/, manifest.csv, labelset.json
    plotkeys.json             submissions only: what each plot's label was made from

plotkeys.json is a file and not part of the record, because a set can hold
thousands of plots and a Firestore document is at most 1 MiB.

Duplicates (submissions only). An earlier submission counts while it is
queued, running or complete and its review is pending or approved. A denied
or revoked submission does not count:
  - the API keeps only plots whose fingerprint (labels.plot_fingerprint) is new
  - this job also drops plots whose mask is the same as one already submitted
Both are counted as "unchanged". Exports are never checked.
"""

from __future__ import annotations

import csv
import io
import json
import logging
import tempfile
import zipfile
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import numpy as np

from . import labels, review
from .db import Repo, utcnow
from .storage import ObjectStore

log = logging.getLogger("croplytix.labelsets")

KINDS = ("export", "submission")
SUBMISSION_TARGET = "yam-canopy-global"
COUNTING_STATES = ("queued", "running", "complete")
COUNTING_REVIEWS = ("pending", "approved")
WORKING_STATES = ("queued", "running")

STALLED = "The label-set job stopped without finishing. Make the label set again."
NOTHING_CHANGED = "Nothing has changed since the last submission."
EMPTY = "No plot in these flights is accepted or corrected, so the label set is empty. Review the plots first."
CRASHED = "Building the label set crashed; the job's logs have the details."


class LabelSetError(Exception):
    """A problem with the set or its flights, said so the user can act on it."""


# ---------------------------------------------------------------------------
# records and files
# ---------------------------------------------------------------------------
def folder(account_id: str, set_id: str) -> str:
    """The bucket folder of one label set, with the trailing slash."""
    return f"labels/{account_id}/{set_id}/"


def plot_keys_key(account_id: str, set_id: str) -> str:
    return folder(account_id, set_id) + "plotkeys.json"


def write_plot_keys(store: ObjectStore, key: str, keys: list[dict]) -> None:
    store.put(key, io.BytesIO(json.dumps(keys, separators=(",", ":")).encode()), content_type="application/json")


def read_plot_keys(store: ObjectStore, record: dict) -> list[dict]:
    """The plot keys of a submission, from its file. A missing file reads as none."""
    key = (record.get("files") or {}).get("plotKeys")
    if not key or not store.exists(key):
        return []
    return json.loads(b"".join(store.open(key)))


def _overdue(started: str | None, minutes: int) -> bool:
    return bool(started) and datetime.now(timezone.utc) - datetime.fromisoformat(started) > timedelta(minutes=minutes + 5)


def settled(record: dict) -> dict:
    """The record as it really stands. A job that was stopped (for example, out
    of memory) cannot write that it failed, so a set still queued or running
    well past the job's timeout reads as failed. Nothing is written."""
    from .settings import settings

    if record.get("status") in WORKING_STATES and _overdue(record.get("startedAt") or record.get("createdAt"), settings.PROCESS_TIMEOUT_MINUTES):
        return {**record, "status": "failed", "error": STALLED}
    return record


def is_busy(record: dict) -> bool:
    """The job may still write files for this set."""
    return settled(record).get("status") in WORKING_STATES


def counts_as_submitted(record: dict) -> bool:
    """An earlier submission that blocks the same plots: queued, running or
    complete, and not denied or revoked (its review is pending or approved)."""
    record = settled(record)
    return (
        record.get("kind") == "submission"
        and record.get("status") in COUNTING_STATES
        and (record.get("review") or {}).get("state") in COUNTING_REVIEWS
    )


def counting_submissions(repo: Repo, account_id: str, trial_id: str, *, before: dict | None = None) -> list[dict]:
    """The trial's submissions that count, newest first. With `before`, only
    those made before that record, never the record itself."""
    rows = [r for r in repo.list_label_sets(account_id, trial_id) if counts_as_submitted(r)]
    if before is not None:
        rows = [r for r in rows if r["id"] != before["id"] and (r.get("createdAt") or "") <= (before.get("createdAt") or "")]
    return rows


def submitted_keys(store: ObjectStore, records: list[dict]) -> list[dict]:
    keys: list[dict] = []
    for record in records:
        keys.extend(read_plot_keys(store, record))
    return keys


def delete_label_set_data(record: dict, repo: Repo, store: ObjectStore) -> int:
    """Delete one label set: its files, then its record. Returns how many files.
    Fine to call again after a call that stopped halfway."""
    keys = store.list_keys(folder(record["accountId"], record["id"]))
    for key in keys:
        store.delete(key)
    repo.delete_label_set(record["id"])
    return len(keys)


# ---------------------------------------------------------------------------
# which plots, per flight
# ---------------------------------------------------------------------------
def current_result(flight: dict, repo: Repo) -> dict | None:
    current = (flight.get("result") or {}).get("id")
    doc = repo.get_result(current) if current else None
    return doc if doc and doc.get("flightId") == flight["id"] else None


def _read_json(store: ObjectStore, key: str) -> Any:
    return json.loads(b"".join(store.open(key)))


@dataclass
class FlightSelection:
    """One flight's plots for a set: `included` are (plot, label source)."""

    flight: dict
    result: dict | None
    included: list[tuple[dict, str]] = field(default_factory=list)
    skipped: dict[str, int] = field(default_factory=lambda: dict.fromkeys(labels.SKIP_REASONS, 0))
    reason: str | None = None  # why the whole flight was left out

    def key(self, plot: dict, source: str) -> dict:
        revision = (plot.get("corrected") or {}).get("revision") if source == "corrected" else None
        return labels.plot_fingerprint(self.flight["id"], plot["plotId"], self.result["version"], source, revision)

    def keys(self) -> list[dict]:
        return [self.key(plot, source) for plot, source in self.included]


def select_flight(flight: dict, repo: Repo, store: ObjectStore) -> FlightSelection:
    """The flight's current result, its plots with the review merged in, and
    which of them go in a set."""
    result = current_result(flight, repo)
    if result is None:
        return FlightSelection(flight, None, reason="This flight has no result.")
    plots = review.merge(_read_json(store, result["files"]["plots"]), repo.list_decisions(flight["id"]), result["version"])
    included, skipped = labels.select_plots(plots, repo.list_corrections(flight["id"]), result)
    included.sort(key=lambda item: _plot_order(item[0]))
    return FlightSelection(flight, result, included, skipped)


def _plot_order(plot: dict) -> tuple:
    has_place = plot.get("row") is not None and plot.get("col") is not None
    return (0 if has_place else 1, plot.get("row") or 0, plot.get("col") or 0, str(plot["plotId"]))


def drop_submitted(selection: FlightSelection, earlier: set[tuple]) -> None:
    """Moves plots whose fingerprint is in `earlier` to skipped "unchanged"."""
    kept = [(p, s) for p, s in selection.included if labels.fingerprint_key(selection.key(p, s)) not in earlier]
    selection.skipped["unchanged"] += len(selection.included) - len(kept)
    selection.included = kept


def empty_counts() -> dict:
    return {
        "included": {"corrected": 0, "accepted": 0, "total": 0},
        "skipped": dict.fromkeys(labels.SKIP_REASONS, 0),
        "split": {"train": 0, "test": 0},
    }


def add_counts(total: dict, part: dict) -> None:
    for group in ("included", "skipped", "split"):
        for name, value in part[group].items():
            total[group][name] = total[group].get(name, 0) + value


def selection_counts(selection: FlightSelection, site: str) -> dict:
    """Included by source, skipped by reason, and test against train."""
    counts = empty_counts()
    counts["skipped"].update(selection.skipped)
    trial_id = selection.flight.get("trialId") or ""
    for plot, source in selection.included:
        counts["included"][source] += 1
        counts["included"]["total"] += 1
        counts["split"][labels.split_of(site, trial_id, plot["plotId"])] += 1
    return counts


# ---------------------------------------------------------------------------
# the job
# ---------------------------------------------------------------------------
def build_label_set(set_id: str, repo: Repo, store: ObjectStore, *, source_dir: str | None = None) -> dict:
    """Builds one label set recorded as queued and records the outcome on it.
    Returns the record. Never raises for a bad set."""
    from .settings import settings

    record = repo.get_label_set_unscoped(set_id)
    if not record:
        raise LookupError(f"No label set '{set_id}'.")
    if record.get("status") not in WORKING_STATES:
        log.info("label set %s is %s; nothing to do", set_id, record.get("status"))
        return record
    started = {"status": "running", "startedAt": utcnow(), "error": None}
    repo.update_label_set(set_id, started)
    record.update(started)
    source_dir = source_dir if source_dir is not None else settings.INGEST_SOURCE_DIR
    try:
        fields = _build(record, repo, store, source_dir)
        fields.update(status="complete", finishedAt=utcnow(), error=None)
        repo.update_label_set(set_id, fields)
        record.update(fields)
        log.info("label set %s: complete, %s plots", set_id, fields["counts"]["total"]["included"]["total"])
        return record
    except LabelSetError as exc:
        log.warning("label set %s failed: %s", set_id, exc)
        message = str(exc)
    except Exception:
        log.exception("label set %s crashed", set_id)
        message = CRASHED
    failed = {"status": "failed", "finishedAt": utcnow(), "error": message}
    repo.update_label_set(set_id, failed)
    record.update(failed)
    return record


def _build(record: dict, repo: Repo, store: ObjectStore, source_dir: str | None) -> dict:
    account_id, trial_id, set_id = record["accountId"], record["trialId"], record["id"]
    trial = repo.get_trial(account_id, trial_id)
    if not trial:
        raise LabelSetError("The trial of this label set no longer exists.")
    site = trial.get("site") or ""
    submission = record.get("kind") == "submission"
    earlier_fingerprints: set[tuple] = set()
    earlier_masks: set[tuple] = set()
    if submission:
        earlier = submitted_keys(store, counting_submissions(repo, account_id, trial_id, before=record))
        earlier_fingerprints = {labels.fingerprint_key(k) for k in earlier}
        earlier_masks = {k for k in map(labels.mask_key, earlier) if k}

    prefix = folder(account_id, set_id)
    total = empty_counts()
    flights_out: list[dict] = []
    rows: list[dict] = []
    final_keys: list[dict] = []
    taken: set[str] = set()

    with tempfile.TemporaryDirectory(prefix="labels-") as tmp:
        work = Path(tmp)
        out = work / "set"
        (out / "images").mkdir(parents=True)
        (out / "masks").mkdir()
        for flight_id in record.get("flightIds") or []:
            flight = repo.get_flight_unscoped(flight_id)
            if not flight or flight.get("accountId") != account_id or flight.get("trialId") != trial_id:
                flights_out.append({"flightId": flight_id, "reason": "This flight no longer exists.", "counts": empty_counts()})
                continue
            selection = select_flight(flight, repo, store)
            entry: dict[str, Any] = {"flightId": flight_id, "flightDate": flight.get("flightDate")}
            if selection.result is None:
                entry.update(reason=selection.reason, counts=empty_counts())
                flights_out.append(entry)
                continue
            if submission:
                drop_submitted(selection, earlier_fingerprints)
            written = _write_flight(selection, site, account_id, trial_id, out, work, store, source_dir, earlier_masks, taken)
            for row, key in written:
                rows.append(row)
                final_keys.append(key)
            counts = selection_counts(selection, site)
            add_counts(total, counts)
            model = selection.result.get("model") or {}
            entry.update(resultVersion=selection.result["version"], modelId=model.get("id"), counts=counts)
            flights_out.append(entry)

        if not rows:
            raise LabelSetError(NOTHING_CHANGED if submission and total["skipped"]["unchanged"] else EMPTY)

        manifest = io.StringIO()
        writer = csv.DictWriter(manifest, fieldnames=labels.MANIFEST_COLUMNS, lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)
        (out / "manifest.csv").write_text(manifest.getvalue(), encoding="utf-8")
        info = {
            "id": set_id,
            "kind": record.get("kind"),
            "trialId": trial_id,
            "site": site,
            "createdAt": utcnow(),
            "counts": total,
            "flights": flights_out,
            "resultVersions": {f["flightId"]: f["resultVersion"] for f in flights_out if "resultVersion" in f},
            "modelIds": sorted({f["modelId"] for f in flights_out if f.get("modelId")}),
            "format": {
                "image": "RGBA uint8 GeoTIFF; alpha 255 inside the plot where the orthophoto has data",
                "mask": "PNG, mode L, 255 canopy, 0 not canopy; the same size as the image",
            },
            "software": _software(),
        }
        if submission:
            info["target"] = record.get("target")
        (out / "labelset.json").write_text(json.dumps(info, indent=2), encoding="utf-8")

        zip_path = work / "labels.zip"
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
            for name in ("manifest.csv", "labelset.json"):
                z.write(out / name, name)
            for row in rows:
                z.write(out / row["image"], row["image"])
                z.write(out / row["mask"], row["mask"])

        for row in rows:
            _put_file(store, prefix + row["image"], out / row["image"], "image/tiff")
            _put_file(store, prefix + row["mask"], out / row["mask"], "image/png")
        files = {
            **(record.get("files") or {}),
            "manifest": prefix + "manifest.csv",
            "labelset": prefix + "labelset.json",
            "zip": prefix + "labels.zip",
        }
        _put_file(store, files["manifest"], out / "manifest.csv", "text/csv")
        _put_file(store, files["labelset"], out / "labelset.json", "application/json")
        _put_file(store, files["zip"], zip_path, "application/zip")
    if submission:
        files["plotKeys"] = plot_keys_key(account_id, set_id)
        write_plot_keys(store, files["plotKeys"], final_keys)  # replaces the keys the API planned
    return {"counts": {"total": total, "flights": flights_out}, "files": files}


def _put_file(store: ObjectStore, key: str, path: Path, content_type: str) -> None:
    with path.open("rb") as f:
        store.put(key, f, content_type=content_type)


def _software() -> dict:
    import sys

    versions = {"python": sys.version.split()[0]}
    for name in ("numpy", "rasterio", "PIL", "geopandas", "shapely"):
        module = sys.modules.get(name)
        if module is not None:
            versions[name] = getattr(module, "__version__", "?")
    return versions


def _write_flight(
    selection: FlightSelection,
    site: str,
    account_id: str,
    trial_id: str,
    out: Path,
    work: Path,
    store: ObjectStore,
    source_dir: str | None,
    earlier_masks: set[tuple],
    taken: set[str],
) -> list[tuple[dict, dict]]:
    """Writes the image and mask of each included plot of one flight. Plots
    whose mask was already submitted move to skipped "unchanged". Returns
    (manifest row, plot key) for each plot written."""
    if not selection.included:
        return []
    import rasterio
    from affine import Affine
    from rasterio.features import rasterize
    from rasterio.windows import Window

    from .pipeline.detect import FieldReader, field_grid
    from .pipeline.grid import GridError, read_plots
    from .process import _local, _plot_grid

    flight, result = selection.flight, selection.result
    flight_id = flight["id"]
    cog = (flight.get("ingest") or {}).get("cog") or {}
    if not cog.get("key"):
        raise LabelSetError(f"The flight of {flight.get('flightDate') or flight_id} has no map copy any more.")
    folder_ = work / flight_id
    folder_.mkdir()
    date = flight.get("flightDate") or ""
    version = result["version"]
    model_id = (result.get("model") or {}).get("id")
    gsd_cm = (result.get("model") or {}).get("gsd_cm")
    result_settings = result.get("settings") or {}
    written: list[tuple[dict, dict]] = []
    kept: list[tuple[dict, str]] = []

    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR"):
        shp = _plot_grid(store, flight, folder_)
        cog_path = _local(store, cog["key"], "cog.tif", folder_, source_dir)
        assignment_path = _local(store, result["files"]["assignment"], "assignment.tif", folder_, None)
        with rasterio.open(cog_path) as src, rasterio.open(assignment_path) as assignment:
            b = src.bounds
            try:
                grid = read_plots(
                    shp,
                    src.crs,
                    mapping=result_settings.get("mapping") or None,
                    offset=result_settings.get("offset"),
                    centre=((b.left + b.right) / 2, (b.bottom + b.top) / 2),
                )
            except GridError as exc:
                raise LabelSetError(f"The plot grid of {date or flight_id} could not be read: {exc}") from exc
            field_ = field_grid(src, grid.bounds, model_gsd_cm=gsd_cm)
            # The chips are read from the orthophoto on the same grid the result
            # was made on. If that grid cannot be made again, the masks would
            # not line up with the image, so stop.
            same = (
                field_.width == assignment.width
                and field_.height == assignment.height
                and all(abs(p - q) < 1e-6 for p, q in zip(list(field_.transform)[:6], list(assignment.transform)[:6]))
            )
            if not same:
                raise LabelSetError(
                    f"The result of {date or flight_id} (version {version}) does not line up with its orthophoto any more. Process the flight again."
                )
            geometry = {p.plot_id: p.geometry for p in grid.plots}
            reader_window, k = field_.window, field_.factor
            for plot, source in selection.included:
                shape = geometry.get(plot["plotId"])
                if shape is None:
                    raise LabelSetError(f"Plot {plot['plotId']} of {date or flight_id} is not in the flight's plot grid any more.")
                box = labels.pixel_box(shape.bounds, field_.transform, field_.width, field_.height)
                if box is None:
                    raise LabelSetError(f"Plot {plot['plotId']} of {date or flight_id} is outside the field.")
                x0, y0, x1, y1 = box
                w, h = x1 - x0, y1 - y0
                chip_transform = field_.transform @ Affine.translation(x0, y0)
                chip_grid = replace(
                    field_,
                    transform=chip_transform,
                    width=w,
                    height=h,
                    window=Window(reader_window.col_off + x0 * k, reader_window.row_off + y0 * k, w * k, h * k),
                )
                rgb, valid = FieldReader(src, chip_grid).read(0, h)
                inside = rasterize([(shape, 1)], out_shape=(h, w), transform=chip_transform, fill=0, dtype="uint8") > 0
                owned = assignment.read(1, window=Window(x0, y0, w, h))
                mask = labels.canopy_mask(owned, inside)
                digest = labels.mask_hash(mask)
                if (flight_id, plot["plotId"], digest) in earlier_masks:
                    selection.skipped["unchanged"] += 1
                    continue
                kept.append((plot, source))
                name = labels.unique_stem(
                    labels.stem(row=plot.get("row"), col=plot.get("col"), plot_id=plot["plotId"], genotype=plot.get("genotype"), site=site, date=date),
                    taken,
                )
                image_name, mask_name = f"images/{name}.tif", f"masks/{name}_mask.png"
                _write_image(out / image_name, rgb, labels.chip_alpha(inside, valid), chip_transform, field_.crs)
                _write_mask(out / mask_name, mask)
                key = {**selection.key(plot, source), "maskSha256": digest}
                row = labels.manifest_row(
                    stem=name,
                    image=image_name,
                    mask=mask_name,
                    trialId=trial_id,
                    flightId=flight_id,
                    flightDate=date,
                    site=site,
                    plotId=plot["plotId"],
                    row=plot.get("row"),
                    col=plot.get("col"),
                    genotype=plot.get("genotype"),
                    labelSource=source,
                    split=labels.split_of(site, trial_id, plot["plotId"]),
                    resultVersion=version,
                    modelId=model_id,
                    accountId=account_id,
                    maskSha256=digest,
                )
                written.append((row, key))
    selection.included = kept
    return written


def _write_image(path: Path, rgb: np.ndarray, alpha: np.ndarray, transform: Any, crs: Any) -> None:
    """RGBA uint8 GeoTIFF, striped (not tiled), so PIL reads it as the trainer does."""
    import rasterio
    from rasterio.enums import ColorInterp

    h, w = alpha.shape
    with rasterio.open(
        path, "w", driver="GTiff", height=h, width=w, count=4, dtype="uint8", crs=crs, transform=transform, compress="deflate", photometric="RGB", alpha="UNASSOCIATED"
    ) as dst:
        dst.write(np.transpose(rgb, (2, 0, 1)), [1, 2, 3])
        dst.write(alpha, 4)
        dst.colorinterp = [ColorInterp.red, ColorInterp.green, ColorInterp.blue, ColorInterp.alpha]


def _write_mask(path: Path, mask: np.ndarray) -> None:
    from PIL import Image

    Image.fromarray(np.ascontiguousarray(mask, dtype=np.uint8)).save(path)  # 2-D uint8 is mode L
