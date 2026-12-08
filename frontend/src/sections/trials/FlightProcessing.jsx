import PropTypes from 'prop-types';
import { useCallback, useEffect, useMemo, useState } from 'react';

// material-ui
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import ButtonGroup from '@mui/material/ButtonGroup';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Paper from '@mui/material/Paper';
import Select from '@mui/material/Select';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

// project imports
import { apiBlob, apiDownload } from 'api/client';
import { flightsKey, processFlight } from 'api/trials';
import { NESTED_PANEL_FRAMED } from 'sections/trials/surfaces';
import { labelSpot, overlayWindow, plotAt, plotOutlines } from 'sections/trials/overlayGeometry';
import formatRelative from 'utils/formatRelative';

// assets
import CloseOutlined from '@ant-design/icons/CloseOutlined';
import DownOutlined from '@ant-design/icons/DownOutlined';
import DownloadOutlined from '@ant-design/icons/DownloadOutlined';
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
 */
export default function FlightProcessing({ trialId, flight, results, versions = [], onVersionChange, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [csvMenu, setCsvMenu] = useState(null);

  const processing = flight.processing;
  const state = processing?.state;
  const hasGrid = (flight.files || []).some((file) => file.role === 'shapefile');
  const ingestReady = flight.ingest?.state === 'complete';
  const working = state === 'queued' || state === 'running';

  const run = async (force = false) => {
    setBusy(true);
    setError(null);
    try {
      await processFlight(trialId, flight.id, { force });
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
      <Typography variant="body2" color={state === 'failed' ? 'error.main' : 'text.secondary'}>
        {state === 'failed' ? processing.error || flight.error || 'Processing failed.' : 'This flight hasn’t been processed yet.'}
      </Typography>
    );
    action = (
      <Button
        variant="contained"
        startIcon={state === 'failed' ? <ReloadOutlined /> : <PlayCircleOutlined />}
        disabled={busy}
        onClick={() => run()}
      >
        {state === 'failed' ? 'Try again' : 'Process flight'}
      </Button>
    );
  } else {
    action = (
      <Button color="secondary" startIcon={<ReloadOutlined />} disabled={busy} onClick={() => run()}>
        Run again
      </Button>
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
              {results.model?.label} · {formatRelative(results.createdAt)}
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
                Version {option.version}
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

/**
 * The selected plot's outline: a white line over a dark halo, both a fixed
 * width on screen, and its name in a dark tag that stays inside the picture.
 * `scale` is image pixels per screen pixel, so the tag keeps its screen size.
 */
function PlotHighlight({ outline, width, height, scale }) {
  const points = outline.ring.map(([x, y]) => `${x},${y}`).join(' ');
  const fontSize = LABEL_PX * scale;
  const padX = 4 * scale;
  const padY = 2 * scale;
  const labelWidth = outline.name.length * 0.62 * fontSize + 2 * padX;
  const labelHeight = fontSize + 2 * padY;
  const [x, y] = labelSpot(outline.ring, width, height, labelWidth, labelHeight, 4 * scale);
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
  width: PropTypes.number.isRequired,
  height: PropTypes.number.isRequired,
  scale: PropTypes.number.isRequired
};

/**
 * The picture in a frame sized to it: the frame takes the image's aspect
 * ratio (at most `maxHeight` tall, centred), the image fills it, and an SVG
 * in image pixels (viewBox 0 0 naturalWidth naturalHeight, no aspect fit)
 * lies on top. So an image pixel and an SVG unit are the same spot at any
 * size, and the outlines stay on the plots. With `onPick`, a click gives the
 * plot under the pointer (or null on empty ground).
 */
function FieldFrame({ url, alt, field, plots, selectedId, maxHeight, onFrame, onPick }) {
  const [natural, setNatural] = useState({ url: null, width: 0, height: 0 });
  const [element, setElement] = useState(null);
  const [overPlot, setOverPlot] = useState(false);
  const shownWidth = useShownWidth(element);

  const nw = natural.url === url ? natural.width : 0;
  const nh = natural.url === url ? natural.height : 0;
  const pixelWindow = useMemo(() => overlayWindow(field, nw, nh), [field, nw, nh]);
  const outlines = useMemo(() => plotOutlines(pixelWindow, plots), [pixelWindow, plots]);
  const selected = outlines.find((outline) => outline.plotId === selectedId) || null;
  const scale = shownWidth ? nw / shownWidth : 1;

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
    return plotAt([((event.clientX - rect.left) / rect.width) * nw, ((event.clientY - rect.top) / rect.height) * nh], outlines);
  };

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
        width: nw ? `min(100%, ${(maxHeight * nw) / nh}px)` : '100%',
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
          {selected && <PlotHighlight outline={selected} width={nw} height={nh} scale={scale} />}
        </svg>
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
  maxHeight: PropTypes.number.isRequired,
  onFrame: PropTypes.func,
  onPick: PropTypes.func
};

/**
 * The result's picture of the field: each plot's canopy in its own colour,
 * canopy no plot reached in grey, plot boxes in red. The selected plot is
 * outlined in white; a click on a plot gives its ID to `onPick`, a click on
 * empty ground gives null. `onFrame` receives the frame element.
 */
export function FieldOverlay({ url, error, version, field = null, plots, selectedId = null, onPick, onFrame }) {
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
        />
      ) : (
        <Skeleton variant="rectangular" height={360} sx={{ borderRadius: 1 }} />
      )}
      {url && !hasOutlines && plots.length > 0 && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          This result has no plot outlines. Run it again to add them.
        </Typography>
      )}
      <Stack direction="row" spacing={1} sx={{ mt: 1, alignItems: 'flex-start' }}>
        <Typography variant="caption" color="text.secondary" component="div" sx={{ flex: 1 }}>
          Each plot’s canopy is in its own colour, including what grew past its box. Grey canopy reached no plot (weeds, border grass, or
          past the reach limit). Plot boxes are red, blank boxes grey.{hasOutlines && ' Click a plot to find its row.'}
        </Typography>
        {url && (
          <Button
            size="small"
            color="secondary"
            href={url}
            target="_blank"
            rel="noreferrer"
            startIcon={<ExportOutlined />}
            sx={{ flexShrink: 0 }}
          >
            Open full size
          </Button>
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
  onFrame: PropTypes.func
};

// ==============================|| TRIALS - FIELD LOCATOR ||============================== //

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
