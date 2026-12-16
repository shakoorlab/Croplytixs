"""
The Model manager's actions on training runs and Global versions.

Each action has one rule function (plan_promote, plan_reject, …). It reads the
records and says what the action would do: the changes, what blocks it, and
warnings. The dry run and the real run both use it, so they cannot disagree:

    plan = plan_promote(run_id, repo, store, by)    # reads only
    status, body = perform(plan, dry_run=…, repo=repo, by=by)

Both answer {action, target, allowed, changes, blockedBy, warnings, message}.
  - A dry run writes nothing, allowed or not.
  - A real run that is not allowed answers 409 and writes nothing.
  - A real run that is allowed applies the effects, then writes one audit
    event (modelEvents). An action that would change nothing is blocked, so
    there is never an event for nothing.
  - If an effect fails after the checks passed (the copied weights' SHA-256),
    nothing else is written and the answer is 500, allowed false.

When an action is blocked, `changes` is empty: what it would do depends on
what blocks it.

Several Model managers acting at the same moment are not guarded by a
transaction yet (a written plan covers that).
"""

from __future__ import annotations

import hashlib
import io
import logging
from dataclasses import dataclass, field
from typing import Callable, Iterable, Iterator

from .db import Repo, utcnow
from .ids import model_event_id
from .labelsets import SUBMISSION_TARGET
from .model_registry import (
    ACTIVE_CONFIG,
    BASE_V1_ID,
    GLOBAL_V1_ID,
    MODELS,
    ModelSpec,
    UnknownModel,
    all_models,
    current_global,
    global_id,
    last_number,
    resolve,
)
from .storage import ObjectStore, UnsafeDelete, check_model_prefix, check_run_prefix
from .training import runs

log = logging.getLogger("croplytix.model_actions")

USE_LIMIT = 100  # results and flights counted per query when a version is deleted
DRY_RUN = "Dry run: nothing was changed."
BLOCKED = "Nothing was changed: this action is not allowed now."
FAILED = "Nothing was changed: the action failed."


class NotFound(LookupError):
    """No such run or model: the route answers 404."""


class ActionFailed(Exception):
    """An effect failed after the checks passed. Nothing else was written."""


@dataclass
class Plan:
    action: str
    target: str
    changes: list[str] = field(default_factory=list)
    blocked_by: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    done: str = ""  # the message once a real run is done
    effects: Callable[[], None] | None = None

    @property
    def allowed(self) -> bool:
        return not self.blocked_by

    def body(self, message: str) -> dict:
        return {
            "action": self.action,
            "target": self.target,
            "allowed": self.allowed,
            "changes": list(self.changes) if self.allowed else [],
            "blockedBy": list(self.blocked_by),
            "warnings": list(self.warnings),
            "message": message,
        }


def perform(plan: Plan, *, dry_run: bool, repo: Repo, by: str) -> tuple[int, dict]:
    """(HTTP status, body) for a plan: a dry run, a refusal, or the action done."""
    if dry_run:
        return 200, plan.body(DRY_RUN)
    if not plan.allowed:
        return 409, plan.body(BLOCKED)
    try:
        if plan.effects:
            plan.effects()
    except ActionFailed as exc:
        body = plan.body(f"{FAILED} {exc}")
        body.update(allowed=False, changes=[], blockedBy=[str(exc)])
        return 500, body
    repo.add_model_event({"id": model_event_id(), "action": plan.action, "target": plan.target, "by": by, "at": utcnow(), "changes": list(plan.changes)})
    log.info("%s %s by %s: %s", plan.action, plan.target, by, "; ".join(plan.changes))
    return 200, plan.body(plan.done)


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------
def _count(n: int, one: str, many: str) -> str:
    if n >= USE_LIMIT:
        return f"{USE_LIMIT} or more {many}"
    return f"1 {one}" if n == 1 else f"{n} {many}"


def _run(run_id: str, repo: Repo) -> dict:
    record = repo.get_training_run(run_id)
    if not record:
        raise NotFound(f"No training run '{run_id}'.")
    return record


def _model(model_id: str, repo: Repo) -> ModelSpec:
    try:
        return resolve(model_id, repo)
    except UnknownModel as exc:
        raise NotFound(f"No model '{model_id}'.") from exc


