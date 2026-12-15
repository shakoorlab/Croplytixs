"""
The training pool: which approved plots train, which only score, and how much
each one counts.

It reads records, the bucket's file lists and the sets' manifests. It reads no
image and needs no PyTorch, so the API can check the pool before it starts a run.

The rules:
  - Only approved submissions that are complete and target the Global model.
    A set whose files are missing (for example, its trial was deleted) is
    skipped and counted.
  - One label per plot, by (trialId, flightId, plotId). The label from the most
    recently approved set wins.
  - The split is worked out again from each row (labels.split_of on site,
    trialId and plotId). The set's own split column is not used, so sets made
    before the split rule changed follow the current rule too.
  - "train" plots train. "test" plots only score.
  - Each epoch uses every corrected plot. Accepted plots are at most
    TRAIN_ACCEPTED_MAX_SHARE of the epoch, sampled again each epoch. With no
    corrected plot, every accepted plot trains, with a warning.
  - A corrected plot's weight is TRAIN_CORRECTED_WEIGHT; an accepted plot's is 1.
"""

from __future__ import annotations

import csv
import io
import math
from dataclasses import dataclass, field

import numpy as np

from .. import labels, labelsets
from ..db import Repo
from ..storage import ObjectStore

NO_TRAINING_PLOTS = "There are no approved plots to train on yet. Approve a submission that has training plots first."
ACCEPTED_ONLY = "accepted only: the labels repeat the model output"
FILES_MISSING = "Its files are missing."
CHIPS_MISSING = "Some of its images or masks are missing."
NO_SITE = "(no site)"


class TrainingPoolError(Exception):
    """The pool cannot make a run, said so the Model manager can act on it."""


def site_key(site: str | None) -> str:
    """Sites are compared trimmed and in lower case, as labels.split_of does."""
    return (site or "").strip().lower()


@dataclass(frozen=True)
class PoolPlot:
    name: str  # the chip's stem in the run's snapshot, unique in the run
    set_id: str
    row: dict  # the manifest row, as the label-set job wrote it
    image_key: str
    mask_key: str
    site: str  # as written, trimmed; NO_SITE when empty
    source: str  # corrected | accepted
    split: str  # train | test, from labels.split_of
    weight: float

    @property
    def key(self) -> tuple:
        return (self.row.get("trialId"), self.row.get("flightId"), self.row.get("plotId"))

    @property
    def site_key(self) -> str:
        return site_key(self.site if self.site != NO_SITE else "")


@dataclass
class Pool:
    train: list[PoolPlot]
    test: list[PoolPlot]
    set_ids: list[str]  # the sets used, newest approval first
    skipped_sets: list[dict] = field(default_factory=list)  # {"setId", "reason"}
    replaced: int = 0  # labels a more recently approved set replaced
    accepted_max_share: float = 0.5
    warnings: list[str] = field(default_factory=list)

    def counts(self) -> dict:
        """Plots by split and source, per site, per epoch, and the sets used or skipped."""
        sites: dict[str, dict] = {}
        for plot in self.train + self.test:
            entry = sites.setdefault(plot.site_key, {"site": plot.site, "train": _by_source([]), "test": _by_source([])})
            entry[plot.split][plot.source] += 1
            entry[plot.split]["total"] += 1
        corrected = sum(1 for p in self.train if p.source == "corrected")
        accepted = accepted_per_epoch(self.train, self.accepted_max_share)
        return {
            "sets": len(self.set_ids),
            "skippedSets": list(self.skipped_sets),
            "replaced": self.replaced,
            "train": _by_source(self.train),
            "test": _by_source(self.test),
            "perEpoch": {"corrected": corrected, "accepted": accepted, "total": corrected + accepted},
            "sites": sorted(sites.values(), key=lambda s: s["site"].lower()),
        }


def _by_source(plots: list[PoolPlot]) -> dict:
    out = {"corrected": 0, "accepted": 0, "total": len(plots)}
    for plot in plots:
        out[plot.source] += 1
    return out


# ---------------------------------------------------------------------------
# sets and their files
# ---------------------------------------------------------------------------
def _approved_at(record: dict) -> str:
    return (record.get("review") or {}).get("at") or record.get("createdAt") or ""


