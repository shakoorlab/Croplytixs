# PlotLytix

PlotLytix (code name Croplytix) measures canopy cover per plot from drone orthophotos of yam field trials. You upload an orthophoto and its plot shapefile. The app runs the lab's U-Net canopy model over the field and splits the canopy between plots. You review each plot, then export the results and the season traits.

Web app: https://croplytix-web-l3aqj652oq-uc.a.run.app

## Use the app

The full guide is in [docs/USER_GUIDE.md](docs/USER_GUIDE.md).

### What you need

- An account. Ask the lab to add you. There is no sign-up page.
- For each flight: one orthophoto (GeoTIFF, RGB) and the plot grid as a shapefile (`.shp`, `.shx`, `.dbf`, `.prj`, or one `.zip`).
- The model works best at about 2.3 cm per pixel (12 m flight height).

### The flow

1. **Make a trial.** Open **Field Trials**, click **New trial**, and add the field map (plot, genotype, rep) if you have one.
2. **Upload a flight.** Click **Upload imagery**, add the orthophoto and the shapefile, check the plot grid preview, and select the model. The app then runs the model.
3. **Read the results.** The flight page shows cover and canopy area per plot. **Run again** with another model makes a new result version. Old versions stay.
4. **Review plots.** In **Review**, open the Reviewer. Accept or reject each flagged plot. Paint corrections with the brush, then click **Recompute**.
5. **Traits.** Growth curves and season traits per genotype, from every plot that is not rejected. Day 0 is the trial's first flight.
6. **Compare.** Put two result versions of a flight side by side, for example Base v1 and a Global version.
7. **Export.** **Export CSV** on the flight page, **Export Traits CSV** on Traits.
8. **Share plots for the Global model** (optional). Click **Training labels**, then **Submit for Global**. A Model manager reviews each submission.

### Models

| Model | What it is |
|---|---|
| Base v1 | The lab's U-Net, trained on 75 Roujol A plots. It never changes. It is the default |
| Global v1 | A copy of Base v1. It is the start of the shared model |
| Global v2 and later | Trained from approved plots by a Model manager. Each version can be rolled back |

### Roles

- **Member**: uploads, reviews, exports and submits plots for the Global model.
- **Model manager**: also approves, denies or revokes submissions, trains Global versions, and promotes, rolls back, archives or deletes them.

## For developers

### Parts

| Part | Where | What it does |
|---|---|---|
| Web app | `frontend/` | React 19, Vite 7, MUI 7, JavaScript. Cloud Run service `croplytix-web` (nginx forwards `/api` to the API) |
| API | `backend/app/` | FastAPI. Cloud Run service `croplytix-api` |
| Ingest job | `backend/app/ingest.py` | Cloud Run job `croplytix-ingest`. Makes the map copies (COGs) of an orthophoto |
| Processing job | `backend/app/process.py`, `pipeline/`, `training/` | Cloud Run job `croplytix-process`. `TASK=process` runs the model, `TASK=labels` builds label sets, `TASK=train` trains a Global version |
| Records | Firestore | Trials, flights, results, decisions, corrections, label sets, models, training runs, audit events |
| Files | Cloud Storage bucket | Orthophotos, map copies, results, model weights, label sets, training snapshots |

GCP project `not-croplytixs`, region `us-central1`. There is one environment: every deploy is production. The model weights are in the bucket, not in this repository. Each model is pinned by its SHA-256.

### Run and test locally

```bash
# backend (Python 3.11)
cd backend
pip install -r requirements-dev.txt -r requirements-process.txt   # plus PyTorch 2.14.1
pytest -q
uvicorn app.main:app --port 8000

# frontend (Node 22)
cd frontend
npm ci
npm test
npm run lint
npm start            # http://localhost:3000
```

- `backend/.env` comes from `backend/.env.example`. With `DB_BACKEND=memory`, local records are lost when the API restarts.
- `frontend/.env.local` sets the Firebase key and `VITE_API_PROXY` (`http://localhost:8000` for the local API).
- Tests that need PyTorch, rasterio or geopandas skip when the library is missing.

### Deploy

Deploy only from a clean `main`. Use this order, and skip the parts that did not change:

1. Processing image (when `app/process.py`, `app/pipeline/`, `app/training/` or `Dockerfile.process` changed).
2. API.
3. Set `MODEL_MANAGER_EMAILS` on `croplytix-api` again. The env file empties it on purpose.
4. Ingest job (points at the new API image).
5. Web app.

Every resource, flag and command is in [backend/docs/gcp-setup.md](backend/docs/gcp-setup.md). The API routes and the version rules are in [backend/README.md](backend/README.md).

### Rules

- Never commit `.env`, `.env.local`, `backend/.data/`, `Context/`, model weights or field data.
- Results are never changed. A rerun makes a new result version.
- Test on production only with trials whose names start with `TEST`, and delete them after.
