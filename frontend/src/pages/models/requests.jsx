import PropTypes from 'prop-types';
import { useEffect, useState } from 'react';

// material-ui
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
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
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';

// project imports
import ModelsHeader from 'sections/models/ModelsHeader';
import ModelsTabs from 'sections/models/ModelsTabs';
import { NESTED_PANEL_FRAMED } from 'sections/trials/surfaces';
import { reviewLabel, setCountsText, statusLabel } from 'sections/trials/labelSetText';
import { useIsModelManager } from 'api/modelOptions';
import {
  approveModelRequest,
  denyModelRequest,
  downloadModelRequest,
  refreshModelRequests,
  revokeModelRequest,
  useModelRequests
} from 'api/labelSets';
import formatRelative from 'utils/formatRelative';

const FILTERS = [
  { value: 'pending', label: 'Pending' },
  { value: 'approved', label: 'Approved' },
  { value: 'denied', label: 'Denied' },
  { value: 'revoked', label: 'Revoked' },
  { value: 'all', label: 'All' }
];
const REASON_MAX = 500;

// The two actions that need a reason: what the dialog says, and the call it makes.
const REASON_ACTIONS = {
  deny: { title: 'Deny request', help: 'The member sees this reason.', label: 'Deny', busyLabel: 'Denying…', call: denyModelRequest },
  revoke: {
    title: 'Revoke request',
    help: 'Its plots leave the next training run and can be submitted again. Versions already trained keep them. The member sees this reason.',
    label: 'Revoke',
    busyLabel: 'Revoking…',
    call: revokeModelRequest
  }
};

function StateChip({ label, color }) {
  return <Chip size="small" label={label} sx={{ bgcolor: `${color}.lighter`, color: `${color}.main`, fontWeight: 500 }} />;
}

StateChip.propTypes = { label: PropTypes.string.isRequired, color: PropTypes.string.isRequired };

