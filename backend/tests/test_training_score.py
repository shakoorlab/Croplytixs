"""
The per-site check (app/training/score.py): the metrics on known masks, the
letterbox undone, the minimum test plots per site, the tolerance, no decision
without a counted site, the overall means and the R² of cover. No PyTorch.
"""

from __future__ import annotations

import numpy as np
import pytest

pytest.importorskip("PIL")

from app.training import score  # noqa: E402
from app.training.train import letterbox  # noqa: E402


# ---- one plot ---------------------------------------------------------------------------
def test_metrics_on_known_masks():
    alpha = np.ones((4, 4), bool)
    alpha[:, 3] = False  # 12 pixels inside the plot
    true = np.zeros((4, 4), bool)
    true[0:2, 0:3] = True  # 6 pixels
    pred = np.zeros((4, 4), bool)
    pred[1:3, 0:4] = True  # 8 pixels, 6 inside the plot; 3 of them on canopy
    m = score.plot_metrics(pred, true, alpha)
    assert m["iou"] == pytest.approx(3 / 9, abs=1e-6)
    assert m["dice"] == pytest.approx(2 * 3 / 12, abs=1e-6)
    assert m["truePct"] == pytest.approx(50.0)
    assert m["predPct"] == pytest.approx(50.0)


def test_no_canopy_anywhere_scores_zero_as_in_the_lab():
    alpha = np.ones((3, 3), bool)
    empty = np.zeros((3, 3), bool)
    m = score.plot_metrics(empty, empty, alpha)
    assert m["iou"] == 0 and m["dice"] == 0 and m["truePct"] == 0 and m["predPct"] == 0


def test_the_letterbox_is_undone_to_the_chips_own_size():
    from PIL import Image

    prob = np.zeros((30, 60), np.float32)
    prob[:, :30] = 1.0  # the left half is canopy
    square, geometry = letterbox((prob * 255).astype(np.uint8), Image.BILINEAR)
    assert geometry == (32, 0, 64, 128)
    native = score.native_probability(square.astype(np.float32) / 255.0, geometry, (30, 60))
    assert native.shape == (30, 60)
    assert (native[:, :28] > 0.5).all() and (native[:, 32:] < 0.5).all()


# ---- sites and the decision ---------------------------------------------------------------------
def metrics(iou, cover_error=0.0):
    return {"iou": iou, "dice": iou, "truePct": 50.0, "predPct": 50.0 + cover_error}


def rows(site, n, candidate, parent, base=None):
    return [
        {"site": site, "siteKey": site.lower(), "candidate": metrics(candidate, 2.0), "parent": metrics(parent, 4.0), "base": metrics(base if base is not None else parent)}
        for _ in range(n)
    ]


def report(all_rows, min_plots=20, tolerance=0.01, sites=None):
    return score.build_report(all_rows, min_test_plots=min_plots, tolerance=tolerance, sites=sites)


def test_a_site_counts_only_with_enough_test_plots():
    out = report(rows("Godet", 20, 0.8, 0.7) + rows("Roujol", 19, 0.1, 0.9))
    by_site = {s["site"]: s for s in out["sites"]}
    assert by_site["Godet"]["counted"] is True and by_site["Roujol"]["counted"] is False
    assert out["countedSites"] == 1
    assert out["passes"] is True, "Roujol is report only, so its drop does not fail the run"
    assert by_site["Roujol"]["candidate"] == {"iou": 0.1, "dice": 0.1, "coverMae": 2.0, "r2": None}


def test_passes_within_the_tolerance_and_fails_beyond_it():
    assert report(rows("Godet", 20, 0.69, 0.70))["passes"] is True, "exactly at the tolerance passes"
    failed = report(rows("Godet", 20, 0.68, 0.70) + rows("Roujol", 20, 0.9, 0.7))
    assert failed["passes"] is False
    assert failed["failingSites"] == ["Godet"]
    assert "Godet" in failed["reason"]


def test_no_decision_without_a_counted_site():
    out = report(rows("Godet", 5, 0.9, 0.1))
    assert out["passes"] is None and out["reason"] == score.NOT_ENOUGH
    assert report([])["passes"] is None


def test_overall_means_weigh_each_site_by_its_test_plots():
    out = report(rows("Godet", 20, 0.8, 0.7) + rows("Roujol", 5, 0.4, 0.5))
    assert out["overall"]["testPlots"] == 25
    assert out["overall"]["candidate"]["iou"] == pytest.approx((20 * 0.8 + 5 * 0.4) / 25, abs=1e-3)
    assert out["overall"]["parent"]["coverMae"] == pytest.approx(4.0)


def cover_rows(site, true, pred):
    """One row per plot with the given true and predicted cover, the same for every role."""
    return [{"site": site, "siteKey": site.lower(), **{role: {"iou": 0.8, "dice": 0.9, "truePct": t, "predPct": p} for role in score.ROLES}} for t, p in zip(true, pred)]


def test_r2_of_cover_on_a_known_set():
    true, pred = [10.0, 20.0, 30.0, 40.0, 50.0], [12.0, 18.0, 33.0, 39.0, 50.0]
    # SS_tot = 400 + 100 + 0 + 100 + 400 = 1000, SS_res = 4 + 4 + 9 + 1 + 0 = 18
    metrics_ = [{"truePct": t, "predPct": p} for t, p in zip(true, pred)]
    assert score.cover_r2(metrics_) == pytest.approx(0.982)
    out = report(cover_rows("Godet", true, pred), min_plots=5)
    assert out["sites"][0]["candidate"]["r2"] == 0.982
    assert out["overall"]["parent"]["r2"] == 0.982 and out["overall"]["base"]["r2"] == 0.982
    worse = score.cover_r2([{"truePct": t, "predPct": 30.0} for t in true])
    assert worse == pytest.approx(0.0), "predicting the mean everywhere scores 0"


def test_r2_is_none_with_too_few_plots_or_no_spread_in_the_true_cover():
    assert score.cover_r2([{"truePct": t, "predPct": t} for t in (10.0, 20.0, 30.0, 40.0)]) is None, "4 plots"
    assert score.cover_r2([{"truePct": 0.1, "predPct": p} for p in (0.0, 5.0, 10.0, 15.0, 20.0)]) is None, "constant true cover"
    out = report(cover_rows("Godet", [10.0, 20.0, 30.0, 40.0], [10.0, 20.0, 30.0, 40.0]), min_plots=1)
    assert out["sites"][0]["candidate"]["r2"] is None and out["overall"]["candidate"]["r2"] is None
    assert out["passes"] is True, "R² does not change the decision"


def test_a_site_with_train_plots_only_is_listed_with_no_scores():
    sites = [
        {"site": "Godet", "train": {"total": 30}, "test": {"total": 20}},
        {"site": "Bouaké", "train": {"total": 8}, "test": {"total": 0}},
    ]
    out = report(rows("Godet", 20, 0.8, 0.7), sites=sites)
    bouake = next(s for s in out["sites"] if s["site"] == "Bouaké")
    assert bouake == {"site": "Bouaké", "trainPlots": 8, "testPlots": 0, "emptyLabelPlots": 0, "counted": False, "candidate": None, "parent": None, "base": None}
    assert next(s for s in out["sites"] if s["site"] == "Godet")["trainPlots"] == 30
