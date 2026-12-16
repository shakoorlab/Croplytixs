import PropTypes from 'prop-types';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';

// material-ui
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import CircularProgress from '@mui/material/CircularProgress';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

// project imports
import { NESTED_PANEL_FRAMED } from 'sections/trials/surfaces';
import { Swatch } from 'sections/trials/reviewer/PlotView';
import { COLOURS, drawPlotPicture, loadPlotPicture } from 'sections/trials/reviewer/plotPicture';
import { frameBox, pictureTitle, reviewerHref, signed } from 'sections/trials/compareText';
import { useFlightMap } from 'api/map';

// assets
import LeftOutlined from '@ant-design/icons/LeftOutlined';
import RightOutlined from '@ant-design/icons/RightOutlined';

const NONE = [];
const rgb = (colour) => `rgb(${colour.join(',')})`;

// Keys typed here belong to the field, not to the arrows.
const FORM_FIELDS =
  'input, textarea, select, [contenteditable="true"], [role="combobox"], [role="listbox"], [role="option"], [role="slider"]';

/**
 * One version's picture of the plot. `frame` is the box the picture is framed
 * on, the same for both versions, so they show the same ground at the same
 * scale; the plot's own box and canopy are drawn from this version.
 */
function VersionPicture({ title, version, viewUrl, links, linksError, plot, plotId, plots, frame, nextPlot, nextFrame }) {
  const canvasRef = useRef(null);
  const [loaded, setLoaded] = useState(null); // { plotId, picture }
  const [error, setError] = useState(null);
  const assignmentUrl = links?.result?.assignment?.url || null;
  const noPlotValue = links?.result?.noPlotValue ?? null;
  // Results made before plots carried their box and label can't be drawn.
  const drawable = Boolean(viewUrl && assignmentUrl && links?.result?.plotBoxes && plot?.box && plot?.label != null && frame);

  useEffect(() => {
    if (!drawable) return undefined;
    let alive = true;
    setError(null);
    loadPlotPicture(viewUrl, assignmentUrl, { ...plot, box: frame })
      .then((picture) => {
        if (!alive) return;
        setLoaded({ plotId: plot.plotId, picture });
        if (nextPlot?.box && nextPlot.label != null && nextFrame) {
          loadPlotPicture(viewUrl, assignmentUrl, { ...nextPlot, box: nextFrame }).catch(() => {}); // warm the next one
        }
      })
      .catch((err) => alive && setError(err));
    return () => {
      alive = false;
    };
    // the plot objects change identity on every results refetch; their ids and boxes don't
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawable, viewUrl, assignmentUrl, plotId]);

  const ready = drawable && loaded?.plotId === plotId && !error;
  useEffect(() => {
    if (ready && canvasRef.current) drawPlotPicture(canvasRef.current, loaded.picture, { plot, plots, noPlotValue });
  }, [ready, loaded, plot, plots, noPlotValue]);

  let message = null;
  if (linksError) message = `Could not get the map files: ${linksError.message}`;
  else if (!links)
    message = null; // still loading
  else if (!plot) message = `Plot ${plotId} is not in version ${version}.`;
  else if (!drawable) message = `Version ${version} was made before plots had outlines, so it cannot be drawn.`;
  else if (error) message = `Could not draw this plot: ${error.message}`;

  return (
    <Stack sx={{ gap: 0.75, flex: 1, minWidth: 0 }}>
      <Typography variant="subtitle2" noWrap title={title}>
        {title}
      </Typography>
      <Box sx={{ position: 'relative', borderRadius: 1, overflow: 'hidden', bgcolor: 'background.default', minHeight: ready ? 0 : 200 }}>
        <Box
          component="canvas"
          ref={canvasRef}
          aria-label={title}
          role="img"
          sx={{ display: ready ? 'block' : 'none', width: '100%', height: 'auto' }}
        />
        {!ready && (
          <Stack sx={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', p: 2 }}>
            {message ? (
              <Typography variant="caption" color={error || linksError ? 'error.main' : 'text.secondary'} align="center">
                {message}
              </Typography>
            ) : (
              <CircularProgress size={24} />
            )}
          </Stack>
        )}
      </Box>
    </Stack>
  );
}

VersionPicture.propTypes = {
  title: PropTypes.string,
  version: PropTypes.number,
  viewUrl: PropTypes.string,
  links: PropTypes.object,
  linksError: PropTypes.object,
  plot: PropTypes.object,
  plotId: PropTypes.string,
  plots: PropTypes.array,
  frame: PropTypes.array,
  nextPlot: PropTypes.object,
  nextFrame: PropTypes.array
};

// ==============================|| COMPARE - SIDE BY SIDE ||============================== //

/**
 * The picked plot in both versions: A's canopy on the left, B's on the right,
 * on the same photo, frame and scale. Previous and Next (and the ← → keys,
 * as in the Reviewer) step through the table in its current order.
 */
export default function ComparePictures({ trialId, flightId, versionA, versionB, resultA, resultB, models = [], row, order, onSelect }) {
  const mapA = useFlightMap(trialId, flightId, versionA.version);
  const mapB = useFlightMap(trialId, flightId, versionB.version);
  // The photo is the flight's, the same for every version: both pictures read it through one link.
  const viewUrl = mapA.data?.view?.url || mapB.data?.view?.url || null;

  const plotsA = resultA?.plots || NONE;
  const plotsB = resultB?.plots || NONE;
  const byIdA = useMemo(() => new Map(plotsA.map((plot) => [plot.plotId, plot])), [plotsA]);
  const byIdB = useMemo(() => new Map(plotsB.map((plot) => [plot.plotId, plot])), [plotsB]);

  const plotId = row.plotId;
  const index = order.indexOf(plotId);
  const previousId = index > 0 ? order[index - 1] : null;
  const nextId = index >= 0 && index < order.length - 1 ? order[index + 1] : null;
  const plotA = byIdA.get(plotId) || null;
  const plotB = byIdB.get(plotId) || null;
  const frame = frameBox(plotA, plotB);
  const nextFrame = nextId ? frameBox(byIdA.get(nextId), byIdB.get(nextId)) : null;

  useEffect(() => {
    const onKey = (event) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.target instanceof Element && event.target.closest(FORM_FIELDS)) return;
      const target = event.key === 'ArrowLeft' ? previousId : event.key === 'ArrowRight' ? nextId : undefined;
      if (target === undefined) return;
      event.preventDefault();
      if (target) onSelect(target);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previousId, nextId, onSelect]);

  const details = [row.genotype, row.rep != null && `rep ${row.rep}`].filter(Boolean).join(' · ');

  return (
    <Stack sx={(theme) => ({ ...NESTED_PANEL_FRAMED(theme), p: 2, gap: 1.5 })}>
      <Stack direction="row" sx={{ gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
        <Stack sx={{ gap: 0.25, minWidth: 0, mr: 'auto' }}>
          <Typography variant="h5">Plot {plotId}</Typography>
          <Stack direction="row" sx={{ gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
            {details && (
              <Typography variant="caption" color="text.secondary">
                {details}
              </Typography>
            )}
            <Typography variant="caption" sx={{ fontVariantNumeric: 'tabular-nums' }}>
              B − A: {row.difference == null ? 'not in both versions' : `${signed(row.difference, 1)} points`}
            </Typography>
            {row.painted && (
              <Chip
                size="small"
                label="Painted"
                sx={{ height: 20, fontSize: '0.7rem', bgcolor: 'secondary.lighter', color: 'secondary.dark', fontWeight: 500 }}
              />
            )}
          </Stack>
        </Stack>
        <Typography variant="caption" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>
          {index + 1} of {order.length}
        </Typography>
        <Button
          size="small"
          variant="outlined"
          color="secondary"
          startIcon={<LeftOutlined />}
          disabled={!previousId}
          onClick={() => onSelect(previousId)}
          aria-keyshortcuts="ArrowLeft"
        >
          Previous
        </Button>
        <Button
          size="small"
          variant="outlined"
          color="secondary"
          endIcon={<RightOutlined />}
          disabled={!nextId}
          onClick={() => onSelect(nextId)}
          aria-keyshortcuts="ArrowRight"
        >
          Next
        </Button>
      </Stack>

      <Stack direction="row" sx={{ gap: 1.5 }}>
        <VersionPicture
          title={pictureTitle(versionA, models, plotA?.cover)}
          version={versionA.version}
          viewUrl={viewUrl}
          links={mapA.data}
          linksError={mapA.error}
          plot={plotA}
          plotId={plotId}
          plots={plotsA}
          frame={frame}
          nextPlot={nextId ? byIdA.get(nextId) : null}
          nextFrame={nextFrame}
        />
        <VersionPicture
          title={pictureTitle(versionB, models, plotB?.cover)}
          version={versionB.version}
          viewUrl={viewUrl}
          links={mapB.data}
          linksError={mapB.error}
          plot={plotB}
          plotId={plotId}
          plots={plotsB}
          frame={frame}
          nextPlot={nextId ? byIdB.get(nextId) : null}
          nextFrame={nextFrame}
        />
      </Stack>

      <Stack direction="row" sx={{ gap: 2, flexWrap: 'wrap', justifyContent: 'center' }}>
        <Swatch colour={rgb(COLOURS.plot)}>This plot’s canopy</Swatch>
        <Swatch colour={rgb(COLOURS.neighbour)}>Given to a neighbour</Swatch>
        <Swatch colour={rgb(COLOURS.noPlot)}>Reached no plot</Swatch>
        <Swatch colour={COLOURS.box} outline>
          Its box
        </Swatch>
        <Swatch colour="rgba(255,255,255,0.7)" outline dashed>
          Other boxes
        </Swatch>
      </Stack>

      <Stack direction="row" sx={{ gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
        <Button size="small" variant="outlined" component={RouterLink} to={reviewerHref(trialId, flightId, plotId)}>
          Open in Reviewer
        </Button>
        <Typography variant="caption" color="text.secondary">
          opens the current version
        </Typography>
      </Stack>
    </Stack>
  );
}

ComparePictures.propTypes = {
  trialId: PropTypes.string.isRequired,
  flightId: PropTypes.string.isRequired,
  versionA: PropTypes.object.isRequired,
  versionB: PropTypes.object.isRequired,
  resultA: PropTypes.object,
  resultB: PropTypes.object,
  models: PropTypes.array,
  row: PropTypes.object.isRequired,
  order: PropTypes.array.isRequired,
  onSelect: PropTypes.func.isRequired
};
