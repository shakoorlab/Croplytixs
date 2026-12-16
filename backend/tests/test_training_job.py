"""
A training run end to end (app/training): tiny synthetic chips in approved
submissions, one epoch, from a randomly initialised parent. The numbers mean
nothing; the plumbing is the point. Also the loss against the lab's. Needs
the processing image's libraries; skipped without them.
"""

from __future__ import annotations

import hashlib
import json

import numpy as np
import pytest

torch = pytest.importorskip("torch")
smp = pytest.importorskip("segmentation_models_pytorch")
pytest.importorskip("albumentations")
pytest.importorskip("rasterio")

from affine import Affine  # noqa: E402

from app import auth, labelsets  # noqa: E402
from app.main import app  # noqa: E402
from app.model_registry import DEFAULT_MODEL_ID, ModelSpec  # noqa: E402
from app.pipeline.detect import load_model  # noqa: E402
from app.routers import model_runs as model_runs_router  # noqa: E402
from app.settings import settings  # noqa: E402
from app.training import runs, score  # noqa: E402
from app.training.train import weighted_loss  # noqa: E402
from tests.test_model_requests import MANAGER  # noqa: E402
from tests.test_training_pool import ACCOUNT, add_set, plot_ids, row  # noqa: E402


def put_weights(store, tmp_path, key, seed):
    torch.manual_seed(seed)
    model = smp.Unet(encoder_name="resnet34", encoder_weights=None, in_channels=3, classes=1)
    path = tmp_path / f"weights-{seed}.pt"
    torch.save(model.state_dict(), path)
    with path.open("rb") as f:
        store.put(key, f)
    return hashlib.sha256(path.read_bytes()).hexdigest()


def spec(model_id, key, sha, family):
    return ModelSpec(
        id=model_id, version="9", label=model_id, scope=family, architecture="U-Net, ResNet34", weights_key=key, sha256=sha,
        gsd_cm=2.3, bands="RGB", trained_on="nothing", family=family, number=9,
    )  # fmt: skip


@pytest.fixture
def models(store, tmp_path, monkeypatch):
    """A random parent Global and a different random Base, in the local store."""
    parent = spec("test-global", "models/global/test/model.pt", put_weights(store, tmp_path, "models/global/test/model.pt", 1), "global")
    base = spec("test-base", "models/base/test/model.pt", put_weights(store, tmp_path, "models/base/test/model.pt", 2), "base")
    monkeypatch.setattr(model_runs_router, "current_global", lambda repo=None: parent)
    monkeypatch.setattr(runs, "resolve", lambda model_id, repo=None: {parent.id: parent, DEFAULT_MODEL_ID: base}[model_id])
    return parent, base


def real_chip(tmp_path):
    """Writes chips as the label-set job does: an RGBA GeoTIFF, a mode L PNG mask."""
    rng = np.random.default_rng(0)

    def write(store, prefix, r):
        h, w = 20, 28
        rgb = np.zeros((h, w, 3), np.uint8)
        rgb[:] = (120, 90, 60)
        yy, xx = np.mgrid[0:h, 0:w]
        cy, cx = rng.integers(5, 15), rng.integers(5, 23)
        blob = (yy - cy) ** 2 + (xx - cx) ** 2 < 25
        rgb[blob] = (40, 160, 50)
        inside = np.ones((h, w), bool)
        inside[:, :2] = False
        image, mask = tmp_path / "chip.tif", tmp_path / "chip.png"
        labelsets._write_image(image, rgb, np.where(inside, 255, 0).astype(np.uint8), Affine(0.023, 0, 0, 0, -0.023, 0), "EPSG:32620")
        labelsets._write_mask(mask, np.where(blob & inside, 255, 0).astype(np.uint8))
        for local, key in ((image, prefix + r["image"]), (mask, prefix + r["mask"])):
            with local.open("rb") as f:
                store.put(key, f)

    return write


