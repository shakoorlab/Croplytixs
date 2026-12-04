import PropTypes from 'prop-types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

// material-ui
import { useTheme } from '@mui/material/styles';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import LinearProgress from '@mui/material/LinearProgress';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

// project imports
import { openRaster, readWindow } from 'api/map';
import { COLOURS, photoCanvas } from './plotPicture';
import { Swatch } from './PlotView';
import { boxAt, fieldBounds, fitContain, plotName, reviewState, toMap, toPixel } from './fieldGeometry';

const MAX_SIDE = 2000; // photo pixels across the field's longer side
const MAX_FIELDS = 3;
const rgb = (colour) => `rgb(${colour.join(',')})`;
const EDGE_COLOUR = 'rgba(0, 0, 0, 0.55)';
const STATE_LABELS = {
  accepted: 'accepted',
  corrected: 'corrected',
  passed: 'passed',
  pending: 'needs review',
  rejected: 'rejected'
};

// One field picture per flight and result version. Not per link: the signed
// links change every hour, the photo does not.
const fields = new Map();

async function readField(viewUrl, bbox) {
  const raster = await openRaster(viewUrl);
  const photo = await readWindow(raster, bbox || raster.images[0].getBoundingBox(), {
    maxSide: MAX_SIDE,
    samples: [0, 1, 2],
    interleave: true
  });
  return { width: photo.width, height: photo.height, rgb: photo.data, window: photo };
}

function loadField(key, viewUrl, bbox) {
  if (!fields.has(key)) {
    const loading = readField(viewUrl, bbox);
    loading.catch(() => fields.delete(key)); // a failed read (an expired link, say) can be retried
    fields.set(key, loading);
    while (fields.size > MAX_FIELDS) fields.delete(fields.keys().next().value);
  }
  return fields.get(key);
}

// ==============================|| REVIEWER - FIELD VIEW ||============================== //

/**
 * The whole field: the photo over every plot box, read from the viewing COG at
 * about 2000 px across. Each box shows its plot's review state. Colour is the
 * outcome; a solid line means a person decided, a dashed line means nobody has
 * looked. The current plot is magenta and thick. Clicking a box calls `onPick`
 * with its plot id.
 *
 * A result made before plots carried their box shows the photo alone.
 */
