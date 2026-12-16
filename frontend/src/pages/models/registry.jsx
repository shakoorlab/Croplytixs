import PropTypes from 'prop-types';
import { useState } from 'react';

// material-ui
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Grid from '@mui/material/Grid';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

// project imports
import ActionDialog, { useActionDialog } from 'sections/models/ActionDialog';
import ModelsHeader from 'sections/models/ModelsHeader';
import ModelsTabs from 'sections/models/ModelsTabs';
import { comparisonText, coverMaeOf, parentText, scoresText } from 'sections/models/trainingText';
import { NESTED_PANEL_FRAMED } from 'sections/trials/surfaces';
import { modelHelp } from 'sections/trials/modelChoice';
import { useIsModelManager, useModelOptions } from 'api/modelOptions';
import { activateModel, archiveModel, deleteModel, unarchiveModel, useAllModels } from 'api/modelActions';
import capitalize from 'utils/capitalize';

// assets
import MoreOutlined from '@ant-design/icons/MoreOutlined';

const mono = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.8125rem' };

const fixed = (value, digits) => (typeof value === 'number' ? value.toFixed(digits) : '—');

function Score({ label, value }) {
  return (
    <Stack sx={{ gap: 0.25, minWidth: 88 }}>
      <Typography variant="caption" color="text.secondary">
        {label}
      </Typography>
      <Typography variant="h5" sx={{ fontVariantNumeric: 'tabular-nums' }}>
        {value}
      </Typography>
    </Stack>
  );
}

Score.propTypes = { label: PropTypes.string.isRequired, value: PropTypes.string.isRequired };

// The Model manager's actions on a Global version. Each opens the confirm dialog; its dry run decides.
const ACTIONS = {
  activate: { call: activateModel, title: (m) => `Make ${m.label} the current Global`, confirmLabel: 'Make current' },
  archive: { call: archiveModel, title: (m) => `Archive ${m.label}`, confirmLabel: 'Archive' },
  unarchive: { call: unarchiveModel, title: (m) => `Unarchive ${m.label}`, confirmLabel: 'Unarchive' },
  delete: { call: deleteModel, title: (m) => `Delete ${m.label}`, confirmLabel: 'Delete', danger: true }
};

/** The ⋯ menu on a Global card: Make current, Archive or Unarchive, Delete version. */
function ModelMenu({ model, onAction }) {
  const [anchor, setAnchor] = useState(null);
  const pick = (kind) => {
    setAnchor(null);
    onAction(kind, model);
  };
  const archived = model.state === 'archived';
  return (
    <>
      <IconButton
        size="small"
        color="secondary"
        aria-label={`Actions for ${model.label}`}
        aria-haspopup="menu"
        aria-expanded={Boolean(anchor)}
        onClick={(event) => setAnchor(event.currentTarget)}
      >
        <MoreOutlined />
      </IconButton>
      <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        <MenuItem onClick={() => pick('activate')}>Make current</MenuItem>
        <MenuItem onClick={() => pick(archived ? 'unarchive' : 'archive')}>{archived ? 'Unarchive' : 'Archive'}</MenuItem>
        <MenuItem onClick={() => pick('delete')} sx={{ color: 'error.main' }}>
          Delete version
        </MenuItem>
      </Menu>
    </>
  );
}

ModelMenu.propTypes = { model: PropTypes.object.isRequired, onAction: PropTypes.func.isRequired };

