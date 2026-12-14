import PropTypes from 'prop-types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

// material-ui
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import ButtonGroup from '@mui/material/ButtonGroup';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import Select from '@mui/material/Select';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';

// project imports
import { apiBlob, apiDownload } from 'api/client';
import { flightsKey, processFlight } from 'api/trials';
import { useModelOptions } from 'api/modelOptions';
import { modelLabelFor, processModelId } from 'sections/trials/modelChoice';
import { NESTED_PANEL_FRAMED } from 'sections/trials/surfaces';
import { overlayWindow, plotAt, plotOutlines, plotView, pointInView, windowLabelSpot } from 'sections/trials/overlayGeometry';
import { MAX_ZOOM } from 'sections/trials/flight-setup/zoomView';
import useFieldZoom from 'sections/trials/useFieldZoom';
import { isTextEntry } from 'sections/trials/plotSteps';
import formatRelative from 'utils/formatRelative';

// assets
import CheckOutlined from '@ant-design/icons/CheckOutlined';
import CloseOutlined from '@ant-design/icons/CloseOutlined';
import DownOutlined from '@ant-design/icons/DownOutlined';
import DownloadOutlined from '@ant-design/icons/DownloadOutlined';
import ExpandOutlined from '@ant-design/icons/ExpandOutlined';
import ExportOutlined from '@ant-design/icons/ExportOutlined';
import PlayCircleOutlined from '@ant-design/icons/PlayCircleOutlined';
import ReloadOutlined from '@ant-design/icons/ReloadOutlined';

const resultsBase = (trialId, flightId) => `${flightsKey(trialId)}/${flightId}/results`;

// ==============================|| TRIALS - FLIGHT PROCESSING ||============================== //

/**
 * Where processing stands for one flight, and the one thing to do about it:
 * process it, try again, or run it again as a new version. Shows the result
 * being viewed (version, model, when) and lets an older version be picked.
 *
 * Ingest starts processing by itself for a flight with a plot grid, so most
 * flights never need the button; it is for a failure, a rerun, and flights
 * uploaded before processing existed.
 *
 * Which model: "Process flight" and "Try again" use the flight's own model (or
 * the default). "Run again" uses the model of the result being viewed, and its
 * menu picks another. Labels come from GET /api/models when the model is listed,
 * else from what the result stored.
 */