export default function FieldView({ flightId, version, viewUrl, plots, outlines, currentId = null, onPick, onClose }) {
  const theme = useTheme();
  const rootRef = useRef(null);
  const canvasRef = useRef(null);
  const [field, setField] = useState(null);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [hover, setHover] = useState(null); // { plot, x, y }: x and y in CSS pixels in the frame

  const boxed = useMemo(() => (outlines ? plots.filter((plot) => plot.box) : []), [outlines, plots]);
  const hasBoxes = boxed.length > 0;

  const styles = useMemo(
    () => ({
      accepted: { colour: theme.palette.success.main, dashed: false },
      corrected: { colour: theme.palette.success.main, dashed: false },
      // Light blue, wider and with longer dashes: dashed green is hard to see on canopy.
      passed: { colour: COLOURS.passed, dashed: true, width: 2, dash: [6, 4] },
      pending: { colour: COLOURS.pending, dashed: true },
      rejected: { colour: theme.palette.error.main, dashed: false }
    }),
    [theme]
  );

  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  useEffect(() => {
    let alive = true;
    setError(null);
    loadField(`${flightId}|${version}`, viewUrl, hasBoxes ? fieldBounds(boxed.map((plot) => plot.box)) : null)
      .then((loaded) => alive && setField(loaded))
      .catch((err) => alive && setError(err));
    return () => {
      alive = false;
    };
    // the plots change identity on every decision and the link every hour; the field's photo doesn't
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flightId, version, hasBoxes, attempt]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!field || !canvas) return;
    canvas.width = field.width;
    canvas.height = field.height;
    const context = canvas.getContext('2d');
    context.drawImage(photoCanvas(field), 0, 0);
    // Line widths in CSS pixels, whatever the picture's scale on screen.
    const rect = canvas.getBoundingClientRect();
    const unit = rect.width ? 1 / fitContain(field.width, field.height, rect.width, rect.height).scale : 1;
    const stroke = (ring, colour, width, dash) => {
      context.beginPath();
      ring.forEach((point, index) => {
        const [x, y] = toPixel(field.window, point);
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      context.closePath();
      context.setLineDash(dash ? dash.map((length) => length * unit) : []);
      // A faint dark edge under every line, so it reads on canopy.
      context.lineWidth = (width + 1.6) * unit;
      context.strokeStyle = EDGE_COLOUR;
      context.stroke();
      context.lineWidth = width * unit;
      context.strokeStyle = colour;
      context.stroke();
    };
    let current = null;
    boxed.forEach((plot) => {
      if (plot.plotId === currentId) current = plot;
      else {
        const style = styles[reviewState(plot)];
        stroke(plot.box, style.colour, style.width || 1.5, style.dashed ? style.dash || [5, 4] : null);
      }
    });
    if (current) stroke(current.box, rgb(COLOURS.plot), 3.5, null);
  }, [field, boxed, currentId, styles]);

  useEffect(() => {
    draw();
    window.addEventListener('resize', draw);
    return () => window.removeEventListener('resize', draw);
  }, [draw]);

  /** The plot under the pointer, and where the pointer is in the frame. */
  const plotAt = (event) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const { scale, left, top } = fitContain(field.width, field.height, rect.width, rect.height);
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const plot = boxAt(toMap(field.window, [(x - left) / scale, (y - top) / scale]), boxed, currentId);
    return { plot, x, y };
  };

  const handlePointerMove = (event) => {
    if (!field || !hasBoxes) return;
    const { plot, x, y } = plotAt(event);
    setHover(plot ? { plot, x, y } : null);
  };

  const handleClick = (event) => {
    if (!field || !hasBoxes) return;
    const { plot } = plotAt(event);
    if (plot) onPick(plot.plotId);
  };

  return (
    <Stack
      ref={rootRef}
      tabIndex={-1}
      role="region"
      aria-labelledby="field-view-title"
      sx={{ flex: 1, minWidth: 0, minHeight: 0, p: 2.5, gap: 1.25, bgcolor: 'background.default', outline: 'none' }}
    >
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1.5 }}>
        <Typography id="field-view-title" variant="h5">
          Full view
        </Typography>
        <Typography variant="caption" color="text.secondary" sx={{ flex: 1 }} noWrap>
          {hasBoxes ? 'Click a plot to review it' : ''}
        </Typography>
        <Button size="small" variant="outlined" color="secondary" onClick={onClose}>
          Close
        </Button>
      </Stack>

      {!outlines && (
        <Alert severity="info" variant="outlined">
          Plot outlines need Run again
        </Alert>
      )}

      {error ? (
        <Stack sx={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 1.5, textAlign: 'center' }}>
          <Alert severity="error" variant="outlined" sx={{ textAlign: 'left', maxWidth: 520 }}>
            Couldn’t read the field from storage — {error.message || String(error)}
          </Alert>
          <Button variant="outlined" color="secondary" onClick={() => setAttempt((value) => value + 1)}>
            Retry
          </Button>
        </Stack>
      ) : (
        <Box
          sx={{
            position: 'relative',
            flex: 1,
            minHeight: 200,
            overflow: 'hidden',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center'
          }}
        >
          {!field && (
            <Stack sx={{ position: 'absolute', alignItems: 'center', gap: 1 }}>
              <LinearProgress sx={{ width: 200, height: 2 }} />
              <Typography variant="caption" color="text.secondary">
                Reading the field…
              </Typography>
            </Stack>
          )}
          <Box
            component="canvas"
            ref={canvasRef}
            role="img"
            aria-label="The whole field with every plot box, coloured by review state"
            onPointerMove={handlePointerMove}
            onPointerLeave={() => setHover(null)}
            onClick={handleClick}
            sx={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'contain',
              visibility: field ? 'visible' : 'hidden',
              cursor: hover ? 'pointer' : 'default'
            }}
          />
          {hover && (
            <Typography
              variant="caption"
              sx={{
                position: 'absolute',
                left: hover.x + 12,
                top: hover.y + 12,
                px: 0.75,
                py: 0.25,
                borderRadius: 0.5,
                bgcolor: 'rgba(0, 0, 0, 0.75)',
                color: 'common.white',
                pointerEvents: 'none',
                whiteSpace: 'nowrap',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace'
              }}
            >
              {plotName(hover.plot)} · {STATE_LABELS[reviewState(hover.plot)]}
              {hover.plot.plotId === currentId ? ' · current' : ''}
            </Typography>
          )}
        </Box>
      )}

      {hasBoxes && (
        <Stack direction="row" sx={{ gap: 2, flexWrap: 'wrap', justifyContent: 'center' }}>
          <Swatch colour={rgb(COLOURS.plot)} outline>
            Current plot
          </Swatch>
          <Swatch colour={styles.accepted.colour} outline>
            Accepted / corrected
          </Swatch>
          <Swatch colour={styles.passed.colour} outline dashed>
            Passed
          </Swatch>
          <Swatch colour={styles.pending.colour} outline dashed>
            Needs review
          </Swatch>
          <Swatch colour={styles.rejected.colour} outline>
            Rejected
          </Swatch>
        </Stack>
      )}
    </Stack>
  );
}

FieldView.propTypes = {
  flightId: PropTypes.string.isRequired,
  version: PropTypes.number,
  viewUrl: PropTypes.string.isRequired,
  plots: PropTypes.array.isRequired,
  outlines: PropTypes.bool,
  currentId: PropTypes.string,
  onPick: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired
};
