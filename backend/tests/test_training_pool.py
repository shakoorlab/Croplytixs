"""
The training pool (app/training/pool.py): approved sets only, missing files,
one label per plot, the split, the cap on accepted plots and the weights.
No images, no PyTorch: the chips here are placeholder bytes.
"""

from __future__ import annotations

import csv
import io

import numpy as np
import pytest

from app import labels, labelsets
from app.training import pool as pool_module
from app.training.pool import ACCEPTED_ONLY, CHIPS_MISSING, FILES_MISSING, PoolPlot, TrainingPoolError, build_pool, epoch_sample

ACCOUNT = "acct-1"
TRIAL = "godet-yam-2026"


def plot_ids(split, n, site="Godet", trial=TRIAL):
    """The first n plot ids that labels.split_of puts in `split`."""
    out, i = [], 0
    while len(out) < n:
        i += 1
        if labels.split_of(site, trial, str(i)) == split:
            out.append(str(i))
    return out


def row(plot_id, source="accepted", *, site="Godet", trial=TRIAL, flight="flt_a", date="2026-08-20", split=None):
    """One manifest row, as the label-set job writes it. `split` defaults to
    the stored value the job would have written under the old, dated rule."""
    stem = f"p{plot_id}_{flight}"
    return labels.manifest_row(
        stem=stem,
        image=f"images/{stem}.tif",
        mask=f"masks/{stem}_mask.png",
        trialId=trial,
        flightId=flight,
        flightDate=date,
        site=site,
        plotId=str(plot_id),
        row=1,
        col=int(plot_id) if str(plot_id).isdigit() else 1,
        genotype="A",
        labelSource=source,
        split=split or "train",
        resultVersion=1,
        modelId="yam-canopy-unet-v1",
        accountId=ACCOUNT,
    )


def placeholder_chip(store, prefix, r):
    store.put(prefix + r["image"], io.BytesIO(b"tif"))
    store.put(prefix + r["mask"], io.BytesIO(b"png"))