def _label(model_id: str | None, repo: Repo) -> str:
    try:
        return resolve(model_id, repo).label
    except UnknownModel:
        return model_id or "?"


def _set_state(spec: ModelSpec, state: str, repo: Repo) -> None:
    """Archive or unarchive a Global version. Global v1 is in code, so its state is a document of its own."""
    if spec.id == GLOBAL_V1_ID:
        repo.put_model_version({"id": GLOBAL_V1_ID, "state": state})
        return
    doc = repo.get_model_version(spec.id)
    repo.put_model_version({**doc, "state": state})


def _set_current(model_id: str, repo: Repo, by: str, number: int | None = None) -> None:
    repo.set_config(ACTIVE_CONFIG, {"modelId": model_id, "lastNumber": number or last_number(repo), "updatedBy": by, "updatedAt": utcnow()})


def run_folders(run_id: str) -> list[str]:
    """The only two folders a training run writes to (app/training)."""
    return [runs.snapshot_prefix(run_id), f"models/global/candidates/{run_id}/"]


def model_folder(model_id: str) -> str:
    return f"models/global/{model_id}/"


class ForwardStream:
    """A read-only file over store.open's chunks, so store.put can copy an
    object without a temporary file and with no new ObjectStore method.

    read(n) returns exactly n bytes until the end: Cloud Storage's resumable
    upload takes a short read as the end of the file. After each piece it
    sends, the upload seeks to what the server kept, so the last KEEP bytes
    are kept to seek back into."""

    KEEP = 16 * 1024 * 1024  # two of GcsObjectStore.put's 8 MiB pieces

    def __init__(self, chunks: Iterable[bytes]):
        self._chunks: Iterator[bytes] = iter(chunks)
        self._ahead, self._behind = bytearray(), bytearray()
        self._pos, self._end = 0, False

    def _fill(self, size: int | None) -> None:
        while not self._end and (size is None or len(self._ahead) < size):
            try:
                self._ahead += next(self._chunks)
            except StopIteration:
                self._end = True

    def read(self, size: int | None = -1) -> bytes:
        size = None if size is None or size < 0 else size
        self._fill(size)
        out = bytes(self._ahead if size is None else self._ahead[:size])
        del self._ahead[: len(out)]
        self._behind += out
        del self._behind[: max(0, len(self._behind) - self.KEEP)]
        self._pos += len(out)
        return out

    def tell(self) -> int:
        return self._pos

    def seek(self, offset: int, whence: int = io.SEEK_SET) -> int:
        target = offset if whence == io.SEEK_SET else self._pos + offset if whence == io.SEEK_CUR else None
        if target is None or target > self._pos or self._pos - target > len(self._behind):
            raise io.UnsupportedOperation("This stream reads forward, and back only a little way.")
        back = self._pos - target
        if back:
            self._ahead[:0] = self._behind[-back:]
            del self._behind[-back:]
            self._pos = target
        return self._pos


def copy_object(store: ObjectStore, source: str, target: str) -> None:
    store.put(target, ForwardStream(store.open(source)), content_type="application/octet-stream")


def sha256_of(store: ObjectStore, key: str) -> str:
    digest = hashlib.sha256()
    for chunk in store.open(key):
        digest.update(chunk)
    return digest.hexdigest()


def _plural(n: int, word: str) -> str:
    return f"{n} {word}" if n == 1 else f"{n} {word}s"


