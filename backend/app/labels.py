"""
Label sets: the pure rules. No cloud calls, no files, so tests run them directly.

A label set is plots a person has confirmed, written in the lab's training
format (Modeling/Train in plot-indice-extraction):

    images/<stem>.tif         RGBA uint8 GeoTIFF; alpha 255 inside the plot
    masks/<stem>_mask.png     mode L, 255 canopy, 0 not canopy; same size

The job that writes them is app/labelsets.py. This module decides which plots
go in, what their mask is, what they are called, and whether a test set or the
training set gets them.
"""

from __future__ import annotations

import hashlib
import re
from typing import Any

import numpy as np

from . import corrections

LABEL_SOURCES = ("corrected", "accepted")
# Why a plot is left out. "unchanged" is set by the job's exact duplicate check.
SKIP_REASONS = ("pendingStrokes", "rejected", "notReviewed", "blank", "unchanged")
TEST_PERCENT = 20

MANIFEST_COLUMNS = [
    "stem", "image", "mask", "trialId", "flightId", "flightDate", "site", "plotId", "row", "col", "genotype",
    "labelSource", "split", "resultVersion", "modelId", "accountId", "maskSha256",
]  # fmt: skip


# ---------------------------------------------------------------------------
# which plots
# ---------------------------------------------------------------------------
def select_plots(merged_plots: list[dict], correction_records: list[dict], result: dict | None) -> tuple[list[tuple[dict, str]], dict[str, int]]:
    """The plots that go in, each with its label source, and the count of each
    reason a plot was left out.

    `merged_plots` are a result's plots with the review decisions merged in
    (review.merge). In: accepted plots (accepted with edits too) and plots this
    result measured with a reviewer's brush strokes. Out, in this order:
      - pendingStrokes: strokes saved after this result was made, so its mask
        is not what the reviewer drew
      - rejected
      - blank: a genotype column is mapped and this plot has none (the lab's
        rule: blank boxes are not trained on)
      - notReviewed: the model's "pending" and "passed" plots
    A corrected plot a reviewer then rejected reads as rejected, and is left out.
    """
    applied = corrections.applied_in(result)
    pending = {r["plotId"] for r in correction_records if corrections.is_pending(r, applied)}
    included: list[tuple[dict, str]] = []
    skipped = dict.fromkeys(SKIP_REASONS, 0)
    for plot in merged_plots:
        if plot["plotId"] in pending:
            skipped["pendingStrokes"] += 1
        elif plot.get("qc") == "rejected":
            skipped["rejected"] += 1
        elif plot.get("genotype") == "nan":
            skipped["blank"] += 1
        elif plot.get("corrected"):
            included.append((plot, "corrected"))
        elif plot.get("qc") == "accepted":
            included.append((plot, "accepted"))
        else:
            skipped["notReviewed"] += 1
    return included, skipped


# ---------------------------------------------------------------------------
# image and mask
# ---------------------------------------------------------------------------
def pixel_box(bounds: tuple[float, float, float, float], transform: Any, width: int, height: int) -> tuple[int, int, int, int] | None:
    """The pixels (x0, y0, x1, y1), end exclusive, that cover a polygon's
    bounding box on a north-up grid, clipped to the grid. None if it misses."""
    minx, miny, maxx, maxy = bounds
    a, x_origin, e, y_origin = transform.a, transform.c, transform.e, transform.f
    x0 = int(np.floor((minx - x_origin) / a))
    x1 = int(np.ceil((maxx - x_origin) / a))
    y0 = int(np.floor((maxy - y_origin) / e))  # e < 0: the top edge is the larger y
    y1 = int(np.ceil((miny - y_origin) / e))
    x0, y0, x1, y1 = max(0, x0), max(0, y0), min(width, x1), min(height, y1)
    if x1 <= x0 or y1 <= y0:
        return None
    return x0, y0, x1, y1


def canopy_mask(assignment: np.ndarray, inside: np.ndarray) -> np.ndarray:
    """The training mask for one plot: 255 where there is canopy inside the
    plot's polygon, 0 everywhere else.

    Canopy means any non-zero value in assignment.tif: this plot's canopy, a
    neighbour's, or canopy that reached no plot (NO_PLOT). The mask says what
    is canopy, not whose it is. The model learns to find canopy; which plot
    owns it is the watershed's job, later. So a neighbour's leaves that reach
    into this polygon are still canopy here."""
    return np.where(inside & (assignment != 0), 255, 0).astype(np.uint8)