def add_set(
    repo,
    store,
    set_id,
    rows,
    *,
    review="approved",
    status="complete",
    approved_at="2026-09-01T00:00:00+00:00",
    created_at="2026-08-30T00:00:00+00:00",
    target=labelsets.SUBMISSION_TARGET,
    kind="submission",
    account=ACCOUNT,
    missing=(),
    write_chip=placeholder_chip,
):
    """A submission with its manifest and chips in the bucket. `missing` names
    files (relative to the set's folder) to leave out."""
    prefix = labelsets.folder(account, set_id)
    text = io.StringIO()
    writer = csv.DictWriter(text, fieldnames=labels.MANIFEST_COLUMNS, lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    if "manifest.csv" not in missing:
        store.put(prefix + "manifest.csv", io.BytesIO(text.getvalue().encode()))
    for r in rows:
        write_chip(store, prefix, r)
    for name in missing:
        if name != "manifest.csv":
            store.delete(prefix + name)
    repo.create_label_set(
        {
            "id": set_id,
            "accountId": account,
            "trialId": TRIAL,
            "kind": kind,
            "status": status,
            "target": target,
            "files": {"manifest": prefix + "manifest.csv"},
            "createdAt": created_at,
            "startedAt": created_at,
            "review": {"state": review, "at": approved_at},
        }
    )
    return set_id


def make_pool(repo, store, weight=2.0, share=0.5):
    return build_pool(repo, store, corrected_weight=weight, accepted_max_share=share)


# ---- which sets ----------------------------------------------------------------------
def test_only_complete_approved_submissions_to_global_are_used(repo, store):
    train = plot_ids("train", 7)
    add_set(repo, store, "ls_ok", [row(train[0], "corrected")])
    add_set(repo, store, "ls_pending", [row(train[1])], review="pending")
    add_set(repo, store, "ls_denied", [row(train[2])], review="denied")
    add_set(repo, store, "ls_revoked", [row(train[6])], review="revoked")
    add_set(repo, store, "ls_failed", [row(train[3])], status="failed")
    add_set(repo, store, "ls_other", [row(train[4])], target="another-model")
    add_set(repo, store, "ls_export", [row(train[5])], kind="export")
    pool = make_pool(repo, store)
    assert pool.set_ids == ["ls_ok"]
    assert [p.row["plotId"] for p in pool.train] == [train[0]]


def test_a_set_with_missing_files_is_skipped_and_counted(repo, store):
    train = plot_ids("train", 3)
    add_set(repo, store, "ls_ok", [row(train[0], "corrected")])
    add_set(repo, store, "ls_gone", [row(train[1])], missing=("manifest.csv",))
    gone = row(train[2])
    add_set(repo, store, "ls_half", [gone], missing=(gone["mask"],))
    pool = make_pool(repo, store)
    assert pool.set_ids == ["ls_ok"]
    assert sorted(pool.skipped_sets, key=lambda s: s["setId"]) == [
        {"setId": "ls_gone", "reason": FILES_MISSING},
        {"setId": "ls_half", "reason": CHIPS_MISSING},
    ]
    assert pool.counts()["skippedSets"] == pool.skipped_sets


# ---- one label per plot ----------------------------------------------------------------
def test_the_label_from_the_most_recently_approved_set_wins(repo, store):
    plot = plot_ids("train", 1)[0]
    # made first, approved last: its label wins
    add_set(repo, store, "ls_old", [row(plot, "accepted")], created_at="2026-09-01T00:00:00+00:00", approved_at="2026-09-10T00:00:00+00:00")
    add_set(repo, store, "ls_new", [row(plot, "corrected")], created_at="2026-09-05T00:00:00+00:00", approved_at="2026-09-06T00:00:00+00:00")
    pool = make_pool(repo, store)
    assert [(p.set_id, p.source) for p in pool.train] == [("ls_old", "accepted")]
    assert pool.replaced == 1
    assert pool.set_ids == ["ls_old"], "a set none of whose plots is used is not listed"


# ---- the split ---------------------------------------------------------------------------
def test_the_split_is_worked_out_again_and_the_stored_column_is_ignored(repo, store):
    train, test = plot_ids("train", 2), plot_ids("test", 2)
    rows = [row(train[0], "corrected", split="test"), row(train[1], split="test"), row(test[0], split="train"), row(test[1], split="train")]
    add_set(repo, store, "ls_1", rows)
    pool = make_pool(repo, store)
    assert sorted(p.row["plotId"] for p in pool.train) == sorted(train)
    assert sorted(p.row["plotId"] for p in pool.test) == sorted(test)


def test_the_same_plot_on_two_dates_is_always_in_the_same_group(repo, store):
    ids = [str(n) for n in range(1, 41)]
    rows = [row(i, "corrected", flight="flt_aug", date="2026-08-20") for i in ids]
    rows += [row(i, "accepted", flight="flt_oct", date="2026-10-15") for i in ids]
    add_set(repo, store, "ls_1", rows)
    pool = make_pool(repo, store)
    group = {}
    for p in pool.train + pool.test:
        group.setdefault(p.row["plotId"], set()).add(p.split)
    assert len(pool.train) + len(pool.test) == 80, "two dates are two labels"
    assert all(len(splits) == 1 for splits in group.values())
    assert pool.test, "about one plot in five is a test plot"


# ---- weights, counts and errors ------------------------------------------------------------
def test_weights_follow_the_source(repo, store):
    train = plot_ids("train", 2)
    add_set(repo, store, "ls_1", [row(train[0], "corrected"), row(train[1], "accepted")])
    weights = {p.source: p.weight for p in make_pool(repo, store, weight=2.5).train}
    assert weights == {"corrected": 2.5, "accepted": 1.0}


def test_counts_by_split_source_and_site(repo, store):
    godet_train, godet_test = plot_ids("train", 2), plot_ids("test", 1)
    roujol_train = plot_ids("train", 1, site="Roujol", trial="roujol")
    rows = [row(godet_train[0], "corrected"), row(godet_train[1]), row(godet_test[0], "corrected")]
    rows += [row(roujol_train[0], site=" ROUJOL", trial="roujol", flight="flt_r")]
    add_set(repo, store, "ls_1", rows)
    counts = make_pool(repo, store).counts()
    assert counts["train"] == {"corrected": 1, "accepted": 2, "total": 3}
    assert counts["test"] == {"corrected": 1, "accepted": 0, "total": 1}
    assert counts["perEpoch"] == {"corrected": 1, "accepted": 1, "total": 2}
    assert counts["sites"] == [
        {"site": "Godet", "train": {"corrected": 1, "accepted": 1, "total": 2}, "test": {"corrected": 1, "accepted": 0, "total": 1}},
        {"site": "ROUJOL", "train": {"corrected": 0, "accepted": 1, "total": 1}, "test": {"corrected": 0, "accepted": 0, "total": 0}},
    ]


def test_no_training_plot_is_an_error(repo, store):
    with pytest.raises(TrainingPoolError, match="no approved plots to train on"):
        make_pool(repo, store)
    add_set(repo, store, "ls_test_only", [row(plot_ids("test", 1)[0], "corrected")])
    with pytest.raises(TrainingPoolError):
        make_pool(repo, store)


# ---- the cap -----------------------------------------------------------------------------
def pp(name, source):
    return PoolPlot(name=name, set_id="ls", row={}, image_key="", mask_key="", site="Godet", source=source, split="train", weight=1.0)


TRAIN = [pp(f"c{i}", "corrected") for i in range(3)] + [pp(f"a{i}", "accepted") for i in range(10)]


def sources(plots):
    return sum(p.source == "corrected" for p in plots), sum(p.source == "accepted" for p in plots)


def test_with_corrected_plots_accepted_are_capped_and_resampled_each_epoch():
    rng = np.random.default_rng(42)
    epochs = [epoch_sample(TRAIN, 0.5, rng) for _ in range(6)]
    assert all(sources(e) == (3, 3) for e in epochs)
    assert len({tuple(p.name for p in e) for e in epochs}) > 1, "a new sample each epoch"
    again = np.random.default_rng(42)
    assert [[p.name for p in epoch_sample(TRAIN, 0.5, again)] for _ in range(6)] == [[p.name for p in e] for e in epochs], "same seed, same epochs"


@pytest.mark.parametrize("share,accepted", [(0.25, 1), (0.5, 3), (0.75, 9), (1.0, 10), (0.0, 0)])
def test_the_share_sets_how_many_accepted_plots_an_epoch_uses(share, accepted):
    assert sources(epoch_sample(TRAIN, share, np.random.default_rng(0))) == (3, accepted)
    assert pool_module.accepted_per_epoch(TRAIN, share) == accepted


def test_with_no_corrected_plot_every_accepted_plot_trains_with_a_warning(repo, store):
    add_set(repo, store, "ls_1", [row(i) for i in plot_ids("train", 4)])
    pool = make_pool(repo, store)
    assert pool.warnings == [ACCEPTED_ONLY]
    assert sources(epoch_sample(pool.train, 0.5, np.random.default_rng(0))) == (0, 4)
    assert pool.counts()["perEpoch"] == {"corrected": 0, "accepted": 4, "total": 4}
