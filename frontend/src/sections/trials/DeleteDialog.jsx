import PropTypes from 'prop-types';
import { useEffect, useState } from 'react';

// material-ui
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Alert from '@mui/material/Alert';

// project imports
import { nameMatches } from './deleteRules';

// ==============================|| TRIALS - DELETE DIALOG ||============================== //

/**
 * Asks before a delete that can't be undone. It names what goes (`what`). With
 * `confirmName`, Delete is enabled only once that name is typed exactly; Enter
 * submits the form, and does nothing until then. Esc and Cancel close it, except
 * while the delete runs. An API error (a 409, say) shows in the dialog.
 */
export default function DeleteDialog({
  open,
  title,
  subject,
  what,
  confirmName = null,
  deleteLabel,
  busy = false,
  error = null,
  onClose,
  onConfirm
}) {
  const [typed, setTyped] = useState('');

  // a new opening never shows the last one's typing
  useEffect(() => {
    if (open) setTyped('');
  }, [open]);

  const ready = (!confirmName || nameMatches(typed, confirmName)) && !busy;
  const close = () => {
    if (!busy) onClose();
  };
  const handleSubmit = (event) => {
    event.preventDefault();
    if (ready) onConfirm();
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      maxWidth="xs"
      fullWidth
      aria-labelledby="delete-dialog-title"
      aria-describedby="delete-dialog-what"
      slotProps={{ paper: { component: 'form', onSubmit: handleSubmit, noValidate: true } }}
    >
      <DialogTitle id="delete-dialog-title">
        <Typography variant="h4" component="span">
          {title}
        </Typography>
      </DialogTitle>
      <DialogContent>
        <Stack sx={{ gap: 2 }}>
          <Typography variant="body2">
            <Typography component="span" variant="subtitle2">
              {subject}
            </Typography>{' '}
            will be deleted, with:
          </Typography>
          <Typography id="delete-dialog-what" variant="body2" color="text.secondary">
            {what}
          </Typography>
          {confirmName && (
            <TextField
              autoFocus
              fullWidth
              size="small"
              label={`Type ${confirmName} to confirm`}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              disabled={busy}
              autoComplete="off"
              slotProps={{ htmlInput: { spellCheck: false } }}
            />
          )}
          {error && (
            <Alert severity="error" variant="outlined">
              {error}
            </Alert>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        {/* Without a name to type, focus starts on Cancel: Enter then closes, it does not delete. */}
        <Button color="secondary" onClick={close} disabled={busy} autoFocus={!confirmName}>
          Cancel
        </Button>
        <Button type="submit" variant="contained" color="error" disabled={!ready}>
          {busy ? 'Deleting…' : deleteLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

DeleteDialog.propTypes = {
  open: PropTypes.bool,
  title: PropTypes.string.isRequired,
  subject: PropTypes.string.isRequired,
  what: PropTypes.string.isRequired,
  confirmName: PropTypes.string,
  deleteLabel: PropTypes.string.isRequired,
  busy: PropTypes.bool,
  error: PropTypes.string,
  onClose: PropTypes.func.isRequired,
  onConfirm: PropTypes.func.isRequired
};
