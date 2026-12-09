import PropTypes from 'prop-types';
import { useState } from 'react';

// material-ui
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

// project imports
import { FieldMapChips, FieldMapList, fieldMapCounts, openCount } from 'sections/trials/flight-setup/FieldMapCheck';

const NOTE =
  'This result was made with the grid as uploaded. To fix it, correct the grid and upload the flight again, or correct the field map in Edit trial.';

// ==============================|| TRIALS - FIELD MAP NOTICE ||============================== //

/**
 * The shown result's plots against the trial's field map, on the flight page.
 * Read-only: it changes nothing on the page. `check` is compareFieldMap's
 * result (fieldMap.js), `fieldMap` is { fileName, count }. With no field map
 * the parent passes null and nothing shows.
 */
export default function FieldMapNotice({ check = null, fieldMap = null }) {
  const [open, setOpen] = useState(null); // 'missing' | 'unknown' | 'differs' | null
  if (!check || !fieldMap) return null;

  if (check.mode === 'none') {
    return (
      <Typography variant="caption" color="text.secondary">
        {check.message}
      </Typography>
    );
  }

  if (!check.missing.length && !check.unknown.length && !check.genotypeDiffers.length) {
    return (
      <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
        Matches the field map ({fieldMap.fileName} · {fieldMap.count} plots)
      </Typography>
    );
  }

  const counts = fieldMapCounts(check);
  const listed = openCount(counts, open);
  return (
    <Stack sx={{ gap: 1 }}>
      <Stack direction="row" sx={{ gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
        <Typography variant="subtitle2">Against field map:</Typography>
        <FieldMapChips counts={counts} open={open} onToggle={(key) => setOpen((shown) => (shown === key ? null : key))} />
      </Stack>
      {listed && <FieldMapList count={listed} note={NOTE} />}
    </Stack>
  );
}

FieldMapNotice.propTypes = {
  check: PropTypes.object,
  fieldMap: PropTypes.shape({ fileName: PropTypes.string, count: PropTypes.number })
};
