"""
The per-site check (app/training/score.py): the metrics on known masks, the
letterbox undone, the minimum test plots per site, the tolerance, no decision
without a counted site, and the overall means. No PyTorch.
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
    assert by_site["Roujol"]["candidate"] == {"iou": 0.1, "dice": 0.1, "coverMae": 2.0}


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


def test_a_site_with_train_plots_only_is_listed_with_no_scores():
    sites = [
        {"site": "Godet", "train": {"total": 30}, "test": {"total": 20}},
        {"site": "Bouaké", "train": {"total": 8}, "test": {"total": 0}},
    ]
    out = report(rows("Godet", 20, 0.8, 0.7), sites=sites)
    bouake = next(s for s in out["sites"] if s["site"] == "Bouaké")
    assert bouake == {"site": "Bouaké", "trainPlots": 8, "testPlots": 0, "emptyLabelPlots": 0, "counted": False, "candidate": None, "parent": None, "base": None}
    assert next(s for s in out["sites"] if s["site"] == "Godet")["trainPlots"] == 30