def chip_alpha(inside: np.ndarray, valid: np.ndarray) -> np.ndarray:
    """The image's alpha: 255 inside the polygon where the orthophoto has data,
    0 elsewhere. The trainer uses alpha as the area to learn from, so pixels
    with no data (black) never teach it that black is not canopy."""
    return np.where(inside & valid, 255, 0).astype(np.uint8)


def mask_hash(mask: np.ndarray) -> str:
    """SHA-256 of the mask's pixels and its shape: the same mask, the same hash."""
    h = hashlib.sha256(f"{mask.shape[0]}x{mask.shape[1]}:".encode())
    h.update(np.ascontiguousarray(mask, dtype=np.uint8).tobytes())
    return h.hexdigest()


# ---------------------------------------------------------------------------
# names and split
# ---------------------------------------------------------------------------
_UNSAFE = re.compile(r"[^A-Za-z0-9.-]+")


def safe_part(text: Any) -> str:
    """One part of a stem: anything but letters, digits, "." and "-" becomes "-".
    "_" too, because it separates the parts."""
    cleaned = _UNSAFE.sub("-", str(text if text is not None else "")).strip("-")
    return cleaned or "na"


def short_date(date: str) -> str:
    """YYYY-MM-DD as MM-DD-YY, as the lab's clip names have it."""
    return f"{date[5:7]}-{date[8:10]}-{date[2:4]}" if len(date or "") >= 10 else safe_part(date)


def stem(*, row: int | None, col: int | None, plot_id: str, genotype: str | None, site: str, date: str) -> str:
    """r<row>_c<col>_<genotype>_<site>_<MM-DD-YY>, or <plotId>_... without a
    row and column. A plot with no genotype column mapped is named "na"."""
    ident = f"r{row}_c{col}" if row is not None and col is not None else safe_part(plot_id)
    return "_".join([ident, safe_part(genotype), safe_part(site), short_date(date)])


def unique_stem(name: str, taken: set[str]) -> str:
    """`name`, or name-2, name-3 … when the set already has it. Adds the result to `taken`."""
    candidate, n = name, 1
    while candidate in taken:
        n += 1
        candidate = f"{name}-{n}"
    taken.add(candidate)
    return candidate


def split_of(site: str, trial_id: str, plot_id: str) -> str:
    """"test" for about one plot in five, "train" for the rest. Decided by the
    plot alone (site, trial, plot id), so a plot keeps its split in every set.

    The date is not part of the key, so a plot is in the same group on every
    flight of its trial. The same plant on two dates must not be in both train
    and test, or the per-site check (app/training/score.py) is too optimistic."""
    key = f"{(site or '').strip().lower()}|{trial_id}|{plot_id}"
    number = int(hashlib.sha256(key.encode()).hexdigest()[:8], 16)
    return "test" if number % 100 < TEST_PERCENT else "train"


# ---------------------------------------------------------------------------
# what was submitted
# ---------------------------------------------------------------------------
def plot_fingerprint(flight_id: str, plot_id: str, result_version: int, label_source: str, revision: int | None) -> dict:
    """What a plot's label was made from. Two labels with the same fingerprint
    are the same label; the job's mask hash then catches the rest."""
    return {"flightId": flight_id, "plotId": plot_id, "resultVersion": result_version, "labelSource": label_source, "revision": revision}


def fingerprint_key(key: dict) -> tuple:
    return (key["flightId"], key["plotId"], key["resultVersion"], key["labelSource"], key.get("revision"))


def mask_key(key: dict) -> tuple | None:
    return (key["flightId"], key["plotId"], key["maskSha256"]) if key.get("maskSha256") else None


def compare_keys(planned: list[dict], earlier: list[dict]) -> dict[str, int]:
    """How planned plots stand against earlier submissions: `alreadySubmitted`
    (same fingerprint), `changed` (the plot was submitted, from another
    version, source or revision), `new` (never submitted)."""
    seen = {fingerprint_key(k) for k in earlier}
    plots = {(k["flightId"], k["plotId"]) for k in earlier}
    counts = {"new": 0, "changed": 0, "alreadySubmitted": 0}
    for key in planned:
        if fingerprint_key(key) in seen:
            counts["alreadySubmitted"] += 1
        elif (key["flightId"], key["plotId"]) in plots:
            counts["changed"] += 1
        else:
            counts["new"] += 1
    return counts


def manifest_row(**fields: Any) -> dict:
    """One manifest line, in MANIFEST_COLUMNS order; missing values are empty."""
    return {column: "" if fields.get(column) is None else fields[column] for column in MANIFEST_COLUMNS}
