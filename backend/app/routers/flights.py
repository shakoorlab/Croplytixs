"""
/api/trials/{trial_id}/flights

A flight = one capture date's orthophoto, optionally its plot shapefile, and
what the upload page knows about them (date, camera, grid alignment).

Uploading one takes three requests, because the files never pass through the
API — Cloud Run refuses requests over 32 MiB, and an ortho is gigabytes:

  1. POST …/flights          {meta, files: [{role, name, size}]}
                             → the flight, status `awaiting_upload`, plus one
                               resumable upload session URL per file.
  2. the browser PUTs each file to its URL, in chunks, straight to the bucket
     (app/storage.py describes the protocol).
  3. POST …/flights/{fid}/complete
                             → the API checks every file arrived at its declared
                               size, records each one's MD5, marks the flight
                               `uploaded` and starts ingest (app/jobs.py).

A session URL is a credential for one object: it goes back to the uploader in
the response to (1) and is never stored or logged. If it is lost — a different
browser, or more than a week later — POST …/{fid}/uploads opens new sessions
for the files that haven't arrived. DELETE …/{fid} abandons an unfinished upload.

The record is written *after* the upload sessions open, so a flight never
exists without a way to upload its files; and `complete` is the only way to
`uploaded`, so a flight never claims files the bucket doesn't hold.

Every lookup is scoped to the caller's account (app/db.py): another account's
flight answers 404, exactly like one that doesn't exist.

These handlers are plain `def`, not `async def`. FastAPI runs sync handlers in
a threadpool, which is exactly right for the Google client libraries — they
are blocking, and an `async def` around them would stall the event loop.
"""

from __future__ import annotations

import csv
import io
import json
import logging
import re
from collections import OrderedDict
from datetime import datetime, timedelta, timezone
from pathlib import PurePosixPath
from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Body, Depends, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse

from ..auth import User, current_account, current_user
from ..db import Repo, trial_key, utcnow
from ..deps import get_repo, get_store
from ..ids import flight_id as new_flight_id
from ..ids import safe_filename
from ..jobs import has_plot_grid, queue_processing, queued, start_ingest, start_processing
from ..model_registry import UnknownModel, resolve
from .. import corrections, export, review
from ..schemas import (
    CorrectionRequest,
    CorrectionSaved,
    DecisionOutcome,
    DecisionRequest,
    FileDeclaration,
    Flight,
    FlightCorrections,
    FlightCreate,
    FlightMap,
    FlightResults,
    FlightUploads,
    ProcessRequest,
    StoredFile,
    UploadTarget,
)
from ..settings import settings
from ..storage import ObjectStore, SigningUnavailable, UnsafeDelete

log = logging.getLogger("croplytix.flights")

router = APIRouter(prefix="/trials/{trial_id}/flights", tags=["flights"])

ORTHO_EXTENSIONS = (".tif", ".tiff")
SHAPEFILE_REQUIRED = (".shp", ".shx", ".dbf", ".prj")
SHAPEFILE_OPTIONAL = (".cpg",)  # the .dbf's text encoding — matters for accented variety names
CONTENT_TYPES = {".tif": "image/tiff", ".tiff": "image/tiff", ".zip": "application/zip", ".prj": "text/plain", ".cpg": "text/plain"}

# Fields the API owns. FlightMeta keeps unknown keys so the page can record more
# detail without a backend deploy, but none of these may come from the client.
SERVER_FIELDS = {
    "id", "accountId", "trialId", "trialKey", "storagePrefix", "status", "progress", "flagged", "meanCover",
    "error", "model", "createdBy", "createdAt", "uploadedAt", "files", "ingest", "results",
    "processing", "result", "resultCount",
}  # fmt: skip


STALLED_INGEST = (
    "Ingest stopped without finishing. On a large orthophoto that usually means the job ran out "
    "of memory: give it more (docs/gcp-setup.md, step 10), then Retry."
)


STALLED_PROCESSING = (
    "Processing stopped without finishing. On a large field that usually means the job ran out "
    "of memory: give it more (docs/gcp-setup.md, step 13), then process the flight again."
)