/** Asks for the reason a request is denied or revoked. The member sees it. */
function ReasonDialog({ open, kind, request, busy, error, onClose, onSubmit }) {
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (open) setReason('');
  }, [open]);
  const text = REASON_ACTIONS[kind];
  const ready = reason.trim().length > 0 && reason.trim().length <= REASON_MAX && !busy;
  const close = () => {
    if (!busy) onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      maxWidth="xs"
      fullWidth
      aria-labelledby="reason-dialog-title"
      slotProps={{
        paper: {
          component: 'form',
          noValidate: true,
          onSubmit: (event) => {
            event.preventDefault();
            if (ready) onSubmit(reason.trim());
          }
        }
      }}
    >
      <DialogTitle id="reason-dialog-title">
        <Typography variant="h4" component="span">
          {text.title}
        </Typography>
      </DialogTitle>
      <DialogContent>
        <Stack sx={{ gap: 2 }}>
          <Typography variant="body2" color="text.secondary">
            {request?.trialName || request?.trialId}, submitted by {request?.createdBy}. {text.help}
          </Typography>
          <TextField
            autoFocus
            fullWidth
            multiline
            minRows={3}
            label="Reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            disabled={busy}
            error={reason.length > REASON_MAX}
            helperText={`${reason.trim().length} / ${REASON_MAX}`}
          />
          {error && (
            <Alert severity="error" variant="outlined">
              {error}
            </Alert>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="secondary" onClick={close} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="contained" color="error" disabled={!ready}>
          {busy ? text.busyLabel : text.label}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

ReasonDialog.propTypes = {
  open: PropTypes.bool.isRequired,
  kind: PropTypes.oneOf(['deny', 'revoke']).isRequired,
  request: PropTypes.object,
  busy: PropTypes.bool,
  error: PropTypes.string,
  onClose: PropTypes.func.isRequired,
  onSubmit: PropTypes.func.isRequired
};

function RequestsTable({ rows, busy, onDownload, onApprove, onDeny, onRevoke }) {
  return (
    <TableContainer sx={(theme) => ({ ...NESTED_PANEL_FRAMED(theme), '& tbody tr:last-of-type td': { borderBottom: 0 } })}>
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell>Trial</TableCell>
            <TableCell>Site</TableCell>
            <TableCell>Flight dates</TableCell>
            <TableCell>Submitted by</TableCell>
            <TableCell>When</TableCell>
            <TableCell>Plots</TableCell>
            <TableCell>Review</TableCell>
            <TableCell align="right" />
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => {
            const status = statusLabel(row.status);
            const review = reviewLabel(row.review);
            const complete = row.status === 'complete';
            const pending = row.review?.state === 'pending';
            const approved = row.review?.state === 'approved';
            return (
              <TableRow key={row.id}>
                <TableCell>
                  <Stack sx={{ gap: 0.25 }}>
                    <Typography variant="subtitle2">{row.trialName || row.trialId}</Typography>
                    {row.crop && (
                      <Typography variant="caption" color="text.secondary">
                        {row.crop}
                      </Typography>
                    )}
                  </Stack>
                </TableCell>
                <TableCell>{row.site || '—'}</TableCell>
                <TableCell sx={{ fontVariantNumeric: 'tabular-nums' }}>
                  {row.flightDates?.length ? row.flightDates.join(', ') : '—'}
                </TableCell>
                <TableCell>{row.createdBy || '—'}</TableCell>
                <TableCell>{formatRelative(row.createdAt)}</TableCell>
                <TableCell>
                  <Stack sx={{ gap: 0.5, alignItems: 'flex-start' }}>
                    <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                      {setCountsText(row.counts)}
                    </Typography>
                    {!complete && <StateChip {...status} />}
                    {row.status === 'failed' && row.error && (
                      <Typography variant="caption" color="error.main">
                        {row.error}
                      </Typography>
                    )}
                  </Stack>
                </TableCell>
                <TableCell>
                  {review && (
                    <Stack sx={{ gap: 0.5, alignItems: 'flex-start' }}>
                      <StateChip label={review.label} color={review.color} />
                      {review.reason && (
                        <Typography variant="caption" color="text.secondary">
                          {review.reason}
                        </Typography>
                      )}
                    </Stack>
                  )}
                </TableCell>
                <TableCell align="right">
                  <Stack direction="row" sx={{ gap: 0.5, justifyContent: 'flex-end' }}>
                    <Button size="small" disabled={!complete || Boolean(busy)} onClick={() => onDownload(row)}>
                      {busy === `download:${row.id}` ? 'Opening…' : 'Download'}
                    </Button>
                    <Button size="small" color="success" disabled={!complete || !pending || Boolean(busy)} onClick={() => onApprove(row)}>
                      {busy === `approve:${row.id}` ? 'Approving…' : 'Approve'}
                    </Button>
                    <Button size="small" color="error" disabled={!pending || Boolean(busy)} onClick={() => onDeny(row)}>
                      Deny
                    </Button>
                    {approved && (
                      <Button size="small" color="error" disabled={Boolean(busy)} onClick={() => onRevoke(row)}>
                        Revoke
                      </Button>
                    )}
                  </Stack>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

RequestsTable.propTypes = {
  rows: PropTypes.array.isRequired,
  busy: PropTypes.string,
  onDownload: PropTypes.func.isRequired,
  onApprove: PropTypes.func.isRequired,
  onDeny: PropTypes.func.isRequired,
  onRevoke: PropTypes.func.isRequired
};

// ==============================|| MODELS - REQUESTS ||============================== //

/**
 * The Model manager's queue: submissions of plots for the Global model, from
 * every account. Download one to check it, then approve or deny it. An
 * approved one can be revoked later; the server refuses that while a training
 * run is working. Members who open this page see a short refusal; the API
 * refuses them too.
 */
export default function ModelRequests() {
  const { isManager, isLoading: roleLoading } = useIsModelManager();
  const [state, setState] = useState('pending');
  const { data: rows, error, isLoading } = useModelRequests(state, isManager);
  const [busy, setBusy] = useState(null); // 'download:<id>' | 'approve:<id>' | 'reason'
  const [notice, setNotice] = useState(null);
  // The reason dialog. It keeps its kind and row while it closes, so its text does not change as it fades.
  const [asking, setAsking] = useState({ open: false, kind: 'deny', request: null });
  const [reasonError, setReasonError] = useState(null);

  const run = async (key, action) => {
    setBusy(key);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setNotice(err.message);
    } finally {
      setBusy(null);
    }
  };

  const ask = (kind, row) => {
    setReasonError(null);
    setAsking({ open: true, kind, request: row });
  };
  const closeAsking = () => setAsking((current) => ({ ...current, open: false }));

  const submitReason = async (reason) => {
    setBusy('reason');
    setReasonError(null);
    try {
      await REASON_ACTIONS[asking.kind].call(asking.request.id, reason);
      closeAsking();
      await refreshModelRequests();
    } catch (err) {
      setReasonError(err.message);
    } finally {
      setBusy(null);
    }
  };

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
        <ToggleButtonGroup
          size="small"
          exclusive
          value={state}
          onChange={(event, next) => next && setState(next)}
          aria-label="Show requests by review state"
        >
          {FILTERS.map((filter) => (
            <ToggleButton key={filter.value} value={filter.value}>
              {filter.label}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
        {notice && (
          <Alert severity="error" variant="outlined" onClose={() => setNotice(null)}>
            {notice}
          </Alert>
        )}
        {error && (
          <Alert severity="error" variant="outlined">
            {error.message}
          </Alert>
        )}
        {isLoading && <LinearProgress />}
        {rows && !rows.length && (
          <Typography variant="body2" color="text.secondary">
            No requests here.
          </Typography>
        )}
        {rows?.length > 0 && (
          <RequestsTable
            rows={rows}
            busy={busy}
            onDownload={(row) => run(`download:${row.id}`, () => downloadModelRequest(row.id))}
            onApprove={(row) =>
              run(`approve:${row.id}`, async () => {
                await approveModelRequest(row.id);
                await refreshModelRequests();
              })
            }
            onDeny={(row) => ask('deny', row)}
            onRevoke={(row) => ask('revoke', row)}
          />
        )}
      </Stack>
    );

  return (
    <Grid container rowSpacing={2.5} columnSpacing={2.75}>
      <Grid size={12}>
        <ModelsHeader crumbs={[{ label: 'Requests' }]} title="Requests" subtitle="Plots submitted for the shared Global model" />
      </Grid>
      <Grid size={12}>
        <ModelsTabs current="requests">{body}</ModelsTabs>
      </Grid>
      <ReasonDialog {...asking} busy={busy === 'reason'} error={reasonError} onClose={closeAsking} onSubmit={submitReason} />
    </Grid>
  );
}
