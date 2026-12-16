"""
Starting the jobs that work on a flight: ingest (orthophoto → COGs) and
processing (canopy per plot), in that order. Where each runs is a setting
(INGEST_RUNNER, PROCESS_RUNNER), not a code path:

  inline    the API runs app.ingest itself, after the response has gone out.
            Local runs only — on Cloud Run, a container's CPU is throttled
            once its response is sent, and GDAL has no place in the API's 512 MiB.
  cloudrun  the API asks Cloud Run to execute the job INGEST_JOB with
            FLIGHT_ID set, and returns. The job is the same image with a
            different command, sized for rasters, billed only while it runs.
  off       the flight is recorded as queued and nothing starts. Tests.

Processing follows ingest by itself (PROCESS_AFTER_INGEST): when ingest has
built the COGs of a flight with a plot grid, it starts processing. On Cloud
Run that call comes from inside the ingest job, which runs as the API's
account, so that account needs the same role on croplytix-process.

Starting a job execution is one authenticated POST to the Cloud Run Admin API.
It goes through google-auth's AuthorizedSession — already installed with
google-cloud-storage — rather than the google-cloud-run client library, which
would add a dependency for a single call. The API's service account needs
`run.jobs.runWithOverrides` on the job (roles/run.jobsExecutorWithOverrides);
the runbook grants it.
"""

from __future__ import annotations

import logging
from functools import lru_cache

from fastapi import BackgroundTasks

from .db import Repo, utcnow
from .settings import settings
from .storage import ObjectStore

log = logging.getLogger("croplytix.jobs")

RUN_API = "https://run.googleapis.com/v2"


class JobStartError(Exception):
    pass


@lru_cache(maxsize=1)
def _cloud_session():
    import google.auth
    from google.auth.transport.requests import AuthorizedSession

    credentials, project = google.auth.default(scopes=["https://www.googleapis.com/auth/cloud-platform"])
    return AuthorizedSession(credentials), project


def run_cloud_job(
    flight_id: str | None,
    session=None,
    project: str | None = None,
    job: str | None = None,
    env: dict[str, str] | None = None,
    timeout: int | None = None,
) -> str:
    """Starts one execution of a job (the ingest job unless `job` says otherwise)
    with FLIGHT_ID set, and any `env` besides (the label-set task sends TASK
    and LABELSET_ID, and no flight). `timeout`, in seconds, replaces the job's
    task timeout for this execution only (a training run needs hours). Returns
    the operation name."""
    job = job or settings.INGEST_JOB
    if not settings.INGEST_REGION:
        raise JobStartError("Running jobs on Cloud Run needs INGEST_REGION (the jobs' region).")
    if session is None:
        session, adc_project = _cloud_session()
        project = project or settings.GCP_PROJECT or adc_project
    url = f"{RUN_API}/projects/{project}/locations/{settings.INGEST_REGION}/jobs/{job}:run"
    variables = [{"name": "FLIGHT_ID", "value": flight_id}] if flight_id else []
    variables += [{"name": name, "value": value} for name, value in (env or {}).items()]
    body: dict = {"overrides": {"containerOverrides": [{"env": variables}]}}
    if timeout:
        body["overrides"]["timeout"] = f"{int(timeout)}s"
    response = session.post(url, json=body, timeout=20)
    if response.status_code >= 400:
        try:
            detail = response.json()["error"]["message"]
        except Exception:
            detail = response.text[:300]
        raise JobStartError(f"Cloud Run refused to start {job} ({response.status_code}): {detail}")
    return response.json().get("name", "")


def queued() -> dict:
    return {"state": "queued", "queuedAt": utcnow()}


