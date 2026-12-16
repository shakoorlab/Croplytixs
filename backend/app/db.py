"""
Records — where the *metadata* lives.

Same idea as storage.py: the routers talk to a `Repo` with a handful of
methods; Firestore is one implementation, an in-memory dict is the other.

Every record belongs to an account
----------------------------------
Each trial and flight carries the `accountId` of the account that owns it, and
every method a router uses takes the caller's account and only ever returns
that account's records. Another account's trial is indistinguishable from one
that doesn't exist: the routers answer 404 for both.

Firestore layout
----------------
    trials/{accountId}:{trialId}   one document per trial
    flights/{flightId}             one document per flight
    results/{flightId}:v{n}        one per processing run, never changed
    decisions/{flightId}:{plotId}  a person's Accept or Reject on a plot (app/review.py)
    corrections/{flightId}:{plotId}  a reviewer's brush strokes on a plot (app/corrections.py)
    rosters/{accountId}:{trialId}  the trial's field map (plot roster), if it has one
    labelSets/{setId}              a label set: an export, or a submission to Global (app/labelsets.py)
    trainingRuns/{runId}           a run that trains a candidate Global model (app/training)
    models/{modelId}               a Global version from v2 up; or, for Global v1, only its state
                                   (app/model_registry.py)
    config/globalActive            which Global version is current, and the last number made
    modelEvents/{eventId}          one per Model manager action (app/model_actions.py)

The field map is not on the trial document: the trials list reads every trial
document, and a field map can hold 10,000 entries.

A trial's id (`guadeloupe-yam-2026`, minted from its name) only has to be
unique within its account, so the account is part of the document id. Two
accounts can both have a `guadeloupe-yam-2026`, neither learns about the other,
and reading a trial by id can't reach another account's document even if a
check were forgotten. Flight ids are random (`flt_…`), so flights keep their
own id; they carry `accountId`, `trialId`, and `trialKey` — the trial's
document id — which is what a trial's flights are queried by.

Flights are a *top-level* collection rather than a subcollection under each
trial. Firestore can do either; the difference is what you can query later. A
background worker will eventually want "every flight with status == queued,
across all trials" — trivial on a top-level collection, awkward on
subcollections (collection-group queries need their own indexes).

Every query is a single equality filter, which Firestore serves from its
automatic single-field indexes. Sorting is done in Python after the fetch:
`where trialKey == X` + `order by createdAt` would be a *composite* query, and
Firestore refuses those until you create a matching index. For a few hundred
flights per trial, sorting in memory costs nothing and can't break.

Timestamps are ISO-8601 strings in UTC. Firestore has a native timestamp type,
but strings round-trip through JSON unchanged and sort correctly as text, which
removes a whole class of "why is this date off by five hours" bugs.
"""

from __future__ import annotations

import copy
from datetime import datetime, timezone
from typing import Any, Protocol

Doc = dict[str, Any]


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def trial_key(account_id: str, trial_id: str) -> str:
    """A trial's document id: its account and its id. Account ids are letters,
    digits, `-` and `_` (app.auth.account_id_for), so the colon is unambiguous."""
    return f"{account_id}:{trial_id}"


