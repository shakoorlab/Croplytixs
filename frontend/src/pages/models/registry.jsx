import PropTypes from 'prop-types';

// material-ui
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Grid from '@mui/material/Grid';
import LinearProgress from '@mui/material/LinearProgress';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

// project imports
import ModelsHeader from 'sections/models/ModelsHeader';
import ModelsTabs from 'sections/models/ModelsTabs';
import { NESTED_PANEL_FRAMED } from 'sections/trials/surfaces';
import { modelHelp } from 'sections/trials/modelChoice';
import { useModelOptions } from 'api/modelOptions';
import capitalize from 'utils/capitalize';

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

function ModelCard({ model, parent }) {
  const scores = model.scores || {};
  return (
    <Box sx={(theme) => ({ ...NESTED_PANEL_FRAMED(theme), p: 2.5 })}>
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
          <Typography variant="caption" color="text.secondary" sx={{ ...mono, ml: 'auto' }}>
            {model.id}
          </Typography>
        </Stack>
        <Stack sx={{ gap: 0.25 }}>
          {modelHelp(model) && <Typography variant="body2">{modelHelp(model)}</Typography>}
          {model.parent && (
            <Typography variant="body2" color="text.secondary">
              Copy of {parent?.label || model.parent}.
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
          <Score label="Cover MAE" value={typeof scores.coverMaePoints === 'number' ? `${scores.coverMaePoints.toFixed(1)} pts` : '—'} />
          <Score label="R²" value={fixed(scores.r2, 2)} />
        </Stack>
        {scores.method && (
          <Typography variant="caption" color="text.secondary">
            Scores: {scores.method}.
          </Typography>
        )}
      </Stack>
    </Box>
  );
}

ModelCard.propTypes = { model: PropTypes.object.isRequired, parent: PropTypes.object };

// ==============================|| MODELS - REGISTRY ||============================== //

/**
 * The models a flight can be processed with (GET /api/models): what each one
 * is, what it was trained on and how well it scores.
 */
export default function ModelRegistry() {
  const { models, isLoading, error } = useModelOptions();

  return (
    <Grid container rowSpacing={2.5} columnSpacing={2.75}>
      <Grid size={12}>
        <ModelsHeader subtitle="The models a flight can be processed with" />
      </Grid>

      <Grid size={12}>
        <ModelsTabs current="registry">
          <Stack sx={{ gap: 2 }}>
            {isLoading && <LinearProgress />}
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
            {models.map((model) => (
              <ModelCard key={model.id} model={model} parent={models.find((candidate) => candidate.id === model.parent)} />
            ))}
          </Stack>
        </ModelsTabs>
      </Grid>
    </Grid>
  );
}
