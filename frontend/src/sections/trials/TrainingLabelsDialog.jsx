import PropTypes from 'prop-types';
import { useMemo, useState } from 'react';
import { mutate } from 'swr';

// material-ui
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Divider from '@mui/material/Divider';
import FormControlLabel from '@mui/material/FormControlLabel';
import LinearProgress from '@mui/material/LinearProgress';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';

// project imports
import { useFlights } from 'api/trials';
import { createLabelSet, downloadLabelSet, labelSetsKey, useLabelSetPreview, useLabelSets } from 'api/labelSets';
import { NESTED_PANEL_FRAMED } from './surfaces';
import {
  checkHelp,
  downloadBlock,
  includedText,
  kindLabel,
  reviewLabel,
  setCountsText,
  skippedText,
  splitText,
  statusLabel,
  submitBlock,
  submittedText
} from './labelSetText';
import formatRelative from 'utils/formatRelative';

// assets
import DownloadOutlined from '@ant-design/icons/DownloadOutlined';
import CloudUploadOutlined from '@ant-design/icons/CloudUploadOutlined';

const PERMISSION = 'Share these plots to help improve the Global model for all users.';
const PERMISSION_NOTE =
  'A Model manager reviews each request first. Your images and results stay in your account. Deleting this trial later removes its plots from new Global versions only.';

/** A small coloured chip, the same look as the other status chips. */
function StateChip({ label, color }) {
  return <Chip size="small" label={label} sx={{ bgcolor: `${color}.lighter`, color: `${color}.main`, fontWeight: 500 }} />;
}

StateChip.propTypes = { label: PropTypes.string.isRequired, color: PropTypes.string.isRequired };

function CountLine({ label, children }) {
  return (
    <Stack direction="row" sx={{ gap: 1 }}>
      <Typography variant="body2" color="text.secondary" sx={{ minWidth: 110 }}>
        {label}
      </Typography>
      <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>
        {children}
      </Typography>
    </Stack>
  );
}

CountLine.propTypes = { label: PropTypes.string.isRequired, children: PropTypes.node };

// ==============================|| TRIALS - TRAINING LABELS DIALOG ||============================== //

/**
 * Makes training labels from a trial's confirmed plots (accepted or
 * corrected): an export to download, or a submission for the shared Global
 * model, which a Model manager reviews. Below the actions, the trial's past
 * sets. Opened from the trial's menu (TrialActions). Mounted only while open,
 * so every opening starts with every flight ticked.
 */
