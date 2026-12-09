import PropTypes from 'prop-types';

// material-ui
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

// assets
import CheckCircleOutlined from '@ant-design/icons/CheckCircleOutlined';
import WarningOutlined from '@ant-design/icons/WarningOutlined';
import QuestionCircleOutlined from '@ant-design/icons/QuestionCircleOutlined';
import ExclamationCircleOutlined from '@ant-design/icons/ExclamationCircleOutlined';

const LIST_LIMIT = 20; // names under the chips; the rest are counted

// ==============================|| FLIGHT SETUP - FIELD MAP CHECK ||============================== //

/**
 * The parts that show a compareFieldMap result (fieldMap.js), shared by the
 * upload page's strip and the flight page's notice. The parent keeps which
 * list is open and places the chips and the list where it wants them.
 */

/** The four counts of a comparison, each with its chip look and, except matched, its list. */
export function fieldMapCounts(check) {
  return [
    { key: 'matched', label: 'matched', value: check.matched, color: 'success', icon: <CheckCircleOutlined /> },
    {
      key: 'missing',
      label: 'missing from this flight',
      value: check.missing.length,
      color: 'warning',
      icon: <WarningOutlined />,
      items: check.missing
    },
    {
      key: 'unknown',
      label: 'not in field map',
      value: check.unknown.length,
      color: 'warning',
      icon: <QuestionCircleOutlined />,
      items: check.unknown
    },
    {
      key: 'differs',
      label: 'genotype differs',
      value: check.genotypeDiffers.length,
      color: 'error',
      icon: <ExclamationCircleOutlined />,
      items: check.genotypeDiffers.map((d) => `${d.name}: grid ${d.grid}, field map ${d.map}`)
    }
  ];
}

/** The count whose list is open, or null (a list with nothing in it does not open). */
export const openCount = (counts, open) => counts.find((count) => count.key === open && count.value > 0) || null;

/** A count chip. A 0 is muted. A chip with a list opens or closes it. */
function CountChip({ count, open = false, onClick }) {
  const muted = count.value === 0;
  return (
    <Chip
      size="small"
      icon={<Box sx={{ display: 'flex', fontSize: '0.8rem' }}>{count.icon}</Box>}
      label={`${count.value} ${count.label}`}
      onClick={onClick}
      aria-expanded={onClick ? open : undefined}
      sx={{
        color: muted ? 'text.secondary' : `${count.color}.main`,
        bgcolor: muted ? 'transparent' : `${count.color}.lighter`,
        '& .MuiChip-icon': { color: 'inherit' },
        ...(open && { outline: 1, outlineColor: `${count.color}.main` })
      }}
    />
  );
}

CountChip.propTypes = { count: PropTypes.object.isRequired, open: PropTypes.bool, onClick: PropTypes.func };

/** The chips, inline in the parent's row. `onToggle(key)` opens or closes a list. */
export function FieldMapChips({ counts, open = null, onToggle }) {
  return counts.map((count) => (
    <CountChip
      key={count.key}
      count={count}
      open={openCount(counts, open)?.key === count.key}
      onClick={count.items && count.value > 0 ? () => onToggle(count.key) : undefined}
    />
  ));
}

FieldMapChips.propTypes = { counts: PropTypes.array.isRequired, open: PropTypes.string, onToggle: PropTypes.func.isRequired };

/** The plots behind one chip: up to 20, then "and N more", then `note`. */
export function FieldMapList({ count, note, sx }) {
  return (
    <Stack sx={{ gap: 0.75, ...sx }}>
      {count.key === 'differs' ? (
        count.items.slice(0, LIST_LIMIT).map((line) => (
          <Typography key={line} variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>
            {line}
          </Typography>
        ))
      ) : (
        <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>
          {count.items.slice(0, LIST_LIMIT).join(', ')}
        </Typography>
      )}
      {count.items.length > LIST_LIMIT && (
        <Typography variant="body2" color="text.secondary">
          and {count.items.length - LIST_LIMIT} more
        </Typography>
      )}
      <Typography variant="caption" color="text.secondary">
        {note}
      </Typography>
    </Stack>
  );
}

FieldMapList.propTypes = { count: PropTypes.object.isRequired, note: PropTypes.string.isRequired, sx: PropTypes.object };
