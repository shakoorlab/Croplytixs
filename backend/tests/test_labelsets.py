"""
The label-set job (app/labelsets.py) end to end, on a tiny synthetic field:
the orthophoto and plot grid of tests/test_process.py, and an assignment
raster written here on the same field grid a run would use (canopy where the
orthophoto is green). No model is run. Needs the processing image's
libraries; skipped without them.
"""

from __future__ import annotations

import csv
import io
import json
import zipfile

import numpy as np
import pytest

pytest.importorskip("geopandas")

import rasterio  # noqa: E402
from PIL import Image  # noqa: E402

from app import labelsets  # noqa: E402
from app.labelsets import build_label_set  # noqa: E402
from app.pipeline.detect import FieldReader, field_grid  # noqa: E402
from app.pipeline.grid import read_plots  # noqa: E402
from app.process import NO_PLOT  # noqa: E402
from app.settings import settings  # noqa: E402
from tests.test_label_sets_api import ACCOUNT, accept, put_json  # noqa: E402
from tests.test_pipeline import write_grid  # noqa: E402
from tests.test_process import put, write_field  # noqa: E402

MAPPING = {"identity": "grid", "row": "row", "col": "col", "genotype": "var"}
DATE = "2026-08-20"


def green(rgb: np.ndarray) -> np.ndarray:
    return (rgb[..., 0] == 40) & (rgb[..., 1] == 160) & (rgb[..., 2] == 50)


@pytest.fixture
def field(tmp_path):
    """The orthophoto, the plot grid, the field grid, and the field's RGB."""
    cog = write_field(tmp_path / "cog.tif")
    shp = write_grid(tmp_path / "plots.shp")
    with rasterio.open(cog) as src:
        b = src.bounds
        grid = read_plots(shp, src.crs, mapping=MAPPING, centre=((b.left + b.right) / 2, (b.bottom + b.top) / 2))
        fgrid = field_grid(src, grid.bounds, model_gsd_cm=2.3)
        rgb, valid = FieldReader(src, fgrid).read(0, fgrid.height)
    return {"cog": cog, "shp": shp, "grid": grid, "field": fgrid, "rgb": rgb}


def write_assignment(path, field, drop: str | None = None):
    """Canopy where the field is green: label 7 on even columns, NO_PLOT on odd
    ones, so the mask must count both. `drop` clears the canopy of one plot."""
    fgrid = field["field"]
    cols = np.arange(fgrid.width)[None, :]
    labels = np.where(green(field["rgb"]), np.where(cols % 2 == 0, 7, NO_PLOT), 0).astype("uint16")
    if drop:
        from rasterio.features import rasterize

        shape = next(p.geometry for p in field["grid"].plots if p.plot_id == drop)
        labels[rasterize([(shape, 1)], out_shape=labels.shape, transform=fgrid.transform) > 0] = 0
    with rasterio.open(
        path, "w", driver="GTiff", height=fgrid.height, width=fgrid.width, count=1, dtype="uint16", crs=fgrid.crs, transform=fgrid.transform, nodata=0
    ) as dst:
        dst.write(labels, 1)
    return path


def plot_rows(field, corrected_revisions=None):
    out = []
    for n, p in enumerate(field["grid"].plots, start=1):
        row = {"plotId": p.plot_id, "label": n, "row": p.row, "col": p.col, "genotype": p.genotype, "qc": "pending", "areaCm2": 1.0, "cover": 1.0}
        revision = (corrected_revisions or {}).get(p.plot_id)
        if revision:
            row["corrected"] = {"by": "a@b", "at": "2026-08-21T00:00:00+00:00", "revision": revision}
        out.append(row)
    return out


