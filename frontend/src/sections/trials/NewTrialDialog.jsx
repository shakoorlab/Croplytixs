import PropTypes from 'prop-types';
import { useEffect, useMemo, useRef, useState } from 'react';

// material-ui
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Divider from '@mui/material/Divider';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import TextField from '@mui/material/TextField';
import Autocomplete from '@mui/material/Autocomplete';
import Chip from '@mui/material/Chip';
import Alert from '@mui/material/Alert';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';

// project imports
import FormField from 'components/FormField';
import FileDropCard from 'sections/trials/flight-setup/FileDropCard';
import { sortEntries } from 'sections/trials/flight-setup/fieldMap';
import { FIELD_MAP_ACCEPT, readFieldMapFile, rosterBody } from 'sections/trials/flight-setup/utils';

// assets
import CloseOutlined from '@ant-design/icons/CloseOutlined';
import TableOutlined from '@ant-design/icons/TableOutlined';
import InfoCircleOutlined from '@ant-design/icons/InfoCircleOutlined';

const CURRENT_SEASON = String(new Date().getFullYear());

const EMPTY = { name: '', crop: '', site: '', season: CURRENT_SEASON };

/** "Godet25.csv · matrix · 406 plots", and the blank rows skipped when there are any. */
function fieldMapMeta(fieldMap) {
  return [
    fieldMap.format,
    `${fieldMap.entries.length} plots`,
    fieldMap.skippedBlank > 0 && `${fieldMap.skippedBlank} blank rows skipped`
  ].filter(Boolean);
}

