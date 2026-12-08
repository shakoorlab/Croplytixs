import PropTypes from 'prop-types';

// material-ui
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Divider from '@mui/material/Divider';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Chip from '@mui/material/Chip';
import Tooltip from '@mui/material/Tooltip';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';

// project imports
import MainCard from 'components/MainCard';
import FormField from 'components/FormField';
import { NESTED_PANEL } from 'sections/trials/surfaces';

// assets
import CheckCircleOutlined from '@ant-design/icons/CheckCircleOutlined';
import WarningOutlined from '@ant-design/icons/WarningOutlined';
import QuestionCircleOutlined from '@ant-design/icons/QuestionCircleOutlined';

const SINGLE_TARGETS = [
  { key: 'plot_id', label: 'Plot ID', required: true, help: 'Joins this date’s geometry to the trial’s plot roster.' }
];

/**
 * Plenty of field-trial exports identify a plot by its position in the grid
 * rather than by a single id column — row and column, no plot number anywhere in
 * the .dbf. Forcing those users to invent an id upstream would be the wrong
 * trade, so the identity can be composed from two fields instead of one.
 */
const GRID_TARGETS = [
  { key: 'row', label: 'Row', required: true, help: 'Grid row. Combined with column to form the plot id.' },
  { key: 'col', label: 'Column', required: true, help: 'Grid column. Combined with row to form the plot id.' }
];

// Rows and columns from where the boxes sit: numbered from this corner.
const ORIGIN_LABELS = { 'top-left': 'Top left', 'top-right': 'Top right', 'bottom-left': 'Bottom left', 'bottom-right': 'Bottom right' };

const SHARED_TARGETS = [
  { key: 'genotype', label: 'Genotype', required: false, help: 'Optional — falls back to the roster value when absent.' },
  {
    key: 'rep',
    label: 'Rep',
    required: false,
    help: 'Optional. Without a rep field, reps are numbered automatically in field order (row, then column).'
  }
];

// ==============================|| FLIGHT SETUP - SHAPEFILE MAPPING ||============================== //

/**
 * Two jobs on one card:
 *  1. map unpredictable .dbf column names onto our fields
 *  2. reconcile this date's polygons against the trial's plot roster
 *
 * The second is the one that saves you: geometry is per-date, but plot identity
 * belongs to the trial, so a mis-exported shapefile is caught here rather than
 * after 144 numbers have been attached to the wrong genotypes.
 */
