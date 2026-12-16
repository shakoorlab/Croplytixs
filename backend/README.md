# Croplytix backend

FastAPI service that owns two things: **trials** (a season-long experiment with a
plot roster) and **flights** (one capture date's inputs plus the run configuration).
Files go to a Cloud Storage bucket, records go to Firestore, the service runs on
Cloud Run. Setup and deploy: [`docs/gcp-setup.md`](docs/gcp-setup.md).

```
browser ──HTTPS──▶ Cloud Run: croplytix-api (this image)
   │                  │
   │                  ├── records ──▶ Firestore (default)   trials/{account}:{trial}, flights/{flight}
   │                  └── upload sessions, then checks ──┐
   │                                                     ▼
   └── file bytes, 8 MiB chunks ──────────────▶ GCS bucket   accounts/{account}/trials/{trial}/flights/{flight}/{role}/{file}
```

Every record and file belongs to one account — today, one per signed-in user —
and the API only ever shows a caller their own account's (`app/db.py`).

## Why it is shaped this way

**Bytes in a bucket, records in a database.** A database is for things you query —
"every flight in trial X, newest first". Object storage is for things you stream —
a 40 MB GeoTIFF. Firestore caps documents at 1 MiB and bills per read, so an image
inside a document would be both impossible and expensive; a bucket bills per GB and
streams. Each flight document therefore stores *where* its files are (`files[].key`),
never the files.

**Adapters behind a seam.** `app/storage.py` and `app/db.py` each define a small
Protocol with two implementations: the Google one and a local one (folder / dict).
The routers only see the Protocol. That is what lets `pytest` run with no
credentials, lets you poke at `/docs` on a laptop with no cloud, and would let the
bucket move (S3, MinIO) by touching one file.

**Configuration by environment.** `app/settings.py` reads everything from env vars.
One Docker image, three environments: laptop (`.env`), Cloud Run
(`deploy/env.cloudrun.yaml`), and — if ever needed — the free-tier VM.

**File bytes never pass through the API.** Cloud Run refuses requests over 32 MiB,
and an orthophoto is gigabytes. The API opens a Cloud Storage *resumable upload
session* per file, the browser sends the bytes straight to the bucket, and a final
`complete` call has the API check every file arrived at its declared size before
the flight counts as uploaded (`app/routers/flights.py`, `app/storage.py`).

**Sync handlers.** Google's client libraries block. FastAPI runs plain `def` routes
in a thread pool, so a slow upload never stalls the event loop; `async def` around
a blocking call would.

**Derived columns are derived.** `flightDates`, `processed`, `flagged` on a trial are
computed from its flights on every read rather than stored, so they cannot drift.

## Run locally

```bash
pip install -r requirements-dev.txt
cp .env.example .env            # defaults to local folder + in-memory records
uvicorn app.main:app --reload --port 8000
open http://localhost:8000/docs
pytest
```

To run locally against the real bucket and database, see the optional section at
the end of `docs/gcp-setup.md` (Application Default Credentials).

## API

| Method | Path | What |
|---|---|---|
| GET | `/api/health` | liveness + which adapters are wired |
| GET / POST | `/api/trials` | list / create (JSON body, see `TrialCreate`) |
| GET | `/api/trials/{trial_id}` | one trial with derived stats |
| GET | `/api/me` | who the token says you are |
| GET / POST | `/api/trials/{trial_id}/flights` | list / create: JSON `{meta, files: [{role, name, size}]}` → the flight (`awaiting_upload`) + one upload URL per file |
| GET | `/api/trials/{trial_id}/flights/{flight_id}` | one flight |
| POST | `/api/trials/{trial_id}/flights/{flight_id}/complete` | check the files arrived, record their MD5s, mark `uploaded`, start ingest |
| POST | `/api/trials/{trial_id}/flights/{flight_id}/uploads` | new upload URLs for files that haven't arrived (lost or expired URLs) |
| DELETE | `/api/trials/{trial_id}/flights/{flight_id}` | abandon a flight whose upload hasn't finished |
| POST | `/api/trials/{trial_id}/flights/{flight_id}/ingest` | build the flight's COGs again (`?force=true` if stuck) |
| GET | `/api/trials/{trial_id}/flights/{flight_id}/files/{role}/{name}` | stream a stored file back (up to 32 MiB) |
| POST | `/api/trials/{trial_id}/flights/{flight_id}/process` | measure canopy per plot as a new result version (`{modelId}` optional; `?force=true` if stuck) |
| GET | `/api/trials/{trial_id}/flights/{flight_id}/results` | the current result (or `?version=n`): summary, every plot, all versions |
| GET | `/api/trials/{trial_id}/flights/{flight_id}/results/csv` | the result as CSV (the research pipeline's columns first, each plot's review last: accepted, corrected, rejected, pending or passed) |
| PUT / DELETE | `/api/trials/{trial_id}/flights/{flight_id}/results/{version}/decisions/{plot_id}` | accept or reject a plot of the current result (`{decision, note}`), or take it back (app/review.py) |
| GET | `/api/trials/{trial_id}/flights/{flight_id}/corrections` | every plot's brush strokes, and the plots whose strokes the current result doesn't include yet (`pending`) |
| PUT | `/api/trials/{trial_id}/flights/{flight_id}/corrections/{plot_id}` | save a plot's brush strokes (`{strokes}`, `[]` clears); the next process run applies them (app/corrections.py) |
| GET | `/api/trials/{trial_id}/flights/{flight_id}/results/overlay` | the result's field picture (WebP) |
| GET | `/api/trials/{trial_id}/flights/{flight_id}/map` | short-lived signed links to the viewing COG and a result's assignment raster (`?version=n`), read by the browser with Range requests |
| GET | `/api/models` | the models a flight can be processed with: Base v1, then every Global version that is not archived; `current` marks the current Global |
| GET | `/api/models/all` | Model manager only: every Base and Global version, archived ones too, with `created_by` and `created_at` |
| POST | `/api/models/{model_id}/activate` | Model manager only: make a Global version the current Global (Roll back, Make active). Not Base, not an archived version |
| POST | `/api/models/{model_id}/archive` | Model manager only: take a Global version out of the model list. It still resolves. Not Base, not the current Global |
| POST | `/api/models/{model_id}/unarchive` | Model manager only: put an archived Global version back in the model list |
| DELETE | `/api/models/{model_id}` | Model manager only: delete a Global version from v2 up, its weights and its record. Blocked while it is current, while a result or a flight names it, or while a working run starts from it |
| POST | `/api/models/reset-global` | Model manager only: make Global v1 current again (unarchived if need be) and archive every other Global version. Deletes nothing |
| GET / POST | `/api/trials/{trial_id}/label-sets` | list (newest first) / make a label set of confirmed plots in the lab's training format: `{kind: export or submission, flightIds, permission}` (app/labelsets.py). A submission needs `permission: true` and a yam trial; 409 when its plots were already submitted |
| GET | `/api/trials/{trial_id}/label-sets/preview` | what a set would hold, without building it (`?kind=&flightIds=a,b`); for a submission also new, changed and alreadySubmitted |
| GET | `/api/trials/{trial_id}/label-sets/{set_id}` | one label set: status (queued, running, complete or failed), counts, error |
| GET | `/api/trials/{trial_id}/label-sets/{set_id}/download` | a signed link to the set's labels.zip, good for 15 minutes; 409 until the set is complete |
| GET | `/api/model-requests` | Model manager only: submissions of every account, newest first (`?state=pending`, the default, or `approved`, `denied`, `revoked`, `all`) |
| GET | `/api/model-requests/{set_id}/download` | Model manager only: a signed link to a submission's labels.zip, good for 15 minutes; 409 until it is complete |
| POST | `/api/model-requests/{set_id}/approve` | Model manager only: approve a complete, pending submission |
| POST | `/api/model-requests/{set_id}/deny` | Model manager only: deny a pending submission, `{reason}` (1 to 500 characters); the member sees the reason |
| POST | `/api/model-requests/{set_id}/revoke` | Model manager only: revoke an approved submission, `{reason}` (1 to 500 characters). Its plots leave the next training run and can be submitted again; runs already made keep them. Who approved it and when stay on the review. 409 while a training run is working |
| POST | `/api/model-runs` | Model manager only: start a training run of the Global model on approved submissions, `{note?}` (app/training). 409 while a run is queued or running; 422 when no approved plot can train. Nothing here makes a model active |
| GET | `/api/model-runs` | Model manager only: every training run, newest first |
| GET | `/api/model-runs/pool` | Model manager only: what a run started now would train on (the pool's counts and warnings) and the current Global. Always 200: `ready` is false, with the `reason`, when no plot can train. Writes nothing |
| GET | `/api/model-runs/{run_id}` | Model manager only: one run: status (queued, running, scoring, complete or failed), parent, settings, counts, progress, candidate, report, error |
| GET | `/api/model-runs/{run_id}/report` | Model manager only: a complete run's full report (`report.json`): the per-site table, one row per test plot and the loss curve. 404 when the run is not complete or the file is missing |
| POST | `/api/model-runs/{run_id}/promote` | Model manager only: make a complete run's candidate the next Global version and the current Global |
| POST | `/api/model-runs/{run_id}/reject` | Model manager only: record that a complete run's candidate is not used. Its files are kept |
| DELETE | `/api/model-runs/{run_id}` | Model manager only: delete a run that is not working: its snapshot, its candidate and its record |
| GET | `/api/model-events` | Model manager only: the audit trail of the actions on models and runs, newest first |
| PUT / DELETE | `/api/local-uploads/{session_id}` | local runs only: stands in for Cloud Storage's upload sessions |
| GET / HEAD | `/api/local-objects/{token}` | local runs only: stands in for Cloud Storage's signed URLs (Range requests included) |

Every route but `/api/health` and the two local stand-ins needs a signed-in user.

`/docs` has the live version with schemas and a try-it-out form.

### Global versions and the Model manager's actions

The rules are in `app/model_actions.py`; where each model lives is in
`app/model_registry.py`.

- Base v1 and Global v1 are in code. Global v2 and up are Firestore documents,
  `models/{modelId}`. Their weights are at `models/global/{modelId}/model.pt`.
- `config/globalActive` names the current Global. With no such document, Global
  v1 is current. A training run starts from the current Global.
- Promote copies the candidate's weights, checks their SHA-256, adds the next
  version and makes it current. A run whose parent is no longer the current
  Global is not promoted: start a new run. A per-site check that did not pass
  is a warning, not a block.
- The per-site check reports IoU, Dice, the cover error and the R² of cover.
  R² needs at least 5 test plots; the decision uses IoU only.
- A promoted version's `scores` hold the candidate's figures on the run's
  held-out test plots, and `scores.compared` holds the parent's and Base's on
  the same plots: `{testPlots, sites, parent, base}`. Versions promoted before
  this field was added do not have it.
- A version number is never used again, even after a delete.
- An archived version is not in the model list, but it still resolves: old
  results open and run again.
- Base v1 is never archived or deleted. Global v1 is never deleted.
- Every action takes `?dryRun=true`: it says what it would do and writes
  nothing. Every answer has the shape `{action, target, allowed, changes,
  blockedBy, warnings, message}`.
- An action that is not allowed, or that would change nothing, answers 409 and
  writes nothing. If the copied weights' SHA-256 is wrong, the copy is deleted,
  nothing else is written, and the answer is 500.
- Each real action writes one audit event, `modelEvents/{eventId}`. A dry run or
  a blocked action writes none.
- A delete reaches only the folders of that run or that version
  (`app/storage.py`, `check_run_prefix` and `check_model_prefix`).

## Known limits, and what fixes them

- **Downloads ≤ 32 MiB.** `GET …/files/…` streams through the API, so Cloud Run's
  response limit applies. The map files already go to the browser through signed
  links (`GET …/map`, docs/gcp-setup.md step 14); downloads of uploaded files can
  move onto the same links.
- **One account per user.** Nobody sees anyone else's trials yet. Sharing between
  accounts is a later decision; `app.auth.account_id_for` is the one place that
  decides which account a user acts for.
- **Processing follows ingest.** Ingest (`app/ingest.py`, the Cloud Run job
  `croplytix-ingest`) turns each ortho into a lossless COG and a viewing COG. For a
  flight with a plot grid it then starts processing (`app/process.py`, the job
  `croplytix-process`, its own image: `Dockerfile.process`), which runs the lab's
  U-Net over the field and a seeded watershed per plot (`app/pipeline/`), writes a
  new result version and moves `status` through `queued`, `running` and `complete`.
  `scripts/check_pipeline.py` checks the pipeline against the model handoff's
  expected outputs. Its tests (`tests/test_pipeline.py`, `tests/test_process.py`)
  need the processing libraries and are skipped without them:
  `pip install --index-url https://download.pytorch.org/whl/cpu torch==2.14.1 torchvision==0.29.1 && pip install -r requirements-process.txt`.
- **Reviews live beside results, not in them.** A result version never changes.
  Accept and Reject (`app/review.py`) and brush corrections (`app/corrections.py`)
  are kept per plot in Firestore and merged into every read of a result. Every
  process run lays the flight's brush strokes onto the canopy before the
  watershed (`app/pipeline/brush.py`), so the Reviewer's Recompute is an ordinary
  run that reuses the canopy map. A plot measured with its strokes reads as
  accepted with an edit ("Corrected") until someone decides on that version.