export default function TrainingLabelsDialog({ trial, onClose }) {
  const { data: flights, error: flightsError } = useFlights(trial.id);
  const { data: sets, error: setsError } = useLabelSets(trial.id);
  const [unticked, setUnticked] = useState(() => new Set());
  const [permission, setPermission] = useState(false);
  const [busy, setBusy] = useState(null); // 'export' | 'submission' | a set id being downloaded
  const [error, setError] = useState(null);

  const sorted = useMemo(() => [...(flights || [])].sort((a, b) => (a.flightDate || '').localeCompare(b.flightDate || '')), [flights]);
  const ticked = sorted.filter((flight) => flight.result?.version && !unticked.has(flight.id)).map((flight) => flight.id);
  const preview = useLabelSetPreview(trial.id, ticked);
  const blockInput = { crop: trial.crop, flightIds: ticked, preview: preview.data, updating: preview.updating };
  const downloadReason = downloadBlock(blockInput);
  const submitReason = submitBlock(blockInput);
  const total = preview.data?.total;

  const toggle = (flightId) =>
    setUnticked((current) => {
      const next = new Set(current);
      if (next.has(flightId)) next.delete(flightId);
      else next.add(flightId);
      return next;
    });

  const close = () => {
    if (!busy) onClose();
  };

  const create = async (kind) => {
    setBusy(kind);
    setError(null);
    try {
      await createLabelSet(trial.id, { kind, flightIds: ticked, ...(kind === 'submission' && { permission: true }) });
      await mutate(labelSetsKey(trial.id));
      preview.refresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };

  const download = async (setId) => {
    setBusy(setId);
    setError(null);
    try {
      await downloadLabelSet(trial.id, setId);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open onClose={close} maxWidth="md" fullWidth aria-labelledby="training-labels-title">
      <DialogTitle id="training-labels-title">
        <Typography variant="h4" component="span">
          Training labels
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {trial.name}. Accepted and corrected plots, as images and masks for training a model.
        </Typography>
      </DialogTitle>
      <DialogContent>
        <Stack sx={{ gap: 2.5 }}>
          {/* ---- flights ---- */}
          <Stack sx={{ gap: 0.5 }}>
            <Typography variant="subtitle1">Flights</Typography>
            {flightsError && <Alert severity="error">{flightsError.message}</Alert>}
            {!flights && !flightsError && <LinearProgress />}
            {flights && !sorted.length && (
              <Typography variant="body2" color="text.secondary">
                This trial has no flights yet.
              </Typography>
            )}
            {sorted.map((flight) => {
              const version = flight.result?.version;
              return (
                <FormControlLabel
                  key={flight.id}
                  disabled={!version || Boolean(busy)}
                  control={
                    <Checkbox size="small" checked={Boolean(version) && !unticked.has(flight.id)} onChange={() => toggle(flight.id)} />
                  }
                  label={
                    <Typography variant="body2" color={version ? 'text.primary' : 'text.disabled'}>
                      {flight.flightDate || flight.id} · {version ? `result version ${version}` : 'No result yet'}
                    </Typography>
                  }
                />
              );
            })}
          </Stack>

          {/* ---- counts ---- */}
          {ticked.length > 0 && (
            <Box sx={(theme) => ({ ...NESTED_PANEL_FRAMED(theme), p: 2, opacity: preview.updating ? 0.6 : 1 })}>
              {preview.error ? (
                <Alert severity="error" variant="outlined">
                  {preview.error.message}
                </Alert>
              ) : total ? (
                <Stack sx={{ gap: 0.5 }}>
                  <CountLine label="Included">{includedText(total.included)}</CountLine>
                  <CountLine label="Left out">{skippedText(total.skipped)}</CountLine>
                  <CountLine label="Test / train">{splitText(total.split)}</CountLine>
                  <CountLine label="For Global">{submittedText(preview.data.submitted)}</CountLine>
                  {checkHelp(preview.data.submitted) && (
                    <Typography variant="caption" color="text.secondary">
                      {checkHelp(preview.data.submitted)}
                    </Typography>
                  )}
                </Stack>
              ) : (
                <Typography variant="body2" color="text.secondary">
                  Counting plots…
                </Typography>
              )}
            </Box>
          )}

          {/* ---- actions ---- */}
          <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ gap: 3, alignItems: 'flex-start' }}>
            <Stack sx={{ gap: 0.75, flex: 1 }}>
              <Button
                variant="outlined"
                startIcon={<DownloadOutlined />}
                disabled={Boolean(busy) || Boolean(downloadReason)}
                onClick={() => create('export')}
                sx={{ alignSelf: 'flex-start' }}
              >
                {busy === 'export' ? 'Starting…' : 'Download labels'}
              </Button>
              <Typography variant="caption" color="text.secondary">
                {downloadReason || 'Makes a zip of images, masks and a manifest. It appears below when it is ready.'}
              </Typography>
            </Stack>
            <Stack sx={{ gap: 0.75, flex: 1.4 }}>
              <FormControlLabel
                sx={{ alignItems: 'flex-start', mr: 0 }}
                control={
                  <Checkbox
                    size="small"
                    checked={permission}
                    onChange={(event) => setPermission(event.target.checked)}
                    disabled={Boolean(busy)}
                  />
                }
                label={
                  <Typography variant="body2" sx={{ pt: 0.75 }}>
                    {PERMISSION}
                  </Typography>
                }
              />
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ fontSize: '0.6rem', display: 'block', textAlign: 'left', pl: 3.5, maxWidth: 500 }}
              >
                {PERMISSION_NOTE}
              </Typography>
              <Button
                variant="contained"
                startIcon={<CloudUploadOutlined />}
                disabled={Boolean(busy) || Boolean(submitReason) || !permission}
                onClick={() => create('submission')}
                sx={{ alignSelf: 'flex-start' }}
              >
                {busy === 'submission' ? 'Submitting…' : 'Submit for Global'}
              </Button>
              {submitReason && (
                <Typography variant="caption" color="text.secondary">
                  {submitReason}
                </Typography>
              )}
            </Stack>
          </Stack>

          {error && (
            <Alert severity="error" variant="outlined" onClose={() => setError(null)}>
              {error}
            </Alert>
          )}

          <Divider />

          {/* ---- past sets ---- */}
          <Stack sx={{ gap: 1 }}>
            <Typography variant="subtitle1">Label sets of this trial</Typography>
            {setsError && <Alert severity="error">{setsError.message}</Alert>}
            {sets && !sets.length && (
              <Typography variant="body2" color="text.secondary">
                None yet.
              </Typography>
            )}
            {sets?.length > 0 && (
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Kind</TableCell>
                    <TableCell>Created</TableCell>
                    <TableCell>Status</TableCell>
                    <TableCell>Plots</TableCell>
                    <TableCell>Review</TableCell>
                    <TableCell align="right" />
                  </TableRow>
                </TableHead>
                <TableBody>
                  {sets.map((set) => {
                    const status = statusLabel(set.status);
                    const review = set.kind === 'submission' ? reviewLabel(set.review) : null;
                    return (
                      <TableRow key={set.id}>
                        <TableCell>{kindLabel(set.kind)}</TableCell>
                        <TableCell>{formatRelative(set.createdAt)}</TableCell>
                        <TableCell>
                          <Stack sx={{ gap: 0.5, alignItems: 'flex-start' }}>
                            <StateChip {...status} />
                            {set.status === 'failed' && set.error && (
                              <Typography variant="caption" color="error.main">
                                {set.error}
                              </Typography>
                            )}
                          </Stack>
                        </TableCell>
                        <TableCell>
                          <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                            {setCountsText(set.counts)}
                          </Typography>
                        </TableCell>
                        <TableCell>
                          {review ? (
                            <Stack sx={{ gap: 0.5, alignItems: 'flex-start' }}>
                              <StateChip label={review.label} color={review.color} />
                              {review.reason && (
                                <Typography variant="caption" color="text.secondary">
                                  {review.reason}
                                </Typography>
                              )}
                            </Stack>
                          ) : (
                            <Typography variant="body2" color="text.disabled">
                              —
                            </Typography>
                          )}
                        </TableCell>
                        <TableCell align="right">
                          {set.status === 'complete' && (
                            <Button size="small" disabled={Boolean(busy)} onClick={() => download(set.id)}>
                              {busy === set.id ? 'Opening…' : 'Download'}
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </Stack>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="secondary" onClick={close} disabled={Boolean(busy)}>
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}

TrainingLabelsDialog.propTypes = {
  trial: PropTypes.object.isRequired,
  onClose: PropTypes.func.isRequired
};
