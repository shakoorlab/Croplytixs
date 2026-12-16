"""
Training the Global model from approved submissions.

A training run (runs.py has the job):

 1. pool.py   takes the plots of approved submissions, one label per plot, the
              newest approval winning. "train" plots train; "test" plots only score.
 2. runs.py   copies those chips into the run's snapshot, so a later edit or
              delete does not change a past run.
 3. train.py  fine-tunes the current Global on the train plots: the lab's
              2_train_unet_5fold.py, ported.
 4. score.py  scores the candidate, the current Global and Base on each site's
              test plots, and says whether the candidate passes.

Nothing here makes a model active. The Model manager decides on a complete
run (app/model_actions.py): Promote copies its candidate to
models/global/{modelId}/model.pt as the next Global version and makes it
current; Reject only records the decision.

Every file a run writes is under one of two folders named by its run id, so a
run and its candidate can be deleted together (DELETE /api/model-runs/{runId})
and test runs found by id:

    training/snapshots/{runId}/
        images/<name>.tif          the chips the run used (copies)
        masks/<name>_mask.png
        manifest.csv               one line per plot: the set's columns, plus
                                   setId, sourceStem and weight
        snapshot.json              sets, counts, settings, parent model, software
        report.json                the full report: per-site and per-plot
                                   metrics, loss curve, timings
    models/global/candidates/{runId}/model.pt   the candidate, a state_dict
"""