# ---------------------------------------------------------------------------
# training runs
# ---------------------------------------------------------------------------
def plan_promote(run_id: str, repo: Repo, store: ObjectStore, by: str) -> Plan:
    """Make a complete run's candidate the next Global version, and current."""
    run = runs.settled(_run(run_id, repo))
    plan = Plan("promote", run_id)
    candidate = run.get("candidate") or {}
    decision = run.get("decision")
    if run.get("status") != "complete":
        plan.blocked_by.append(f"The run is {run.get('status')}. Only a complete run can be promoted.")
    if decision:
        plan.blocked_by.append(f"The run was already {decision.get('action')}" + (f" as {_label(decision.get('modelId'), repo)}." if decision.get("modelId") else "."))
    if not candidate.get("weightsKey") or not candidate.get("sha256"):
        plan.blocked_by.append("The run has no candidate model.")
    elif not store.exists(candidate["weightsKey"]):
        plan.blocked_by.append("The candidate's weights file is missing.")
    parent_id = (run.get("parent") or {}).get("id")
    current = current_global(repo)
    try:
        parent = resolve(parent_id, repo)
    except UnknownModel:
        parent = None
        plan.blocked_by.append(f"The model this run started from ({parent_id}) no longer exists. Start a new run.")
    if parent is not None and parent.id != current.id:
        plan.blocked_by.append("The current Global changed after this run started. Start a new run.")
    report = run.get("report") or {}
    if run.get("status") == "complete" and report.get("passes") is not True:
        result = "did not pass" if report.get("passes") is False else "gave no decision"
        plan.warnings.append(f"The per-site check {result}: {report.get('reason') or 'the run has no report'}")
    if not plan.allowed:
        return plan

    number = last_number(repo) + 1
    new_id, label = global_id(number), f"Global v{number}"
    key = model_folder(new_id) + "model.pt"
    plan.changes += [
        f"Copy the candidate's weights to {key} and check their SHA-256.",
        f"Add {label} ({new_id}), made from {parent.label}.",
        f"Mark run {run_id} as promoted to {label}.",
        f"Make {label} the current Global in place of {current.label}.",
    ]
    plan.done = f"{label} is now the current Global."

    def effects() -> None:
        copy_object(store, candidate["weightsKey"], key)
        digest = sha256_of(store, key)
        if digest != candidate["sha256"]:
            store.delete(key)
            log.error("promote %s: the copy at %s has SHA-256 %s, the candidate %s; copy deleted", run_id, key, digest, candidate["sha256"])
            raise ActionFailed(f"The copied weights' SHA-256 ({digest[:12]}…) is not the candidate's ({candidate['sha256'][:12]}…). The copy was deleted.")
        now = utcnow()
        repo.put_model_version(_version_doc(run, number, parent, key, by, now))
        # The decision before the config: a failure after it cannot leave a
        # run that can be promoted twice.
        repo.update_training_run(run_id, {"decision": {"action": "promoted", "modelId": new_id, "by": by, "at": now}})
        _set_current(new_id, repo, by, number)

    plan.effects = effects
    return plan


def _scored(spec_id: str, label: str, sha256: str | None, means: dict | None) -> dict:
    means = means or {}
    return {"id": spec_id, "label": label, "sha256": sha256, **{k: means.get(k) for k in ("iou", "dice", "coverMae", "r2")}}


def _compared(run: dict, parent: ModelSpec) -> dict:
    """The run's test plots scored by the candidate's parent and by Base, so a
    card can compare the version with them on the same plots. `sites` are the
    sites with at least one test plot: the plots the overall means are over.
    The run always scores against Base v1 (app/training/runs.py)."""
    report = run.get("report") or {}
    overall = report.get("overall") or {}
    base = MODELS[BASE_V1_ID]
    return {
        "testPlots": int(overall.get("testPlots") or 0),
        "sites": [s["site"] for s in report.get("sites") or [] if s.get("testPlots")],
        "parent": _scored(parent.id, parent.label, (run.get("parent") or {}).get("sha256") or parent.sha256, overall.get("parent")),
        "base": _scored(base.id, base.label, base.sha256, overall.get("base")),
    }


def _version_doc(run: dict, number: int, parent: ModelSpec, key: str, by: str, now: str) -> dict:
    """models/{id} for a promoted run: ModelSpec's fields, as Global v1 has
    them, plus who made it and when. The scores are the candidate's on the
    run's held-out test plots; `scores.compared` holds the parent's and Base's
    on the same plots. A run made before R² was scored gives r2 None."""
    v1 = MODELS[GLOBAL_V1_ID]
    counts = run.get("counts") or {}
    train = counts.get("train") or {}
    overall = ((run.get("report") or {}).get("overall") or {}).get("candidate") or {}
    run_id = run["id"]
    sets = int(counts.get("sets") or 0)
    trained_on = (
        f"Run {run_id}: {_plural(int(train.get('total') or 0), 'training plot')} "
        f"({train.get('corrected') or 0} corrected, {train.get('accepted') or 0} accepted) "
        f"from {_plural(sets, 'approved submission')}."
    )
    return {
        "id": global_id(number),
        "version": str(number),
        "label": f"Global v{number}",
        "scope": "global",
        "architecture": v1.architecture,
        "weights_key": key,
        "sha256": run["candidate"]["sha256"],
        "gsd_cm": v1.gsd_cm,
        "bands": v1.bands,
        "trained_on": trained_on,
        "scores": {
            "iou": overall.get("iou"),
            "dice": overall.get("dice"),
            "coverMae": overall.get("coverMae"),
            "r2": overall.get("r2"),
            "method": f"Run {run_id}, held-out test plots",
            "compared": _compared(run, parent),
        },
        "family": "global",
        "number": number,
        "crop": "yam",
        "visibility": "shared",
        "parent": parent.id,
        "state": "active",
        "run_id": run_id,
        "created_by": by,
        "created_at": now,
    }