def _overdue(started: str | None, minutes: int) -> bool:
    return bool(started) and datetime.now(timezone.utc) - datetime.fromisoformat(started) > timedelta(minutes=minutes + 5)


def _settled(flight: dict) -> dict:
    """The flight as it really stands. A job killed for running out of memory
    can't write that it failed, so an ingest or a processing run still
    "running" well past its job's timeout is reported as failed — read-only;
    nothing is written."""
    ingest = flight.get("ingest") or {}
    if ingest.get("state") == "running" and _overdue(ingest.get("startedAt"), settings.INGEST_TIMEOUT_MINUTES):
        flight = {**flight, "ingest": {**ingest, "state": "failed", "error": STALLED_INGEST}}
    processing = flight.get("processing") or {}
    if processing.get("state") == "running" and _overdue(processing.get("startedAt"), settings.PROCESS_TIMEOUT_MINUTES):
        processing = {**processing, "state": "failed", "error": STALLED_PROCESSING, "stage": None}
        flight = {**flight, "processing": processing, "status": "failed", "error": STALLED_PROCESSING}
    return flight


_WORKING = ("queued", "running")


def is_busy(flight: dict) -> bool:
    """A job may still write to the flight: deleting it now would leave files or
    records behind. Read through _settled, so a run overdue past its job's
    timeout no longer counts."""
    flight = _settled(flight)
    return (
        flight.get("status") in _WORKING
        or (flight.get("ingest") or {}).get("state") in _WORKING
        or (flight.get("processing") or {}).get("state") in _WORKING
    )


def flight_folder(flight: dict) -> str:
    """The bucket folder that holds all of a flight's files, results included.
    Flights from before accounts have no storagePrefix (see ingest.py)."""
    base = flight.get("storagePrefix") or f"trials/{flight['trialId']}/flights/{flight['id']}"
    return f"{base}/"


def delete_flight_data(flight: dict, repo: Repo, store: ObjectStore) -> int:
    """Delete a flight and everything that belongs to it, in this order: the
    bucket folder (guarded: check_flight_prefix), its review decisions, its
    brush corrections, its result records, then the flight record. Each step is
    fine with nothing left to delete, so a call that stopped halfway can be made
    again. The flight record goes last, so a retry can still find the flight.
    Returns the number of objects removed."""
    removed = store.delete_flight_folder(flight_folder(flight), flight)
    repo.delete_decisions(flight["id"])
    repo.delete_corrections(flight["id"])
    repo.delete_results(flight["id"])
    repo.delete_flight(flight["id"])
    return removed


BUSY_FLIGHT = "This flight is still being processed. Wait until it finishes, then delete it."


def _require_trial(account: str, trial_id: str, repo: Repo) -> dict:
    trial = repo.get_trial(account, trial_id)
    if not trial:
        raise HTTPException(404, f"No trial with id '{trial_id}'.")
    return trial


def _require_flight(account: str, trial_id: str, flight_id: str, repo: Repo) -> dict:
    flight = repo.get_flight(account, flight_id)
    if not flight or flight["trialId"] != trial_id:
        raise HTTPException(404, f"No flight '{flight_id}' in trial '{trial_id}'.")
    return _settled(flight)


def _megabytes(n: int) -> str:
    return f"{n / 2**30:.1f} GB" if n >= 2**30 else f"{n / 2**20:.1f} MB"


def _plan_files(declared: list[FileDeclaration]) -> list[FileDeclaration]:
    """Checks the files a flight is about to upload and returns them with safe
    names. Every refusal says what to change."""
    files = [d.model_copy(update={"name": safe_filename(d.name)}) for d in declared]

    seen: set[str] = set()
    for f in files:
        if f.name.lower() in seen:
            raise HTTPException(422, f"Two files are both named {f.name}.")
        seen.add(f.name.lower())

    orthos = [f for f in files if f.role == "ortho"]
    if len(orthos) != 1:
        raise HTTPException(422, "A flight needs exactly one orthophoto.")
    ortho = orthos[0]
    if PurePosixPath(ortho.name).suffix.lower() not in ORTHO_EXTENSIONS:
        raise HTTPException(422, f"{ortho.name} isn't a GeoTIFF. The orthophoto must be a .tif or .tiff file.")
    if ortho.size > settings.MAX_ORTHO_MB * 2**20:
        raise HTTPException(
            413, f"{ortho.name} is {_megabytes(ortho.size)}; orthophotos up to {_megabytes(settings.MAX_ORTHO_MB * 2**20)} are accepted."
        )

    parts = [f for f in files if f.role == "shapefile"]
    for part in parts:
        if part.size > settings.MAX_SHAPEFILE_MB * 2**20:
            raise HTTPException(
                413, f"{part.name} is {_megabytes(part.size)}; shapefile files up to {settings.MAX_SHAPEFILE_MB} MB are accepted."
            )
    _check_shapefile_set(parts)
    return files