@pytest.fixture
def approved(repo, store, tmp_path):
    """Two sites, each with train plots (corrected and accepted) and 2 test plots."""
    write = real_chip(tmp_path)
    for site, trial, set_id in (("Godet", "godet-yam-2026", "ls_godet"), ("Roujol", "roujol-2026", "ls_roujol")):
        train, test = plot_ids("train", 3, site, trial), plot_ids("test", 2, site, trial)
        rows = [row(train[0], "corrected", site=site, trial=trial), row(train[1], site=site, trial=trial), row(train[2], site=site, trial=trial)]
        rows += [row(t, "corrected", site=site, trial=trial) for t in test]
        add_set(repo, store, set_id, rows, write_chip=write)


@pytest.fixture
def quick(monkeypatch):
    monkeypatch.setattr(settings, "TRAIN_EPOCHS", 1)
    monkeypatch.setattr(settings, "TRAIN_BATCH", 2)
    monkeypatch.setattr(settings, "TRAIN_MIN_TEST_PLOTS", 2)


def test_a_run_trains_scores_and_keeps_everything_under_its_run_id(client, repo, store, models, approved, quick, monkeypatch, tmp_path):
    parent, _ = models
    monkeypatch.setattr(settings, "PROCESS_RUNNER", "inline")
    app.dependency_overrides[auth.current_user] = lambda: MANAGER
    statuses = []
    update = repo.update_training_run
    monkeypatch.setattr(repo, "update_training_run", lambda run_id, fields: (statuses.append(fields["status"]) if "status" in fields else None, update(run_id, fields))[1])

    r = client.post("/api/model-runs", json={"note": "first try"})
    assert r.status_code == 201, r.text
    created = r.json()
    assert created["status"] == "queued", "the answer goes out before the inline job runs"
    run_id = created["id"]
    record = client.get(f"/api/model-runs/{run_id}").json()
    assert statuses == ["running", "scoring", "complete"], record.get("error")
    assert record["status"] == "complete" and record["error"] is None
    assert record["parent"] == {"id": parent.id, "sha256": parent.sha256}
    assert record["counts"]["train"]["total"] == 6 and record["counts"]["test"]["total"] == 4
    assert record["progress"] == {"epoch": 1, "epochs": 1}
    assert ACCOUNT not in json.dumps(record), "no account id on the record"

    # the candidate: a state_dict that processing can load
    candidate = record["candidate"]
    assert candidate["weightsKey"] == f"models/global/candidates/{run_id}/model.pt"
    data = b"".join(store.open(candidate["weightsKey"]))
    assert hashlib.sha256(data).hexdigest() == candidate["sha256"] != parent.sha256
    local = tmp_path / "candidate.pt"
    local.write_bytes(data)
    model = load_model(local)
    with torch.no_grad():
        assert model(torch.zeros(1, 3, 128, 128)).shape == (1, 1, 128, 128)

    # the snapshot and the report
    prefix = f"training/snapshots/{run_id}/"
    snapshot = json.loads(b"".join(store.open(prefix + "snapshot.json")))
    assert sorted(snapshot["sets"]) == ["ls_godet", "ls_roujol"]
    assert snapshot["parent"] == record["parent"] and snapshot["settings"]["epochs"] == 1
    manifest = b"".join(store.open(prefix + "manifest.csv")).decode().splitlines()
    assert len(manifest) == 1 + 10 and manifest[0].startswith("stem,sourceStem,setId,weight,")
    assert len([k for k in store.list_keys(prefix + "images/")]) == 10
    assert len([k for k in store.list_keys(prefix + "masks/")]) == 10
    full = json.loads(b"".join(store.open(prefix + "report.json")))
    assert len(full["lossCurve"]) == 1 and len(full["plots"]) == 4
    assert set(full["timings"]) == {"snapshotSeconds", "trainSeconds", "scoreSeconds", "totalSeconds"}

    report = record["report"]
    assert [s["site"] for s in report["sites"]] == ["Godet", "Roujol"]
    assert all(s["counted"] and s["testPlots"] == 2 for s in report["sites"])
    assert report["passes"] in (True, False) and report["countedSites"] == 2
    assert report["overall"]["testPlots"] == 4
    assert report["warnings"] == []

    # every file the run wrote is under its two folders
    written = [k for k in store.list_keys("") if run_id in k]
    assert written and all(k.startswith((prefix, f"models/global/candidates/{run_id}/")) for k in written)