export default function ShapefileMapping({
  fields = [],
  mapping,
  onMappingChange,
  roster,
  positions = null,
  onShowAmbiguous,
  disabled = false
}) {
  const set = (key) => (event) => onMappingChange({ ...mapping, [key]: event.target.value });
  const identity = ['grid', 'position'].includes(mapping.identity) ? mapping.identity : 'single';
  const targets = [...{ grid: GRID_TARGETS, position: [], single: SINGLE_TARGETS }[identity], ...SHARED_TARGETS];
  const positioned = positions?.ok ? positions.positions.filter(Boolean).length : 0;

  const counts = [
    { key: 'matched', label: 'matched', value: roster.matched, color: 'success', icon: <CheckCircleOutlined /> },
    { key: 'missing', label: 'missing from this flight', value: roster.missing, color: 'warning', icon: <WarningOutlined /> },
    { key: 'unknown', label: 'not in roster', value: roster.unknown, color: 'error', icon: <QuestionCircleOutlined /> }
  ];

  return (
    <MainCard content={false} sx={NESTED_PANEL} title="Shapefile Fields">
      <Stack direction="row" sx={{ gap: 1.5, px: 2, pt: 2, alignItems: 'center', flexWrap: 'wrap' }}>
        <Typography variant="caption" color="text.secondary">
          Plot Identity
        </Typography>
        <ToggleButtonGroup
          exclusive
          size="small"
          value={identity}
          disabled={disabled}
          onChange={(event, value) => value && onMappingChange({ ...mapping, identity: value })}
          sx={{
            '& .MuiToggleButton-root.Mui-selected': {
              color: 'primary.main',
              bgcolor: 'primary.lighter',
              borderColor: 'primary.light',
              '&:hover': { bgcolor: 'primary.lighter' }
            }
          }}
        >
          <ToggleButton value="single">Single field</ToggleButton>
          <ToggleButton value="grid">Row + column</ToggleButton>
          <ToggleButton value="position">From positions</ToggleButton>
        </ToggleButtonGroup>
      </Stack>

      <Stack direction="row" sx={{ gap: 1.5, px: 2, py: 2, flexWrap: 'wrap' }}>
        {identity === 'position' && (
          <FormField id="shp-origin" label="Origin corner" sx={{ minWidth: 176, flex: '1 1 176px' }}>
            <Tooltip title="Row 1 and column 1 are the plot nearest this corner. Top is north." placement="top">
              <TextField
                id="shp-origin"
                select
                size="small"
                fullWidth
                value={mapping.origin || 'top-left'}
                onChange={set('origin')}
                disabled={disabled}
              >
                {Object.entries(ORIGIN_LABELS).map(([value, label]) => (
                  <MenuItem key={value} value={value}>
                    {label}
                  </MenuItem>
                ))}
              </TextField>
            </Tooltip>
          </FormField>
        )}
        {targets.map((target) => (
          <FormField
            key={target.key}
            id={`shp-${target.key}`}
            label={target.label}
            required={target.required}
            sx={{ minWidth: 176, flex: '1 1 176px' }}
          >
            <Tooltip title={target.help} placement="top">
              <TextField
                id={`shp-${target.key}`}
                select
                size="small"
                fullWidth
                value={mapping[target.key] ?? ''}
                onChange={set(target.key)}
                disabled={disabled}
                slotProps={{ select: { labelId: `shp-${target.key}-label` } }}
              >
                {!target.required && (
                  <MenuItem value="">
                    <Typography variant="body2" color="text.secondary">
                      Not mapped
                    </Typography>
                  </MenuItem>
                )}
                {fields.map((field) => (
                  <MenuItem key={field} value={field} sx={{ fontFamily: 'ui-monospace, monospace', fontSize: '0.8125rem' }}>
                    {field}
                  </MenuItem>
                ))}
              </TextField>
            </Tooltip>
          </FormField>
        ))}
      </Stack>

      {/* ---- rows and columns from positions: what was worked out, and what to check ---- */}
      {identity === 'position' && positions && (
        <Stack sx={{ gap: 1, px: 2, pb: 2 }}>
          {positions.ok ? (
            <>
              <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                {[
                  `${positions.rows} rows × ${positions.columns} columns`,
                  positions.staggered && 'staggered',
                  positions.method === 'lattice' ? `lattice ${positions.stepM.toFixed(2)} m` : 'gap bands',
                  `${positioned} plots`
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Typography>
              {positions.rowGapM != null && (
                <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                  Smallest gap between rows {positions.rowGapM.toFixed(2)} m · largest gap inside a row {positions.rowInsideGapM.toFixed(2)}{' '}
                  m
                </Typography>
              )}
              {positions.warning && (
                <Alert severity="warning" variant="outlined">
                  {positions.warning}
                </Alert>
              )}
              {positions.ambiguous.length > 0 && (
                <Alert
                  severity="warning"
                  variant="outlined"
                  action={
                    onShowAmbiguous && (
                      <Button size="small" color="warning" onClick={onShowAmbiguous}>
                        Show in overview
                      </Button>
                    )
                  }
                >
                  {positions.ambiguous.length === 1
                    ? '1 plot is close to the halfway point between two columns. Check its label.'
                    : `${positions.ambiguous.length} plots are close to the halfway point between two columns. Check their labels.`}
                </Alert>
              )}
            </>
          ) : (
            <Typography variant="body2" color="error.main">
              {positions.error}
            </Typography>
          )}
        </Stack>
      )}

      <Divider />

      <Stack direction="row" sx={{ gap: 1.5, px: 2, py: 1.75, alignItems: 'center', flexWrap: 'wrap' }}>
        <Typography variant="subtitle2" sx={{ mr: 0.5 }}>
          Against Trial Roster
        </Typography>

        {/* Before a shapefile exists there is nothing to reconcile. A green
            "0 matched" would read as a passed check rather than a blank slate. */}
        {roster.total === 0 && (
          <Typography variant="caption" color="text.disabled">
            Awaiting a shapefile
          </Typography>
        )}

        {roster.total > 0 &&
          counts.map((count) => (
            <Chip
              key={count.key}
              size="small"
              icon={<Box sx={{ display: 'flex', fontSize: '0.8rem' }}>{count.icon}</Box>}
              label={`${count.value} ${count.label}`}
              sx={{
                color: count.value === 0 && count.key !== 'matched' ? 'text.secondary' : `${count.color}.main`,
                bgcolor: count.value === 0 && count.key !== 'matched' ? 'transparent' : `${count.color}.lighter`,
                '& .MuiChip-icon': { color: 'inherit' }
              }}
            />
          ))}

        <Box sx={{ flex: 1 }} />

        <Typography variant="caption" color="text.secondary">
          Geometry is per flight · plot identity is per trial
        </Typography>
      </Stack>
    </MainCard>
  );
}

ShapefileMapping.propTypes = {
  fields: PropTypes.arrayOf(PropTypes.string),
  mapping: PropTypes.object.isRequired,
  onMappingChange: PropTypes.func.isRequired,
  roster: PropTypes.shape({
    matched: PropTypes.number,
    missing: PropTypes.number,
    unknown: PropTypes.number,
    total: PropTypes.number
  }).isRequired,
  positions: PropTypes.object,
  onShowAmbiguous: PropTypes.func,
  disabled: PropTypes.bool
};