def _check_shapefile_set(parts: list[FileDeclaration]) -> None:
    """None, a single .zip, or one complete set of parts sharing a name."""
    if not parts:
        return
    exts = [PurePosixPath(p.name).suffix.lower() for p in parts]
    if exts == [".zip"]:
        return
    if ".zip" in exts:
        raise HTTPException(422, "Send a zipped shapefile on its own, or its .shp, .shx, .dbf and .prj without the zip.")
    for part, ext in zip(parts, exts):
        if ext not in SHAPEFILE_REQUIRED + SHAPEFILE_OPTIONAL:
            raise HTTPException(422, f"{part.name} isn't part of a shapefile (.shp, .shx, .dbf, .prj, .cpg).")
    for ext in set(exts):
        if exts.count(ext) > 1:
            raise HTTPException(422, f"One shapefile per flight: there are {exts.count(ext)} {ext} files.")
    missing = [ext for ext in SHAPEFILE_REQUIRED if ext not in exts]
    if missing:
        raise HTTPException(
            422,
            f"The shapefile is missing its {', '.join(missing)}. All four are needed; "
            "the .prj says which coordinate system the plots are in.",
        )
    stems = sorted({PurePosixPath(p.name).stem.lower() for p in parts})
    if len(stems) > 1:
        raise HTTPException(422, f"The shapefile's files have different names ({', '.join(stems)}). Its parts must share one name.")


def _content_type(name: str) -> str:
    return CONTENT_TYPES.get(PurePosixPath(name).suffix.lower(), "application/octet-stream")


def _open_sessions(store: ObjectStore, files: list[StoredFile], origin: str | None) -> list[UploadTarget]:
    try:
        return [UploadTarget(role=f.role, name=f.name, url=store.start_upload(f.key, f.bytes, f.contentType, origin)) for f in files]
    except Exception:
        # The traceback can't contain a session URL: the call that failed never returned one.
        log.exception("could not open upload sessions")
        raise HTTPException(502, "Cloud Storage didn't open the upload. Try again in a moment.") from None


def _arrived(store: ObjectStore, file: dict) -> bool:
    info = store.stat(file["key"])
    return info is not None and info.size == file["bytes"]


@router.get("", response_model=list[Flight])
def list_flights(trial_id: str, account: str = Depends(current_account), repo: Repo = Depends(get_repo)):
    _require_trial(account, trial_id, repo)
    return [_settled(f) for f in repo.list_flights(account, trial_id)]


