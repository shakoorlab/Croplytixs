import PropTypes from 'prop-types';
import { useState } from 'react';

// material-ui
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Collapse from '@mui/material/Collapse';
import Grid from '@mui/material/Grid';
import LinearProgress from '@mui/material/LinearProgress';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';

// project imports
import ActionDialog, { useActionDialog } from 'sections/models/ActionDialog';
import ModelsHeader from 'sections/models/ModelsHeader';
import ModelsTabs from 'sections/models/ModelsTabs';
import {
  ROLES,
  ROLE_LABELS,
  countsText,
  decisionText,
  eventActionLabel,
  fmt,
  isActiveRun,
  passText,
  progressText,
  progressValue,
  runStatus,
  sitesText,
  skippedText
} from 'sections/models/trainingText';
import { NESTED_PANEL_FRAMED } from 'sections/trials/surfaces';
import { modelLabelFor } from 'sections/trials/modelChoice';
import { useIsModelManager } from 'api/modelOptions';
import {
  deleteRun,
  downloadRunReportCsv,
  downloadRunReportJson,
  promoteRun,
  refreshModelKeys,
  rejectRun,
  resetGlobal,
  startTrainingRun,
  useAllModels,
  useModelEvents,
  useModelRuns,
  useTrainingPool
} from 'api/modelActions';
import formatRelative from 'utils/formatRelative';

const mono = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.8125rem' };
const panel = (theme) => ({ ...NESTED_PANEL_FRAMED(theme), p: 2 });
const NOTE_MAX = 500; // as the API's ModelRunCreate
const EVENTS_SHOWN = 20;
const TEXT_COLOR = { success: 'success.main', error: 'error.main', warning: 'warning.dark' };

// The Model manager's actions on a run. Each opens the confirm dialog; its dry run decides.
const RUN_ACTIONS = {
  promote: { call: promoteRun, title: (run) => `Promote run ${run.id}`, confirmLabel: 'Promote' },
  reject: { call: rejectRun, title: (run) => `Reject run ${run.id}`, confirmLabel: 'Reject' },
  delete: { call: deleteRun, title: (run) => `Delete run ${run.id}`, confirmLabel: 'Delete', danger: true }
};

const METRICS = [
  { key: 'iou', label: 'IoU', digits: 3 },
  { key: 'dice', label: 'Dice', digits: 3 },
  { key: 'coverMae', label: 'Cover MAE', digits: 1 },
  { key: 'r2', label: 'R²', digits: 2 }
];
const groupStart = { borderLeft: '1px solid', borderLeftColor: 'divider' };

function StateChip({ label, color }) {
  return <Chip size="small" label={label} sx={{ bgcolor: `${color}.lighter`, color: `${color}.main`, fontWeight: 500 }} />;
}

StateChip.propTypes = { label: PropTypes.string.isRequired, color: PropTypes.string.isRequired };

// ---- the pool and the Train button ----