class Repo(Protocol):
    # trials — a trial doc carries `id` and `accountId`
    def create_trial(self, doc: Doc) -> Doc: ...
    def get_trial(self, account_id: str, trial_id: str) -> Doc | None: ...
    def list_trials(self, account_id: str) -> list[Doc]: ...
    def trial_exists(self, account_id: str, trial_id: str) -> bool: ...
    def update_trial(self, account_id: str, trial_id: str, fields: Doc) -> None:
        """Replace the given top-level fields of this account's trial."""

    def delete_trial(self, account_id: str, trial_id: str) -> None:
        """Remove this account's trial record. Missing is fine. Its flights are deleted first, by the caller."""

    # flights — a flight doc carries `id`, `accountId`, `trialId`, `trialKey`
    def create_flight(self, doc: Doc) -> Doc: ...
    def get_flight(self, account_id: str, flight_id: str) -> Doc | None:
        """None when the flight doesn't exist *or* belongs to another account."""

    def list_flights(self, account_id: str, trial_id: str) -> list[Doc]:
        """Newest first."""

    def update_flight(self, flight_id: str, fields: Doc) -> None:
        """Replace the given top-level fields, leave the rest of the document alone."""

    def transition_flight(self, flight_id: str, from_status: str, fields: Doc) -> bool:
        """Apply `fields` only if the flight's status is still `from_status`, atomically.
        False if it has moved on — so of two racing requests, exactly one wins."""

    def delete_flight(self, flight_id: str) -> None: ...

    def get_flight_unscoped(self, flight_id: str) -> Doc | None:
        """For jobs only: they are handed a flight id by the API, not by a user."""

    # results — one per processing run, never overwritten. A result doc carries
    # `id` ("{flightId}:v{version}"), `flightId`, `accountId` and `version`, and
    # is only ever reached through its flight, which is account-scoped.
    def create_result(self, doc: Doc) -> Doc: ...
    def get_result(self, result_id: str) -> Doc | None: ...
    def list_results(self, flight_id: str) -> list[Doc]:
        """Newest version first."""

    def delete_results(self, flight_id: str) -> None:
        """Remove every result record of the flight (only when the flight is deleted)."""

    # review decisions — one per plot of a flight (app/review.py), reached only
    # through the flight, like results.
    def get_decision(self, decision_id: str) -> Doc | None: ...
    def put_decision(self, doc: Doc) -> Doc: ...
    def list_decisions(self, flight_id: str) -> list[Doc]: ...
    def delete_decisions(self, flight_id: str) -> None: ...

    # brush corrections — one per plot of a flight (app/corrections.py), the same way
    def get_correction(self, correction_id: str) -> Doc | None: ...
    def put_correction(self, doc: Doc) -> Doc: ...
    def list_corrections(self, flight_id: str) -> list[Doc]: ...
    def delete_corrections(self, flight_id: str) -> None: ...

    # the trial's field map (plot roster): one per trial, by trial_key
    def get_roster(self, account_id: str, trial_id: str) -> Doc | None: ...
    def set_roster(self, doc: Doc) -> Doc:
        """Store the field map of doc's accountId and trialId, replacing an old one."""

    def delete_roster(self, account_id: str, trial_id: str) -> None:
        """Remove the trial's field map; nothing happens when it has none."""

    # label sets — a record carries `id`, `accountId`, `trialId`. The list of
    # plots in a set is a file in the bucket (files.plotKeys), never on the record.
    def create_label_set(self, doc: Doc) -> Doc: ...
    def get_label_set(self, account_id: str, set_id: str) -> Doc | None:
        """None when the set doesn't exist *or* belongs to another account."""

    def get_label_set_unscoped(self, set_id: str) -> Doc | None:
        """For the label-set job only: the API hands it the id."""

    def list_label_sets(self, account_id: str, trial_id: str) -> list[Doc]:
        """The trial's label sets, newest first."""

    def list_submissions(self, review_state: str | None = None) -> list[Doc]:
        """Submissions of every account, newest first; only those whose
        review.state is `review_state` when given. For the Model manager."""

    def update_label_set(self, set_id: str, fields: Doc) -> None: ...
    def delete_label_set(self, set_id: str) -> None: ...

    # training runs — not owned by an account: only a Model manager reaches them
    def create_training_run(self, doc: Doc) -> Doc: ...
    def get_training_run(self, run_id: str) -> Doc | None: ...
    def list_training_runs(self) -> list[Doc]:
        """Every training run, newest first."""

    def update_training_run(self, run_id: str, fields: Doc) -> None: ...
    def delete_training_run(self, run_id: str) -> None: ...

    # Global model versions (app/model_registry.py), the config documents and
    # the Model manager's audit events (app/model_actions.py)
    def list_model_versions(self) -> list[Doc]:
        """Every models/ document, by number."""

    def get_model_version(self, model_id: str) -> Doc | None: ...
    def put_model_version(self, doc: Doc) -> Doc:
        """Store doc's id, replacing the document whole."""

    def delete_model_version(self, model_id: str) -> None: ...
    def get_config(self, name: str) -> Doc | None: ...
    def set_config(self, name: str, doc: Doc) -> None:
        """Replace the config document `name` whole."""

    def add_model_event(self, doc: Doc) -> Doc: ...
    def list_model_events(self) -> list[Doc]:
        """Newest first."""

    def model_uses(self, model_id: str, limit: int) -> dict[str, int]:
        """How much uses a model, each count at most `limit`: `results` made
        with it (model.id), and `flights` whose modelId or processing.modelId
        names it."""

    def describe(self) -> str: ...