@router.post("", response_model=FlightUploads, status_code=201)
def create_flight(
    trial_id: str,
    body: FlightCreate,
    request: Request,
    user: User = Depends(current_user),
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """Records the flight and opens one upload session per file. A chosen
    model must exist (422 otherwise); its label comes from the registry, not
    from the browser."""
    _require_trial(account, trial_id, repo)
    planned = _plan_files(body.files)
    spec = None
    if body.meta.modelId:
        try:
            spec = resolve(body.meta.modelId, repo)
        except UnknownModel as exc:
            raise HTTPException(422, str(exc)) from exc

    fid = new_flight_id()
    prefix = f"accounts/{account}/trials/{trial_id}/flights/{fid}"
    files = [
        StoredFile(role=f.role, name=f.name, bytes=f.size, contentType=_content_type(f.name), key=f"{prefix}/{f.role}/{f.name}")
        for f in planned
    ]
    uploads = _open_sessions(store, files, request.headers.get("origin"))

    meta = {k: v for k, v in body.meta.model_dump().items() if k not in SERVER_FIELDS}
    meta["modelId"] = spec.id if spec else None
    meta["modelLabel"] = spec.label if spec else None
    doc = {
        **meta,
        "id": fid,
        "accountId": account,
        "trialId": trial_id,
        "trialKey": trial_key(account, trial_id),
        "storagePrefix": prefix,
        # what the runs table shows in its Model column; None until a model is chosen
        "model": spec.label if spec else None,
        "status": "awaiting_upload",
        "progress": 0,
        "flagged": None,
        "meanCover": None,
        "error": None,
        "createdBy": user.email or user.uid,
        "createdAt": utcnow(),
        "files": [f.model_dump() for f in files],
    }
    repo.create_flight(doc)
    return {"flight": doc, "uploads": uploads}


@router.get("/{flight_id}", response_model=Flight)
def get_flight(trial_id: str, flight_id: str, account: str = Depends(current_account), repo: Repo = Depends(get_repo)):
    return _require_flight(account, trial_id, flight_id, repo)


@router.post("/{flight_id}/uploads", response_model=FlightUploads)
def reopen_uploads(
    trial_id: str,
    flight_id: str,
    request: Request,
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """New upload sessions for the files that haven't arrived — when the old
    URLs are lost (another browser) or expired (Cloud Storage keeps a session
    for about a week). A file already in the bucket at its size gets none."""
    flight = _require_flight(account, trial_id, flight_id, repo)
    if flight["status"] != "awaiting_upload":
        raise HTTPException(409, "This flight's files have all been uploaded.")
    pending = [StoredFile(**f) for f in flight["files"] if not _arrived(store, f)]
    return {"flight": flight, "uploads": _open_sessions(store, pending, request.headers.get("origin"))}


@router.post("/{flight_id}/complete", response_model=Flight, responses={409: {"description": "Files missing or the wrong size"}})
def complete_upload(
    trial_id: str,
    flight_id: str,
    background: BackgroundTasks,
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """Checks every file is in the bucket at its declared size, records its
    MD5, marks the flight uploaded and starts ingest. Safe to repeat: a
    flight that is already uploaded comes back as it is."""
    flight = _require_flight(account, trial_id, flight_id, repo)
    if flight["status"] != "awaiting_upload":
        return flight

    missing, wrong_size, files = [], [], []
    for f in flight["files"]:
        info = store.stat(f["key"])
        if info is None:
            missing.append(f["name"])
        elif info.size != f["bytes"]:
            wrong_size.append({"name": f["name"], "expected": f["bytes"], "received": info.size})
        else:
            files.append({**f, "md5": info.md5})
    if missing or wrong_size:
        detail = "Some files arrived at the wrong size." if wrong_size else f"Still waiting for {', '.join(missing)}."
        return JSONResponse(status_code=409, content={"detail": detail, "missing": missing, "wrongSize": wrong_size})

    has_ortho = any(f["role"] == "ortho" for f in files)
    fields = {"status": "uploaded", "uploadedAt": utcnow(), "files": files}
    if has_ortho:
        fields["ingest"] = queued()
    # Atomic, so of two racing completes exactly one starts ingest; the other
    # returns the flight as the winner left it.
    if not repo.transition_flight(flight_id, "awaiting_upload", fields):
        return repo.get_flight(account, flight_id)
    flight.update(fields)
    if has_ortho:
        flight["ingest"] = start_ingest(flight_id, repo, store, background)
    return flight


@router.delete("/{flight_id}", status_code=204)
def delete_flight(
    trial_id: str,
    flight_id: str,
    user: User = Depends(current_user),
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """Deletes a flight. One whose upload hasn't finished is abandoned as
    before: any files that did arrive, then the record. Any other flight is
    deleted with everything that belongs to it (delete_flight_data), unless a
    job is still working on it (409)."""
    flight = _require_flight(account, trial_id, flight_id, repo)
    if flight["status"] == "awaiting_upload":
        for f in flight.get("files", []):
            store.delete(f["key"])
        repo.delete_flight(flight_id)
        return Response(status_code=204)
    if is_busy(flight):
        raise HTTPException(409, BUSY_FLIGHT)
    try:
        removed = delete_flight_data(flight, repo, store)
    except UnsafeDelete as exc:  # the guard runs first: nothing was removed
        log.error("flight delete refused: account=%s trial=%s flight=%s: %s", account, trial_id, flight_id, exc)
        raise HTTPException(500, "This flight's files are not in its own folder, so nothing was deleted.") from exc
    log.info("flight deleted: account=%s trial=%s flight=%s objects=%d by=%s", account, trial_id, flight_id, removed, user.email or user.uid)
    return Response(status_code=204)


@router.post("/{flight_id}/ingest", response_model=Flight, status_code=202)
def rerun_ingest(
    trial_id: str,
    flight_id: str,
    background: BackgroundTasks,
    force: bool = False,
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """Builds the flight's COGs again — after a failure, or for a flight
    uploaded before ingest existed. The outputs are overwritten in place."""
    flight = _require_flight(account, trial_id, flight_id, repo)
    if flight["status"] == "awaiting_upload":
        raise HTTPException(409, "The files haven't finished uploading yet.")
    if not any(f["role"] == "ortho" for f in flight.get("files", [])):
        raise HTTPException(422, "This flight has no orthophoto to ingest.")
    state = (flight.get("ingest") or {}).get("state")
    if state in ("queued", "running") and not force:
        raise HTTPException(409, f"Ingest is already {state}. Add ?force=true if it is stuck.")
    repo.update_flight(flight_id, {"ingest": queued()})
    record = start_ingest(flight_id, repo, store, background)
    return {**flight, "ingest": record}


@router.get("/{flight_id}/files/{role}/{name}")
def download_file(
    trial_id: str,
    flight_id: str,
    role: str,
    name: str,
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """Streams an input file back out of the bucket.

    The bucket has public-access-prevention on, so this endpoint is the only
    door. It works for files up to Cloud Run's 32 MiB response limit; larger
    ones will get a short-lived signed download URL instead (with the map viewer),
    which takes the API out of the data path.
    """
    flight = _require_flight(account, trial_id, flight_id, repo)
    match = next((f for f in flight.get("files", []) if f["role"] == role and f["name"] == name), None)
    if not match or not store.exists(match["key"]):
        raise HTTPException(404, "No such file on this flight.")
    return StreamingResponse(
        store.open(match["key"]),
        media_type=match.get("contentType") or "application/octet-stream",
        headers={"Content-Length": str(match["bytes"]), "Content-Disposition": f'inline; filename="{name}"'},
    )


# ---------------------------------------------------------------------------
# processing and results
# ---------------------------------------------------------------------------
@router.post("/{flight_id}/process", response_model=Flight, status_code=202)
def process(
    trial_id: str,
    flight_id: str,
    background: BackgroundTasks,
    body: ProcessRequest | None = Body(default=None),
    force: bool = False,
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """Measures canopy per plot (app/process.py): a new result version, with
    the default model unless `modelId` names another. Ingest starts this by
    itself for a flight with a plot grid; this is for a retry, a rerun after the
    grid or the model changes, or a flight uploaded before processing existed."""
    flight = _require_flight(account, trial_id, flight_id, repo)
    if flight["status"] == "awaiting_upload":
        raise HTTPException(409, "The files haven't finished uploading yet.")
    if not has_plot_grid(flight):
        raise HTTPException(422, "This flight has no plot grid. Processing measures canopy per plot, so it needs the shapefile.")
    ingest_state = (flight.get("ingest") or {}).get("state")
    if ingest_state != "complete":
        why = "failed: retry them first" if ingest_state == "failed" else "still being built"
        raise HTTPException(409, f"The map copies are {why}. Processing reads them.")
    state = (flight.get("processing") or {}).get("state")
    if state in ("queued", "running") and not force:
        raise HTTPException(409, f"Processing is already {state}. Add ?force=true if it is stuck.")
    try:
        spec = resolve((body.modelId if body else None) or None, repo)
    except UnknownModel as exc:
        raise HTTPException(422, str(exc)) from exc
    flight.update(queue_processing(flight, repo, spec.id))
    flight.update(start_processing(flight_id, repo, store, background))
    return flight


def _result(flight: dict, version: int | None, repo: Repo) -> dict:
    if version is None:
        current = (flight.get("result") or {}).get("id")
        doc = repo.get_result(current) if current else None
    else:
        doc = repo.get_result(f"{flight['id']}:v{version}")
    if not doc or doc.get("flightId") != flight["id"]:
        raise HTTPException(404, "No results for this flight yet." if version is None else f"No result version {version} for this flight.")
    return doc


# A version's plots.json never changes, so a few are kept here: a reviewer's every
# decision needs the plot it is about, and its summary recounted.
_PLOTS: OrderedDict[tuple[str, str], list[dict]] = OrderedDict()
_PLOTS_KEPT = 16


def _plots(store: ObjectStore, doc: dict) -> list[dict]:
    key = (store.describe(), doc["files"]["plots"])
    if key not in _PLOTS:
        _PLOTS[key] = json.loads(b"".join(store.open(doc["files"]["plots"])))
        while len(_PLOTS) > _PLOTS_KEPT:
            _PLOTS.popitem(last=False)
    _PLOTS.move_to_end(key)
    return _PLOTS[key]


def _reviewed(doc: dict, store: ObjectStore, repo: Repo) -> tuple[list[dict], dict]:
    """A version's plots and summary with the review decisions merged in."""
    plots = review.merge(_plots(store, doc), repo.list_decisions(doc["flightId"]), doc["version"])
    return plots, review.summarize(doc["summary"], plots)


@router.get("/{flight_id}/results", response_model=FlightResults)
def get_results(
    trial_id: str,
    flight_id: str,
    version: int | None = None,
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """A result version (the flight's current one by default) with every
    plot's numbers and review decision, and the list of all versions."""
    flight = _require_flight(account, trial_id, flight_id, repo)
    doc = _result(flight, version, repo)
    plots, summary = _reviewed(doc, store, repo)
    versions = [
        {
            "version": r["version"],
            "createdAt": r["createdAt"],
            "modelId": r["model"]["id"],
            "modelLabel": r["model"]["label"],
            "plots": r["summary"]["plots"],
            "meanCover": r["summary"]["meanCover"],
            "current": r["id"] == (flight.get("result") or {}).get("id"),
        }
        for r in repo.list_results(flight_id)
    ]
    public = {k: v for k, v in doc.items() if k not in ("files", "accountId", "trialKey")}
    current = doc["id"] == (flight.get("result") or {}).get("id")
    return {**public, "summary": summary, "current": current, "plots": plots, "versions": versions}


def _decide(trial_id: str, flight_id: str, version: int, plot_id: str, decision: str | None, note: str | None, user: User, account: str, repo: Repo, store: ObjectStore) -> dict:
    flight = _require_flight(account, trial_id, flight_id, repo)
    doc = _result(flight, version, repo)
    current = (flight.get("result") or {}).get("version")
    if version != current:
        raise HTTPException(409, f"Version {version} isn't this flight's current result; review version {current}.")
    plot = next((p for p in _plots(store, doc) if p["plotId"] == plot_id), None)
    if plot is None:
        raise HTTPException(404, f"No plot '{plot_id}' in version {version}.")
    existing = repo.get_decision(review.decision_id(flight_id, plot_id))
    repo.put_decision(review.record(existing, flight=flight, plot=plot, version=version, decision=decision, note=note, by=user.email or user.uid, at=utcnow()))
    plots, summary = _reviewed(doc, store, repo)
    # The flights table and the trials list count what still needs a person.
    repo.update_flight(flight_id, {"flagged": summary["pending"]})
    return {"plot": next(p for p in plots if p["plotId"] == plot_id), "summary": summary}


@router.put("/{flight_id}/results/{version}/decisions/{plot_id:path}", response_model=DecisionOutcome)
def decide_plot(
    trial_id: str,
    flight_id: str,
    version: int,
    plot_id: str,
    body: DecisionRequest,
    user: User = Depends(current_user),
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """Accept or reject a plot's measurement in the flight's current result.
    Replaces any earlier decision on the plot (kept in its history). A rejected
    plot leaves the trait series and is marked in the CSV (app/review.py)."""
    return _decide(trial_id, flight_id, version, plot_id, body.decision, body.note, user, account, repo, store)


@router.delete("/{flight_id}/results/{version}/decisions/{plot_id:path}", response_model=DecisionOutcome)
def clear_decision(
    trial_id: str,
    flight_id: str,
    version: int,
    plot_id: str,
    user: User = Depends(current_user),
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """Take a plot's decision back: it is the model's call again (flagged plots
    need review again). The cleared decision stays in the plot's history."""
    return _decide(trial_id, flight_id, version, plot_id, None, None, user, account, repo, store)


# ---------------------------------------------------------------------------
# brush corrections
# ---------------------------------------------------------------------------
def _current_or_none(flight: dict, repo: Repo) -> dict | None:
    current = (flight.get("result") or {}).get("id")
    return repo.get_result(current) if current else None


def _correction_out(rec: dict, applied: dict[str, int]) -> dict:
    return {
        "plotId": rec["plotId"],
        "strokes": rec.get("strokes") or [],
        "revision": rec.get("revision") or 0,
        "by": rec.get("by"),
        "at": rec.get("at"),
        "pending": corrections.is_pending(rec, applied),
    }


@router.get("/{flight_id}/corrections", response_model=FlightCorrections)
def list_corrections(
    trial_id: str,
    flight_id: str,
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
):
    """Every plot's brush strokes on the flight, and the plots whose strokes
    the current result doesn't include yet (`pending`): processing the flight
    again applies them, as a new version."""
    flight = _require_flight(account, trial_id, flight_id, repo)
    doc = _current_or_none(flight, repo)
    applied = corrections.applied_in(doc)
    records = [r for r in repo.list_corrections(flight_id) if r.get("strokes") or r["plotId"] in applied]
    return {
        "version": doc["version"] if doc else None,
        "plots": [_correction_out(r, applied) for r in sorted(records, key=lambda r: r["plotId"])],
        "pending": corrections.pending(records, doc),
    }


@router.put("/{flight_id}/corrections/{plot_id:path}", response_model=CorrectionSaved)
def save_correction(
    trial_id: str,
    flight_id: str,
    plot_id: str,
    body: CorrectionRequest,
    user: User = Depends(current_user),
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """Saves a plot's brush strokes, replacing what was there (an empty list
    clears them). The numbers change when the flight is processed again: the
    run lays every plot's strokes onto the canopy before splitting it."""
    flight = _require_flight(account, trial_id, flight_id, repo)
    doc = _current_or_none(flight, repo)
    if not doc:
        raise HTTPException(409, "This flight has no results to correct yet.")
    if not any(p["plotId"] == plot_id for p in _plots(store, doc)):
        raise HTTPException(404, f"No plot '{plot_id}' in this flight's results.")
    existing = repo.get_correction(corrections.correction_id(flight_id, plot_id))
    strokes = [s.model_dump() for s in body.strokes]
    rec = corrections.record(existing, flight=flight, plot_id=plot_id, strokes=strokes, by=user.email or user.uid, at=utcnow())
    repo.put_correction(rec)
    return {"plot": _correction_out(rec, corrections.applied_in(doc)), "pending": corrections.pending(repo.list_corrections(flight_id), doc)}


@router.get("/{flight_id}/map", response_model=FlightMap)
def get_map(
    trial_id: str,
    flight_id: str,
    response: Response,
    version: int | None = None,
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """Signed links to the flight's viewing COG and, once it has results, to a
    result version's assignment raster (the current one by default). The browser
    reads them with Range requests, straight from the bucket, which is how the
    Reviewer draws a plot without the API in the data path. The links expire
    after MAP_LINK_MINUTES; ask again before then."""
    flight = _require_flight(account, trial_id, flight_id, repo)
    ingest = flight.get("ingest") or {}
    view = ingest.get("view") or {}
    if ingest.get("state") != "complete" or not view.get("key"):
        raise HTTPException(409, "The map copies aren't built yet.")
    doc = _result(flight, version, repo) if version is not None or flight.get("result") else None
    ttl = settings.MAP_LINK_MINUTES * 60
    try:
        body: dict = {"view": {"url": store.signed_url(view["key"], ttl), "bytes": view.get("bytes")}, "result": None}
        if doc:
            layers = doc.get("layers") or {}
            body["result"] = {
                "version": doc["version"],
                "assignment": {"url": store.signed_url(doc["files"]["assignment"], ttl)},
                "noPlotValue": layers.get("noPlotValue"),
                "plotBoxes": bool(layers.get("plotBoxes")),
            }
    except SigningUnavailable as exc:
        log.warning("map links for %s: %s", flight_id, exc)
        raise HTTPException(503, str(exc)) from exc
    # The links are credentials: no cache between here and the browser may keep them.
    response.headers["Cache-Control"] = "no-store"
    expires = datetime.now(timezone.utc) + timedelta(seconds=ttl)
    return {**body, "expiresAt": expires.isoformat(timespec="seconds"), "expiresInSeconds": ttl}


def _result_file(store: ObjectStore, key: str, media_type: str, filename: str, disposition: str) -> StreamingResponse:
    info = store.stat(key)
    if info is None:
        raise HTTPException(404, "That file of the result is missing.")
    return StreamingResponse(
        store.open(key),
        media_type=media_type,
        headers={"Content-Length": str(info.size), "Content-Disposition": f'{disposition}; filename="{filename}"'},
    )


def _export_name(flight: dict, version: int, suffix: str) -> str:
    stem = re.sub(r"[^A-Za-z0-9._-]+", "_", f"{flight['trialId']}_{flight.get('flightDate', '')}_canopy_v{version}")
    return f"{stem}{suffix}"


@router.get("/{flight_id}/results/csv")
def download_results_csv(
    trial_id: str,
    flight_id: str,
    version: int | None = None,
    fmt: Literal["cirad", "full"] = Query("full", alias="format"),
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """The result as CSV. `format=full` (the default): the research pipeline's
    columns, then the platform's, then the review: `review` (accepted,
    corrected, rejected, pending or passed), who and when, then `rep_source`
    ('auto', 'field' or empty, from the version's stored mapping). `format=cirad`: the
    CIRAD layout (app/export.py). A corrected plot's numbers are the ones
    measured with its brush strokes."""
    flight = _require_flight(account, trial_id, flight_id, repo)
    doc = _result(flight, version, repo)
    if store.stat(doc["files"]["csv"]) is None:
        raise HTTPException(404, "That file of the result is missing.")
    plots, _ = _reviewed(doc, store, repo)
    by_id = {p["plotId"]: p for p in plots}
    reader = csv.DictReader(io.StringIO(b"".join(store.open(doc["files"]["csv"])).decode("utf-8")))
    trial = repo.get_trial(account, trial_id) or {}
    name = export.canopy_filename(trial.get("site"), trial_id, flight.get("flightDate", ""), doc["version"], full=fmt == "full")
    # from the mapping this version ran with: results never change, the flight's mapping can
    reps_from = export.rep_source((doc.get("settings") or {}).get("mapping"))
    if fmt == "cirad":
        data = export.cirad_csv(
            reader, by_id, trial=trial.get("name", ""), site=trial.get("site", ""), flight_date=flight.get("flightDate", ""), reps_from=reps_from
        )
    else:
        out = io.StringIO()
        writer = csv.DictWriter(out, fieldnames=[*(reader.fieldnames or []), "review", "reviewed_by", "reviewed_at", "rep_source"], lineterminator="\n")
        writer.writeheader()
        for row in reader:
            writer.writerow({**row, **review.review_fields(by_id.get(row.get("plot_id"), {})), "rep_source": reps_from})
        data = out.getvalue().encode("utf-8")
    return Response(
        data,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Length": str(len(data)), "Content-Disposition": f'attachment; filename="{name}"'},
    )


@router.get("/{flight_id}/results/overlay")
def get_results_overlay(
    trial_id: str,
    flight_id: str,
    version: int | None = None,
    account: str = Depends(current_account),
    repo: Repo = Depends(get_repo),
    store: ObjectStore = Depends(get_store),
):
    """The field picture: each plot's canopy in its own colour, boxes in red."""
    flight = _require_flight(account, trial_id, flight_id, repo)
    doc = _result(flight, version, repo)
    return _result_file(store, doc["files"]["overlay"], "image/webp", _export_name(flight, doc["version"], ".webp"), "inline")