def add_result(repo, store, tmp_path, field, flight_id, version, *, revisions=None, drop=None, blank=()):
    base = f"accounts/{ACCOUNT}/trials/t/flights/{flight_id}/results/v{version}"
    assignment = write_assignment(tmp_path / f"{flight_id}-v{version}.tif", field, drop)
    put(store, f"{base}/assignment.tif", assignment)
    rows = plot_rows(field, revisions)
    for row in rows:
        if row["plotId"] in blank:
            row["genotype"] = "nan"
    put_json(store, f"{base}/plots.json", rows)
    result_id = f"{flight_id}:v{version}"
    repo.create_result(
        {
            "id": result_id,
            "flightId": flight_id,
            "version": version,
            "model": {"id": "yam-canopy-unet-v1", "gsd_cm": 2.3},
            "settings": {"mapping": field["grid"].mapping, "offset": None},
            "files": {"plots": f"{base}/plots.json", "assignment": f"{base}/assignment.tif"},
            "corrections": {"applied": dict(revisions or {})},
        }
    )
    repo.update_flight(flight_id, {"result": {"id": result_id, "version": version}})


def add_flight(repo, store, tmp_path, field, trial, flight_id="flt_1", **result):
    base = f"accounts/{ACCOUNT}/trials/t/flights/{flight_id}"
    files = []
    for ext in (".shp", ".shx", ".dbf", ".prj"):
        p = field["shp"].with_suffix(ext)
        key = f"{base}/shapefile/{p.name}"
        put(store, key, p)
        files.append({"role": "shapefile", "name": p.name, "key": key})
    put(store, f"{base}/derived/cog.tif", field["cog"])
    repo.create_flight(
        {
            "id": flight_id,
            "accountId": ACCOUNT,
            "trialId": trial["id"],
            "flightDate": DATE,
            "status": "complete",
            "createdAt": "2026-08-20T10:00:00+00:00",
            "files": files,
            "ingest": {"state": "complete", "cog": {"key": f"{base}/derived/cog.tif"}},
        }
    )
    add_result(repo, store, tmp_path, field, flight_id, 1, **result)
    return flight_id


@pytest.fixture
def inline(monkeypatch):
    monkeypatch.setattr(settings, "PROCESS_RUNNER", "inline")


@pytest.fixture
def reviewed(repo, store, tmp_path, field, trial):
    """1-1 accepted, 1-2 corrected, 1-3 rejected, 2-1 not reviewed, 2-2 blank and accepted, 2-3 strokes pending."""
    add_flight(repo, store, tmp_path, field, trial, revisions={"1-2": 1, "2-3": 1}, blank=("2-2",))
    repo.put_correction({"id": "c1", "flightId": "flt_1", "plotId": "1-2", "revision": 1, "strokes": [{}]})
    repo.put_correction({"id": "c2", "flightId": "flt_1", "plotId": "2-3", "revision": 2, "strokes": [{}]})
    for plot_id, decision in (("1-1", "accepted"), ("1-3", "rejected"), ("2-2", "accepted")):
        accept(repo, "flt_1", plot_id, decision=decision)
    return "flt_1"


def read(store, key) -> bytes:
    return b"".join(store.open(key))


def post(client, trial, kind="export", flights=("flt_1",)):
    body = {"kind": kind, "flightIds": list(flights)}
    if kind == "submission":
        body["permission"] = True
    return client.post(f"/api/trials/{trial['id']}/label-sets", json=body)


