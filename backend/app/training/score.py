"""
The per-site check. The candidate, its parent (the current Global) and Base
are scored on each site's test plots, the way the lab's validate_plot does it:
the chip is letterboxed and normalised as in training, then the prediction's
padding is cut off and it is resized back to the chip's own size, so every
metric is at native resolution. Canopy is probability > 0.5, inside the plot.

Per plot: IoU, Dice, and the true and predicted canopy cover in percent of the
plot. Per site: the means, the mean absolute cover error in points, and the
R² of the predicted cover against the true cover. R² is 1 - SS_res / SS_tot
over every test plot, like the cover error. It is None with fewer than
R2_MIN_PLOTS plots, or when every plot has the same true cover (SS_tot is 0).
R² is reported only; the decision does not use it.

A plot whose label has no canopy (true cover 0) scores IoU and Dice 0 whatever
a model predicts, so it would pull every model's means down alike and hide
real differences. Such plots are left out of the IoU and Dice means, kept in
the cover error (predicting canopy where there is none is a real error), and
counted as emptyLabelPlots.

The decision:
  - A site counts only with at least TRAIN_MIN_TEST_PLOTS test plots that have
    canopy in the label. Otherwise it is "report only".
  - The candidate passes if, at every counted site, its IoU is at least the
    parent's IoU minus TRAIN_PASS_TOLERANCE_IOU.
  - If no site counts, there is no decision (passes is None).

The overall figures are means over all test plots, so each site weighs as
much as its number of test plots. Only the decision uses counted sites alone.
"""

from __future__ import annotations

from typing import Any

import numpy as np

from .pool import NO_SITE, PoolPlot, site_key

THRESHOLD = 0.5
ROLES = ("candidate", "parent", "base")
NOT_ENOUGH = "not enough test plots yet"
EPSILON = 1e-9  # so an IoU exactly at the tolerance passes despite float rounding
R2_MIN_PLOTS = 5


# ---------------------------------------------------------------------------
# one plot
# ---------------------------------------------------------------------------
def native_probability(prob_sq: np.ndarray, geometry: tuple[int, int, int, int], shape: tuple[int, int]) -> np.ndarray:
    """Undo the letterbox: cut the padding off the square prediction, then
    resize the rest back to the chip's (H, W), as the lab's validate_plot does."""
    from PIL import Image

    top, left, new_h, new_w = geometry
    height, width = shape
    crop = prob_sq[top : top + new_h, left : left + new_w]
    return np.array(Image.fromarray((crop * 255).astype(np.uint8)).resize((width, height), Image.BILINEAR)) / 255.0


def predict_plot(model, rgba: np.ndarray) -> np.ndarray:
    """The model's canopy for one chip, at the chip's size, inside the plot only."""
    import torch
    from PIL import Image

    from .train import letterbox, normalize

    alpha = rgba[:, :, 3] > 0
    canvas, geometry = letterbox(rgba[:, :, :3], Image.BILINEAR)
    inp = torch.from_numpy(normalize(canvas)).permute(2, 0, 1).unsqueeze(0)
    with torch.no_grad():
        prob_sq = torch.sigmoid(model(inp))[0, 0].cpu().numpy()
    return (native_probability(prob_sq, geometry, alpha.shape) > THRESHOLD) & alpha


def plot_metrics(pred: np.ndarray, true: np.ndarray, alpha: np.ndarray) -> dict:
    """IoU, Dice and cover of one plot, inside the plot only, with the lab's
    small terms: a plot with no canopy in the label or the prediction scores 0."""
    pred, true = pred & alpha, true & alpha
    inter, union = int((pred & true).sum()), int((pred | true).sum())
    area = int(alpha.sum())
    return {
        "iou": inter / (union + 1e-6),
        "dice": 2 * inter / (int(pred.sum()) + int(true.sum()) + 1e-6),
        "truePct": true.sum() / area * 100 if area else 0.0,
        "predPct": pred.sum() / area * 100 if area else 0.0,
    }


def score_plots(models: dict[str, Any], plots: list[PoolPlot], chips: dict[str, tuple[np.ndarray, np.ndarray]]) -> list[dict]:
    """Every test plot scored by every model. Roles that share one model
    object (the parent and Base, when they are the same weights) are predicted once."""
    for model in models.values():
        model.eval()
    rows = []
    for plot in plots:
        rgba, mask = chips[plot.name]
        alpha, true = rgba[:, :, 3] > 0, mask > 128
        row: dict[str, Any] = {
            "name": plot.name,
            "site": plot.site,
            "siteKey": plot.site_key,
            "setId": plot.set_id,
            "trialId": plot.row.get("trialId"),
            "flightId": plot.row.get("flightId"),
            "plotId": plot.row.get("plotId"),
            "labelSource": plot.source,
        }
        done: dict[int, dict] = {}
        for role, model in models.items():
            if id(model) not in done:
                done[id(model)] = plot_metrics(predict_plot(model, rgba), true, alpha)
            row[role] = done[id(model)]
        rows.append(row)
    return rows