export default function FlightProcessing({ trialId, flight, results, versions = [], onVersionChange, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [csvMenu, setCsvMenu] = useState(null);
  const [modelMenu, setModelMenu] = useState(null);
  // A model picked in the Run again menu, for the version it was picked on.
  const [picked, setPicked] = useState({ version: null, modelId: null });
  const { models, defaultModel } = useModelOptions();

  const processing = flight.processing;
  const state = processing?.state;
  const hasGrid = (flight.files || []).some((file) => file.role === 'shapefile');
  const ingestReady = flight.ingest?.state === 'complete';
  const working = state === 'queued' || state === 'running';

  const run = async (modelId, force = false) => {
    setBusy(true);
    setError(null);
    try {
      await processFlight(trialId, flight.id, { force, modelId });
      onVersionChange?.(null); // follow the new version when it lands
      await onChanged?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  // format: 'cirad' (the main download) or 'full' (every column the result stores)
  const downloadCsv = async (format) => {
    setError(null);
    try {
      // the server names the file; this is only for a response that names none
      await apiDownload(
        `${resultsBase(trialId, flight.id)}/csv?version=${results.version}&format=${format}`,
        `CanopyEstimate_${flight.flightDate}_v${results.version}${format === 'full' ? '_full' : ''}.csv`
      );
    } catch (err) {
      setError(`Couldn’t download the CSV: ${err.message}`);
    }
  };

  const first = processModelId(flight, models, defaultModel);
  const viewedModelId = results?.model?.id || defaultModel.id;
  const rerunModelId = picked.version === results?.version && picked.modelId ? picked.modelId : viewedModelId;
  const rerunLabel = modelLabelFor(rerunModelId, models, rerunModelId === results?.model?.id ? results?.model?.label : '');

  let status = null;
  let action = null;
  if (working) {
    const percent = state === 'running' ? flight.progress || 0 : 0;
    status = (
      <Stack sx={{ gap: 0.75, flex: 1, minWidth: 240 }}>
        <Typography variant="body2">
          {state === 'queued'
            ? `Processing version ${processing.version} is queued.`
            : `Processing version ${processing.version}: ${processing.stage || 'working'}… ${percent}%`}
        </Typography>
        <LinearProgress
          variant={state === 'running' ? 'determinate' : 'indeterminate'}
          value={percent}
          aria-label="Processing progress"
          sx={{ height: 4, borderRadius: 2 }}
        />
      </Stack>
    );
  } else if (!hasGrid) {
    status = (
      <Typography variant="body2" color="text.secondary">
        This flight has no plot grid, so canopy can’t be measured per plot. Upload the date’s shapefile with the ortho to process it.
      </Typography>
    );
  } else if (!ingestReady) {
    status = (
      <Typography variant="body2" color="text.secondary">
        Processing starts by itself once the map copies are built.
      </Typography>
    );
  } else if (!flight.result) {
    status = (
      <Stack sx={{ gap: 0.25 }}>
        <Typography variant="body2" color={state === 'failed' ? 'error.main' : 'text.secondary'}>
          {state === 'failed' ? processing.error || flight.error || 'Processing failed.' : 'This flight hasn’t been processed yet.'}
        </Typography>
        {first.unavailable && (
          <Typography variant="caption" color="text.secondary">
            Model {first.unavailable} is no longer offered. {modelLabelFor(first.modelId, models)} is used instead.
          </Typography>
        )}
      </Stack>
    );
    action = (
      <Button
        variant="contained"
        startIcon={state === 'failed' ? <ReloadOutlined /> : <PlayCircleOutlined />}
        disabled={busy}
        onClick={() => run(first.modelId)}
      >
        {state === 'failed' ? 'Try again' : 'Process flight'}
      </Button>
    );
  } else {
    // A split button: the main part runs again with the chosen model, the arrow picks another.
    action = (
      <>
        <ButtonGroup color="secondary" disabled={busy}>
          <Button startIcon={<ReloadOutlined />} onClick={() => run(rerunModelId)} sx={{ whiteSpace: 'nowrap' }}>
            Run again · {rerunLabel}
          </Button>
          <Button
            aria-label="Choose the model to run with"
            aria-haspopup="menu"
            aria-expanded={Boolean(modelMenu)}
            onClick={(event) => setModelMenu(event.currentTarget)}
          >
            <DownOutlined style={{ fontSize: '0.7rem' }} />
          </Button>
        </ButtonGroup>
        <Menu anchorEl={modelMenu} open={Boolean(modelMenu)} onClose={() => setModelMenu(null)}>
          {models.map((option) => (
            <MenuItem
              key={option.id}
              selected={option.id === rerunModelId}
              onClick={() => {
                setModelMenu(null);
                setPicked({ version: results?.version, modelId: option.id });
              }}
              sx={{ gap: 1 }}
            >
              <Box component="span" sx={{ width: 14, display: 'inline-flex', fontSize: '0.75rem' }}>
                {option.id === rerunModelId && <CheckOutlined />}
              </Box>
              {option.label}
            </MenuItem>
          ))}
        </Menu>
      </>
    );
  }

  const isCurrent = results?.version === flight.result?.version;
  return (
    <Box sx={(theme) => ({ ...NESTED_PANEL_FRAMED(theme), px: 2, py: 1.5 })}>
      <Stack direction="row" sx={{ gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
        {results && (
          <Stack sx={{ gap: 0.25, mr: 'auto' }}>
            <Typography variant="subtitle2">
              Canopy per plot · version {results.version}
              {!isCurrent && ' (not the current version)'}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {modelLabelFor(results.model?.id, models, results.model?.label)} · {formatRelative(results.createdAt)}
              {results.field?.factor > 1 && ` · read at ${results.field.gsdCm.toFixed(1)} cm`}
            </Typography>
          </Stack>
        )}
        {status && <Box sx={{ flex: 1, minWidth: 240, mr: results ? 0 : 'auto' }}>{status}</Box>}
        {versions.length > 1 && (
          <Select
            size="small"
            value={results.version}
            onChange={(event) => onVersionChange?.(event.target.value === flight.result?.version ? null : event.target.value)}
            SelectDisplayProps={{ 'aria-label': 'Result version' }}
            sx={{ minWidth: 150 }}
          >
            {versions.map((option) => (
              <MenuItem key={option.version} value={option.version}>
                Version {option.version} · {modelLabelFor(option.modelId, models, option.modelLabel)}
                {option.current ? ' · current' : ''}
              </MenuItem>
            ))}
          </Select>
        )}
        {results && (
          <>
            <ButtonGroup variant="contained">
              <Button startIcon={<DownloadOutlined />} onClick={() => downloadCsv('cirad')}>
                Export CSV
              </Button>
              <Button aria-label="More CSV formats" onClick={(event) => setCsvMenu(event.currentTarget)}>
                <DownOutlined style={{ fontSize: '0.7rem' }} />
              </Button>
            </ButtonGroup>
            <Menu anchorEl={csvMenu} open={Boolean(csvMenu)} onClose={() => setCsvMenu(null)}>
              <MenuItem
                onClick={() => {
                  setCsvMenu(null);
                  downloadCsv('full');
                }}
              >
                Full CSV
              </MenuItem>
            </Menu>
          </>
        )}
        {action}
      </Stack>
      {state === 'failed' && flight.result && (
        <Alert severity="error" variant="outlined" sx={{ mt: 1.5 }}>
          The latest run (version {processing.version}) failed: {processing.error || flight.error} Version {flight.result.version} is still
          the current result.
        </Alert>
      )}
      {results?.warnings?.length > 0 && (
        <Alert severity="info" variant="outlined" sx={{ mt: 1.5 }}>
          {results.warnings.map((warning) => (
            <div key={warning}>{warning}</div>
          ))}
        </Alert>
      )}
      {error && (
        <Typography variant="caption" color="error.main" role="alert" component="div" sx={{ mt: 1 }}>
          {error}
        </Typography>
      )}
    </Box>
  );
}

FlightProcessing.propTypes = {
  trialId: PropTypes.string.isRequired,
  flight: PropTypes.object.isRequired,
  results: PropTypes.object,
  versions: PropTypes.array,
  onVersionChange: PropTypes.func,
  onChanged: PropTypes.func
};

// ==============================|| TRIALS - FIELD OVERLAY ||============================== //

/**
 * The result's picture of the field as a blob URL: fetched with the token (an
 * <img> can't send it) and released when the version changes or on unmount.
 * The flight page fetches it once and gives it to the overview and the locator.
 */
export function useOverlayUrl(trialId, flightId, version) {
  const [url, setUrl] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    setUrl(null);
    setError(null);
    if (version == null) return undefined;
    let alive = true;
    let objectUrl = null;
    apiBlob(`${resultsBase(trialId, flightId)}/overlay?version=${version}`)
      .then((blob) => {
        if (!alive) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch((err) => alive && setError(err.message));
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [trialId, flightId, version]);

  return { url, error };
}

/** The shown width of an element in screen pixels, kept current when the window or the layout changes size. */
function useShownWidth(element) {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return width;
}

const LABEL_PX = 12; // label text height on screen

// The zoom badges in the frame's corner: as the setup overview's (OrthoOverview), which does not export them.
const BADGE_BUTTON = (theme) => ({
  display: 'inline-flex',
  alignItems: 'center',
  height: 24,
  px: 1,
  borderRadius: 1,
  border: '1px solid',
  borderColor: 'grey.A800',
  bgcolor: 'background.paper',
  color: 'text.primary',
  boxShadow: theme.vars.customShadows.z1,
  font: 'inherit',
  fontSize: '0.75rem',
  lineHeight: 1,
  cursor: 'pointer',
  '&:disabled': { cursor: 'default', color: 'text.disabled' },
  '&:focus-visible': { outline: `2px solid ${theme.vars.palette.primary.main}`, outlineOffset: 1 }
});

/** The frame's width: the picture's aspect ratio at `maxHeight` (px, or a CSS length), but never wider than its box. */
const frameWidth = (maxHeight, nw, nh) =>
  typeof maxHeight === 'number' ? `min(100%, ${(maxHeight * nw) / nh}px)` : `min(100%, calc(${maxHeight} * ${nw / nh}))`;

/**
 * The selected plot's outline: a white line over a dark halo, both a fixed
 * width on screen, and its name in a dark tag that stays inside the visible
 * window. `scale` is image pixels per screen pixel at the current zoom, so the
 * tag keeps its screen size.
 */
function PlotHighlight({ outline, view, width, height, scale }) {
  const points = outline.ring.map(([x, y]) => `${x},${y}`).join(' ');
  const fontSize = LABEL_PX * scale;
  const padX = 4 * scale;
  const padY = 2 * scale;
  const labelWidth = outline.name.length * 0.62 * fontSize + 2 * padX;
  const labelHeight = fontSize + 2 * padY;
  const [x, y] = windowLabelSpot(outline.ring, view, width, height, labelWidth, labelHeight, 4 * scale);
  return (
    <g pointerEvents="none">
      <polygon points={points} fill="none" stroke="rgba(0,0,0,0.75)" strokeWidth={6} vectorEffect="non-scaling-stroke" />
      <polygon points={points} fill="none" stroke="#fff" strokeWidth={3} vectorEffect="non-scaling-stroke" />
      <rect x={x} y={y} width={labelWidth} height={labelHeight} rx={3 * scale} fill="rgba(0,0,0,0.75)" />
      <text
        x={x + labelWidth / 2}
        y={y + labelHeight / 2}
        fill="#fff"
        fontSize={fontSize}
        fontWeight={600}
        textAnchor="middle"
        dominantBaseline="central"
        style={{ fontFamily: 'inherit' }}
      >
        {outline.name}
      </text>
    </g>
  );
}

PlotHighlight.propTypes = {
  outline: PropTypes.object.isRequired,
  view: PropTypes.object.isRequired,
  width: PropTypes.number.isRequired,
  height: PropTypes.number.isRequired,
  scale: PropTypes.number.isRequired
};

/**
 * The picture in a frame sized to it: the frame takes the image's aspect
 * ratio (at most `maxHeight` tall, centred), the image fills it, and an SVG
 * in image pixels (no aspect fit) lies on top. So an image pixel and an SVG
 * unit are the same spot at any size, and the outlines stay on the plots.
 * With `onPick`, a click gives the plot under the pointer (or null on empty
 * ground).
 *
 * `zoomable` adds zoom and pan (useFieldZoom), the + / − / Fit badges and the
 * + = − 0 keys. Zoomed, the image is zoom times the frame's size and moved by
 * the view's corner, and the SVG's viewBox is that same window. The keys work
 * on the frame, or on all of `zoomKeysOn` when it is given (the expanded
 * view). With `followFocus`, a new `focusId` zooms to that plot.
 */
function FieldFrame({
  url,
  alt,
  field,
  plots,
  selectedId,
  maxHeight,
  onFrame,
  onPick,
  zoomable = false,
  focusId = null,
  followFocus = false,
  zoomKeysOn = null
}) {
  const [natural, setNatural] = useState({ url: null, width: 0, height: 0 });
  const [element, setElement] = useState(null);
  const [overPlot, setOverPlot] = useState(false);
  const shownWidth = useShownWidth(element);

  const nw = natural.url === url ? natural.width : 0;
  const nh = natural.url === url ? natural.height : 0;
  const pixelWindow = useMemo(() => overlayWindow(field, nw, nh), [field, nw, nh]);
  const outlines = useMemo(() => plotOutlines(pixelWindow, plots), [pixelWindow, plots]);
  const selected = outlines.find((outline) => outline.plotId === selectedId) || null;

  // Not zoomable (the corner locator): no frame and no size, so the hook attaches nothing.
  const zoom = useFieldZoom(zoomable ? element : null, zoomable ? nw : 0, zoomable ? nh : 0, url);
  const { view } = zoom;
  const scale = shownWidth ? nw / (shownWidth * view.zoom) : 1;

  // Follow the focus: zoom once to each new plot. The key holds the picture
  // too, so a new version's picture zooms again once it has loaded. The state
  // changes here only when the key does, so the next render stops: no loop.
  const [followed, setFollowed] = useState(null);
  const followKey = zoomable && followFocus && focusId != null && nw ? `${url} ${focusId}` : null;
  if (followKey !== followed) {
    setFollowed(followKey);
    const target = followKey && outlines.find((outline) => outline.plotId === focusId);
    if (target) zoom.setView(plotView(target.bounds, nw, nh));
  }

  // Turning "Zoom to plot" off shows the whole field again. The last value is
  // kept in state and changed only when it differs, so the fit runs once per
  // switch-off and the next render stops: no loop.
  const [wasFollowing, setWasFollowing] = useState(followFocus);
  if (followFocus !== wasFollowing) {
    setWasFollowing(followFocus);
    if (zoomable && wasFollowing && !followFocus) zoom.fit(); // does nothing before the image loads
  }

  const setFrame = useCallback(
    (node) => {
      setElement(node);
      onFrame?.(node);
    },
    [onFrame]
  );

  const plotUnder = (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return plotAt(pointInView(view, (event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height, nw, nh), outlines);
  };

  /** + = − 0, as the setup overview. True when the key was a zoom key. */
  const handleZoomKey = (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return false;
    const action = { '+': zoom.zoomIn, '=': zoom.zoomIn, '-': zoom.zoomOut, 0: zoom.fit }[event.key];
    if (!action) return false;
    event.preventDefault();
    action();
    return true;
  };
  const zoomKeyRef = useRef(handleZoomKey);
  useEffect(() => {
    zoomKeyRef.current = handleZoomKey;
  });
  useEffect(() => {
    if (!zoomable || !zoomKeysOn) return undefined;
    const handleKey = (event) => {
      if (isTextEntry(document.activeElement)) return; // typing, a list or a popup keeps its keys
      zoomKeyRef.current(event); // it ignores Ctrl, Meta and Alt: the browser's own zoom wins
    };
    zoomKeysOn.addEventListener('keydown', handleKey);
    return () => zoomKeysOn.removeEventListener('keydown', handleKey);
  }, [zoomable, zoomKeysOn]);

  if (!zoomable) {
    return (
      <Box
        ref={setFrame}
        sx={{
          position: 'relative',
          mx: 'auto',
          lineHeight: 0,
          borderRadius: 1,
          overflow: 'hidden',
          bgcolor: 'common.black',
          width: nw ? frameWidth(maxHeight, nw, nh) : '100%',
          aspectRatio: nw ? `${nw} / ${nh}` : undefined
        }}
      >
        <Box
          component="img"
          src={url}
          alt={alt}
          onLoad={(event) => setNatural({ url, width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
          sx={{
            display: 'block',
            width: '100%',
            height: nw ? '100%' : 'auto',
            maxHeight: nw ? 'none' : maxHeight,
            objectFit: nw ? 'fill' : 'contain'
          }}
        />
        {nw > 0 && (
          <svg
            viewBox={`0 0 ${nw} ${nh}`}
            preserveAspectRatio="none"
            aria-hidden="true"
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              pointerEvents: onPick ? 'auto' : 'none',
              cursor: overPlot ? 'pointer' : 'default'
            }}
            onClick={onPick ? (event) => onPick(plotUnder(event)) : undefined}
            onPointerMove={onPick && outlines.length ? (event) => setOverPlot(plotUnder(event) !== null) : undefined}
            onPointerLeave={() => setOverPlot(false)}
          >
            {selected && <PlotHighlight outline={selected} view={view} width={nw} height={nh} scale={scale} />}
          </svg>
        )}
      </Box>
    );
  }

  // Zoomable: clicks and moves go to the frame, not the SVG, because a drag
  // captures the pointer on the frame. The badges sit beside the frame, not in
  // it, so a press on them never starts a drag or picks a plot.
  return (
    <Box sx={{ position: 'relative', mx: 'auto', width: nw ? frameWidth(maxHeight, nw, nh) : '100%' }}>
      <Box
        ref={setFrame}
        tabIndex={0}
        aria-label="Field picture. Plus and minus zoom, 0 fits the whole field."
        onKeyDown={zoomKeysOn ? undefined : handleZoomKey}
        {...zoom.handlers}
        onPointerMove={(event) => {
          zoom.handlers.onPointerMove(event);
          if (onPick && outlines.length && !zoom.dragging) setOverPlot(plotUnder(event) !== null);
        }}
        onPointerLeave={() => setOverPlot(false)}
        onClick={(event) => {
          if (zoom.consumeDrag() || !onPick || !nw) return;
          onPick(plotUnder(event));
        }}
        sx={(theme) => ({
          position: 'relative',
          lineHeight: 0,
          borderRadius: 1,
          overflow: 'hidden',
          bgcolor: 'common.black',
          width: '100%',
          aspectRatio: nw ? `${nw} / ${nh}` : undefined,
          cursor: zoom.dragging ? 'grabbing' : overPlot ? 'pointer' : view.zoom > 1 ? 'grab' : 'default',
          touchAction: view.zoom > 1 ? 'none' : 'auto',
          outline: 'none',
          '&:focus-visible': { boxShadow: `inset 0 0 0 2px ${theme.vars.palette.primary.main}` }
        })}
      >
        <Box
          component="img"
          src={url}
          alt={alt}
          draggable={false}
          onLoad={(event) => setNatural({ url, width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
          sx={
            nw
              ? {
                  position: 'absolute',
                  left: `${(-view.x / nw) * view.zoom * 100}%`,
                  top: `${(-view.y / nh) * view.zoom * 100}%`,
                  width: `${view.zoom * 100}%`,
                  height: `${view.zoom * 100}%`,
                  maxWidth: 'none',
                  objectFit: 'fill',
                  display: 'block'
                }
              : { display: 'block', width: '100%', height: 'auto', maxHeight, objectFit: 'contain' }
          }
        />
        {nw > 0 && (
          <svg
            viewBox={`${view.x} ${view.y} ${nw / view.zoom} ${nh / view.zoom}`}
            preserveAspectRatio="none"
            aria-hidden="true"
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
          >
            {selected && <PlotHighlight outline={selected} view={view} width={nw} height={nh} scale={scale} />}
          </svg>
        )}
      </Box>
      {nw > 0 && (
        <Stack direction="row" sx={{ position: 'absolute', top: 8, right: 8, zIndex: 1, gap: 0.5 }}>
          <Box
            component="button"
            type="button"
            aria-label="Zoom in"
            disabled={view.zoom >= MAX_ZOOM}
            onClick={zoom.zoomIn}
            sx={BADGE_BUTTON}
          >
            +
          </Box>
          <Box component="button" type="button" aria-label="Zoom out" disabled={view.zoom <= 1} onClick={zoom.zoomOut} sx={BADGE_BUTTON}>
            −
          </Box>
          <Box
            component="button"
            type="button"
            aria-label="Fit the whole field"
            disabled={view.zoom <= 1}
            onClick={zoom.fit}
            sx={BADGE_BUTTON}
          >
            Fit
          </Box>
        </Stack>
      )}
    </Box>
  );
}

FieldFrame.propTypes = {
  url: PropTypes.string.isRequired,
  alt: PropTypes.string.isRequired,
  field: PropTypes.object,
  plots: PropTypes.array.isRequired,
  selectedId: PropTypes.string,
  maxHeight: PropTypes.oneOfType([PropTypes.number, PropTypes.string]).isRequired,
  onFrame: PropTypes.func,
  onPick: PropTypes.func,
  zoomable: PropTypes.bool,
  focusId: PropTypes.string,
  followFocus: PropTypes.bool,
  zoomKeysOn: PropTypes.object
};

export { FieldFrame };

/**
 * The result's picture of the field: each plot's canopy in its own colour,
 * canopy no plot reached in grey, plot boxes in red. The selected plot is
 * outlined in white; a click on a plot gives its ID to `onPick`, a click on
 * empty ground gives null. `onFrame` receives the frame element. With
 * `zoomToPlot`, a new selection zooms to its plot. `details` (the selected
 * plot's values) goes under the picture.
 */
export function FieldOverlay({
  url,
  error,
  version,
  field = null,
  plots,
  selectedId = null,
  onPick,
  onFrame,
  zoomToPlot = false,
  onZoomToPlotChange,
  onExpand,
  details = null
}) {
  const hasOutlines = useMemo(() => plotOutlines(overlayWindow(field, 1, 1), plots).length > 0, [field, plots]);

  return (
    <Box sx={(theme) => ({ ...NESTED_PANEL_FRAMED(theme), p: 1.5 })}>
      {error ? (
        <Typography variant="body2" color="error.main" sx={{ p: 2 }}>
          Couldn’t load the field picture — {error}
        </Typography>
      ) : url ? (
        <FieldFrame
          url={url}
          alt={`Field overlay, version ${version}: each plot's canopy in its own colour, plot boxes in red`}
          field={field}
          plots={plots}
          selectedId={selectedId}
          maxHeight={640}
          onFrame={onFrame}
          onPick={onPick}
          zoomable
          focusId={selectedId}
          followFocus={zoomToPlot}
        />
      ) : (
        <Skeleton variant="rectangular" height={360} sx={{ borderRadius: 1 }} />
      )}
      {url && !hasOutlines && plots.length > 0 && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          This result has no plot outlines. Run it again to add them.
        </Typography>
      )}
      {details}
      <Stack direction="row" spacing={1} sx={{ mt: 1, alignItems: 'flex-start' }}>
        <Typography variant="caption" color="text.secondary" component="div" sx={{ flex: 1 }}>
          Each plot’s canopy is in its own colour, including what grew past its box. Grey canopy reached no plot (weeds, border grass, or
          past the reach limit). Plot boxes are red, blank boxes grey.{hasOutlines && ' Click a plot to find its row.'} Ctrl/⌘ + scroll or
          pinch to zoom · drag to pan when zoomed. With a plot selected, ↑ ↓ step through plots.
        </Typography>
        {url && (
          <Stack direction="row" sx={{ flexShrink: 0, gap: 1, alignItems: 'center' }}>
            {hasOutlines && (
              <FormControlLabel
                control={<Switch size="small" checked={zoomToPlot} onChange={(event) => onZoomToPlotChange?.(event.target.checked)} />}
                label="Zoom to plot"
                slotProps={{ typography: { variant: 'caption' } }}
                sx={{ mr: 0 }}
              />
            )}
            <Button size="small" color="secondary" startIcon={<ExpandOutlined />} onClick={onExpand}>
              Expand
            </Button>
            <Button size="small" color="secondary" href={url} target="_blank" rel="noreferrer" startIcon={<ExportOutlined />}>
              Open full size
            </Button>
          </Stack>
        )}
      </Stack>
    </Box>
  );
}

FieldOverlay.propTypes = {
  url: PropTypes.string,
  error: PropTypes.string,
  version: PropTypes.number.isRequired,
  field: PropTypes.object,
  plots: PropTypes.array.isRequired,
  selectedId: PropTypes.string,
  onPick: PropTypes.func,
  onFrame: PropTypes.func,
  zoomToPlot: PropTypes.bool,
  onZoomToPlotChange: PropTypes.func,
  onExpand: PropTypes.func,
  details: PropTypes.node
};

// ==============================|| TRIALS - FIELD LOCATOR ||============================== //

// Not used since T-26 (it covered the table). Kept so it can return: render it in flight.jsx again.

/**
 * A small copy of the field picture in the bottom-right corner, with the
 * selected plot outlined, for when the big picture is out of view. A click
 * on it calls `onShow`; the close button clears the selection. It stays
 * below dialogs. Uses the overview's blob URL, so nothing is fetched again.
 */
export function FieldLocator({ url, field = null, plots, selectedId, onShow, onClear }) {
  return (
    <Paper
      elevation={8}
      sx={(theme) => ({
        position: 'fixed',
        right: 16,
        bottom: 16,
        zIndex: theme.zIndex.modal - 1,
        width: 320,
        maxWidth: 'calc(100vw - 32px)',
        p: 0.75,
        borderRadius: 1.5
      })}
    >
      <ButtonBase
        component="div"
        onClick={onShow}
        aria-label="Show the plot on the field picture"
        sx={{ display: 'block', borderRadius: 1 }}
      >
        <FieldFrame url={url} alt="" field={field} plots={plots} selectedId={selectedId} maxHeight={240} />
      </ButtonBase>
      <IconButton
        size="small"
        aria-label="Clear selection"
        onClick={onClear}
        sx={{
          position: 'absolute',
          top: 10,
          right: 10,
          color: 'common.white',
          bgcolor: 'rgba(0,0,0,0.6)',
          '&:hover': { bgcolor: 'rgba(0,0,0,0.8)' }
        }}
      >
        <CloseOutlined />
      </IconButton>
    </Paper>
  );
}

FieldLocator.propTypes = {
  url: PropTypes.string.isRequired,
  field: PropTypes.object,
  plots: PropTypes.array.isRequired,
  selectedId: PropTypes.string.isRequired,
  onShow: PropTypes.func.isRequired,
  onClear: PropTypes.func.isRequired
};
