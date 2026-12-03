"""
The CIRAD CSV: the main results download, in the CIRAD column layout.

It is built at download time from the rows of a version's stored canopy.csv
and the plots with their review decisions merged in. Stored results never
change. This module only formats: it reads no repo, store or request.
"""

from __future__ import annotations

import csv
import io
import re
import unicodedata
from collections.abc import Iterable

from . import review

CIRAD_COLUMNS = ["Trial", "Site", "Flight_Date", "Row", "Column", "Genotype", "Canopy_cm2", "Canopy_m2", "Review"]

_NUMBER = re.compile(r"^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$")


def site_slug(site: str | None) -> str:
    """A site as a file name part: accented letters made plain ("Montéran" ->
    "Monteran"), spaces removed, any other character that is not a letter,
    digit, "-" or "." replaced by "-" ("Roujol A" -> "RoujolA")."""
    plain = "".join(c for c in unicodedata.normalize("NFKD", site or "") if not unicodedata.combining(c))
    return re.sub(r"[^A-Za-z0-9.-]", "-", re.sub(r"\s+", "", plain))


def canopy_filename(site: str | None, trial_id: str, flight_date: str, version: int, *, full: bool = False) -> str:
    """CanopyEstimate_<Site>_<FlightDate>_v<N>.csv, with "_full" before ".csv"
    for the full export. An empty site part falls back to the trial id."""
    place = site_slug(site) or site_slug(trial_id)
    return f"CanopyEstimate_{place}_{flight_date}_v{version}{'_full' if full else ''}.csv"


def safe_text(value: str | None) -> str:
    """A text cell Excel will not run as a formula: a value that starts with
    =, +, - or @ and is not a number gets a leading single quote."""
    text = value or ""
    if text[:1] in ("=", "+", "-", "@") and not _NUMBER.match(text):
        return "'" + text
    return text


def _integer(value: str | None) -> int | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return int(number) if number.is_integer() else None


def grid_position(row: dict) -> tuple[int, int] | None:
    """A stored row's (row, col) as integers. None when either is empty or is
    not a whole number: such a plot is placed by its plot id only."""
    r, c = _integer(row.get("row")), _integer(row.get("col"))
    return (r, c) if r is not None and c is not None else None


def sort_key(row: dict) -> tuple:
    """Row, then column, numerically, ties broken by plot id. Plots without a
    row and column come last, by plot id."""
    position = grid_position(row)
    plot_id = row.get("plot_id") or ""
    return (0, *position, plot_id) if position else (1, 0, 0, plot_id)


def cirad_csv(rows: Iterable[dict], plots_by_id: dict[str, dict], *, trial: str, site: str, flight_date: str) -> bytes:
    """The CIRAD CSV, UTF-8 with a BOM. `rows` are the stored canopy.csv rows;
    `plots_by_id` holds the merged plots (app/review.py), by plot id."""
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(CIRAD_COLUMNS)
    for row in sorted(rows, key=sort_key):
        position = grid_position(row) or ("", "")
        plot = plots_by_id.get(row.get("plot_id"), {})
        writer.writerow(
            [
                safe_text(trial), safe_text(site), flight_date, *position, safe_text(row.get("genotype")),
                row.get("canopy_area_cm2") or "", row.get("canopy_area_m2") or "", review.review_fields(plot)["review"],
            ]
        )  # fmt: skip
    return out.getvalue().encode("utf-8-sig")
