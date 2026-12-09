import PropTypes from 'prop-types';

// material-ui
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';

// assets
import CloseOutlined from '@ant-design/icons/CloseOutlined';
import DownOutlined from '@ant-design/icons/DownOutlined';
import UpOutlined from '@ant-design/icons/UpOutlined';

// The bar keeps one height with and without a plot, so the table under it does not jump.
const BAR_HEIGHT = 68;

// ==============================|| TRIALS - PLOT DETAILS BAR ||============================== //

/**
 * The selected plot under the field picture: ▲ ▼ to step, where it is in the
 * table, its values with the table's own header and cells (`header`, `cells`:
 * the flight page passes the current layout's), and "Open in Reviewer". With
 * no plot, one muted line says how to pick one.
 *
 * A disabled button gets no pointer events, so each tooltip wraps a <span>.
 */
export default function PlotDetailsBar({
  plot = null,
  label = '',
  canPrevious = false,
  canNext = false,
  onStep,
  header = null,
  cells = null,
  reviewerHref = null,
  reviewerNote = '',
  onReviewer,
  onClear
}) {
  return (
    <Stack
      direction="row"
      sx={{ minHeight: BAR_HEIGHT, mt: 1, px: 1, gap: 1.5, alignItems: 'center', border: 1, borderColor: 'divider', borderRadius: 1 }}
    >
      {plot && (
        <Stack direction="row" sx={{ flexShrink: 0, gap: 0.25 }}>
          <Tooltip title={canPrevious ? 'Previous plot (↑)' : 'This is the first plot'}>
            <span>
              <IconButton size="small" aria-label="Previous plot" disabled={!canPrevious} onClick={() => onStep(-1)}>
                <UpOutlined />
              </IconButton>
            </span>
          </Tooltip>
          <Tooltip title={canNext ? 'Next plot (↓)' : 'This is the last plot'}>
            <span>
              <IconButton size="small" aria-label="Next plot" disabled={!canNext} onClick={() => onStep(1)}>
                <DownOutlined />
              </IconButton>
            </span>
          </Tooltip>
        </Stack>
      )}
      {/* always there, so a screen reader hears each step */}
      <Typography
        variant="body2"
        aria-live="polite"
        color={plot ? 'text.primary' : 'text.secondary'}
        sx={{
          flexShrink: 0,
          fontWeight: plot ? 600 : 400,
          whiteSpace: plot ? 'nowrap' : 'normal',
          // digits of one width, so the values beside it shift less at each step
          ...(plot && { fontVariantNumeric: 'tabular-nums' })
        }}
      >
        {plot ? label : 'Select a plot on the picture or in the table to see its values here · ↑ ↓ step through plots.'}
      </Typography>
      {plot && (
        <>
          {/* the Detailed layout can be wider than the bar: it scrolls sideways here, not the page */}
          <Box sx={{ flex: 1, minWidth: 0, overflowX: 'auto' }}>
            {/* headers and values stay on one line: when space is tight the row scrolls instead */}
            <Table
              size="small"
              sx={{
                width: 'auto',
                '& .MuiTableCell-root': { borderBottom: 0, py: 0.25, px: 1.25 },
                '& .MuiTableCell-head, & .MuiTableCell-body': { whiteSpace: 'nowrap' }
              }}
            >
              <TableHead>
                <TableRow>{header}</TableRow>
              </TableHead>
              <TableBody>
                <TableRow>{cells}</TableRow>
              </TableBody>
            </Table>
          </Box>
          <Stack direction="row" sx={{ flexShrink: 0, gap: 0.5, alignItems: 'center' }}>
            <Tooltip title={reviewerHref ? '' : reviewerNote}>
              <span>
                <Button size="small" variant="outlined" disabled={!reviewerHref} onClick={onReviewer} sx={{ whiteSpace: 'nowrap' }}>
                  Open in Reviewer
                </Button>
              </span>
            </Tooltip>
            <IconButton size="small" aria-label="Clear selection" onClick={onClear}>
              <CloseOutlined />
            </IconButton>
          </Stack>
        </>
      )}
    </Stack>
  );
}

PlotDetailsBar.propTypes = {
  plot: PropTypes.object,
  label: PropTypes.string,
  canPrevious: PropTypes.bool,
  canNext: PropTypes.bool,
  onStep: PropTypes.func.isRequired,
  header: PropTypes.node,
  cells: PropTypes.node,
  reviewerHref: PropTypes.string,
  reviewerNote: PropTypes.string,
  onReviewer: PropTypes.func,
  onClear: PropTypes.func.isRequired
};