def start_ingest(flight_id: str, repo: Repo, store: ObjectStore, background: BackgroundTasks) -> dict:
    """Kicks off ingest for a flight already recorded as queued. Returns the
    flight's `ingest` record as it stands when the request answers."""
    record = (repo.get_flight_unscoped(flight_id) or {}).get("ingest") or queued()
    if settings.INGEST_RUNNER == "off":
        return record
    if settings.INGEST_RUNNER == "inline":
        from .ingest import ingest_flight

        background.add_task(
            ingest_flight,
            flight_id,
            repo,
            store,
            view_compression=settings.VIEW_COMPRESSION,
            source_dir=settings.INGEST_SOURCE_DIR,
            then_process=settings.PROCESS_AFTER_INGEST,
        )
        return record

    # cloudrun: synchronous on purpose — one quick HTTPS call, made while the
    # request still holds the CPU.
    try:
        operation = run_cloud_job(flight_id)
        log.info("ingest %s: started %s", flight_id, operation)
        return record
    except Exception as exc:
        log.exception("ingest %s: could not start the job", flight_id)
        failed = {**record, "state": "failed", "finishedAt": utcnow(), "error": f"Could not start ingest: {exc}"}
        repo.update_flight(flight_id, {"ingest": failed})
        return failed


# ---------------------------------------------------------------------------
# processing
# ---------------------------------------------------------------------------
def has_plot_grid(flight: dict) -> bool:
    return any(f["role"] == "shapefile" for f in flight.get("files", []))


def queue_processing(flight: dict, repo: Repo, model_id: str) -> dict:
    """Records a processing run as queued under the flight's next result
    version and returns the fields written. Versions only go up, so a run
    never overwrites another's outputs."""
    version = (flight.get("resultCount") or 0) + 1
    fields = {
        "status": "queued",
        "progress": 0,
        "error": None,
        "resultCount": version,
        "processing": {"state": "queued", "version": version, "modelId": model_id, "queuedAt": utcnow()},
    }
    repo.update_flight(flight["id"], fields)
    return fields


def start_processing(flight_id: str, repo: Repo, store: ObjectStore, background: BackgroundTasks | None) -> dict:
    """Starts a run already recorded as queued. Returns the flight's fields as
    they stand when the call returns. Without `background` (inside the ingest
    job, or after an inline ingest) an inline run happens right here."""
    if settings.PROCESS_RUNNER == "off":
        return {}
    if settings.PROCESS_RUNNER == "inline":
        from .process import process_flight

        if background is None:
            process_flight(flight_id, repo, store, source_dir=settings.INGEST_SOURCE_DIR)
        else:
            background.add_task(process_flight, flight_id, repo, store, source_dir=settings.INGEST_SOURCE_DIR)
        return {}
    try:
        operation = run_cloud_job(flight_id, job=settings.PROCESS_JOB)
        log.info("process %s: started %s", flight_id, operation)
        return {}
    except Exception as exc:
        log.exception("process %s: could not start the job", flight_id)
        flight = repo.get_flight_unscoped(flight_id) or {}
        processing = {**(flight.get("processing") or {}), "state": "failed", "finishedAt": utcnow(), "error": f"Could not start processing: {exc}"}
        fields = {"status": "failed", "error": processing["error"], "processing": processing}
        repo.update_flight(flight_id, fields)
        return fields


def process_after_ingest(flight_id: str, repo: Repo, store: ObjectStore) -> bool:
    """Called when ingest has built a flight's COGs: starts processing if the
    flight has a plot grid and no run is under way. It uses the model chosen at
    upload, or the default model when none was chosen. A chosen model that no
    longer exists fails the run with a clear error: it does not fall back."""
    from .model_registry import DEFAULT_MODEL_ID, UnknownModel, resolve

    flight = repo.get_flight_unscoped(flight_id)
    if not flight or not has_plot_grid(flight):
        return False
    if (flight.get("processing") or {}).get("state") in ("queued", "running"):
        return False
    model_id = flight.get("modelId") or DEFAULT_MODEL_ID
    try:
        resolve(model_id, repo)
    except UnknownModel:
        error = f"Model {model_id} is not available."
        processing = {
            "state": "failed",
            "version": (flight.get("resultCount") or 0) + 1,
            "modelId": model_id,
            "finishedAt": utcnow(),
            "error": error,
        }
        repo.update_flight(flight_id, {"status": "failed", "error": error, "processing": processing})
        log.warning("process %s: not started, %s", flight_id, error)
        return False
    queue_processing(flight, repo, model_id)
    start_processing(flight_id, repo, store, None)
    return True


