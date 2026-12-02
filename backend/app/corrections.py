"""
Corrections — a reviewer's brush strokes on a plot, kept until the next run
applies them (app/pipeline/brush.py has what a stroke means).

One record per plot of a flight (`corrections/{flightId}:{plotId}` in
Firestore) holds the plot's strokes, in the orthophoto's coordinates, and a
`revision` that goes up with every save. Strokes describe the ground, not a
result's numbers, so they aren't tied to a version: every run of the flight
lays them on (a recompute, a rerun after the grid is nudged, another model),
and records which revision of each plot it used. A plot whose record has moved
on since the current result was made is `pending`: its strokes show in the
Reviewer, but its numbers are still the old ones until the flight runs again.

A plot that was painted on is measured with its strokes in the run's
`plots.json` (`corrected`), and reads as accepted with an edit, "Corrected"
(app/review.py), unless a person decides otherwise on that version.
"""

from __future__ import annotations

import hashlib
import json

from .review import decision_id


def correction_id(flight_id: str, plot_id: str) -> str:
    """The record's id: like a decision's, the plot id escaped for Firestore."""
    return decision_id(flight_id, plot_id)


def record(existing: dict | None, *, flight: dict, plot_id: str, strokes: list[dict], by: str, at: str) -> dict:
    """The plot's record after a save: these strokes replace the old ones."""
    return {
        "id": correction_id(flight["id"], plot_id),
        "flightId": flight["id"],
        "accountId": flight["accountId"],
        "trialId": flight["trialId"],
        "trialKey": flight.get("trialKey"),
        "plotId": plot_id,
        "strokes": strokes,
        "revision": int((existing or {}).get("revision") or 0) + 1,
        "by": by,
        "at": at,
    }


def applied_in(result: dict | None) -> dict[str, int]:
    """Which revision of each plot's strokes a result was made with."""
    return dict(((result or {}).get("corrections") or {}).get("applied") or {})


def is_pending(rec: dict, applied: dict[str, int]) -> bool:
    """Whether a plot's strokes have changed since the result was made. A plot
    cleared before any run used its strokes has nothing to apply."""
    if rec["plotId"] in applied:
        return applied[rec["plotId"]] != rec.get("revision")
    return bool(rec.get("strokes"))


def pending(records: list[dict], result: dict | None) -> list[str]:
    applied = applied_in(result)
    return sorted(r["plotId"] for r in records if is_pending(r, applied))


def ordered(records: list[dict]) -> list[dict]:
    """Records in the order their strokes lay down: oldest save first, so the
    plot corrected last wins where two plots' strokes overlap."""
    return sorted(records, key=lambda r: (r.get("at") or "", r["plotId"]))


def for_pipeline(records: list[dict]) -> list:
    """The strokes as the watershed takes them (app/pipeline/brush.py). Imported
    here, not at the top: the API never runs the pipeline."""
    from .pipeline.brush import PlotStrokes, Stroke

    return [PlotStrokes(r["plotId"], tuple(Stroke.from_record(s) for s in r.get("strokes") or [])) for r in ordered(records) if r.get("strokes")]


def snapshot(records: list[dict]) -> dict:
    """What a run applied, as written beside its results (corrections.json):
    every plot's strokes and revision, so the version can be made again."""
    plots = [
        {"plotId": r["plotId"], "revision": r.get("revision"), "by": r.get("by"), "at": r.get("at"), "strokes": r.get("strokes") or []}
        for r in ordered(records)
    ]
    body = json.dumps(plots, sort_keys=True, separators=(",", ":"))
    return {"plots": plots, "sha256": hashlib.sha256(body.encode()).hexdigest()}
