"""
The label-set rules (app/labels.py): which plots go in, the mask, the image's
alpha, the names, the split and the fingerprints. No files, no cloud.
"""

from __future__ import annotations

import numpy as np
import pytest
from affine import Affine

from app import labels


def plot(plot_id, qc="pending", **fields):
    return {"plotId": plot_id, "qc": qc, "row": 1, "col": 1, "genotype": "A", **fields}


# ---- which plots ---------------------------------------------------------------
def test_select_plots_takes_accepted_and_corrected_and_counts_every_reason():
    result = {"corrections": {"applied": {"c1": 1, "c2": 1}}}
    plots = [
        plot("a1", "accepted"),
        plot("a2", "accepted", decision={"edited": True}),
        plot("c1", "accepted", corrected={"revision": 1}),
        plot("c2", "rejected", corrected={"revision": 1}),  # corrected, then rejected
        plot("p1", "accepted", corrected={"revision": 1}),  # strokes changed since the run
        plot("r1", "rejected"),
        plot("n1", "pending"),
        plot("n2", "passed"),
        plot("b1", "accepted", genotype="nan"),
    ]
    records = [{"plotId": "p1", "revision": 2, "strokes": [{}]}, {"plotId": "c1", "revision": 1, "strokes": [{}]}]
    included, skipped = labels.select_plots(plots, records, result)
    assert [(p["plotId"], source) for p, source in included] == [("a1", "accepted"), ("a2", "accepted"), ("c1", "corrected")]
    assert skipped == {"pendingStrokes": 1, "rejected": 2, "notReviewed": 2, "blank": 1, "unchanged": 0}


def test_a_plot_with_no_genotype_column_is_not_blank():
    included, skipped = labels.select_plots([plot("x", "accepted", genotype=None)], [], None)
    assert len(included) == 1 and skipped["blank"] == 0


# ---- image and mask ------------------------------------------------------------
def test_the_mask_is_canopy_inside_the_polygon_whoever_owns_it():
    assignment = np.array([[0, 7, 8, 65535], [7, 7, 0, 65535]], np.uint16)
    inside = np.array([[True, True, True, True], [True, True, True, False]])
    mask = labels.canopy_mask(assignment, inside)
    assert mask.dtype == np.uint8
    assert mask.tolist() == [[0, 255, 255, 255], [255, 255, 0, 0]]


def test_alpha_is_inside_the_polygon_where_there_is_data():
    inside = np.array([[True, True], [False, True]])
    valid = np.array([[True, False], [True, True]])
    assert labels.chip_alpha(inside, valid).tolist() == [[255, 0], [0, 255]]


def test_pixel_box_covers_the_bounds_and_is_clipped_to_the_grid():
    transform = Affine(0.5, 0, 100.0, 0, -0.5, 200.0)  # 0.5 m pixels, top left at (100, 200)
    assert labels.pixel_box((101.0, 197.0, 102.2, 199.0), transform, 20, 20) == (2, 2, 5, 6)
    assert labels.pixel_box((99.0, 190.0, 101.0, 201.0), transform, 20, 20) == (0, 0, 2, 20)
    assert labels.pixel_box((300.0, 0.0, 301.0, 1.0), transform, 20, 20) is None


def test_mask_hash_follows_pixels_and_shape():
    a = np.zeros((2, 3), np.uint8)
    assert labels.mask_hash(a) == labels.mask_hash(a.copy())
    assert labels.mask_hash(a) != labels.mask_hash(np.zeros((3, 2), np.uint8))
    b = a.copy()
    b[0, 0] = 255
    assert labels.mask_hash(a) != labels.mask_hash(b)


# ---- names and split -----------------------------------------------------------
def test_stem_names_the_plot_as_the_lab_does():
    assert labels.stem(row=5, col=8, plot_id="5-8", genotype="224", site="Godet", date="2026-08-20") == "r5_c8_224_Godet_08-20-26"
    assert labels.stem(row=None, col=None, plot_id="P 12", genotype=None, site="Roujol A", date="2024-12-12") == "P-12_na_Roujol-A_12-12-24"
    assert labels.stem(row=1, col=2, plot_id="x", genotype="Kponan_white", site="", date="2026-01-02") == "r1_c2_Kponan-white_na_01-02-26"


def test_unique_stem_numbers_repeats():
    taken: set[str] = set()
    assert [labels.unique_stem("a", taken) for _ in range(3)] == ["a", "a-2", "a-3"]


def test_split_is_about_one_in_five_and_stable():
    tests = sum(labels.split_of("Godet", "godet-yam-2026", str(n)) == "test" for n in range(1000))
    assert 150 <= tests <= 250
    assert labels.split_of(" GODET ", "godet-yam-2026", "7") == labels.split_of("godet", "godet-yam-2026", "7")
    assert labels.split_of("Godet", "godet-yam-2026", "7") in ("test", "train")


def test_split_follows_the_trial_not_the_date():
    import hashlib

    key = "godet|godet-yam-2026|7"
    expected = "test" if int(hashlib.sha256(key.encode()).hexdigest()[:8], 16) % 100 < 20 else "train"
    assert labels.split_of("Godet", "godet-yam-2026", "7") == expected
    # Another trial at the same site is another draw: over many plots, some differ.
    assert any(labels.split_of("Godet", "a", str(n)) != labels.split_of("Godet", "b", str(n)) for n in range(50))


# ---- fingerprints ---------------------------------------------------------------
def test_compare_keys_tells_new_changed_and_already_submitted():
    fp = labels.plot_fingerprint
    earlier = [fp("f1", "1", 1, "accepted", None), {**fp("f1", "2", 1, "corrected", 1), "maskSha256": "abc"}]
    planned = [fp("f1", "1", 1, "accepted", None), fp("f1", "2", 1, "corrected", 2), fp("f1", "3", 1, "accepted", None)]
    assert labels.compare_keys(planned, earlier) == {"new": 1, "changed": 1, "alreadySubmitted": 1}
    assert labels.mask_key(earlier[1]) == ("f1", "2", "abc")
    assert labels.mask_key(earlier[0]) is None


def test_manifest_row_has_every_column_in_order():
    row = labels.manifest_row(stem="s", plotId="1", genotype=None)
    assert list(row) == labels.MANIFEST_COLUMNS
    assert row["stem"] == "s" and row["genotype"] == "" and row["split"] == ""


@pytest.mark.parametrize("date,short", [("2026-08-20", "08-20-26"), ("", "na")])
def test_short_date(date, short):
    assert labels.short_date(date) == short
