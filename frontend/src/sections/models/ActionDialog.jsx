import PropTypes from 'prop-types';
import { useCallback, useEffect, useState } from 'react';

// material-ui
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

// project imports
import { refreshModelKeys } from 'api/modelActions';

/** What the server said when an action failed: its body for a 409 or a 500, else the error's own message. */
function failure(err) {
  const body = err?.body && typeof err.body === 'object' ? err.body : null;
  return {
    message: body?.message || err?.message || 'The action failed.',
    blockedBy: Array.isArray(body?.blockedBy) ? body.blockedBy : []
  };
}

function Lines({ title, lines, color }) {
  if (!lines?.length) return null;
  return (
    <Stack sx={{ gap: 0.5 }}>
      <Typography variant="subtitle2" color={color}>
        {title}
      </Typography>
      <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
        {lines.map((line, i) => (
          <Typography key={i} component="li" variant="body2" color={color}>
            {line}
          </Typography>
        ))}
      </Box>
    </Stack>
  );
}

Lines.propTypes = { title: PropTypes.string.isRequired, lines: PropTypes.array, color: PropTypes.string };

/**
 * Keeps one ActionDialog's state. `start({ title, dryRun, run, confirmLabel, danger })`
 * opens it. The last action stays in place while the dialog closes, so its
 * text does not vanish during the fade.
 */
export function useActionDialog(onDone) {
  const [state, setState] = useState({ open: false });
  const start = useCallback((action) => setState({ ...action, open: true }), []);
  const onClose = useCallback(() => setState((prev) => ({ ...prev, open: false })), []);
  return [{ ...state, onClose, onDone }, start];
}

// ==============================|| MODELS - ACTION DIALOG ||============================== //

/**
 * The one confirm dialog for the Model manager's actions (backend
 * app/model_actions.py). On open it asks the server for a dry run and shows
 * what would change, what blocks it and any warnings. Confirm runs the same
 * route for real. The server decides what is allowed; this dialog only shows it.
 *
 * `dryRun` and `run` call the same route, with and without ?dryRun=true.
 * `onDone(message)` gets the server's message after a real run that worked.
 */
export default function ActionDialog({ open, title = '', dryRun, run, confirmLabel = 'Confirm', danger = false, onClose, onDone }) {
  const [plan, setPlan] = useState(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!open || !dryRun) return undefined;
    let live = true;
    setPlan(null);
    setError(null);
    setChecking(true);
    dryRun()
      .then((body) => {
        if (live) setPlan(body);
      })
      .catch((err) => {
        if (live) setError(failure(err));
      })
      .finally(() => {
        if (live) setChecking(false);
      });
    return () => {
      live = false;
    };
  }, [open, dryRun]);

  const close = () => {
    if (!busy) onClose();
  };

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = await run();
      onDone?.(body?.message || 'Done.');
      onClose();
    } catch (err) {
      setError(failure(err));
    } finally {
      setBusy(false);
      refreshModelKeys().catch(() => {});
    }
  };

  const ready = Boolean(plan?.allowed) && !checking && !busy;

  return (
    <Dialog open={Boolean(open)} onClose={close} maxWidth="sm" fullWidth aria-labelledby="model-action-dialog-title">
      <DialogTitle id="model-action-dialog-title">
        <Typography variant="h4" component="span">
          {title}
        </Typography>
      </DialogTitle>
      <DialogContent>
        <Stack sx={{ gap: 2 }}>
          {checking && (
            <Stack direction="row" sx={{ gap: 1.5, alignItems: 'center' }}>
              <CircularProgress size={18} />
              <Typography variant="body2" color="text.secondary">
                Checking what this would change…
              </Typography>
            </Stack>
          )}
          {plan && (
            <>
              {plan.message && (
                <Typography variant="body2" color="text.secondary">
                  {plan.message}
                </Typography>
              )}
              <Lines title="What will change" lines={plan.allowed ? plan.changes : []} />
              <Lines title="Why it is blocked" lines={plan.blockedBy} color="error.main" />
              <Lines title="Warnings" lines={plan.warnings} color="warning.dark" />
            </>
          )}
          {error && (
            <Alert severity="error" variant="outlined">
              <Stack sx={{ gap: 0.5 }}>
                <span>{error.message}</span>
                {error.blockedBy.map((line, i) => (
                  <span key={i}>{line}</span>
                ))}
              </Stack>
            </Alert>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="secondary" onClick={close} disabled={busy}>
          Cancel
        </Button>
        <Button variant="contained" color={danger ? 'error' : 'primary'} onClick={confirm} disabled={!ready}>
          {busy ? 'Working…' : confirmLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

ActionDialog.propTypes = {
  open: PropTypes.bool,
  title: PropTypes.string,
  dryRun: PropTypes.func,
  run: PropTypes.func,
  confirmLabel: PropTypes.string,
  danger: PropTypes.bool,
  onClose: PropTypes.func.isRequired,
  onDone: PropTypes.func
};
