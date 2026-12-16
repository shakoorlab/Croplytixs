import PropTypes from 'prop-types';

// material-ui
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';

// project imports
import { NESTED_PANEL_FRAMED } from 'sections/trials/surfaces';
import { shortDate, signed, summaryDiff, versionModel } from 'sections/trials/compareText';

const mono = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.8125rem', whiteSpace: 'nowrap' };

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const percent = (value) => (isNumber(value) ? `${value.toFixed(1)}%` : '—');
const area = (value) => (isNumber(value) ? `${value.toFixed(1)} m²` : '—');
const count = (value) => (isNumber(value) ? String(value) : '—');
const withUnit = (text, unit) => (text === '—' ? text : `${text} ${unit}`);

// ==============================|| COMPARE - SUMMARY ||============================== //

/**
 * One row per version (model, run date, plots, mean cover, canopy area, plots
 * flagged by processing), then B − A.
 */
export default function CompareSummary({ versionA, versionB, summaryA, summaryB, models = [] }) {
  const diff = summaryDiff(summaryA, summaryB);
  const sides = [
    { side: 'A', version: versionA, summary: summaryA },
    { side: 'B', version: versionB, summary: summaryB }
  ];

  return (
    <TableContainer sx={(theme) => ({ ...NESTED_PANEL_FRAMED(theme), '& tbody tr:last-of-type td': { borderBottom: 0 } })}>
      <Table size="small" aria-label="The two versions" sx={{ '& th, & td': { px: 1.25 }, '& th': { whiteSpace: 'nowrap' } }}>
        <TableHead>
          <TableRow>
            <TableCell />
            <TableCell>Model</TableCell>
            <TableCell>Run</TableCell>
            <TableCell align="right">Plots</TableCell>
            <TableCell align="right">Mean cover</TableCell>
            <TableCell align="right">Canopy area</TableCell>
            <TableCell align="right">Flagged by processing</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {sides.map(({ side, version, summary }) => (
            <TableRow key={side}>
              <TableCell sx={{ ...mono, fontWeight: 600 }}>
                {side} · v{version?.version}
              </TableCell>
              <TableCell>{versionModel(version, models) || '—'}</TableCell>
              <TableCell sx={mono}>{shortDate(version?.createdAt) || '—'}</TableCell>
              <TableCell align="right" sx={mono}>
                {count(summary?.plots)}
              </TableCell>
              <TableCell align="right" sx={mono}>
                {percent(summary?.meanCover)}
              </TableCell>
              <TableCell align="right" sx={mono}>
                {area(summary?.canopyCountedM2)}
              </TableCell>
              <TableCell align="right" sx={mono}>
                {count(summary?.flaggedTotal)}
              </TableCell>
            </TableRow>
          ))}
          <TableRow>
            <TableCell sx={{ ...mono, fontWeight: 600 }}>B − A</TableCell>
            <TableCell />
            <TableCell />
            <TableCell align="right" sx={mono}>
              {signed(diff.plots, 0)}
            </TableCell>
            <TableCell align="right" sx={mono}>
              {withUnit(signed(diff.meanCover, 1), 'points')}
            </TableCell>
            <TableCell align="right" sx={mono}>
              {withUnit(signed(diff.canopyCountedM2, 1), 'm²')}
            </TableCell>
            <TableCell align="right" sx={mono}>
              {signed(diff.flaggedTotal, 0)}
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </TableContainer>
  );
}

CompareSummary.propTypes = {
  versionA: PropTypes.object,
  versionB: PropTypes.object,
  summaryA: PropTypes.object,
  summaryB: PropTypes.object,
  models: PropTypes.array
};
