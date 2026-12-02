"""
A reviewer's brush strokes in the watershed (app/pipeline/brush.py): erased
canopy goes to nobody, painted canopy is its plot's wherever the flood would
have sent it, later strokes win, and nothing else changes.
"""

from __future__ import annotations

import math

import numpy as np
import pytest

pytest.importorskip("geopandas")
pytest.importorskip("skimage")
pytest.importorskip("rasterio")

from app.pipeline.assign import WatershedSettings, assign_canopy  # noqa: E402
from app.pipeline.brush import PlotStrokes, Stroke, lay_strokes  # noqa: E402
from tests.test_pipeline import GSD, H, TF, W, disc, grid_plots, label_of  # noqa: E402


def at(col, row):
    """A pixel's centre in map coordinates."""
    return tuple(TF @ (col + 0.5, row + 0.5))


def stroke(mode, width_px, *pixels):
    return Stroke(mode, width_px * GSD, tuple(at(c, r) for c, r in pixels))


def run(prob, *corrections, plots=None):
    return assign_canopy(prob, np.ones((H, W), bool), TF, plots or grid_plots(), WatershedSettings(), list(corrections))


def two_plants():
    """Plants in boxes 1-1 and 1-2, joined by a 2 px vine."""
    prob = np.zeros((H, W), np.uint8)
    disc(prob, 80, 70, 16)
    disc(prob, 140, 70, 16)
    prob[69:71, 80:141] = 255
    return prob


def test_a_dab_is_a_disc_the_brushs_width():
    painted = lay_strokes([PlotStrokes("1-1", (stroke("add", 20, (80, 70)),))], {"1-1": 1}, TF, (H, W))
    assert painted.claim[70, 80] == 1 and (painted.claim == 1).sum() == pytest.approx(math.pi * 10**2, rel=0.05)
    assert not painted.erase.any()


def test_erased_canopy_goes_to_no_plot():
    prob = two_plants()
    before = run(prob)
    a = label_of(before, "1-1")
    after = run(prob, PlotStrokes("1-1", (stroke("erase", 14, (70, 62), (70, 78)),)))
    assert not after.canopy[70, 70] and after.regions[70, 70] == 0
    assert 0 < after.region_px[a] < before.region_px[a]
    assert after.box_canopy_px[a] < before.box_canopy_px[a]
    b = label_of(after, "1-2")
    assert after.region_px[b] == before.region_px[b]  # the other plant is untouched


def test_painted_canopy_is_its_plots_even_where_a_neighbour_had_it():
    prob = two_plants()
    before = run(prob)
    a, b = label_of(before, "1-1"), label_of(before, "1-2")
    assert before.regions[70, 135] == b
    after = run(prob, PlotStrokes("1-1", (stroke("add", 8, (128, 70), (138, 70)),)))
    assert after.regions[70, 135] == a  # painted for 1-1, inside 1-2's plant
    assert after.region_px[a] > before.region_px[a] and after.region_px[b] < before.region_px[b]


def test_painted_canopy_counts_past_the_reach_limit():
    prob = np.zeros((H, W), np.uint8)
    disc(prob, 200, 130, 12)  # plant in box 2-3
    result = run(prob, PlotStrokes("2-3", (stroke("add", 6, (250, 130), (320, 130)),)))
    k = label_of(result, "2-3")
    assert result.regions[130, 300] == k and result.cut_px[k] == 0


def test_painted_bare_ground_becomes_canopy():
    prob = np.zeros((H, W), np.uint8)  # the model found nothing
    result = run(prob, PlotStrokes("2-2", (stroke("add", 10, (140, 130)),)))
    k = label_of(result, "2-2")
    assert result.canopy[130, 140] and result.regions[130, 140] == k
    assert result.box_canopy_px[k] == pytest.approx(math.pi * 5**2, rel=0.15)


def test_later_strokes_win():
    prob = np.zeros((H, W), np.uint8)
    dab, wipe = stroke("add", 10, (80, 70)), stroke("erase", 10, (80, 70))
    assert run(prob, PlotStrokes("1-1", (dab, wipe))).region_px[1] == 0
    assert run(prob, PlotStrokes("1-1", (wipe, dab))).region_px[1] > 0
    # across plots: the plot corrected later (listed later) wins
    later = run(prob, PlotStrokes("1-1", (dab,)), PlotStrokes("1-2", (stroke("add", 10, (80, 70)),)))
    assert later.regions[70, 80] == label_of(later, "1-2")


def test_strokes_off_the_field_and_for_unreported_plots_are_harmless():
    prob = two_plants()
    before = run(prob)
    far = Stroke("add", 0.1, ((500.0, 500.0), (510.0, 500.0)))
    after = run(prob, PlotStrokes("1-1", (far,)), PlotStrokes("9-9", (stroke("add", 10, (200, 200)),)))
    assert (after.regions == before.regions).all()