function ModelCard({ model, parent, onAction }) {
  const scores = model.scores || {};
  const coverMae = coverMaeOf(scores);
  const origin = parentText(model, parent?.label);
  const method = scoresText(model);
  const comparison = comparisonText(model);
  const archived = model.state === 'archived';
  return (
    <Box sx={(theme) => ({ ...NESTED_PANEL_FRAMED(theme), p: 2.5, ...(archived && { opacity: 0.6 }) })}>
      <Stack sx={{ gap: 1.5 }}>
        <Stack direction="row" sx={{ gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
          <Typography variant="h4">{model.label}</Typography>
          <Chip
            size="small"
            label={capitalize(model.state || 'active')}
            sx={{
              bgcolor: model.state === 'archived' ? 'secondary.lighter' : 'success.lighter',
              color: model.state === 'archived' ? 'text.disabled' : 'success.main'
            }}
          />
          {model.default && (
            <Chip size="small" label="Default" sx={{ bgcolor: 'primary.lighter', color: 'primary.main', fontWeight: 600 }} />
          )}
          {model.current && (
            <Chip size="small" label="Current Global" sx={{ bgcolor: 'primary.lighter', color: 'primary.main', fontWeight: 600 }} />
          )}
          <Typography variant="caption" color="text.secondary" sx={{ ...mono, ml: 'auto' }}>
            {model.id}
          </Typography>
          {onAction && model.family === 'global' && <ModelMenu model={model} onAction={onAction} />}
        </Stack>
        <Stack sx={{ gap: 0.25 }}>
          {modelHelp(model) && <Typography variant="body2">{modelHelp(model)}</Typography>}
          {origin && (
            <Typography variant="body2" color="text.secondary">
              {origin}
            </Typography>
          )}
        </Stack>
        <Typography variant="body2">
          <Typography component="span" variant="body2" color="text.secondary">
            Trained on:{' '}
          </Typography>
          {model.trained_on || '—'}
        </Typography>
        <Stack direction="row" sx={{ gap: 3, flexWrap: 'wrap' }}>
          <Score label="IoU" value={fixed(scores.iou, 2)} />
          <Score label="Dice" value={fixed(scores.dice, 2)} />
          <Score label="Cover MAE" value={coverMae === null ? '—' : `${coverMae.toFixed(1)} pts`} />
          <Score label="R²" value={fixed(scores.r2, 2)} />
        </Stack>
        {method && (
          <Typography variant="caption" color="text.secondary">
            {method}
          </Typography>
        )}
        {comparison && <Typography variant="body2">{comparison}</Typography>}
      </Stack>
    </Box>
  );
}

ModelCard.propTypes = { model: PropTypes.object.isRequired, parent: PropTypes.object, onAction: PropTypes.func };

// ==============================|| MODELS - REGISTRY ||============================== //

/**
 * The models a flight can be processed with (GET /api/models): what each one
 * is, what it was trained on and how well it scores. The scores come from
 * different tests, so a promoted Global version also has a line that compares
 * it with its parent on the same held-out test plots.
 *
 * A Model manager sees every version, archived ones too (GET /api/models/all),
 * and a ⋯ menu on each Global card. Every item opens the confirm dialog, whose
 * dry run says what the server allows.
 */
export default function ModelRegistry() {
  const { isManager, isLoading: roleLoading } = useIsModelManager();
  const options = useModelOptions();
  const all = useAllModels(isManager);
  const [notice, setNotice] = useState(null);
  const [dialog, startAction] = useActionDialog(setNotice);

  const models = isManager ? (Array.isArray(all.data) ? all.data : []) : options.models;
  const isLoading = roleLoading || (isManager ? all.isLoading : options.isLoading);
  const error = isManager ? all.error : options.error;

  const onAction = (kind, model) => {
    const action = ACTIONS[kind];
    setNotice(null);
    startAction({
      title: action.title(model),
      confirmLabel: action.confirmLabel,
      danger: Boolean(action.danger),
      dryRun: () => action.call(model.id, { dryRun: true }),
      run: () => action.call(model.id)
    });
  };

  return (
    <Grid container rowSpacing={2.5} columnSpacing={2.75}>
      <Grid size={12}>
        <ModelsHeader subtitle="The models a flight can be processed with" />
      </Grid>

      <Grid size={12}>
        <ModelsTabs current="registry">
          <Stack sx={{ gap: 2 }}>
            <Typography variant="body2" color="text.secondary">
              Scores come from different tests. To see if a Global version is better, read the comparison line under its scores.
            </Typography>
            {isLoading && <LinearProgress />}
            {notice && (
              <Alert severity="success" variant="outlined" onClose={() => setNotice(null)}>
                {notice}
              </Alert>
            )}
            {error && (
              <Alert severity="error" variant="outlined">
                {error.message}
              </Alert>
            )}
            {!isLoading && !error && !models.length && (
              <Typography variant="body2" color="text.secondary">
                No models are available.
              </Typography>
            )}
            {!isLoading &&
              models.map((model) => (
                <ModelCard
                  key={model.id}
                  model={model}
                  parent={models.find((candidate) => candidate.id === model.parent)}
                  onAction={isManager ? onAction : undefined}
                />
              ))}
          </Stack>
        </ModelsTabs>
      </Grid>
      <ActionDialog {...dialog} />
    </Grid>
  );
}