def plan_reject(run_id: str, repo: Repo, store: ObjectStore, by: str) -> Plan:
    """Record that a complete run's candidate will not be used. Its files are kept."""
    run = runs.settled(_run(run_id, repo))
    plan = Plan("reject", run_id)
    decision = run.get("decision")
    if run.get("status") != "complete":
        plan.blocked_by.append(f"The run is {run.get('status')}. Only a complete run can be rejected.")
    if decision:
        plan.blocked_by.append(f"The run was already {decision.get('action')}.")
    plan.changes.append(f"Mark run {run_id} as rejected. Its files are kept.")
    plan.done = f"Run {run_id} is rejected."
    plan.effects = lambda: repo.update_training_run(run_id, {"decision": {"action": "rejected", "by": by, "at": utcnow()}})
    return plan


def plan_delete_run(run_id: str, repo: Repo, store: ObjectStore, by: str) -> Plan:
    """Delete a run that is not working: its snapshot, its candidate and its record."""
    record = _run(run_id, repo)
    run = runs.settled(record)
    plan = Plan("delete-run", run_id)
    if runs.is_active(record):
        plan.blocked_by.append(f"The run is {run.get('status')}. Wait for it to finish.")
    folders = run_folders(run_id)
    try:
        for prefix in folders:
            check_run_prefix(prefix, run_id)
    except UnsafeDelete as exc:
        plan.blocked_by.append(str(exc))
        return plan
    snapshot, candidate = (len(store.list_keys(prefix)) for prefix in folders)
    plan.changes += [
        f"Delete the run's snapshot: {_plural(snapshot, 'file')} under {folders[0]}.",
        f"Delete the run's candidate: {_plural(candidate, 'file')} under {folders[1]}.",
        f"Delete the record of run {run_id}.",
    ]
    decision = run.get("decision") or {}
    if decision.get("action") == "promoted":
        plan.warnings.append(f"{_label(decision.get('modelId'), repo)} keeps working: Promote copied its weights.")
    plan.done = f"Run {run_id} is deleted."

    def effects() -> None:
        for prefix in folders:
            check_run_prefix(prefix, run_id)
            for key in store.list_keys(prefix):
                store.delete(key)
        repo.delete_training_run(run_id)

    plan.effects = effects
    return plan


# ---------------------------------------------------------------------------
# Global versions
# ---------------------------------------------------------------------------
def _not_base(spec: ModelSpec, plan: Plan, what: str) -> bool:
    if spec.family == "global":
        return True
    plan.blocked_by.append(f"{spec.label} is not a Global version. It is never {what}.")
    return False


def plan_activate(model_id: str, repo: Repo, store: ObjectStore, by: str) -> Plan:
    """Make a Global version current: Roll back and Make active."""
    spec = _model(model_id, repo)
    plan = Plan("activate", model_id)
    current = current_global(repo)
    if spec.family != "global":
        plan.blocked_by.append(f"{spec.label} is not a Global version. Only a Global version can be made current.")
    elif spec.state == "archived":
        plan.blocked_by.append(f"{spec.label} is archived. Unarchive it first.")
    elif spec.id == current.id:
        plan.blocked_by.append(f"{spec.label} is already the current Global.")
    plan.changes.append(f"Make {spec.label} the current Global in place of {current.label}.")
    plan.done = f"{spec.label} is now the current Global."
    plan.effects = lambda: _set_current(spec.id, repo, by)
    return plan