# ---------------------------------------------------------------------------
# in-memory (tests / no credentials)
# ---------------------------------------------------------------------------
class MemoryRepo:
    def __init__(self):
        self._trials: dict[str, Doc] = {}  # by trial_key
        self._flights: dict[str, Doc] = {}
        self._results: dict[str, Doc] = {}
        self._decisions: dict[str, Doc] = {}
        self._corrections: dict[str, Doc] = {}
        self._rosters: dict[str, Doc] = {}  # by trial_key
        self._label_sets: dict[str, Doc] = {}
        self._training_runs: dict[str, Doc] = {}
        self._model_versions: dict[str, Doc] = {}
        self._config: dict[str, Doc] = {}
        self._model_events: dict[str, Doc] = {}

    def create_trial(self, doc: Doc) -> Doc:
        self._trials[trial_key(doc["accountId"], doc["id"])] = dict(doc)
        return dict(doc)

    def get_trial(self, account_id: str, trial_id: str) -> Doc | None:
        doc = self._trials.get(trial_key(account_id, trial_id))
        return dict(doc) if doc else None

    def list_trials(self, account_id: str) -> list[Doc]:
        rows = [dict(d) for d in self._trials.values() if d["accountId"] == account_id]
        return sorted(rows, key=lambda d: d["createdAt"], reverse=True)

    def trial_exists(self, account_id: str, trial_id: str) -> bool:
        return trial_key(account_id, trial_id) in self._trials

    def update_trial(self, account_id: str, trial_id: str, fields: Doc) -> None:
        self._trials[trial_key(account_id, trial_id)].update(fields)

    def delete_trial(self, account_id: str, trial_id: str) -> None:
        self._trials.pop(trial_key(account_id, trial_id), None)

    def create_flight(self, doc: Doc) -> Doc:
        self._flights[doc["id"]] = dict(doc)
        return dict(doc)

    def get_flight(self, account_id: str, flight_id: str) -> Doc | None:
        doc = self._flights.get(flight_id)
        return dict(doc) if doc and doc.get("accountId") == account_id else None

    def list_flights(self, account_id: str, trial_id: str) -> list[Doc]:
        key = trial_key(account_id, trial_id)
        rows = [dict(d) for d in self._flights.values() if d.get("trialKey") == key]
        return sorted(rows, key=lambda d: (d["flightDate"], d["createdAt"]), reverse=True)

    def update_flight(self, flight_id: str, fields: Doc) -> None:
        self._flights[flight_id].update(fields)

    def transition_flight(self, flight_id: str, from_status: str, fields: Doc) -> bool:
        doc = self._flights.get(flight_id)
        if not doc or doc.get("status") != from_status:
            return False
        doc.update(fields)
        return True

    def delete_flight(self, flight_id: str) -> None:
        self._flights.pop(flight_id, None)

    def get_flight_unscoped(self, flight_id: str) -> Doc | None:
        doc = self._flights.get(flight_id)
        return dict(doc) if doc else None

    def create_result(self, doc: Doc) -> Doc:
        self._results[doc["id"]] = dict(doc)
        return doc

    def get_result(self, result_id: str) -> Doc | None:
        doc = self._results.get(result_id)
        return dict(doc) if doc else None

    def list_results(self, flight_id: str) -> list[Doc]:
        rows = [dict(d) for d in self._results.values() if d.get("flightId") == flight_id]
        return sorted(rows, key=lambda d: d.get("version", 0), reverse=True)

    def delete_results(self, flight_id: str) -> None:
        self._results = {k: d for k, d in self._results.items() if d.get("flightId") != flight_id}

    def get_decision(self, decision_id: str) -> Doc | None:
        doc = self._decisions.get(decision_id)
        return dict(doc) if doc else None

    def put_decision(self, doc: Doc) -> Doc:
        self._decisions[doc["id"]] = dict(doc)
        return doc

    def list_decisions(self, flight_id: str) -> list[Doc]:
        return [dict(d) for d in self._decisions.values() if d.get("flightId") == flight_id]

    def delete_decisions(self, flight_id: str) -> None:
        self._decisions = {k: d for k, d in self._decisions.items() if d.get("flightId") != flight_id}

    def get_correction(self, correction_id: str) -> Doc | None:
        doc = self._corrections.get(correction_id)
        return copy.deepcopy(doc) if doc else None

    def put_correction(self, doc: Doc) -> Doc:
        self._corrections[doc["id"]] = copy.deepcopy(doc)
        return doc

    def list_corrections(self, flight_id: str) -> list[Doc]:
        return [copy.deepcopy(d) for d in self._corrections.values() if d.get("flightId") == flight_id]

    def delete_corrections(self, flight_id: str) -> None:
        self._corrections = {k: d for k, d in self._corrections.items() if d.get("flightId") != flight_id}

    def get_roster(self, account_id: str, trial_id: str) -> Doc | None:
        doc = self._rosters.get(trial_key(account_id, trial_id))
        return copy.deepcopy(doc) if doc else None

    def set_roster(self, doc: Doc) -> Doc:
        self._rosters[trial_key(doc["accountId"], doc["trialId"])] = copy.deepcopy(doc)
        return doc

    def delete_roster(self, account_id: str, trial_id: str) -> None:
        self._rosters.pop(trial_key(account_id, trial_id), None)

    def create_label_set(self, doc: Doc) -> Doc:
        self._label_sets[doc["id"]] = copy.deepcopy(doc)
        return doc

    def get_label_set(self, account_id: str, set_id: str) -> Doc | None:
        doc = self._label_sets.get(set_id)
        return copy.deepcopy(doc) if doc and doc.get("accountId") == account_id else None

    def get_label_set_unscoped(self, set_id: str) -> Doc | None:
        doc = self._label_sets.get(set_id)
        return copy.deepcopy(doc) if doc else None

    def list_label_sets(self, account_id: str, trial_id: str) -> list[Doc]:
        rows = [copy.deepcopy(d) for d in self._label_sets.values() if d.get("accountId") == account_id and d.get("trialId") == trial_id]
        return sorted(rows, key=lambda d: d.get("createdAt") or "", reverse=True)

    def list_submissions(self, review_state: str | None = None) -> list[Doc]:
        rows = [
            copy.deepcopy(d)
            for d in self._label_sets.values()
            if d.get("kind") == "submission" and (review_state is None or (d.get("review") or {}).get("state") == review_state)
        ]
        return sorted(rows, key=lambda d: d.get("createdAt") or "", reverse=True)

    def update_label_set(self, set_id: str, fields: Doc) -> None:
        self._label_sets[set_id].update(copy.deepcopy(fields))

    def delete_label_set(self, set_id: str) -> None:
        self._label_sets.pop(set_id, None)

    def create_training_run(self, doc: Doc) -> Doc:
        self._training_runs[doc["id"]] = copy.deepcopy(doc)
        return doc

    def get_training_run(self, run_id: str) -> Doc | None:
        doc = self._training_runs.get(run_id)
        return copy.deepcopy(doc) if doc else None

    def list_training_runs(self) -> list[Doc]:
        rows = [copy.deepcopy(d) for d in self._training_runs.values()]
        return sorted(rows, key=lambda d: d.get("createdAt") or "", reverse=True)

    def update_training_run(self, run_id: str, fields: Doc) -> None:
        self._training_runs[run_id].update(copy.deepcopy(fields))

    def delete_training_run(self, run_id: str) -> None:
        self._training_runs.pop(run_id, None)

    def list_model_versions(self) -> list[Doc]:
        rows = [copy.deepcopy(d) for d in self._model_versions.values()]
        return sorted(rows, key=lambda d: (int(d.get("number") or 0), d.get("id") or ""))

    def get_model_version(self, model_id: str) -> Doc | None:
        doc = self._model_versions.get(model_id)
        return copy.deepcopy(doc) if doc else None

    def put_model_version(self, doc: Doc) -> Doc:
        self._model_versions[doc["id"]] = copy.deepcopy(doc)
        return doc

    def delete_model_version(self, model_id: str) -> None:
        self._model_versions.pop(model_id, None)

    def get_config(self, name: str) -> Doc | None:
        doc = self._config.get(name)
        return copy.deepcopy(doc) if doc else None

    def set_config(self, name: str, doc: Doc) -> None:
        self._config[name] = copy.deepcopy(doc)

    def add_model_event(self, doc: Doc) -> Doc:
        self._model_events[doc["id"]] = copy.deepcopy(doc)
        return doc

    def list_model_events(self) -> list[Doc]:
        rows = [copy.deepcopy(d) for d in self._model_events.values()]
        return sorted(rows, key=lambda d: (d.get("at") or "", d.get("id") or ""), reverse=True)

    def model_uses(self, model_id: str, limit: int) -> dict[str, int]:
        results = sum(1 for d in self._results.values() if (d.get("model") or {}).get("id") == model_id)
        flights = sum(
            1 for d in self._flights.values() if d.get("modelId") == model_id or (d.get("processing") or {}).get("modelId") == model_id
        )
        return {"results": min(results, limit), "flights": min(flights, limit)}

    def describe(self) -> str:
        return "memory"