# ---- an export ---------------------------------------------------------------------
def test_an_export_writes_the_lab_format(client, trial, reviewed, repo, store, inline):
    r = post(client, trial)
    assert r.status_code == 201, r.text
    set_id = r.json()["id"]
    record = client.get(f"/api/trials/{trial['id']}/label-sets/{set_id}").json()
    assert record["status"] == "complete", record.get("error")
    assert record["startedAt"] and record["finishedAt"] and record["error"] is None
    total = record["counts"]["total"]
    assert total["included"] == {"corrected": 1, "accepted": 1, "total": 2}
    assert total["skipped"] == {"pendingStrokes": 1, "rejected": 1, "notReviewed": 1, "blank": 1, "unchanged": 0}
    assert total["split"]["test"] + total["split"]["train"] == 2
    assert record["counts"]["flights"][0]["resultVersion"] == 1

    prefix = f"labels/{ACCOUNT}/{set_id}/"
    rows = list(csv.DictReader(io.StringIO(read(store, prefix + "manifest.csv").decode())))
    assert [r["stem"] for r in rows] == ["r1_c1_0_Guadeloupe_08-20-26", "r1_c2_1_Guadeloupe_08-20-26"]
    assert [r["labelSource"] for r in rows] == ["accepted", "corrected"]
    first = rows[0]
    assert first["image"] == "images/r1_c1_0_Guadeloupe_08-20-26.tif" and first["mask"] == "masks/r1_c1_0_Guadeloupe_08-20-26_mask.png"
    assert first["trialId"] == trial["id"] and first["flightId"] == "flt_1" and first["flightDate"] == DATE and first["site"] == "Guadeloupe"
    assert first["resultVersion"] == "1" and first["modelId"] == "yam-canopy-unet-v1" and first["accountId"] == ACCOUNT
    assert len(first["maskSha256"]) == 64 and first["split"] in ("test", "train")
    for row in rows:
        assert store.exists(prefix + row["image"]) and store.exists(prefix + row["mask"])

    info = json.loads(read(store, prefix + "labelset.json"))
    assert info["counts"] == total and info["resultVersions"] == {"flt_1": 1} and info["modelIds"] == ["yam-canopy-unet-v1"]
    assert info["createdAt"] and "numpy" in info["software"]
    with zipfile.ZipFile(io.BytesIO(read(store, prefix + "labels.zip"))) as z:
        names = set(z.namelist())
    assert names == {"manifest.csv", "labelset.json"} | {r["image"] for r in rows} | {r["mask"] for r in rows}
    assert record["files"]["zip"] == prefix + "labels.zip"
    assert not store.exists(prefix + "plotkeys.json"), "exports keep no plot keys"


def test_the_files_read_as_the_trainer_reads_them_and_line_up(client, trial, reviewed, repo, store, inline, field):
    set_id = post(client, trial).json()["id"]
    prefix = f"labels/{ACCOUNT}/{set_id}/"
    rows = list(csv.DictReader(io.StringIO(read(store, prefix + "manifest.csv").decode())))
    plots = {p.plot_id: p.geometry for p in field["grid"].plots}
    for row in rows:
        image_bytes, mask_bytes = read(store, prefix + row["image"]), read(store, prefix + row["mask"])
        # as 2_train_unet_5fold.py does: np.array(Image.open(...)), alpha > 0, mask > 128
        img = np.array(Image.open(io.BytesIO(image_bytes)))
        mask = np.array(Image.open(io.BytesIO(mask_bytes)))
        assert img.dtype == np.uint8 and img.ndim == 3 and img.shape[2] == 4
        assert mask.dtype == np.uint8 and mask.ndim == 2 and mask.shape == img.shape[:2]
        assert set(np.unique(mask)) <= {0, 255} and set(np.unique(img[..., 3])) <= {0, 255}
        valid, canopy = img[..., 3] > 0, mask > 128
        assert canopy.any() and valid.any()
        # Canopy where the image is green: every pixel on both sides of the
        # odd/even label split, so canopy that reached no plot counts too.
        assert np.array_equal(canopy, green(img[..., :3]) & valid)
        # A GeoTIFF on the field grid, around the plot.
        with rasterio.open(io.BytesIO(image_bytes)) as src:
            assert src.count == 4 and src.crs == field["field"].crs
            assert src.colorinterp[3].name == "alpha"
            assert abs(src.transform.a - field["field"].transform.a) < 1e-9
            minx, miny, maxx, maxy = plots[row["plotId"]].bounds
            assert src.bounds.left <= minx + 1e-6 and src.bounds.right >= maxx - 1e-6
            assert src.bounds.bottom <= miny + 1e-6 and src.bounds.top >= maxy - 1e-6


def test_a_flight_without_a_result_is_skipped_with_a_reason(client, trial, reviewed, repo, store, inline):
    set_id = post(client, trial).json()["id"]
    record = repo.get_label_set_unscoped(set_id)
    repo.update_label_set(set_id, {"status": "queued", "flightIds": ["flt_1", "flt_gone"]})
    repo.create_flight({"id": "flt_gone", "accountId": ACCOUNT, "trialId": trial["id"], "flightDate": "2026-09-01", "files": []})
    built = build_label_set(set_id, repo, store)
    assert built["status"] == "complete"
    gone = built["counts"]["flights"][1]
    assert gone["flightId"] == "flt_gone" and gone["reason"] == "This flight has no result."
    assert built["counts"]["total"]["included"]["total"] == record["counts"]["total"]["included"]["total"]