function PoolPanel({ pool, error, isLoading, active, onReset, onStarted }) {
  const [note, setNote] = useState('');
  const [starting, setStarting] = useState(false);
  const [trainError, setTrainError] = useState(null);
  const tooLong = note.trim().length > NOTE_MAX;
  const canTrain = Boolean(pool?.ready) && !active && !starting && !tooLong;

  const train = async () => {
    setStarting(true);
    setTrainError(null);
    try {
      const run = await startTrainingRun(note);
      setNote('');
      onStarted(run);
    } catch (err) {
      setTrainError(err.message);
    } finally {
      setStarting(false);
      refreshModelKeys().catch(() => {});
    }
  };

  const sites = pool?.ready ? sitesText(pool.sites) : '';
  const skipped = pool?.ready ? skippedText(pool.skippedSets) : '';

  return (
    <Box sx={panel}>
      <Stack sx={{ gap: 1.25 }}>
        <Stack direction="row" sx={{ gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography variant="subtitle1">
            <Typography component="span" variant="subtitle1" color="text.secondary">
              Current Global:{' '}
            </Typography>
            {pool?.currentGlobal?.label || '—'}
          </Typography>
          <Button size="small" variant="outlined" color="secondary" onClick={onReset} sx={{ ml: 'auto' }}>
            Reset Global to v1
          </Button>
        </Stack>

        {isLoading && <LinearProgress />}
        {error && (
          <Alert severity="error" variant="outlined">
            {error.message}
          </Alert>
        )}
        {pool && !pool.ready && (
          <Alert severity="info" variant="outlined">
            {pool.reason}
          </Alert>
        )}
        {pool?.ready && (
          <Stack sx={{ gap: 0.25 }}>
            <Typography variant="body2">
              <Typography component="span" variant="body2" color="text.secondary">
                A new run trains on:{' '}
              </Typography>
              {countsText(pool)}, from {pool.sets} approved submission{pool.sets === 1 ? '' : 's'}.
            </Typography>
            {sites && (
              <Typography variant="body2">
                <Typography component="span" variant="body2" color="text.secondary">
                  Sites:{' '}
                </Typography>
                {sites}.
              </Typography>
            )}
            {skipped && (
              <Typography variant="caption" color="text.secondary">
                {skipped}.
              </Typography>
            )}
          </Stack>
        )}
        {(pool?.warnings || []).map((warning, i) => (
          <Typography key={i} variant="caption" color="warning.dark">
            Warning: {warning}
          </Typography>
        ))}

        <Stack
          component="form"
          noValidate
          direction="row"
          sx={{ gap: 1, alignItems: 'flex-start' }}
          onSubmit={(event) => {
            event.preventDefault();
            if (canTrain) train();
          }}
        >
          <TextField
            size="small"
            fullWidth
            label="Note (optional)"
            placeholder="Why this run, for example: after the Godet batch"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            disabled={starting}
            error={tooLong}
            helperText={tooLong ? `${note.trim().length} / ${NOTE_MAX}` : undefined}
          />
          <Button type="submit" variant="contained" disabled={!canTrain} sx={{ flexShrink: 0 }}>
            {starting ? 'Starting…' : 'Train'}
          </Button>
        </Stack>
        {active && (
          <Typography variant="caption" color="text.secondary">
            A run is queued, running or scoring. Start the next one when it is done.
          </Typography>
        )}
        {trainError && (
          <Alert severity="error" variant="outlined" onClose={() => setTrainError(null)}>
            {trainError}
          </Alert>
        )}
      </Stack>
    </Box>
  );
}

PoolPanel.propTypes = {
  pool: PropTypes.object,
  error: PropTypes.object,
  isLoading: PropTypes.bool,
  active: PropTypes.bool,
  onReset: PropTypes.func.isRequired,
  onStarted: PropTypes.func.isRequired
};

// ---- one run ----

function scoreCells(scores) {
  return METRICS.flatMap((metric) =>
    ROLES.map((role, i) => (
      <TableCell key={`${metric.key}-${role}`} align="right" sx={i === 0 ? groupStart : undefined}>
        {fmt(scores?.[role]?.[metric.key], metric.digits)}
      </TableCell>
    ))
  );
}

/** The per-site check: one row per site, then the overall row. */
function SiteTable({ report, counts }) {
  const sites = Array.isArray(report.sites) ? report.sites : [];
  const overall = report.overall || {};
  return (
    <Stack sx={{ gap: 0.5 }}>
      <TableContainer
        sx={{
          border: 1,
          borderColor: 'divider',
          borderRadius: 1,
          '& .MuiTableCell-root': { px: 0.75, py: 0.5, fontSize: '0.75rem', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }
        }}
      >
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell rowSpan={2}>Site</TableCell>
              <TableCell rowSpan={2} align="right">
                Train
              </TableCell>
              <TableCell rowSpan={2} align="right">
                Test
              </TableCell>
              <TableCell rowSpan={2} align="right">
                Empty label
              </TableCell>
              <TableCell rowSpan={2}>Counted</TableCell>
              {METRICS.map((metric) => (
                <TableCell key={metric.key} colSpan={ROLES.length} align="center" sx={groupStart}>
                  {metric.label}
                </TableCell>
              ))}
            </TableRow>
            <TableRow>
              {METRICS.flatMap((metric) =>
                ROLES.map((role, i) => (
                  <TableCell key={`${metric.key}-${role}`} align="right" sx={i === 0 ? groupStart : undefined}>
                    {ROLE_LABELS[role]}
                  </TableCell>
                ))
              )}
            </TableRow>
          </TableHead>
          <TableBody>
            {sites.map((row) => (
              <TableRow key={row.site}>
                <TableCell>{row.site}</TableCell>
                <TableCell align="right">{row.trainPlots ?? '—'}</TableCell>
                <TableCell align="right">{row.testPlots ?? '—'}</TableCell>
                <TableCell align="right">{row.emptyLabelPlots ?? '—'}</TableCell>
                <TableCell>{row.counted ? 'Yes' : 'No'}</TableCell>
                {scoreCells(row)}
              </TableRow>
            ))}
            <TableRow sx={{ '& .MuiTableCell-root': { fontWeight: 600, borderBottom: 0 } }}>
              <TableCell>Overall</TableCell>
              <TableCell align="right">{counts?.train?.total ?? '—'}</TableCell>
              <TableCell align="right">{overall.testPlots ?? '—'}</TableCell>
              <TableCell align="right">{overall.emptyLabelPlots ?? '—'}</TableCell>
              <TableCell>
                {report.countedSites ?? 0} of {sites.length}
              </TableCell>
              {scoreCells(overall)}
            </TableRow>
          </TableBody>
        </Table>
      </TableContainer>
      <Typography variant="caption" color="text.secondary">
        A site is counted in the check when it has enough test plots with canopy. IoU and Dice leave out empty-label plots; Cover MAE and R²
        use every test plot. R² needs at least 5 test plots. The check uses IoU only.
      </Typography>
    </Stack>
  );
}

SiteTable.propTypes = { report: PropTypes.object.isRequired, counts: PropTypes.object };

function RunCard({ run, labelOf, busy, onAction, onDownload }) {
  const active = isActiveRun(run);
  const complete = run.status === 'complete';
  const decision = decisionText(run.decision, labelOf(run.decision?.modelId));
  const value = progressValue(run.progress);
  const pass = complete ? passText(run.report) : null;
  const counts = countsText(run.counts);

  return (
    <Box sx={panel}>
      <Stack sx={{ gap: 1.25 }}>
        <Stack direction="row" sx={{ gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography variant="subtitle1" sx={mono}>
            {run.id}
          </Typography>
          <StateChip {...runStatus(run)} />
          {decision && <StateChip label={decision} color={run.decision.action === 'promoted' ? 'success' : 'secondary'} />}
          <Typography variant="caption" color="text.secondary" sx={{ ml: 'auto' }}>
            Started by {run.createdBy || '—'}, {formatRelative(run.createdAt)}
          </Typography>
        </Stack>

        <Stack sx={{ gap: 0.25 }}>
          {run.note && <Typography variant="body2">Note: {run.note}</Typography>}
          <Typography variant="body2" color="text.secondary">
            From {labelOf(run.parent?.id) || '—'}.{counts && ` ${counts}.`}
          </Typography>
          {decision && run.decision.by && (
            <Typography variant="caption" color="text.secondary">
              Decided by {run.decision.by}, {formatRelative(run.decision.at)}.
            </Typography>
          )}
        </Stack>

        {active && (
          <Stack sx={{ gap: 0.5 }}>
            <LinearProgress
              variant={run.status === 'running' && value !== null ? 'determinate' : 'indeterminate'}
              value={value ?? 0}
              aria-label={`Progress of run ${run.id}`}
            />
            <Typography variant="caption" color="text.secondary">
              {progressText(run)}
            </Typography>
          </Stack>
        )}

        {run.status === 'failed' && run.error && (
          <Typography variant="body2" color="error.main">
            {run.error}
          </Typography>
        )}

        {complete && run.report && (
          <Stack sx={{ gap: 0.75 }}>
            <SiteTable report={run.report} counts={run.counts} />
            {pass && (
              <Typography variant="body2" color={TEXT_COLOR[pass.color]} sx={{ fontWeight: 500 }}>
                {pass.text}
              </Typography>
            )}
            {(run.report.warnings || []).map((warning, i) => (
              <Typography key={i} variant="caption" color="warning.dark">
                Warning: {warning}
              </Typography>
            ))}
          </Stack>
        )}

        {(complete || !active) && (
          <Stack direction="row" sx={{ gap: 0.5, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {complete && (
              <>
                <Button size="small" disabled={Boolean(busy)} onClick={() => onDownload('csv', run)}>
                  {busy === `csv:${run.id}` ? 'Preparing…' : 'Download CSV'}
                </Button>
                <Button size="small" disabled={Boolean(busy)} onClick={() => onDownload('json', run)}>
                  {busy === `json:${run.id}` ? 'Preparing…' : 'Download JSON'}
                </Button>
              </>
            )}
            {complete && !run.decision && (
              <>
                <Button size="small" color="success" onClick={() => onAction('promote', run)}>
                  Promote
                </Button>
                <Button size="small" color="secondary" onClick={() => onAction('reject', run)}>
                  Reject
                </Button>
              </>
            )}
            {!active && (
              <Button size="small" color="error" onClick={() => onAction('delete', run)}>
                Delete run
              </Button>
            )}
          </Stack>
        )}
      </Stack>
    </Box>
  );
}

RunCard.propTypes = {
  run: PropTypes.object.isRequired,
  labelOf: PropTypes.func.isRequired,
  busy: PropTypes.string,
  onAction: PropTypes.func.isRequired,
  onDownload: PropTypes.func.isRequired
};

// ---- the audit trail ----

function History({ events, error }) {
  const [open, setOpen] = useState(false);
  const shown = (Array.isArray(events) ? events : []).slice(0, EVENTS_SHOWN);
  return (
    <Stack sx={{ gap: 1 }}>
      <Button size="small" color="secondary" onClick={() => setOpen((was) => !was)} sx={{ alignSelf: 'flex-start' }} aria-expanded={open}>
        {open ? 'Hide history' : `Show history (last ${EVENTS_SHOWN} actions)`}
      </Button>
      <Collapse in={open} unmountOnExit>
        {error && (
          <Alert severity="error" variant="outlined">
            {error.message}
          </Alert>
        )}
        {!error && !shown.length && (
          <Typography variant="body2" color="text.secondary">
            No actions yet.
          </Typography>
        )}
        {shown.length > 0 && (
          <TableContainer sx={(theme) => ({ ...NESTED_PANEL_FRAMED(theme), '& tbody tr:last-of-type td': { borderBottom: 0 } })}>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>When</TableCell>
                  <TableCell>Who</TableCell>
                  <TableCell>Action</TableCell>
                  <TableCell>Target</TableCell>
                  <TableCell>Changes</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {shown.map((event) => (
                  <TableRow key={event.id} sx={{ verticalAlign: 'top' }}>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>{formatRelative(event.at)}</TableCell>
                    <TableCell>{event.by || '—'}</TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>{eventActionLabel(event.action)}</TableCell>
                    <TableCell sx={mono}>{event.target}</TableCell>
                    <TableCell>
                      <Box component="ul" sx={{ m: 0, pl: 2 }}>
                        {(event.changes || []).map((change, i) => (
                          <Typography key={i} component="li" variant="caption">
                            {change}
                          </Typography>
                        ))}
                      </Box>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </Collapse>
    </Stack>
  );
}

History.propTypes = { events: PropTypes.array, error: PropTypes.object };

// ==============================|| MODELS - TRAINING ||============================== //

/**
 * The Model manager's training page: what a run would train on, the Train
 * button, every run with its per-site check, and the actions on a run
 * (Promote, Reject, Delete). Every action opens the confirm dialog, whose dry
 * run says what the server allows. The list refreshes every few seconds while
 * a run is working (api/modelActions.js). Members see a short refusal; the
 * API refuses them too.
 */
export default function ModelTraining() {
  const { isManager, isLoading: roleLoading } = useIsModelManager();
  const runsQuery = useModelRuns(isManager);
  const poolQuery = useTrainingPool(isManager);
  const eventsQuery = useModelEvents(isManager);
  const { data: models } = useAllModels(isManager);
  const [notice, setNotice] = useState(null); // { severity, text }
  const [busy, setBusy] = useState(null); // 'csv:<id>' | 'json:<id>'
  const [dialog, startAction] = useActionDialog((text) => setNotice({ severity: 'success', text }));

  const runs = Array.isArray(runsQuery.data) ? runsQuery.data : [];
  const active = runs.some(isActiveRun);
  const labelOf = (id) => modelLabelFor(id, Array.isArray(models) ? models : []);

  const onRunAction = (kind, run) => {
    const action = RUN_ACTIONS[kind];
    setNotice(null);
    startAction({
      title: action.title(run),
      confirmLabel: action.confirmLabel,
      danger: Boolean(action.danger),
      dryRun: () => action.call(run.id, { dryRun: true }),
      run: () => action.call(run.id)
    });
  };

  const onReset = () => {
    setNotice(null);
    startAction({
      title: 'Reset Global to v1',
      confirmLabel: 'Reset',
      danger: true,
      dryRun: () => resetGlobal({ dryRun: true }),
      run: () => resetGlobal()
    });
  };

  const onDownload = async (kind, run) => {
    setBusy(`${kind}:${run.id}`);
    setNotice(null);
    try {
      await (kind === 'csv' ? downloadRunReportCsv : downloadRunReportJson)(run.id);
    } catch (err) {
      setNotice({ severity: 'error', text: err.message });
    } finally {
      setBusy(null);
    }
  };

  const onStarted = (run) =>
    setNotice(
      run.status === 'failed'
        ? { severity: 'error', text: `Run ${run.id} could not start. ${run.error || ''}`.trim() }
        : { severity: 'success', text: `Run ${run.id} is queued.` }
    );

  let body;
  if (roleLoading) body = <LinearProgress />;
  else if (!isManager)
    body = (
      <Alert severity="info" variant="outlined">
        Only a Model manager can see this.
      </Alert>
    );
  else
    body = (
      <Stack sx={{ gap: 2 }}>
        {notice && (
          <Alert severity={notice.severity} variant="outlined" onClose={() => setNotice(null)}>
            {notice.text}
          </Alert>
        )}
        <PoolPanel
          pool={poolQuery.data}
          error={poolQuery.error}
          isLoading={poolQuery.isLoading}
          active={active}
          onReset={onReset}
          onStarted={onStarted}
        />

        <Stack sx={{ gap: 1 }}>
          <Typography variant="h5">Runs</Typography>
          {runsQuery.isLoading && <LinearProgress />}
          {runsQuery.error && (
            <Alert severity="error" variant="outlined">
              {runsQuery.error.message}
            </Alert>
          )}
          {!runsQuery.isLoading && !runsQuery.error && !runs.length && (
            <Typography variant="body2" color="text.secondary">
              No training runs yet.
            </Typography>
          )}
          {runs.map((run) => (
            <RunCard key={run.id} run={run} labelOf={labelOf} busy={busy} onAction={onRunAction} onDownload={onDownload} />
          ))}
        </Stack>

        <History events={eventsQuery.data} error={eventsQuery.error} />
      </Stack>
    );

  return (
    <Grid container rowSpacing={2.5} columnSpacing={2.75}>
      <Grid size={12}>
        <ModelsHeader
          crumbs={[{ label: 'Training' }]}
          title="Training"
          subtitle="Train the Global model on approved plots, then promote or reject the result"
        />
      </Grid>
      <Grid size={12}>
        <ModelsTabs current="training">{body}</ModelsTabs>
      </Grid>
      <ActionDialog {...dialog} />
    </Grid>
  );
}