def approved_sets(repo: Repo) -> list[dict]:
    """Approved submissions to the Global model that are complete, newest approval first."""
    records = [labelsets.settled(r) for r in repo.list_submissions("approved")]
    records = [r for r in records if r.get("status") == "complete" and r.get("target") == labelsets.SUBMISSION_TARGET]
    return sorted(records, key=_approved_at, reverse=True)


def read_manifest(store: ObjectStore, key: str) -> list[dict]:
    text = b"".join(store.open(key)).decode("utf-8")
    return list(csv.DictReader(io.StringIO(text)))


def set_rows(record: dict, store: ObjectStore) -> tuple[list[dict], str | None]:
    """The set's manifest rows, or why the set cannot be used. One file listing
    per set: if the manifest, or any image or mask it names, is missing, the
    whole set is skipped."""
    prefix = labelsets.folder(record["accountId"], record["id"])
    present = set(store.list_keys(prefix))
    manifest = (record.get("files") or {}).get("manifest") or prefix + "manifest.csv"
    if manifest not in present:
        return [], FILES_MISSING
    rows = read_manifest(store, manifest)
    for row in rows:
        if prefix + (row.get("image") or "") not in present or prefix + (row.get("mask") or "") not in present:
            return [], CHIPS_MISSING
    return rows, None


# ---------------------------------------------------------------------------
# the pool
# ---------------------------------------------------------------------------
def build_pool(repo: Repo, store: ObjectStore, *, corrected_weight: float, accepted_max_share: float) -> Pool:
    """The train and test plots of every approved submission. Raises
    TrainingPoolError when there is no plot to train on."""
    seen: set[tuple] = set()
    taken: set[str] = set()
    train: list[PoolPlot] = []
    test: list[PoolPlot] = []
    used: list[str] = []
    skipped: list[dict] = []
    replaced = 0
    for record in approved_sets(repo):
        rows, reason = set_rows(record, store)
        if reason:
            skipped.append({"setId": record["id"], "reason": reason})
            continue
        prefix = labelsets.folder(record["accountId"], record["id"])
        kept = 0
        for row in rows:
            source = row.get("labelSource")
            if source not in labels.LABEL_SOURCES:
                continue
            key = (row.get("trialId"), row.get("flightId"), row.get("plotId"))
            if key in seen:
                replaced += 1  # a more recently approved set has this plot
                continue
            seen.add(key)
            site = (row.get("site") or "").strip()
            split = labels.split_of(site, row.get("trialId") or "", row.get("plotId") or "")
            plot = PoolPlot(
                name=labels.unique_stem(row.get("stem") or "plot", taken),
                set_id=record["id"],
                row=dict(row),
                image_key=prefix + row["image"],
                mask_key=prefix + row["mask"],
                site=site or NO_SITE,
                source=source,
                split=split,
                weight=float(corrected_weight) if source == "corrected" else 1.0,
            )
            (train if split == "train" else test).append(plot)
            kept += 1
        if kept:
            used.append(record["id"])
    if not train:
        raise TrainingPoolError(NO_TRAINING_PLOTS)
    warnings = [] if any(p.source == "corrected" for p in train) else [ACCEPTED_ONLY]
    return Pool(train, test, used, skipped, replaced, accepted_max_share, warnings)


def accepted_per_epoch(train: list[PoolPlot], share: float) -> int:
    """How many accepted plots each epoch uses. With corrected plots, at most
    `share` of the epoch: a / (a + c) <= share. With none, all of them."""
    corrected = sum(1 for p in train if p.source == "corrected")
    accepted = sum(1 for p in train if p.source == "accepted")
    if corrected == 0 or share >= 1:
        return accepted
    if share <= 0:
        return 0
    return min(accepted, math.floor(share * corrected / (1 - share) + 1e-9))


def epoch_sample(train: list[PoolPlot], share: float, rng: np.random.Generator) -> list[PoolPlot]:
    """The plots of one epoch: every corrected plot, and a new sample of the
    accepted ones from `rng`, so the same seed gives the same epochs."""
    corrected = [p for p in train if p.source == "corrected"]
    accepted = [p for p in train if p.source == "accepted"]
    n = accepted_per_epoch(train, share)
    if n >= len(accepted):
        return corrected + accepted
    picked = sorted(rng.choice(len(accepted), size=n, replace=False)) if n else []
    return corrected + [accepted[i] for i in picked]
