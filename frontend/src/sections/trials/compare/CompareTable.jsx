import PropTypes from 'prop-types';
import { useEffect, useRef } from 'react';

// material-ui
import ButtonBase from '@mui/material/ButtonBase';
import Chip from '@mui/material/Chip';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TableSortLabel from '@mui/material/TableSortLabel';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';

// project imports
import { NESTED_PANEL_FRAMED } from 'sections/trials/surfaces';
import { isOver, signed } from 'sections/trials/compareText';

const mono = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.8125rem' };
const cell = { ...mono, whiteSpace: 'nowrap' };

const percent = (value) => (typeof value === 'number' ? `${value.toFixed(1)}%` : '—');

function columns({ labelA, labelB, hasRep }) {
  return [
    { key: 'plotId', label: 'Plot' },
    { key: 'genotype', label: 'Genotype' },
    hasRep && { key: 'rep', label: 'Rep' },
    { key: 'coverA', label: 'Cover A', help: `Canopy inside the plot's box, as a share of the box, in ${labelA}.` },
    { key: 'coverB', label: 'Cover B', help: `Canopy inside the plot's box, as a share of the box, in ${labelB}.` },
    { key: 'difference', label: 'B − A', help: 'Cover B minus cover A, in points. It sorts by size, whatever the sign.' },
    { key: 'painted', label: 'Painted', sortable: false, help: 'Brush strokes went into this plot in one of the two versions.' }
  ].filter(Boolean);
}

// ==============================|| COMPARE - PLOT TABLE ||============================== //

/**
 * Every plot of the two versions, in the order the page sorted them. Rows at
 * or past the threshold are tinted. A click picks the plot for the picture
 * panel; when the panel's arrows move the pick, only the table scrolls to it.
 */
export default function CompareTable({ rows, sort, onSort, threshold = null, selectedId = null, onSelect, labelA = 'A', labelB = 'B' }) {
  const containerRef = useRef(null);
  const rowRefs = useRef(new Map());
  const hasRep = rows.some((row) => row.rep != null);
  const cols = columns({ labelA, labelB, hasRep });

  // Keep the picked row in view inside the table, without scrolling the page.
  useEffect(() => {
    const container = containerRef.current;
    const row = selectedId != null ? rowRefs.current.get(selectedId) : null;
    if (!container || !row) return;
    const frame = container.getBoundingClientRect();
    const head = container.querySelector('thead')?.getBoundingClientRect().height || 0;
    const box = row.getBoundingClientRect();
    if (box.top < frame.top + head) container.scrollTop -= frame.top + head - box.top;
    else if (box.bottom > frame.bottom) container.scrollTop += box.bottom - frame.bottom;
  }, [selectedId]);

  return (
    <TableContainer
      ref={containerRef}
      sx={(theme) => ({ ...NESTED_PANEL_FRAMED(theme), maxHeight: 560, '& tbody tr:last-of-type td': { borderBottom: 0 } })}
    >
      <Table
        size="small"
        stickyHeader
        aria-label="Plots of the two versions"
        sx={{ '& th, & td': { px: 1 }, '& th': { whiteSpace: 'nowrap' } }}
      >
        <TableHead>
          <TableRow>
            {cols.map((column) => (
              <TableCell key={column.key} align="center" sortDirection={sort.key === column.key ? sort.direction : false}>
                <Tooltip title={column.help || ''} placement="top" disableHoverListener={!column.help} describeChild>
                  {column.sortable === false ? (
                    <span>{column.label}</span>
                  ) : (
                    <TableSortLabel
                      active={sort.key === column.key}
                      direction={sort.key === column.key ? sort.direction : 'asc'}
                      onClick={() => onSort(column.key)}
                    >
                      {column.label}
                    </TableSortLabel>
                  )}
                </Tooltip>
              </TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.length === 0 && (
            <TableRow>
              <TableCell colSpan={cols.length}>
                <Typography variant="body2" color="text.secondary" align="center" sx={{ py: 3 }}>
                  Neither version has plots.
                </Typography>
              </TableCell>
            </TableRow>
          )}
          {rows.map((row) => {
            const over = isOver(row, threshold);
            const selected = row.plotId === selectedId;
            return (
              <TableRow
                key={row.plotId}
                ref={(node) => {
                  rowRefs.current.set(row.plotId, node);
                  return () => rowRefs.current.delete(row.plotId);
                }}
                hover
                selected={selected}
                onClick={() => onSelect(row.plotId)}
                sx={{ cursor: 'pointer', ...(over && !selected && { bgcolor: 'warning.lighter' }) }}
              >
                <TableCell align="center" sx={cell}>
                  <ButtonBase
                    aria-label={`Show plot ${row.plotId} in both versions`}
                    aria-pressed={selected}
                    onClick={(event) => {
                      event.stopPropagation();
                      onSelect(row.plotId);
                    }}
                    sx={{
                      ...mono,
                      fontWeight: 600,
                      px: 0.75,
                      py: 0.25,
                      borderRadius: 0.5,
                      '&:hover, &.Mui-focusVisible': { textDecoration: 'underline' }
                    }}
                  >
                    {row.plotId}
                  </ButtonBase>
                </TableCell>
                <TableCell align="center" sx={mono}>
                  {row.genotype ?? '—'}
                </TableCell>
                {hasRep && (
                  <TableCell align="center" sx={mono}>
                    {row.rep ?? '—'}
                  </TableCell>
                )}
                <TableCell align="center" sx={cell}>
                  {percent(row.coverA)}
                </TableCell>
                <TableCell align="center" sx={cell}>
                  {percent(row.coverB)}
                </TableCell>
                <TableCell align="center" sx={{ ...cell, fontWeight: over ? 700 : 400, color: over ? 'warning.dark' : 'text.primary' }}>
                  {signed(row.difference, 1)}
                </TableCell>
                <TableCell align="center">
                  {row.painted && (
                    <Chip
                      size="small"
                      label="Painted"
                      sx={{ height: 20, fontSize: '0.7rem', bgcolor: 'secondary.lighter', color: 'secondary.dark', fontWeight: 500 }}
                    />
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

CompareTable.propTypes = {
  rows: PropTypes.array.isRequired,
  sort: PropTypes.shape({ key: PropTypes.string, direction: PropTypes.oneOf(['asc', 'desc']) }).isRequired,
  onSort: PropTypes.func.isRequired,
  threshold: PropTypes.number,
  selectedId: PropTypes.string,
  onSelect: PropTypes.func.isRequired,
  labelA: PropTypes.string,
  labelB: PropTypes.string
};