def test_a_set_with_nothing_to_include_fails(trial, reviewed, repo, store):
    repo.create_label_set({"id": "ls_x", "accountId": ACCOUNT, "trialId": trial["id"], "kind": "export", "flightIds": ["flt_none"], "status": "queued", "createdAt": "2026-12-01T00:00:00+00:00"})
    built = build_label_set("ls_x", repo, store)
    assert built["status"] == "failed" and built["error"] == labelsets.EMPTY and built["finishedAt"]


def test_a_finished_set_is_not_built_again(trial, reviewed, repo, store):
    repo.create_label_set({"id": "ls_done", "accountId": ACCOUNT, "trialId": trial["id"], "kind": "export", "flightIds": ["flt_1"], "status": "complete"})
    assert build_label_set("ls_done", repo, store)["status"] == "complete"
    assert store.list_keys(f"labels/{ACCOUNT}/ls_done/") == []


# ---- submissions ------------------------------------------------------------------------
def test_a_submission_replaces_the_planned_keys_with_mask_hashes(client, trial, reviewed, repo, store, inline):
    body = post(client, trial, "submission").json()
    record = repo.get_label_set_unscoped(body["id"])
    assert record["status"] == "complete", record.get("error")
    assert record["review"] == {"state": "pending"} and record["target"] == "yam-canopy-global"
    keys = json.loads(read(store, record["files"]["plotKeys"]))
    rows = list(csv.DictReader(io.StringIO(read(store, record["files"]["manifest"]).decode())))
    assert [(k["plotId"], k["maskSha256"]) for k in keys] == [(r["plotId"], r["maskSha256"]) for r in rows]
    assert json.loads(read(store, record["files"]["labelset"]))["target"] == "yam-canopy-global"


def test_running_again_with_no_edits_makes_the_job_fail(client, trial, reviewed, repo, store, inline, tmp_path, field):
    first = post(client, trial, "submission").json()
    assert repo.get_label_set_unscoped(first["id"])["status"] == "complete"
    add_result(repo, store, tmp_path, field, "flt_1", 2, revisions={"1-2": 1}, blank=("2-2",))  # the same masks, a new version
    accept(repo, "flt_1", "1-1", version=2)
    r = post(client, trial, "submission")
    assert r.status_code == 201, "a new version passes the API's fingerprint check"
    again = repo.get_label_set_unscoped(r.json()["id"])
    assert again["status"] == "failed" and again["error"] == "Nothing has changed since the last submission."
    assert post(client, trial, "submission").status_code == 201, "a failed submission does not block"


def test_a_new_correction_submits_only_that_plot(client, trial, reviewed, repo, store, inline, tmp_path, field):
    post(client, trial, "submission")
    add_result(repo, store, tmp_path, field, "flt_1", 2, revisions={"1-2": 2}, drop="1-2", blank=("2-2",))
    repo.put_correction({"id": "c1", "flightId": "flt_1", "plotId": "1-2", "revision": 2, "strokes": [{}]})
    accept(repo, "flt_1", "1-1", version=2)
    set_id = post(client, trial, "submission").json()["id"]
    record = repo.get_label_set_unscoped(set_id)
    assert record["status"] == "complete", record.get("error")
    rows = list(csv.DictReader(io.StringIO(read(store, record["files"]["manifest"]).decode())))
    assert [(r["plotId"], r["labelSource"], r["resultVersion"]) for r in rows] == [("1-2", "corrected", "2")]
    assert record["counts"]["total"]["skipped"]["unchanged"] == 1


def test_exports_are_built_even_when_submitted(client, trial, reviewed, repo, store, inline):
    post(client, trial, "submission")
    set_id = post(client, trial, "export").json()["id"]
    assert repo.get_label_set_unscoped(set_id)["status"] == "complete"