# ---------------------------------------------------------------------------
# Firestore
# ---------------------------------------------------------------------------
class FirestoreRepo:
    TRIALS = "trials"
    FLIGHTS = "flights"
    RESULTS = "results"
    DECISIONS = "decisions"
    CORRECTIONS = "corrections"
    ROSTERS = "rosters"
    LABEL_SETS = "labelSets"
    TRAINING_RUNS = "trainingRuns"
    MODEL_VERSIONS = "models"
    CONFIG = "config"
    MODEL_EVENTS = "modelEvents"

    def __init__(self, project: str | None = None, database: str = "(default)"):
        from google.cloud import firestore

        # Application Default Credentials again — see storage.py.
        self._db = firestore.Client(project=project, database=database)
        self._database = database

    def _where(self, collection: str, field: str, value: str):
        from google.cloud.firestore_v1 import FieldFilter

        return self._db.collection(collection).where(filter=FieldFilter(field, "==", value))

    def _delete_where(self, collection: str, field: str, value: str) -> None:
        """Delete every document matching one equality filter, in batches (Firestore allows 500 writes per batch)."""
        while True:
            snaps = list(self._where(collection, field, value).limit(400).stream())
            if not snaps:
                return
            batch = self._db.batch()
            for snap in snaps:
                batch.delete(snap.reference)
            batch.commit()

    # -- trials ---------------------------------------------------------------
    def create_trial(self, doc: Doc) -> Doc:
        # `.document(id).set(doc)` chooses the id ourselves (account + slug).
        # `.add(doc)` would have Firestore mint a random id instead.
        self._db.collection(self.TRIALS).document(trial_key(doc["accountId"], doc["id"])).set(doc)
        return doc

    def get_trial(self, account_id: str, trial_id: str) -> Doc | None:
        snap = self._db.collection(self.TRIALS).document(trial_key(account_id, trial_id)).get()
        return snap.to_dict() if snap.exists else None

    def list_trials(self, account_id: str) -> list[Doc]:
        rows = [s.to_dict() for s in self._where(self.TRIALS, "accountId", account_id).stream()]
        return sorted(rows, key=lambda d: d.get("createdAt", ""), reverse=True)

    def trial_exists(self, account_id: str, trial_id: str) -> bool:
        return self._db.collection(self.TRIALS).document(trial_key(account_id, trial_id)).get().exists

    def update_trial(self, account_id: str, trial_id: str, fields: Doc) -> None:
        self._db.collection(self.TRIALS).document(trial_key(account_id, trial_id)).update(fields)

    def delete_trial(self, account_id: str, trial_id: str) -> None:
        self._db.collection(self.TRIALS).document(trial_key(account_id, trial_id)).delete()

    # -- flights --------------------------------------------------------------
    def create_flight(self, doc: Doc) -> Doc:
        self._db.collection(self.FLIGHTS).document(doc["id"]).set(doc)
        return doc

    def get_flight(self, account_id: str, flight_id: str) -> Doc | None:
        doc = self.get_flight_unscoped(flight_id)
        return doc if doc and doc.get("accountId") == account_id else None

    def list_flights(self, account_id: str, trial_id: str) -> list[Doc]:
        rows = [s.to_dict() for s in self._where(self.FLIGHTS, "trialKey", trial_key(account_id, trial_id)).stream()]
        return sorted(rows, key=lambda d: (d.get("flightDate", ""), d.get("createdAt", "")), reverse=True)

    def update_flight(self, flight_id: str, fields: Doc) -> None:
        # `update` replaces each named field whole (a map value included) and
        # fails if the document is missing — never a half-written new flight.
        self._db.collection(self.FLIGHTS).document(flight_id).update(fields)

    def transition_flight(self, flight_id: str, from_status: str, fields: Doc) -> bool:
        from google.cloud import firestore

        ref = self._db.collection(self.FLIGHTS).document(flight_id)

        # A transaction re-runs if the document changes under it, so the status
        # read and the write that depends on it can't interleave with another's.
        @firestore.transactional
        def apply(transaction) -> bool:
            snap = ref.get(transaction=transaction)
            if not snap.exists or (snap.to_dict() or {}).get("status") != from_status:
                return False
            transaction.update(ref, fields)
            return True

        return apply(self._db.transaction())

    def delete_flight(self, flight_id: str) -> None:
        self._db.collection(self.FLIGHTS).document(flight_id).delete()

    def get_flight_unscoped(self, flight_id: str) -> Doc | None:
        snap = self._db.collection(self.FLIGHTS).document(flight_id).get()
        return snap.to_dict() if snap.exists else None

    # -- results --------------------------------------------------------------
    def create_result(self, doc: Doc) -> Doc:
        self._db.collection(self.RESULTS).document(doc["id"]).set(doc)
        return doc

    def get_result(self, result_id: str) -> Doc | None:
        snap = self._db.collection(self.RESULTS).document(result_id).get()
        return snap.to_dict() if snap.exists else None

    def list_results(self, flight_id: str) -> list[Doc]:
        # One equality filter, so no composite index; sorted here.
        rows = [s.to_dict() for s in self._where(self.RESULTS, "flightId", flight_id).stream()]
        return sorted(rows, key=lambda d: d.get("version", 0), reverse=True)

    def delete_results(self, flight_id: str) -> None:
        self._delete_where(self.RESULTS, "flightId", flight_id)

    # -- review decisions ----------------------------------------------------------
    def get_decision(self, decision_id: str) -> Doc | None:
        snap = self._db.collection(self.DECISIONS).document(decision_id).get()
        return snap.to_dict() if snap.exists else None

    def put_decision(self, doc: Doc) -> Doc:
        self._db.collection(self.DECISIONS).document(doc["id"]).set(doc)
        return doc

    def list_decisions(self, flight_id: str) -> list[Doc]:
        return [s.to_dict() for s in self._where(self.DECISIONS, "flightId", flight_id).stream()]

    def delete_decisions(self, flight_id: str) -> None:
        self._delete_where(self.DECISIONS, "flightId", flight_id)

    # -- brush corrections ---------------------------------------------------------
    def get_correction(self, correction_id: str) -> Doc | None:
        snap = self._db.collection(self.CORRECTIONS).document(correction_id).get()
        return snap.to_dict() if snap.exists else None

    def put_correction(self, doc: Doc) -> Doc:
        self._db.collection(self.CORRECTIONS).document(doc["id"]).set(doc)
        return doc

    def list_corrections(self, flight_id: str) -> list[Doc]:
        return [s.to_dict() for s in self._where(self.CORRECTIONS, "flightId", flight_id).stream()]

    def delete_corrections(self, flight_id: str) -> None:
        self._delete_where(self.CORRECTIONS, "flightId", flight_id)

    # -- field maps -----------------------------------------------------------
    def get_roster(self, account_id: str, trial_id: str) -> Doc | None:
        snap = self._db.collection(self.ROSTERS).document(trial_key(account_id, trial_id)).get()
        return snap.to_dict() if snap.exists else None

    def set_roster(self, doc: Doc) -> Doc:
        self._db.collection(self.ROSTERS).document(trial_key(doc["accountId"], doc["trialId"])).set(doc)
        return doc

    def delete_roster(self, account_id: str, trial_id: str) -> None:
        self._db.collection(self.ROSTERS).document(trial_key(account_id, trial_id)).delete()

    # -- label sets -----------------------------------------------------------
    def create_label_set(self, doc: Doc) -> Doc:
        self._db.collection(self.LABEL_SETS).document(doc["id"]).set(doc)
        return doc

    def get_label_set(self, account_id: str, set_id: str) -> Doc | None:
        doc = self.get_label_set_unscoped(set_id)
        return doc if doc and doc.get("accountId") == account_id else None

    def get_label_set_unscoped(self, set_id: str) -> Doc | None:
        snap = self._db.collection(self.LABEL_SETS).document(set_id).get()
        return snap.to_dict() if snap.exists else None

    def list_label_sets(self, account_id: str, trial_id: str) -> list[Doc]:
        # Two equality filters only, sorted here: Firestore serves equality
        # filters from its automatic single-field indexes, while an order_by on
        # createdAt would need a composite index created by hand first.
        from google.cloud.firestore_v1 import FieldFilter

        query = (
            self._db.collection(self.LABEL_SETS)
            .where(filter=FieldFilter("accountId", "==", account_id))
            .where(filter=FieldFilter("trialId", "==", trial_id))
        )
        rows = [s.to_dict() for s in query.stream()]
        return sorted(rows, key=lambda d: d.get("createdAt") or "", reverse=True)

    def list_submissions(self, review_state: str | None = None) -> list[Doc]:
        # Equality filters only, sorted here, for the same reason as
        # list_label_sets: no composite index to create by hand.
        from google.cloud.firestore_v1 import FieldFilter

        query = self._db.collection(self.LABEL_SETS).where(filter=FieldFilter("kind", "==", "submission"))
        if review_state is not None:
            query = query.where(filter=FieldFilter("review.state", "==", review_state))
        rows = [s.to_dict() for s in query.stream()]
        return sorted(rows, key=lambda d: d.get("createdAt") or "", reverse=True)

    def update_label_set(self, set_id: str, fields: Doc) -> None:
        self._db.collection(self.LABEL_SETS).document(set_id).update(fields)

    def delete_label_set(self, set_id: str) -> None:
        self._db.collection(self.LABEL_SETS).document(set_id).delete()

    # -- training runs --------------------------------------------------------
    def create_training_run(self, doc: Doc) -> Doc:
        self._db.collection(self.TRAINING_RUNS).document(doc["id"]).set(doc)
        return doc

    def get_training_run(self, run_id: str) -> Doc | None:
        snap = self._db.collection(self.TRAINING_RUNS).document(run_id).get()
        return snap.to_dict() if snap.exists else None

    def list_training_runs(self) -> list[Doc]:
        # No filter at all, sorted here: no index to create. Runs are few (one at
        # a time, each taking minutes to hours).
        rows = [s.to_dict() for s in self._db.collection(self.TRAINING_RUNS).stream()]
        return sorted(rows, key=lambda d: d.get("createdAt") or "", reverse=True)

    def update_training_run(self, run_id: str, fields: Doc) -> None:
        self._db.collection(self.TRAINING_RUNS).document(run_id).update(fields)

    def delete_training_run(self, run_id: str) -> None:
        self._db.collection(self.TRAINING_RUNS).document(run_id).delete()

    # -- Global model versions, config, audit events ---------------------------
    def list_model_versions(self) -> list[Doc]:
        # No filter, sorted here: a handful of documents, no index to create.
        rows = [s.to_dict() for s in self._db.collection(self.MODEL_VERSIONS).stream()]
        return sorted(rows, key=lambda d: (int(d.get("number") or 0), d.get("id") or ""))

    def get_model_version(self, model_id: str) -> Doc | None:
        snap = self._db.collection(self.MODEL_VERSIONS).document(model_id).get()
        return snap.to_dict() if snap.exists else None

    def put_model_version(self, doc: Doc) -> Doc:
        self._db.collection(self.MODEL_VERSIONS).document(doc["id"]).set(doc)
        return doc

    def delete_model_version(self, model_id: str) -> None:
        self._db.collection(self.MODEL_VERSIONS).document(model_id).delete()

    def get_config(self, name: str) -> Doc | None:
        snap = self._db.collection(self.CONFIG).document(name).get()
        return snap.to_dict() if snap.exists else None

    def set_config(self, name: str, doc: Doc) -> None:
        self._db.collection(self.CONFIG).document(name).set(doc)

    def add_model_event(self, doc: Doc) -> Doc:
        self._db.collection(self.MODEL_EVENTS).document(doc["id"]).set(doc)
        return doc

    def list_model_events(self) -> list[Doc]:
        # No filter, sorted here. Event ids start with the time, so two events
        # in the same second still sort newest first.
        rows = [s.to_dict() for s in self._db.collection(self.MODEL_EVENTS).stream()]
        return sorted(rows, key=lambda d: (d.get("at") or "", d.get("id") or ""), reverse=True)

    def model_uses(self, model_id: str, limit: int) -> dict[str, int]:
        # One equality filter per query, each limited: enough to say "100 or
        # more" without reading every result. Firestore indexes map fields
        # (model.id, processing.modelId) by itself.
        results = len(list(self._where(self.RESULTS, "model.id", model_id).limit(limit).stream()))
        flights = {s.id for s in self._where(self.FLIGHTS, "modelId", model_id).limit(limit).stream()}
        flights |= {s.id for s in self._where(self.FLIGHTS, "processing.modelId", model_id).limit(limit).stream()}
        return {"results": results, "flights": min(len(flights), limit)}

    def describe(self) -> str:
        return f"firestore:{self._database}"