# ---------------------------------------------------------------------------
# label sets
# ---------------------------------------------------------------------------
def start_label_set(set_id: str, repo: Repo, store: ObjectStore, background: BackgroundTasks | None) -> dict:
    """Starts building a label set already recorded as queued (app/labelsets.py),
    where processing runs (PROCESS_RUNNER): inline in this process, as an
    execution of PROCESS_JOB with TASK=labels, or not at all (off). Returns the
    record's fields as they stand when the call returns."""
    if settings.PROCESS_RUNNER == "off":
        return {}
    if settings.PROCESS_RUNNER == "inline":
        from .labelsets import build_label_set

        if background is None:
            build_label_set(set_id, repo, store)
        else:
            background.add_task(build_label_set, set_id, repo, store)
        return {}
    try:
        operation = run_cloud_job(None, job=settings.PROCESS_JOB, env={"TASK": "labels", "LABELSET_ID": set_id})
        log.info("label set %s: started %s", set_id, operation)
        return {}
    except Exception as exc:
        log.exception("label set %s: could not start the job", set_id)
        fields = {"status": "failed", "finishedAt": utcnow(), "error": f"Could not start the label-set job: {exc}"}
        repo.update_label_set(set_id, fields)
        return fields


# ---------------------------------------------------------------------------
# training runs
# ---------------------------------------------------------------------------
def _timeout_text(minutes: int) -> str:
    """240 as "4h", 90 as "90m": the form gcloud's --task-timeout takes."""
    return f"{minutes // 60}h" if minutes % 60 == 0 else f"{minutes}m"


def start_training_run(run_id: str, repo: Repo, store: ObjectStore, background: BackgroundTasks | None) -> dict:
    """Starts a training run already recorded as queued (app/training/runs.py),
    where processing runs (PROCESS_RUNNER): inline in this process, as an
    execution of PROCESS_JOB with TASK=train, or not at all (off). On Cloud Run
    the run gets TRAIN_TIMEOUT_MINUTES as its timeout, unless
    TRAIN_TIMEOUT_OVERRIDE is false. Returns the record's fields as they stand
    when the call returns."""
    if settings.PROCESS_RUNNER == "off":
        return {}
    if settings.PROCESS_RUNNER == "inline":
        from .training.runs import run_training

        if background is None:
            run_training(run_id, repo, store)
        else:
            background.add_task(run_training, run_id, repo, store)
        return {}
    override = settings.TRAIN_TIMEOUT_OVERRIDE
    try:
        operation = run_cloud_job(
            None,
            job=settings.PROCESS_JOB,
            env={"TASK": "train", "RUN_ID": run_id},
            timeout=settings.TRAIN_TIMEOUT_MINUTES * 60 if override else None,
        )
        log.info("training run %s: started %s", run_id, operation)
        return {}
    except Exception as exc:
        log.exception("training run %s: could not start the job", run_id)
        error = f"Could not start the training job: {exc}"
        if override:
            region = f" --region {settings.INGEST_REGION}" if settings.INGEST_REGION else ""
            error += (
                " If Cloud Run refused the time limit, set it on the job once: "
                f"gcloud run jobs update {settings.PROCESS_JOB}{region} --task-timeout {_timeout_text(settings.TRAIN_TIMEOUT_MINUTES)}, "
                "then set TRAIN_TIMEOUT_OVERRIDE=false and start the run again."
            )
        fields = {"status": "failed", "finishedAt": utcnow(), "error": error}
        repo.update_training_run(run_id, fields)
        return fields