def test_weights_that_are_not_the_parents_fail_the_run(repo, store, models, approved, quick, monkeypatch):
    parent, base = models
    wrong = spec(parent.id, parent.weights_key, "0" * 64, "global")
    monkeypatch.setattr(runs, "resolve", lambda model_id, repo=None: {parent.id: wrong, DEFAULT_MODEL_ID: base}[model_id])
    record = runs.new_record("tr_wrong", wrong, by="m@example.com")
    repo.create_training_run(record)
    out = runs.run_training("tr_wrong", repo, store)
    assert out["status"] == "failed" and "SHA-256" in out["error"]
    assert store.list_keys("training/snapshots/tr_wrong/") == [], "nothing is copied before the weights check"


def test_only_a_queued_run_starts(repo, store, models):
    parent, _ = models
    repo.create_training_run({**runs.new_record("tr_done", parent, by="m"), "status": "complete"})
    assert runs.run_training("tr_done", repo, store)["status"] == "complete"


# ---- the loss ---------------------------------------------------------------------------
def lab_masked_loss(logits, target, alpha):
    """The lab's loss, copied from 2_train_unet_5fold.py."""
    b = torch.nn.BCEWithLogitsLoss(reduction="none")(logits, target) * alpha
    bce_loss = b.sum() / (alpha.sum() + 1e-6)
    prob = torch.sigmoid(logits) * alpha
    tgt = target * alpha
    inter = (prob * tgt).sum()
    dice = 1 - (2 * inter + 1e-6) / (prob.sum() + tgt.sum() + 1e-6)
    return bce_loss + dice


def test_with_every_weight_one_the_loss_is_the_labs():
    torch.manual_seed(0)
    logits, target = torch.randn(3, 1, 16, 16), (torch.rand(3, 1, 16, 16) > 0.5).float()
    alpha = (torch.rand(3, 1, 16, 16) > 0.2).float()
    assert weighted_loss(logits, target, alpha, torch.ones(3)).item() == pytest.approx(lab_masked_loss(logits, target, alpha).item(), rel=1e-6)


def test_a_weight_of_two_counts_the_plot_twice():
    torch.manual_seed(1)
    logits, target = torch.randn(2, 1, 16, 16), (torch.rand(2, 1, 16, 16) > 0.5).float()
    alpha = (torch.rand(2, 1, 16, 16) > 0.2).float()
    twice = [0, 0, 1]
    expected = lab_masked_loss(logits[twice], target[twice], alpha[twice])
    assert weighted_loss(logits, target, alpha, torch.tensor([2.0, 1.0])).item() == pytest.approx(expected.item(), rel=1e-5)


# ---- scoring -----------------------------------------------------------------------------
def test_the_same_weights_are_predicted_once_per_plot():
    from app.training.pool import PoolPlot

    class Counting(torch.nn.Module):
        calls = 0

        def forward(self, x):
            Counting.calls += 1
            return torch.full((x.shape[0], 1, x.shape[2], x.shape[3]), 5.0)  # all canopy

    rgba = np.zeros((10, 12, 4), np.uint8)
    rgba[..., 3] = 255
    mask = np.full((10, 12), 255, np.uint8)
    plot = PoolPlot(name="p", set_id="ls", row={"plotId": "1"}, image_key="", mask_key="", site="Godet", source="accepted", split="test", weight=1.0)
    shared, candidate = Counting(), Counting()
    rows = score.score_plots({"candidate": candidate, "parent": shared, "base": shared}, [plot], {"p": (rgba, mask)})
    assert Counting.calls == 2
    assert rows[0]["parent"] is rows[0]["base"] and rows[0]["candidate"]["iou"] == pytest.approx(1.0, abs=1e-6)
