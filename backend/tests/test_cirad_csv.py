"""
The CIRAD CSV builder (app/export.py): columns, values, order and the review
column, on stored canopy.csv rows and merged plots, without the API.
"""

from __future__ import annotations

import codecs

from app import export


def stored(plot_id, row, col, genotype="5", cm2="15690.9", m2="1.5691"):
    """A stored canopy.csv row, as csv.DictReader gives it (app/pipeline/report.py)."""
    return {"file": f"r{row}_c{col}", "row": row, "col": col, "date": "2026-08-20", "genotype": genotype,
            "canopy_area_cm2": cm2, "canopy_area_m2": m2, "plot_id": plot_id, "rep": ""}  # fmt: skip


def lines(rows, plots=None, trial="TEST-RoujolA", site="Roujol A", reps_from=""):
    data = export.cirad_csv(rows, plots or {}, trial=trial, site=site, flight_date="2026-08-20", reps_from=reps_from)
    return data.decode("utf-8-sig").splitlines()


def test_the_header_is_the_cirad_columns():
    assert lines([])[0] == "Trial,Site,Flight_Date,Row,Column,Genotype,Rep,Rep_Source,Canopy_cm2,Canopy_m2,Review"


def test_values_map_to_their_columns():
    rows = [stored("1-1", "1", "2", genotype="TDr 89/02665"), stored("1-2", "2.0", "3", genotype="-5", cm2="120.0", m2="0.012")]
    plots = {"1-1": {"plotId": "1-1", "qc": "passed"}, "1-2": {"plotId": "1-2", "qc": "pending"}}
    assert lines(rows, plots)[1:] == [
        "TEST-RoujolA,Roujol A,2026-08-20,1,2,TDr 89/02665,,,15690.9,1.5691,passed",
        "TEST-RoujolA,Roujol A,2026-08-20,2,3,-5,,,120.0,0.012,pending",  # "2.0" reads as 2; "-5" is a number, so no quote
    ]


def test_rep_and_its_source_follow_the_genotype():
    rows = [stored("1-1", "1", "1"), stored("1-2", "1", "2"), stored("1-3", "1", "3"), stored("1-4", "1", "4")]
    for row, rep in zip(rows, ["2", "1.0", "", "R1"]):
        row["rep"] = rep
    out = lines(rows, reps_from="auto")
    assert [line.split(",")[6:8] for line in out[1:]] == [["2", "auto"], ["1", "auto"], ["", "auto"], ["R1", "auto"]]
    # an older result that records no rep source: empty on every row
    assert [line.split(",")[7] for line in lines(rows)[1:]] == ["", "", "", ""]


def test_a_rep_that_excel_would_run_is_quoted():
    row = stored("1-1", "1", "1")
    row["rep"] = "=1+1"
    assert lines([row])[1].split(",")[6] == "'=1+1"


def test_the_rep_source_comes_from_the_stored_mapping():
    assert export.rep_source({"repSource": "auto", "rep": ""}) == "auto"
    assert export.rep_source({"repSource": "field", "rep": "REP"}) == "field"
    assert export.rep_source({"identity": "grid", "rep": "REP"}) == "field"  # older: a rep field mapped, no repSource
    assert export.rep_source({"identity": "single", "plot_id": "PLOT", "rep": ""}) == ""
    assert export.rep_source(None) == ""


def test_text_that_excel_would_run_is_quoted():
    out = lines([stored("1-1", "1", "1", genotype="@SUM(A1)")], trial="=HYPERLINK(x)", site="+Roujol")
    assert out[1].startswith("'=HYPERLINK(x),'+Roujol,2026-08-20,1,1,'@SUM(A1),")


def test_rows_sort_by_row_then_column_numerically_and_ties_by_plot_id():
    rows = [stored("c10", "1", "10", genotype="g-c10"), stored("r2", "2", "1", genotype="g-r2"),
            stored("b", "1", "2", genotype="g-b"), stored("a", "1", "2", genotype="g-a")]  # fmt: skip
    genotypes = [line.split(",")[5] for line in lines(rows)[1:]]
    assert genotypes == ["g-a", "g-b", "g-c10", "g-r2"]  # column 10 after column 2, a before b


def test_a_rejected_plot_keeps_its_numbers_and_a_corrected_one_says_so():
    rows = [stored("1-1", "1", "1", cm2="120.0", m2="0.012"), stored("1-2", "1", "2")]
    plots = {
        "1-1": {"plotId": "1-1", "qc": "rejected", "decision": {"decision": "rejected", "by": "a@b.org", "at": "2026-11-16"}},
        "1-2": {"plotId": "1-2", "qc": "accepted", "decision": {"decision": "accepted", "edited": True, "by": "a@b.org"}},
    }
    out = lines(rows, plots)
    assert out[1] == "TEST-RoujolA,Roujol A,2026-08-20,1,1,5,,,120.0,0.012,rejected"
    assert out[2] == "TEST-RoujolA,Roujol A,2026-08-20,1,2,5,,,15690.9,1.5691,corrected"


def test_plots_without_a_usable_row_and_column_come_last_by_plot_id():
    rows = [stored("P9", "", "", genotype="g-P9"), stored("P2", "x", "3", genotype="g-P2"),
            stored("A1", "1", "1", genotype="g-A1"), stored("P5", "1.5", "2", genotype="g-P5")]  # fmt: skip
    cells = [line.split(",")[3:6] for line in lines(rows)[1:]]
    assert cells == [["1", "1", "g-A1"], ["", "", "g-P2"], ["", "", "g-P5"], ["", "", "g-P9"]]


def test_the_file_starts_with_a_bom_and_uses_newlines():
    data = export.cirad_csv([stored("1-1", "1", "1")], {}, trial="T", site="S", flight_date="2026-08-20")
    assert data.startswith(codecs.BOM_UTF8) and b"\r" not in data and data.endswith(b"\n")


def test_the_site_becomes_a_file_name_part():
    assert export.site_slug("Roujol A") == "RoujolA"
    assert export.site_slug("Saint-Claude / Bas.2") == "Saint-Claude-Bas.2"


def test_accented_letters_in_the_site_become_plain():
    assert export.site_slug("Montéran") == "Monteran"
    assert export.site_slug("Côte Sous-le-Vent") == "CoteSous-le-Vent"
    assert export.site_slug("Saint-François Ñ") == "Saint-FrancoisN"


def test_canopy_file_names_and_the_trial_id_fallback():
    assert export.canopy_filename("Roujol A", "t1", "2024-11-20", 6) == "CanopyEstimate_RoujolA_2024-11-20_v6.csv"
    assert export.canopy_filename("Roujol A", "t1", "2024-11-20", 6, full=True) == "CanopyEstimate_RoujolA_2024-11-20_v6_full.csv"
    assert export.canopy_filename("   ", "trial-7", "2024-11-20", 1) == "CanopyEstimate_trial-7_2024-11-20_v1.csv"
