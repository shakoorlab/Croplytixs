import PropTypes from 'prop-types';
import { useEffect, useMemo, useRef, useState } from 'react';

// material-ui
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import LinearProgress from '@mui/material/LinearProgress';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

// project imports
import { COLOURS, drawPlotPicture, loadPlotPicture, paintedLabels, photoCanvas } from './plotPicture';

const rgb = (colour) => `rgb(${colour.join(',')})`;
const NONE = [];
const round = (value) => Math.round(value * 1000) / 1000; // map units are metres: to the millimetre

export function Swatch({ colour, outline = false, dashed = false, children }) {
  return (
    <Stack direction="row" sx={{ alignItems: 'center', gap: 0.75 }}>
      <Box
        sx={{
          width: 14,
          height: 10,
          borderRadius: 0.5,
          ...(outline ? { border: `2px ${dashed ? 'dashed' : 'solid'} ${colour}` } : { bgcolor: colour })
        }}
      />
      <Typography variant="caption" color="text.secondary">
        {children}
      </Typography>
    </Stack>
  );
}

Swatch.propTypes = { colour: PropTypes.string, outline: PropTypes.bool, dashed: PropTypes.bool, children: PropTypes.node };

// ==============================|| REVIEWER - PLOT VIEW ||============================== //

/**
 * The plot under review, drawn from the map files in the bucket: the photo
 * around its box, this plot's canopy, the canopy its neighbours were given, and
 * the boxes. Reads the next plot in the queue as soon as this one is drawn, so
 * stepping through the queue doesn't wait on the network.
 *
 * With a `tool` it is also where the brush paints: `add` paints this plot's
 * canopy, `erase` takes canopy away, `brushM` wide. A stroke is drawn live on a
 * layer over the picture and handed to `onStroke` in map coordinates when the
 * pointer lifts; the flight's saved strokes (`corrections`) are laid over the
 * labels as the next run will lay them over the canopy.
 */