def plan_archive(model_id: str, repo: Repo, store: ObjectStore, by: str) -> Plan:
    """Leave a Global version out of the model list. It still resolves."""
    spec = _model(model_id, repo)
    plan = Plan("archive", model_id)
    if _not_base(spec, plan, "archived"):
        if spec.id == current_global(repo).id:
            plan.blocked_by.append(f"{spec.label} is the current Global. Make another version current first.")
        elif spec.state == "archived":
            plan.blocked_by.append(f"{spec.label} is already archived.")
    plan.changes.append(f"Archive {spec.label}: it leaves the model list, but results made with it still open and run again.")
    plan.done = f"{spec.label} is archived."
    plan.effects = lambda: _set_state(spec, "archived", repo)
    return plan


def plan_unarchive(model_id: str, repo: Repo, store: ObjectStore, by: str) -> Plan:
    spec = _model(model_id, repo)
    plan = Plan("unarchive", model_id)
    if _not_base(spec, plan, "archived") and spec.state != "archived":
        plan.blocked_by.append(f"{spec.label} is not archived.")
    plan.changes.append(f"Unarchive {spec.label}: it is back in the model list.")
    plan.done = f"{spec.label} is back in the model list."
    plan.effects = lambda: _set_state(spec, "active", repo)
    return plan


def plan_delete_version(model_id: str, repo: Repo, store: ObjectStore, by: str) -> Plan:
    """Delete a Global version nothing uses: its weights and its record. Its number is not used again."""
    spec = _model(model_id, repo)
    plan = Plan("delete-version", model_id)
    if spec.id == BASE_V1_ID or spec.family != "global":
        plan.blocked_by.append(f"{spec.label} is never deleted.")
        return plan
    if spec.id == GLOBAL_V1_ID:
        plan.blocked_by.append("Global v1 is never deleted. Archive it instead.")
        return plan
    if spec.id == current_global(repo).id:
        plan.blocked_by.append(f"{spec.label} is the current Global. Make another version current first.")
    uses = repo.model_uses(spec.id, USE_LIMIT)
    if uses["results"]:
        plan.blocked_by.append(f"{_count(uses['results'], 'result was', 'results were')} made with {spec.label}.")
    if uses["flights"]:
        plan.blocked_by.append(f"{_count(uses['flights'], 'flight names', 'flights name')} {spec.label} as its model, chosen at upload or for a processing run.")
    for run in repo.list_training_runs():
        if (run.get("parent") or {}).get("id") == spec.id and runs.is_active(run):
            plan.blocked_by.append(f"Training run {run['id']} starts from {spec.label} and is still {runs.settled(run)['status']}.")
    folder = model_folder(spec.id)
    try:
        check_model_prefix(folder, spec.id)
    except UnsafeDelete as exc:
        plan.blocked_by.append(str(exc))
        return plan
    files = len(store.list_keys(folder))
    plan.changes += [
        f"Delete {spec.label}'s weights: {_plural(files, 'file')} under {folder}.",
        f"Delete the record of {spec.label}. The number {spec.number} is not used again.",
    ]
    plan.done = f"{spec.label} is deleted."

    def effects() -> None:
        check_model_prefix(folder, spec.id)
        for key in store.list_keys(folder):
            store.delete(key)
        repo.delete_model_version(spec.id)

    plan.effects = effects
    return plan


def plan_reset_global(repo: Repo, store: ObjectStore, by: str) -> Plan:
    """Make Global v1 current again and archive every other Global version. Deletes nothing."""
    plan = Plan("reset-global", SUBMISSION_TARGET)
    v1, current = resolve(GLOBAL_V1_ID, repo), current_global(repo)
    others = [s for s in all_models(repo) if s.family == "global" and s.id != GLOBAL_V1_ID and s.state == "active"]
    if v1.state == "archived":
        plan.changes.append("Unarchive Global v1.")
    if current.id != GLOBAL_V1_ID:
        plan.changes.append(f"Make Global v1 the current Global in place of {current.label}.")
    plan.changes += [f"Archive {s.label}." for s in others]
    if not plan.changes:
        plan.blocked_by.append("Global v1 is already the current Global and no other version is active.")
    plan.done = "Global v1 is the current Global. Every other Global version is archived."

    def effects() -> None:
        if v1.state == "archived":
            _set_state(v1, "active", repo)
        if current.id != GLOBAL_V1_ID:
            _set_current(GLOBAL_V1_ID, repo, by)
        for spec in others:
            _set_state(spec, "archived", repo)

    plan.effects = effects
    return plan