/** The stored field map's entries, in field order, in a short table that scrolls. */
function FieldMapEntries({ roster }) {
  const byPlot = roster.key === 'plot';
  const entries = useMemo(() => sortEntries(roster.entries), [roster]);
  return (
    <Box sx={{ maxHeight: 280, overflowY: 'auto', border: 1, borderColor: 'divider', borderRadius: 1 }}>
      <Table size="small" stickyHeader sx={{ '& .MuiTableCell-root': { py: 0.25 }, fontVariantNumeric: 'tabular-nums' }}>
        <TableHead>
          <TableRow>
            {byPlot ? (
              <TableCell>Plot ID</TableCell>
            ) : (
              <>
                <TableCell>Row</TableCell>
                <TableCell>Column</TableCell>
              </>
            )}
            <TableCell>Genotype</TableCell>
            <TableCell>Rep</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {entries.map((entry) => (
            <TableRow key={byPlot ? entry.plotId : `${entry.row}-${entry.col}`}>
              {byPlot ? (
                <TableCell>{entry.plotId}</TableCell>
              ) : (
                <>
                  <TableCell>{entry.row}</TableCell>
                  <TableCell>{entry.col}</TableCell>
                </>
              )}
              <TableCell>{entry.genotype}</TableCell>
              <TableCell>{entry.rep || '—'}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Box>
  );
}

FieldMapEntries.propTypes = { roster: PropTypes.object.isRequired };

// ==============================|| TRIALS - NEW TRIAL DIALOG ||============================== //

/**
 * Creates a trial, or with `trial` edits that trial's details: the same form,
 * filled in, titled "Edit trial". The dialog does not call the API.
 *
 * The field map (plot roster) is parsed here as soon as a file is chosen
 * (fieldMap.js), so a bad file shows its problem at once.
 *  - New trial: `onCreate(form, fieldMap)`, fieldMap is { fileName, format,
 *    key, entries } or null.
 *  - Edit trial: `roster` is the stored field map (null when there is none),
 *    with View, Change and Remove. `onCreate(form, change)`, change is a new
 *    field map, 'remove', or null to keep the stored one.
 */
export default function NewTrialDialog({
  open,
  onClose,
  onCreate,
  trial = null,
  trials = [],
  busy = false,
  error = null,
  roster = null,
  rosterLoading = false,
  rosterError = null
}) {
  const editing = Boolean(trial);
  const [values, setValues] = useState(EMPTY);
  const [fieldMap, setFieldMap] = useState(null); // a file chosen in this dialog, parsed
  const [fieldMapError, setFieldMapError] = useState(null);
  const [removeStored, setRemoveStored] = useState(false);
  const [viewOpen, setViewOpen] = useState(false);
  const changeInput = useRef(null);

  // reset whenever the dialog is reopened so it never shows a stale draft
  useEffect(() => {
    if (open) {
      setValues(trial ? { name: trial.name, crop: trial.crop, site: trial.site, season: trial.season } : EMPTY);
      setFieldMap(null);
      setFieldMapError(null);
      setRemoveStored(false);
      setViewOpen(false);
    }
  }, [open, trial]);

  const crops = useMemo(() => [...new Set(trials.map((t) => t.crop))].sort(), [trials]);
  const sites = useMemo(() => [...new Set(trials.map((t) => t.site))].sort(), [trials]);

  const set = (key) => (event) => setValues((current) => ({ ...current, [key]: event.target.value }));
  const setValue = (key) => (event, value) => setValues((current) => ({ ...current, [key]: value ?? '' }));

  const trimmed = {
    name: values.name.trim(),
    crop: values.crop.trim(),
    site: values.site.trim(),
    season: values.season.trim() || CURRENT_SEASON
  };

  // The API enforces uniqueness too (409); this just saves a round trip for trials already loaded.
  const duplicate = trials.some((t) => t.id !== trial?.id && t.name.toLowerCase() === trimmed.name.toLowerCase());
  const canSubmit = Boolean(trimmed.name && trimmed.crop && trimmed.site) && !duplicate && !busy;

  const handleFieldMapSelect = async (fileList) => {
    const file = fileList?.[0];
    if (!file) return;
    try {
      const parsed = await readFieldMapFile(file);
      setFieldMap(parsed);
      setFieldMapError(null);
      setRemoveStored(false);
    } catch (err) {
      setFieldMap(null);
      setFieldMapError(err.message);
    }
  };
  const clearFieldMap = () => {
    setFieldMap(null);
    setFieldMapError(null);
  };

  const handleSubmit = () => {
    if (!canSubmit) return;
    if (editing) onCreate(trimmed, fieldMap ? rosterBody(fieldMap) : removeStored ? 'remove' : null);
    else onCreate({ ...trimmed, plots: 0, rosterFile: null }, fieldMap ? rosterBody(fieldMap) : null);
  };

  // The stored field map, shown with View, Change and Remove until a new file replaces it.
  const showStored = editing && roster && !fieldMap;
  const stagedFieldMap = fieldMap && { name: fieldMap.fileName, meta: fieldMapMeta(fieldMap) };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      aria-labelledby="new-trial-title"
      slotProps={{
        paper: {
          sx: {
            border: '1px solid',
            borderColor: 'grey.A800',
            borderRadius: 1,
            backgroundImage: 'none'
          }
        }
      }}
    >
      <DialogTitle id="new-trial-title" sx={{ pr: 7, py: 2 }}>
        <Stack sx={{ gap: 0.25 }}>
          <Typography variant="h4">{editing ? 'Edit trial' : 'New trial'}</Typography>
          <Typography variant="caption" color="text.secondary">
            {editing
              ? 'Change the name, crop, site or season. Its flights and results stay as they are.'
              : 'A trial owns its plot roster and collects flights across a season'}
          </Typography>
        </Stack>
        <IconButton aria-label="Close" color="secondary" onClick={onClose} sx={{ position: 'absolute', right: 12, top: 14 }}>
          <CloseOutlined />
        </IconButton>
      </DialogTitle>

      <Divider />

      <DialogContent sx={{ pt: 2.5 }}>
        <Stack sx={{ gap: 2.5 }}>
          {error && (
            <Alert severity="error" variant="outlined">
              {error}
            </Alert>
          )}
          <FormField
            id="trial-name"
            label="Trial name"
            required
            error={Boolean(trimmed.name) && duplicate}
            helperText={trimmed.name && duplicate ? 'A trial with this name already exists.' : undefined}
          >
            <TextField
              id="trial-name"
              autoFocus
              fullWidth
              size="small"
              placeholder="e.g. Guadeloupe Yam Panel 2026"
              value={values.name}
              onChange={set('name')}
              error={Boolean(trimmed.name) && duplicate}
            />
          </FormField>

          <Stack direction="row" sx={{ gap: 2 }}>
            <FormField id="trial-crop" label="Crop" required helperText="Free text — new crops are allowed" sx={{ flex: 1 }}>
              <Autocomplete
                id="trial-crop"
                freeSolo
                fullWidth
                size="small"
                options={crops}
                value={values.crop}
                onChange={setValue('crop')}
                onInputChange={(event, value) => setValues((current) => ({ ...current, crop: value }))}
                renderInput={(params) => <TextField {...params} placeholder="e.g. Yam" />}
              />
            </FormField>
            <FormField id="trial-site" label="Site" required helperText="Station, farm or field name" sx={{ flex: 1 }}>
              <Autocomplete
                id="trial-site"
                freeSolo
                fullWidth
                size="small"
                options={sites}
                value={values.site}
                onChange={setValue('site')}
                onInputChange={(event, value) => setValues((current) => ({ ...current, site: value }))}
                renderInput={(params) => <TextField {...params} placeholder="e.g. INRAE Duclos" />}
              />
            </FormField>
          </Stack>

          <FormField id="trial-season" label="Season" helperText="Used to group trials" sx={{ maxWidth: 180 }}>
            <TextField id="trial-season" size="small" fullWidth value={values.season} onChange={set('season')} />
          </FormField>

          <Divider />

          {/* ---- field map (plot roster) ---- */}
          <Stack sx={{ gap: 1 }}>
            <Stack direction="row" sx={{ gap: 1, alignItems: 'baseline' }}>
              <Typography variant="subtitle1">Field map (plot roster)</Typography>
              <Chip size="small" label="Optional" sx={{ height: 18, fontSize: '0.7rem', bgcolor: 'grey.100', color: 'text.secondary' }} />
            </Stack>
            <Typography variant="caption" color="text.secondary">
              Which genotype grows in which plot. Use a table with <code>plot_id</code>, or <code>row</code> and <code>column</code>, then{' '}
              <code>genotype</code> and <code>rep</code>, or a matrix like the field team&apos;s planting plan (each line is a row, each
              cell a column). Every flight&apos;s plots are checked against it before upload.
            </Typography>

            {editing && rosterLoading && (
              <Typography variant="body2" color="text.secondary">
                Loading the field map…
              </Typography>
            )}
            {editing && rosterError && (
              <Typography variant="body2" color="error.main">
                Could not load the field map: {rosterError}
              </Typography>
            )}

            {showStored ? (
              <>
                <Stack direction="row" sx={{ gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                  <Typography
                    variant="body2"
                    color={removeStored ? 'text.disabled' : 'text.primary'}
                    sx={{ flex: 1, minWidth: 0, ...(removeStored && { textDecoration: 'line-through' }) }}
                  >
                    {[
                      roster.fileName,
                      roster.format,
                      `${roster.entries.length} plots`,
                      `added ${new Date(roster.uploadedAt).toLocaleDateString()} by ${roster.uploadedBy}`
                    ].join(' · ')}
                  </Typography>
                  {removeStored ? (
                    <>
                      <Typography variant="caption" color="warning.dark">
                        Removed on Save
                      </Typography>
                      <Button size="small" color="secondary" onClick={() => setRemoveStored(false)}>
                        Undo
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button size="small" color="secondary" aria-expanded={viewOpen} onClick={() => setViewOpen((shown) => !shown)}>
                        {viewOpen ? 'Hide' : 'View'}
                      </Button>
                      <Button size="small" color="secondary" onClick={() => changeInput.current?.click()}>
                        Change
                      </Button>
                      <Button
                        size="small"
                        color="error"
                        onClick={() => {
                          setRemoveStored(true);
                          setViewOpen(false);
                        }}
                      >
                        Remove
                      </Button>
                    </>
                  )}
                </Stack>
                <input
                  ref={changeInput}
                  type="file"
                  hidden
                  accept={FIELD_MAP_ACCEPT}
                  onChange={(event) => {
                    handleFieldMapSelect(Array.from(event.target.files || []));
                    event.target.value = '';
                  }}
                />
                {fieldMapError && (
                  <Typography variant="caption" color="error.main">
                    {fieldMapError}
                  </Typography>
                )}
                {viewOpen && !removeStored && <FieldMapEntries roster={roster} />}
              </>
            ) : (
              <>
                {editing && roster && fieldMap && (
                  <Typography variant="caption" color="text.secondary">
                    Replaces {roster.fileName} on Save.
                  </Typography>
                )}
                <FileDropCard
                  label="Drop field map"
                  hint=".csv / .tsv: a table with one row per plot, or a planting plan matrix"
                  accept={FIELD_MAP_ACCEPT}
                  icon={<TableOutlined />}
                  disabled={editing && rosterLoading}
                  error={fieldMapError}
                  staged={stagedFieldMap}
                  onSelect={handleFieldMapSelect}
                  onClear={clearFieldMap}
                />
              </>
            )}
          </Stack>

          {/* ---- what is derived ---- */}
          {!editing && (
            <Stack direction="row" sx={{ gap: 1, alignItems: 'flex-start' }}>
              <Box sx={{ color: 'text.disabled', fontSize: '0.85rem', display: 'flex', mt: 0.2 }}>
                <InfoCircleOutlined />
              </Box>
              <Typography variant="caption" color="text.secondary">
                Flights, processed counts, review status and last activity are derived as imagery comes in — there is nothing to enter for
                them, and they stay at zero until the first flight is uploaded.
              </Typography>
            </Stack>
          )}
        </Stack>
      </DialogContent>

      <Divider />

      <DialogActions sx={{ px: 3, py: 2, gap: 1 }}>
        <Button
          color="secondary"
          onClick={onClose}
          // Destructive-on-hover: neutral at rest so it doesn't compete with the
          // primary action, red on approach so the outcome is unambiguous.
          sx={{
            '&:hover': { color: 'error.main', bgcolor: 'error.lighter' },
            '&:focus-visible': { color: 'error.main', bgcolor: 'error.lighter' }
          }}
        >
          Cancel
        </Button>
        <Button variant="contained" disabled={!canSubmit} onClick={handleSubmit}>
          {editing ? (busy ? 'Saving…' : 'Save') : busy ? 'Creating…' : 'Create trial'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

NewTrialDialog.propTypes = {
  open: PropTypes.bool,
  onClose: PropTypes.func.isRequired,
  onCreate: PropTypes.func.isRequired,
  trial: PropTypes.object,
  trials: PropTypes.array,
  busy: PropTypes.bool,
  error: PropTypes.string,
  roster: PropTypes.object,
  rosterLoading: PropTypes.bool,
  rosterError: PropTypes.string
};