export default function PlotView({
  links,
  plot,
  nextPlot = null,
  plots,
  showMask,
  opacity,
  corrections = NONE,
  tool = null,
  brushM = 0.1,
  onStroke
}) {
  const canvasRef = useRef(null);
  const layerRef = useRef(null);
  const strokeRef = useRef(null); // { path: [[i, j]…], pointerId } while painting
  const cursorRef = useRef(null); // [i, j] while the pointer is over the picture
  const [picture, setPicture] = useState(null);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);

  const viewUrl = links.view.url;
  const assignmentUrl = links.result.assignment.url;
  const noPlotValue = links.result.noPlotValue;

  useEffect(() => {
    let alive = true;
    setPicture(null);
    setError(null);
    loadPlotPicture(viewUrl, assignmentUrl, plot)
      .then((loaded) => {
        if (!alive) return;
        setPicture(loaded);
        if (nextPlot?.box) loadPlotPicture(viewUrl, assignmentUrl, nextPlot).catch(() => {}); // warm the next one
      })
      .catch((err) => alive && setError(err));
    return () => {
      alive = false;
    };
    // the plot object changes identity on every results refetch; its id and box don't
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewUrl, assignmentUrl, plot.plotId, attempt]);

  const labelOf = useMemo(() => Object.fromEntries(plots.map((candidate) => [candidate.plotId, candidate.label])), [plots]);
  const labels = useMemo(() => (picture ? paintedLabels(picture, corrections, labelOf) : null), [picture, corrections, labelOf]);

  useEffect(() => {
    if (picture && canvasRef.current) drawPlotPicture(canvasRef.current, picture, { plot, plots, showMask, opacity, noPlotValue, labels });
    // A saved stroke is in `labels` now: the live one on the layer can go.
    if (picture && !strokeRef.current) drawLayer();
    // drawLayer reads refs and the props below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picture, plot, plots, showMask, opacity, noPlotValue, labels]);

  // ---- the brush ----
  const radius = picture ? brushM / 2 / (picture.cmPerPixel / 100) : 0; // picture pixels

  /** The live stroke and the brush's outline, on the layer over the picture. */
  function drawLayer() {
    const layer = layerRef.current;
    if (!layer || !picture) return;
    if (layer.width !== picture.width || layer.height !== picture.height) {
      layer.width = picture.width;
      layer.height = picture.height;
    }
    const context = layer.getContext('2d');
    context.clearRect(0, 0, layer.width, layer.height);
    const stroke = strokeRef.current;
    if (stroke && tool) {
      context.lineCap = 'round';
      context.lineJoin = 'round';
      context.lineWidth = radius * 2;
      // Adding shows this plot's colour; erasing shows the photo, as it will look.
      const paint =
        tool === 'add'
          ? `rgba(${COLOURS.plot.join(',')}, ${Math.max(0.45, 0.6 * opacity)})`
          : context.createPattern(photoCanvas(picture), 'no-repeat');
      context.strokeStyle = paint;
      context.fillStyle = paint;
      const [first, ...rest] = stroke.path;
      context.beginPath();
      if (rest.length) {
        context.moveTo(first[0], first[1]);
        rest.forEach(([i, j]) => context.lineTo(i, j));
        context.stroke();
      } else {
        context.arc(first[0], first[1], radius, 0, Math.PI * 2);
        context.fill();
      }
    }
    const cursor = cursorRef.current;
    if (cursor && tool) {
      const line = Math.max(1, picture.width / 700);
      context.beginPath();
      context.arc(cursor[0], cursor[1], radius, 0, Math.PI * 2);
      context.lineWidth = line * 1.5;
      context.strokeStyle = tool === 'erase' ? 'rgba(255, 107, 107, 0.95)' : 'rgba(255, 255, 255, 0.95)';
      context.stroke();
      context.beginPath();
      context.arc(cursor[0], cursor[1], radius + line * 1.5, 0, Math.PI * 2);
      context.lineWidth = line;
      context.strokeStyle = 'rgba(0, 0, 0, 0.6)';
      context.stroke();
    }
  }

  useEffect(() => {
    drawLayer();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool, brushM, picture]);

  /** The pointer's position in picture pixels: the canvases are scaled to fit (object-fit: contain). */
  const toPicture = (event) => {
    const rect = layerRef.current.getBoundingClientRect();
    const scale = Math.min(rect.width / picture.width, rect.height / picture.height);
    const left = rect.left + (rect.width - picture.width * scale) / 2;
    const top = rect.top + (rect.height - picture.height * scale) / 2;
    return [(event.clientX - left) / scale, (event.clientY - top) / scale];
  };

  const handlePointerDown = (event) => {
    if (!tool || !picture || event.button !== 0) return;
    event.preventDefault();
    layerRef.current.setPointerCapture(event.pointerId);
    const point = toPicture(event);
    strokeRef.current = { path: [point], pointerId: event.pointerId };
    cursorRef.current = point;
    drawLayer();
  };

  const handlePointerMove = (event) => {
    if (!tool || !picture) return;
    const point = toPicture(event);
    cursorRef.current = point;
    const stroke = strokeRef.current;
    if (stroke) {
      const [li, lj] = stroke.path[stroke.path.length - 1];
      // A point every quarter brush is plenty, and keeps a stroke small.
      if (Math.hypot(point[0] - li, point[1] - lj) >= Math.max(1, radius / 4)) stroke.path.push(point);
    }
    drawLayer();
  };

  const endStroke = (event) => {
    const stroke = strokeRef.current;
    if (!stroke) return;
    try {
      layerRef.current.releasePointerCapture(stroke.pointerId);
    } catch {
      // capture already released
    }
    if (event.type !== 'pointercancel') {
      const points = stroke.path.flatMap((point) => picture.toMap(point).map(round));
      onStroke?.({ mode: tool, widthM: round(brushM), points });
    }
    strokeRef.current = null;
    drawLayer(); // the stroke shows in the picture itself once it is among `corrections`
  };

  const handlePointerLeave = (event) => {
    if (strokeRef.current) endStroke(event);
    cursorRef.current = null;
    drawLayer();
  };

  if (error) {
    return (
      <Stack sx={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 1.5, maxWidth: 520, textAlign: 'center' }}>
        <Alert severity="error" variant="outlined" sx={{ textAlign: 'left' }}>
          Couldn’t read this plot’s picture from storage — {error.message || String(error)}
        </Alert>
        <Button variant="outlined" color="secondary" onClick={() => setAttempt((value) => value + 1)}>
          Try again
        </Button>
      </Stack>
    );
  }

  return (
    <Stack sx={{ flex: 1, minHeight: 0, width: '100%', alignItems: 'center', gap: 1.25 }}>
      <Box
        sx={{
          position: 'relative',
          flex: 1,
          minHeight: 240,
          width: '100%',
          maxWidth: 900,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center'
        }}
      >
        {!picture && (
          <Stack sx={{ position: 'absolute', alignItems: 'center', gap: 1 }}>
            <LinearProgress sx={{ width: 200, height: 2 }} />
            <Typography variant="caption" color="text.secondary">
              Reading plot {plot.plotId}…
            </Typography>
          </Stack>
        )}
        <Box
          component="canvas"
          ref={canvasRef}
          role="img"
          aria-label={`Plot ${plot.plotId}: the photo around its box${showMask ? ', with its canopy in magenta and its box in red' : ''}`}
          sx={{
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            visibility: picture ? 'visible' : 'hidden',
            borderRadius: 1
          }}
        />
        {/* The brush's layer: the same size and fit as the picture, so a pixel is a pixel. */}
        <Box
          component="canvas"
          ref={layerRef}
          aria-hidden
          data-testid="brush-layer"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={endStroke}
          onPointerCancel={endStroke}
          onPointerLeave={handlePointerLeave}
          onContextMenu={(event) => tool && event.preventDefault()}
          sx={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            visibility: picture ? 'visible' : 'hidden',
            cursor: tool ? 'none' : 'default',
            touchAction: tool ? 'none' : 'auto'
          }}
        />
      </Box>
      <Stack direction="row" sx={{ gap: 2, flexWrap: 'wrap', justifyContent: 'center', opacity: showMask ? 1 : 0.4 }}>
        <Swatch colour={rgb(COLOURS.plot)}>This plot’s canopy</Swatch>
        <Swatch colour={rgb(COLOURS.neighbour)}>Given to a neighbour</Swatch>
        {noPlotValue != null && <Swatch colour={rgb(COLOURS.noPlot)}>Reached no plot</Swatch>}
        <Swatch colour={COLOURS.box} outline>
          Its box
        </Swatch>
        <Swatch colour="rgba(255,255,255,0.7)" outline dashed>
          Other boxes
        </Swatch>
      </Stack>
      {picture && (
        <Typography variant="caption" color="text.secondary" align="center">
          1 px = {picture.cmPerPixel.toFixed(1)} cm of ground · hold Space to see the photo alone
          {tool ? ` · ${tool === 'add' ? 'painting this plot’s canopy' : 'erasing canopy'}, ${Math.round(brushM * 100)} cm brush` : ''}
        </Typography>
      )}
    </Stack>
  );
}

PlotView.propTypes = {
  links: PropTypes.shape({
    view: PropTypes.shape({ url: PropTypes.string.isRequired }).isRequired,
    result: PropTypes.shape({
      assignment: PropTypes.shape({ url: PropTypes.string.isRequired }).isRequired,
      noPlotValue: PropTypes.number
    }).isRequired
  }).isRequired,
  plot: PropTypes.object.isRequired,
  nextPlot: PropTypes.object,
  plots: PropTypes.array,
  showMask: PropTypes.bool,
  opacity: PropTypes.number,
  corrections: PropTypes.arrayOf(PropTypes.shape({ plotId: PropTypes.string, strokes: PropTypes.array, at: PropTypes.string })),
  tool: PropTypes.oneOf(['add', 'erase', null]),
  brushM: PropTypes.number,
  onStroke: PropTypes.func
};