# ---------------------------------------------------------------------------
# sites and the decision
# ---------------------------------------------------------------------------
def is_empty_label(row: dict) -> bool:
    """The plot's label has no canopy. Every role's metrics share the label, so any role says it."""
    return next(row[role]["truePct"] for role in ROLES if role in row) == 0


def cover_r2(metrics: list[dict]) -> float | None:
    """R² of the predicted cover against the true cover, over every plot.
    None with fewer than R2_MIN_PLOTS plots or with no spread in the true cover."""
    if len(metrics) < R2_MIN_PLOTS:
        return None
    true = np.array([float(m["truePct"]) for m in metrics])
    pred = np.array([float(m["predPct"]) for m in metrics])
    ss_tot = float(((true - true.mean()) ** 2).sum())
    if ss_tot <= EPSILON:  # the float mean of equal values is not always exact
        return None
    return 1.0 - float(((true - pred) ** 2).sum()) / ss_tot


def _means(metrics: list[dict]) -> dict | None:
    """IoU and Dice over the plots with canopy in the label (None if there are
    none), and the cover error and R² over every plot."""
    if not metrics:
        return None
    with_canopy = [m for m in metrics if m["truePct"] != 0]
    return {
        "iou": float(np.mean([m["iou"] for m in with_canopy])) if with_canopy else None,
        "dice": float(np.mean([m["dice"] for m in with_canopy])) if with_canopy else None,
        "coverMae": float(np.mean([abs(m["predPct"] - m["truePct"]) for m in metrics])),
        "r2": cover_r2(metrics),
    }


def _rounded(means: dict | None) -> dict | None:
    if means is None:
        return None
    return {
        "iou": None if means["iou"] is None else round(means["iou"], 3),
        "dice": None if means["dice"] is None else round(means["dice"], 3),
        "coverMae": round(means["coverMae"], 2),
        "r2": None if means["r2"] is None else round(means["r2"], 3),
    }


def build_report(rows: list[dict], *, min_test_plots: int, tolerance: float, sites: list[dict] | None = None) -> dict:
    """The per-site table, the overall means and the decision.

    `rows` are score_plots' rows. `sites` are the pool's per-site counts
    (pool.Pool.counts()["sites"]), so a site with train plots and no test plot
    is listed too."""
    by_site: dict[str, dict] = {}
    for entry in sites or []:
        key = site_key(entry["site"] if entry["site"] != NO_SITE else "")
        by_site[key] = {"site": entry["site"], "trainPlots": entry["train"]["total"], "rows": []}
    for row in rows:
        by_site.setdefault(row["siteKey"], {"site": row["site"], "trainPlots": 0, "rows": []})["rows"].append(row)

    table, failing, counted = [], [], 0
    for entry in sorted(by_site.values(), key=lambda e: e["site"].lower()):
        site_rows = entry["rows"]
        means = {role: _means([r[role] for r in site_rows if role in r]) for role in ROLES}
        empty = sum(1 for r in site_rows if is_empty_label(r))
        with_canopy = len(site_rows) - empty
        is_counted = with_canopy >= min_test_plots and with_canopy > 0
        if is_counted:
            counted += 1
            if means["candidate"]["iou"] + EPSILON < means["parent"]["iou"] - tolerance:
                failing.append(entry["site"])
        table.append(
            {
                "site": entry["site"],
                "trainPlots": entry["trainPlots"],
                "testPlots": len(site_rows),
                "emptyLabelPlots": empty,
                "counted": is_counted,
                **{role: _rounded(means[role]) for role in ROLES},
            }
        )

    if counted == 0:
        passes, reason = None, NOT_ENOUGH
    elif failing:
        passes, reason = False, f"The IoU fell by more than {tolerance} at {', '.join(failing)}."
    else:
        passes, reason = True, f"The IoU held at {'the counted site' if counted == 1 else f'all {counted} counted sites'}."
    return {
        "sites": table,
        "overall": {
            "testPlots": len(rows),
            "emptyLabelPlots": sum(1 for r in rows if is_empty_label(r)),
            **{role: _rounded(_means([r[role] for r in rows if role in r])) for role in ROLES},
        },
        "countedSites": counted,
        "passes": passes,
        "reason": reason,
        "failingSites": failing,
    }
