import PropTypes from 'prop-types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

// material-ui
import { useTheme } from '@mui/material/styles';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Divider from '@mui/material/Divider';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import CircularProgress from '@mui/material/CircularProgress';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';

// project imports
import MainCard from 'components/MainCard';
import ThemedTooltip from 'components/ThemedTooltip';
import { NESTED_PANEL } from 'sections/trials/surfaces';
import { BAND_COMBOS } from './geo/readOrtho';
import { insetRing, offsetTransform, ringCentroid, ringToPoints } from './utils';
import { FIT, MAX_ZOOM, nudgePoint, panBy, viewForBounds, zoomAt } from './zoomView';
import { findPlotOverlaps } from './plotOverlaps';

// assets
import ArrowUpOutlined from '@ant-design/icons/ArrowUpOutlined';
import ArrowDownOutlined from '@ant-design/icons/ArrowDownOutlined';
import ArrowLeftOutlined from '@ant-design/icons/ArrowLeftOutlined';
import ArrowRightOutlined from '@ant-design/icons/ArrowRightOutlined';
import UndoOutlined from '@ant-design/icons/UndoOutlined';
import AimOutlined from '@ant-design/icons/AimOutlined';
import AppstoreOutlined from '@ant-design/icons/AppstoreOutlined';

const INSET_OPTIONS = [0, 5, 10, 15, 20, 30];

// The preview's corner badges: card surface, card border, the float shadow.
const BADGE = (theme) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 0.625,
  height: 24,
  px: 1,
  borderRadius: 1,
  border: '1px solid',
  borderColor: 'grey.A800',
  bgcolor: 'background.paper',
  color: 'text.primary',
  boxShadow: theme.vars.customShadows.z1,
  fontSize: '0.75rem',
  lineHeight: 1,
  fontVariantNumeric: 'tabular-nums'
});
const ROTATION_STEP = 0.1;
const ZOOM_STEP = 2;
const NONE = [];
const WHEEL_ZOOM = 0.01; // per wheel delta unit: a trackpad pinch sends small deltas, a mouse wheel larger ones
const LABEL_ZOOM = 3; // row and column labels from this zoom: at fit there are too many to read

// A corner badge that is a button: the readouts that turn on a highlight, and the zoom controls.
const BADGE_BUTTON = (theme) => ({
  ...BADGE(theme),
  font: 'inherit',
  fontSize: '0.75rem',
  cursor: 'pointer',
  pointerEvents: 'auto',
  '&:disabled': { cursor: 'default', color: 'text.disabled' },
  '&:focus-visible': { outline: `2px solid ${theme.vars.palette.primary.main}`, outlineOffset: 1 }
});

// ==============================|| FLIGHT SETUP - ORTHO OVERVIEW ||============================== //

/**
 * Lightweight ortho preview. Renders the backend's downsampled overview with the
 * shapefile polygons on top, and lets the operator nudge the whole grid in
 * centimetres until it sits on the plots.
 *
 * Nudge is expressed and stored in cm (ground units) and only converted to
 * pixels for display, so the value handed back to the API is resolution-independent.
 */
export default function OrthoOverview({
  ortho,
  plots = [],
  offset,
  onOffsetChange,
  insetCm,
  onInsetChange,
  onComboChange,
  gridKey = null,
  cellLabels = false,
  ambiguous = NONE,
  ambiguousRequest = 0,
  busy = false,
  disabled = false
}) {
  const theme = useTheme();
  const [spotCheck, setSpotCheck] = useState(false);
  const frameRef = useRef(null);
  const dragRef = useRef(null); // { pointerId, x, y } while the view is dragged
  const [dragging, setDragging] = useState(false);

  const { overviewWidth: w, overviewHeight: h, overviewCmPerPx: cmPerPx, overviewUrl } = ortho;

  const insetPx = insetCm / cmPerPx;

  const rings = useMemo(() => plots.map((p) => ({ ...p, ring: insetRing(p.ring, insetPx) })), [plots, insetPx]);

  // Plots are told apart by their index: a plot ID can repeat in a grid.
  const spotIndices = useMemo(() => {
    if (!spotCheck || !plots.length) return [];
    return [...new Set([0.17, 0.51, 0.83].map((f) => Math.floor(f * plots.length)))];
  }, [spotCheck, plots]);

  const transform = offsetTransform(offset, cmPerPx, w / 2, h / 2);

  // ---- zoom and pan ----
  // The view belongs to one orthophoto file and one grid: a new one of either
  // shows the whole overview again. A band change keeps the file, so keeps the view.
  const [viewState, setViewState] = useState({ file: ortho.file, grid: gridKey, view: FIT });
  const view = viewState.file === ortho.file && viewState.grid === gridKey ? viewState.view : FIT;
  const updateView = useCallback(
    (change) =>
      setViewState((previous) => ({
        file: ortho.file,
        grid: gridKey,
        view: change(previous.file === ortho.file && previous.grid === gridKey ? previous.view : FIT)
      })),
    [ortho.file, gridKey]
  );
  const zoomAtCentre = (factor) => updateView((v) => zoomAt(v, factor, [v.x + w / v.zoom / 2, v.y + h / v.zoom / 2], w, h));

  /** The overview pixel under a pointer, in view `v`. */
  const pointAt = useCallback(
    (v, event) => {
      const rect = frameRef.current.getBoundingClientRect();
      return [
        v.x + ((event.clientX - rect.left) / rect.width) * (w / v.zoom),
        v.y + ((event.clientY - rect.top) / rect.height) * (h / v.zoom)
      ];
    },
    [w, h]
  );

  // Ctrl/Cmd + wheel, and a trackpad pinch (a wheel event with ctrlKey), zoom
  // around the pointer; a plain wheel scrolls the page. A native listener,
  // because React's wheel listener is passive and cannot stop the browser's own zoom.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return undefined;
    const handleWheel = (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const factor = Math.exp(-event.deltaY * WHEEL_ZOOM);
      updateView((v) => zoomAt(v, factor, pointAt(v, event), w, h));
    };
    frame.addEventListener('wheel', handleWheel, { passive: false });
    return () => frame.removeEventListener('wheel', handleWheel);
  }, [updateView, pointAt, w, h]);

  const handlePointerDown = (event) => {
    if (view.zoom <= 1 || event.button !== 0) return;
    frameRef.current.setPointerCapture(event.pointerId);
    dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    setDragging(true);
  };
  const handlePointerMove = (event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const rect = frameRef.current.getBoundingClientRect();
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    dragRef.current = { ...drag, x: event.clientX, y: event.clientY };
    updateView((v) => panBy(v, (-dx / rect.width) * (w / v.zoom), (-dy / rect.height) * (h / v.zoom), w, h));
  };
  const handlePointerUp = (event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    try {
      frameRef.current.releasePointerCapture(drag.pointerId);
    } catch {
      // capture already released
    }
    dragRef.current = null;
    setDragging(false);
  };

  // ---- overlapping and duplicated boxes ----
  // On the grid as read (not inset, not nudged: the nudge moves every box alike).
  const found = useMemo(
    () =>
      findPlotOverlaps(
        plots.map((p) => p.ring),
        cmPerPx
      ),
    [plots, cmPerPx]
  );
  // Plots whose column the page could not be sure of (rows and columns from
  // positions), one at a time, as indices into `plots`.
  const ambiguousGroups = useMemo(() => ambiguous.map((index) => [index]), [ambiguous]);
  // { found, ambiguous, kind: 'overlap' | 'duplicate' | 'ambiguous', step }: on only for the boxes it was made for
  const [highlightState, setHighlightState] = useState(null);
  const highlight = highlightState?.found === found && highlightState?.ambiguous === ambiguous ? highlightState : null;
  const highlightItems = highlight
    ? { overlap: found.overlaps, duplicate: found.duplicateGroups, ambiguous: ambiguousGroups }[highlight.kind]
    : NONE;
  const highlighted = useMemo(() => new Set(highlightItems.flat()), [highlightItems]);
  const duplicatedLabel = `${found.duplicateGroups.length} ${found.duplicateGroups.length === 1 ? 'plot is' : 'plots are'} duplicated`;
  const ambiguousLabel = `${ambiguous.length} ${ambiguous.length === 1 ? 'plot' : 'plots'} to check`;

  const toggleHighlight = (kind) => setHighlightState(highlight?.kind === kind ? null : { found, ambiguous, kind, step: -1 });

  // The mapping card's "Show in overview" asks for the ambiguous plots: each new
  // request turns their highlight on (set while rendering, as React advises for
  // state that follows a prop) and brings the preview into view.
  const [firstRequest] = useState(ambiguousRequest);
  const [seenRequest, setSeenRequest] = useState(ambiguousRequest);
  if (ambiguousRequest !== seenRequest) {
    setSeenRequest(ambiguousRequest);
    setHighlightState({ found, ambiguous, kind: 'ambiguous', step: -1 });
  }
  useEffect(() => {
    if (seenRequest !== firstRequest) frameRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [seenRequest, firstRequest]);
  const nextHighlight = () => {
    if (!highlight || !highlightItems.length) return;
    const step = (highlight.step + 1) % highlightItems.length;
    setHighlightState({ ...highlight, step });
    // frame the boxes where they are drawn: inset and nudged
    const points = highlightItems[step].flatMap((i) => rings[i].ring.map((point) => nudgePoint(point, offset, cmPerPx, w / 2, h / 2)));
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    updateView(() => viewForBounds([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], w, h));
  };

  // Esc turns the highlight off, wherever the focus is, while it is on.
  useEffect(() => {
    if (!highlight) return undefined;
    const handleEscape = (event) => {
      if (event.key === 'Escape') setHighlightState(null);
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [highlight]);

  // One click should move the grid by about one preview pixel. At 6.5 cm/px a 1 cm
  // step is invisible here, which makes the control feel broken even though the
  // value is changing. Ground units stay the unit of record; only the step adapts.
  const stepCm = Math.max(1, Math.round(cmPerPx));

  const nudge = (dx, dy) => onOffsetChange({ ...offset, dxCm: +(offset.dxCm + dx).toFixed(1), dyCm: +(offset.dyCm + dy).toFixed(1) });

  const rotate = (delta) => onOffsetChange({ ...offset, rotDeg: +(offset.rotDeg + delta).toFixed(2) });

  const reset = () => onOffsetChange({ dxCm: 0, dyCm: 0, rotDeg: 0 });

  const handleKeyDown = (event) => {
    // Zoom only changes the view, so it works while the upload runs too.
    if (!event.metaKey && !event.ctrlKey && !event.altKey) {
      const zooms = {
        '+': () => zoomAtCentre(ZOOM_STEP),
        '=': () => zoomAtCentre(ZOOM_STEP),
        '-': () => zoomAtCentre(1 / ZOOM_STEP),
        0: () => updateView(() => FIT)
      };
      if (zooms[event.key]) {
        event.preventDefault();
        zooms[event.key]();
        return;
      }
    }
    if (disabled) return;
    const step = event.shiftKey ? stepCm * 10 : stepCm;
    const moves = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step]
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    nudge(move[0], move[1]);
  };

  const isNudged = offset.dxCm !== 0 || offset.dyCm !== 0 || offset.rotDeg !== 0;

  // A point in the part of the overview in view, with a margin: the nudge moves the boxes a little.
  const margin = w / view.zoom / 10;
  const inView = (x, y) =>
    x > view.x - margin && x < view.x + w / view.zoom + margin && y > view.y - margin && y < view.y + h / view.zoom + margin;

  return (
    <MainCard
      content={false}
      sx={NESTED_PANEL}
      title="Overview · Grid Alignment"
      subheader={
        <Typography variant="caption" color="text.secondary">
          Downsampled preview — full resolution is inspected per plot in review
        </Typography>
      }
      secondary={
        <ThemedTooltip title="Spot-check 3 plots">
          <IconButton
            size="small"
            color={spotCheck ? 'primary' : 'secondary'}
            aria-label="Spot-check 3 plots"
            aria-pressed={spotCheck}
            onClick={() => setSpotCheck((v) => !v)}
            sx={{
              border: '1px solid',
              borderColor: spotCheck ? 'primary.light' : 'grey.A800',
              bgcolor: spotCheck ? 'primary.lighter' : 'transparent'
            }}
          >
            <AimOutlined />
          </IconButton>
        </ThemedTooltip>
      }
    >
      {/* ---- band combination: its own row under the header, so the header never squeezes it ---- */}
      {/* Colour infrared needs a near-infrared band. bandCount includes an alpha band, so an
          RGB + alpha ortho is 4 bands with nothing to switch to; count colour bands instead. */}
      {ortho.colourBandCount >= 4 && onComboChange && !ortho.previewSkipped && (
        <Box sx={{ px: 2, py: 1.25, borderBottom: '1px solid', borderColor: 'grey.A800' }}>
          <ToggleButtonGroup
            exclusive
            fullWidth
            size="small"
            aria-label="Band combination"
            value={ortho.combo || 'natural'}
            disabled={disabled || busy}
            onChange={(event, value) => value && onComboChange(value)}
            sx={{
              maxWidth: 360,
              '& .MuiToggleButton-root': { py: 0.25, fontSize: '0.75rem', lineHeight: 1.6 },
              '& .MuiToggleButton-root.Mui-selected': {
                color: 'primary.main',
                bgcolor: 'primary.lighter',
                borderColor: 'primary.light',
                '&:hover': { bgcolor: 'primary.lighter' }
              }
            }}
          >
            {BAND_COMBOS.map((option) => (
              <ToggleButton key={option.id} value={option.id}>
                {option.label}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </Box>
      )}

      {/* ---- canvas ---- */}
      {/* Capped at 72% of the window's height (and centred) so a full-width card doesn't
          turn the preview into a page-long image. Width follows the cap, so the aspect
          ratio — which the plot overlay depends on — is kept. */}
      <Box sx={{ position: 'relative', bgcolor: 'grey.50', borderBottom: '1px solid', borderColor: 'grey.A800' }}>
        {/* ---- corner readout ---- */}
        {/* In the panel's top-left, on the same 16 px edge as the band toggle and the toolbar.
            Read-only, so it lets clicks and drags through to the preview. */}
        <Stack direction="row" sx={{ position: 'absolute', top: 12, left: 16, zIndex: 1, gap: 0.75, pointerEvents: 'none' }}>
          <Box sx={BADGE}>
            <Box component="span" sx={{ display: 'flex', color: 'text.secondary' }}>
              <AppstoreOutlined />
            </Box>
            <Box component="span" sx={{ fontWeight: 600 }}>
              {plots.length}
            </Box>
            <Box component="span" sx={{ color: 'text.secondary' }}>
              plots
            </Box>
          </Box>
          {isNudged && (
            <Box sx={(theme) => ({ ...BADGE(theme), color: 'primary.main', borderColor: 'primary.light' })}>
              <Box component="span" sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: 'primary.main' }} />
              Grid nudged
            </Box>
          )}
          {found.overlapCount > 0 && (
            <Box
              component="button"
              type="button"
              onClick={() => toggleHighlight('overlap')}
              aria-pressed={highlight?.kind === 'overlap'}
              aria-label={`${found.overlapCount} plots overlap. ${highlight?.kind === 'overlap' ? 'Hide' : 'Show'} them on the preview.`}
              sx={(theme) => ({ ...BADGE_BUTTON(theme), color: 'warning.main', borderColor: 'warning.light' })}
            >
              {found.overlapCount} plots overlap
            </Box>
          )}
          {found.duplicateGroups.length > 0 && (
            <Box
              component="button"
              type="button"
              onClick={() => toggleHighlight('duplicate')}
              aria-pressed={highlight?.kind === 'duplicate'}
              aria-label={`${duplicatedLabel}. ${highlight?.kind === 'duplicate' ? 'Hide' : 'Show'} them on the preview.`}
              sx={(theme) => ({ ...BADGE_BUTTON(theme), color: 'error.main', borderColor: 'error.light' })}
            >
              {duplicatedLabel}
            </Box>
          )}
          {ambiguous.length > 0 && (
            <Box
              component="button"
              type="button"
              onClick={() => toggleHighlight('ambiguous')}
              aria-pressed={highlight?.kind === 'ambiguous'}
              aria-label={`${ambiguousLabel}: close to the halfway point between two columns. ${highlight?.kind === 'ambiguous' ? 'Hide' : 'Show'} them on the preview.`}
              sx={(theme) => ({ ...BADGE_BUTTON(theme), color: 'warning.main', borderColor: 'warning.light' })}
            >
              {ambiguousLabel}
            </Box>
          )}
          {highlight && (
            <Box
              component="button"
              type="button"
              onClick={nextHighlight}
              aria-label={`Zoom to the next ${{ overlap: 'overlapping pair', duplicate: 'duplicated plot', ambiguous: 'plot to check' }[highlight.kind]}`}
              sx={BADGE_BUTTON}
            >
              Next{highlight.step >= 0 ? ` · ${highlight.step + 1} of ${highlightItems.length}` : ''}
            </Box>
          )}
        </Stack>

        {/* ---- zoom controls ---- */}
        <Stack direction="row" sx={{ position: 'absolute', top: 12, right: 16, zIndex: 1, gap: 0.5 }}>
          <Box
            component="button"
            type="button"
            aria-label="Zoom in"
            disabled={view.zoom >= MAX_ZOOM}
            onClick={() => zoomAtCentre(ZOOM_STEP)}
            sx={BADGE_BUTTON}
          >
            +
          </Box>
          <Box
            component="button"
            type="button"
            aria-label="Zoom out"
            disabled={view.zoom <= 1}
            onClick={() => zoomAtCentre(1 / ZOOM_STEP)}
            sx={BADGE_BUTTON}
          >
            −
          </Box>
          <Box
            component="button"
            type="button"
            aria-label="Fit the whole overview"
            disabled={view.zoom <= 1}
            onClick={() => updateView(() => FIT)}
            sx={BADGE_BUTTON}
          >
            Fit
          </Box>
        </Stack>

        <Box
          ref={frameRef}
          tabIndex={disabled ? -1 : 0}
          onKeyDown={handleKeyDown}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          aria-label={`Plot grid alignment preview. Use arrow keys to nudge the grid by ${stepCm} centimetres; hold shift for ${stepCm * 10} centimetre steps. Plus and minus zoom, 0 fits the whole overview.`}
          sx={{
            position: 'relative',
            width: `min(100%, calc(72vh * ${w / h}))`,
            mx: 'auto',
            aspectRatio: `${w} / ${h}`,
            // the zoomed image is larger than the frame: nothing may spill out of the card
            overflow: 'hidden',
            cursor: view.zoom > 1 ? (dragging ? 'grabbing' : 'grab') : 'default',
            touchAction: view.zoom > 1 ? 'none' : 'auto',
            outline: 'none',
            '&:focus-visible': { boxShadow: `inset 0 0 0 2px ${theme.vars.palette.primary.main}` }
          }}
        >
          {overviewUrl ? (
            <Box
              component="img"
              src={overviewUrl}
              alt="Orthophoto overview"
              // 'fill', not 'cover': the SVG overlay stretches with
              // preserveAspectRatio="none", so any cropping here would slide the
              // plot grid off the imagery it is supposed to be measuring.
              // Zoomed, the image is zoom times the frame's size and moved by the
              // view's corner: the same window the SVG's viewBox shows.
              draggable={false}
              sx={{
                position: 'absolute',
                left: `${(-view.x / w) * view.zoom * 100}%`,
                top: `${(-view.y / h) * view.zoom * 100}%`,
                width: `${view.zoom * 100}%`,
                height: `${view.zoom * 100}%`,
                maxWidth: 'none',
                objectFit: 'fill',
                display: 'block'
              }}
            />
          ) : (
            <FootprintOnly />
          )}

          {/* ---- plot polygons ---- */}
          {/* Zoom changes the viewBox, not a CSS scale: non-scaling-stroke then
              keeps every outline the same width on screen at any zoom. */}
          <Box
            component="svg"
            viewBox={`${view.x} ${view.y} ${w / view.zoom} ${h / view.zoom}`}
            preserveAspectRatio="none"
            sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
          >
            <g transform={transform}>
              {/* Casing pass. A thin bright line vanishes over real imagery — the
                field is already green and red and busy. A dark stroke underneath
                the accent one keeps the grid legible over bright soil and dark
                canopy alike, which is the whole job of this overlay. */}
              {rings.map((plot, index) => (
                <polygon
                  key={`casing-${index}`}
                  points={ringToPoints(plot.ring)}
                  fill="none"
                  stroke="rgba(0, 0, 0, 0.65)"
                  strokeWidth={spotIndices.includes(index) ? 4.5 : 3}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              {rings.map((plot, index) => {
                const highlighted = spotIndices.includes(index);
                return (
                  <polygon
                    key={index}
                    points={ringToPoints(plot.ring)}
                    fill={highlighted ? 'rgba(140, 245, 66, 0.22)' : 'none'}
                    stroke={highlighted ? '#ffffff' : theme.vars.palette.primary.main}
                    strokeWidth={highlighted ? 2.25 : 1.5}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
              {/* overlapping, duplicated or ambiguous boxes, in red over their outline */}
              {highlighted.size > 0 &&
                rings.map((plot, index) =>
                  highlighted.has(index) ? (
                    <polygon
                      key={`issue-${index}`}
                      points={ringToPoints(plot.ring)}
                      fill="none"
                      stroke={theme.vars.palette.error.main}
                      strokeWidth={2.5}
                      vectorEffect="non-scaling-stroke"
                    />
                  ) : null
                )}
              {spotCheck &&
                spotIndices.map((index) => {
                  const plot = rings[index];
                  const [cx, cy] = ringCentroid(plot.ring);
                  // In overview pixels, so divided by the zoom to keep the label's size on screen.
                  return (
                    <text
                      key={`label-${index}`}
                      x={cx}
                      y={cy + 4 / view.zoom}
                      textAnchor="middle"
                      fill="#ffffff"
                      stroke="rgba(0,0,0,0.75)"
                      strokeWidth={3 / view.zoom}
                      paintOrder="stroke"
                      style={{ fontSize: 13 / view.zoom, fontFamily: 'ui-monospace, monospace', fontWeight: 600 }}
                    >
                      {plot.plotId}
                    </text>
                  );
                })}
              {/* Rows and columns from positions: r{row}_c{col} on each box in view, once zoomed in.
                  In overview pixels, so divided by the zoom to keep the label's size on screen. */}
              {cellLabels &&
                view.zoom >= LABEL_ZOOM &&
                rings.map((plot, index) => {
                  if (plot.row == null || plot.row === '') return null;
                  const [cx, cy] = ringCentroid(plot.ring);
                  if (!inView(cx, cy)) return null;
                  return (
                    <text
                      key={`cell-${index}`}
                      x={cx}
                      y={cy + 3.5 / view.zoom}
                      textAnchor="middle"
                      fill="#ffffff"
                      stroke="rgba(0,0,0,0.75)"
                      strokeWidth={3 / view.zoom}
                      paintOrder="stroke"
                      style={{ fontSize: 11 / view.zoom, fontFamily: 'ui-monospace, monospace', fontWeight: 600, pointerEvents: 'none' }}
                    >
                      r{plot.row}_c{plot.col}
                    </text>
                  );
                })}
            </g>
          </Box>

          {busy && (
            <Box
              sx={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                bgcolor: 'rgba(0,0,0,0.45)'
              }}
            >
              <CircularProgress size={26} />
            </Box>
          )}
        </Box>
      </Box>

      {/* ---- alignment toolbar ---- */}
      <Stack direction="row" sx={{ gap: 1.5, alignItems: 'center', flexWrap: 'wrap', px: 2, py: 1.5 }}>
        <Typography variant="caption" color="text.secondary" sx={{ minWidth: 66 }}>
          Nudge Grid
        </Typography>

        <Stack direction="row" sx={{ gap: 0.25 }}>
          {/* y grows downward in raster space, so north is negative dy on a north-up ortho */}
          {[
            { key: 'left', icon: <ArrowLeftOutlined />, onClick: () => nudge(-stepCm, 0), title: `West ${stepCm} cm` },
            { key: 'right', icon: <ArrowRightOutlined />, onClick: () => nudge(stepCm, 0), title: `East ${stepCm} cm` },
            { key: 'up', icon: <ArrowUpOutlined />, onClick: () => nudge(0, -stepCm), title: `North ${stepCm} cm` },
            { key: 'down', icon: <ArrowDownOutlined />, onClick: () => nudge(0, stepCm), title: `South ${stepCm} cm` }
          ].map((btn) => (
            <Tooltip key={btn.key} title={btn.title}>
              <span>
                <IconButton
                  size="small"
                  color="secondary"
                  aria-label={btn.title}
                  disabled={disabled}
                  onClick={btn.onClick}
                  sx={{ border: '1px solid', borderColor: 'grey.A800' }}
                >
                  {btn.icon}
                </IconButton>
              </span>
            </Tooltip>
          ))}
        </Stack>

        <Typography
          variant="caption"
          sx={{ fontFamily: 'ui-monospace, monospace', color: isNudged ? 'primary.main' : 'text.secondary', minWidth: 148 }}
        >
          dx {offset.dxCm > 0 ? '+' : ''}
          {offset.dxCm.toFixed(1)} cm · dy {offset.dyCm > 0 ? '+' : ''}
          {offset.dyCm.toFixed(1)} cm
        </Typography>

        <Divider orientation="vertical" flexItem sx={{ my: 0.5 }} />

        <Stack direction="row" sx={{ gap: 0.5, alignItems: 'center' }}>
          <Typography variant="caption" color="text.secondary">
            Rotation
          </Typography>
          <IconButton
            size="small"
            color="secondary"
            aria-label={`Rotate grid anticlockwise ${ROTATION_STEP} degrees`}
            disabled={disabled}
            onClick={() => rotate(-ROTATION_STEP)}
          >
            <ArrowLeftOutlined style={{ fontSize: '0.75rem' }} />
          </IconButton>
          <Typography variant="caption" sx={{ fontFamily: 'ui-monospace, monospace', minWidth: 46, textAlign: 'center' }}>
            {offset.rotDeg.toFixed(2)}°
          </Typography>
          <IconButton
            size="small"
            color="secondary"
            aria-label={`Rotate grid clockwise ${ROTATION_STEP} degrees`}
            disabled={disabled}
            onClick={() => rotate(ROTATION_STEP)}
          >
            <ArrowRightOutlined style={{ fontSize: '0.75rem' }} />
          </IconButton>
        </Stack>

        <Box sx={{ flex: 1 }} />

        <Typography variant="caption" color="text.secondary">
          Inset
        </Typography>
        <TextField
          select
          size="small"
          aria-label="Plot inset in centimetres"
          value={insetCm}
          disabled={disabled}
          onChange={(event) => onInsetChange(Number(event.target.value))}
          sx={{ width: 106 }}
        >
          {INSET_OPTIONS.map((cm) => (
            <MenuItem key={cm} value={cm}>
              {cm === 0 ? 'None' : `${cm} cm`}
            </MenuItem>
          ))}
        </TextField>

        <Button size="small" color="secondary" startIcon={<UndoOutlined />} disabled={disabled || !isNudged} onClick={reset}>
          Reset
        </Button>
      </Stack>

      <Box sx={{ px: 2, pb: 1.5 }}>
        <Typography variant="caption" color="text.secondary">
          Arrow keys nudge by {stepCm} cm while the preview is focused · hold Shift for {stepCm * 10} cm. The applied offset is written to
          the run manifest.
        </Typography>
        <Typography variant="caption" color="text.secondary" component="p">
          Ctrl/⌘ + scroll or pinch to zoom · drag to pan when zoomed
        </Typography>
      </Box>
    </MainCard>
  );
}

OrthoOverview.propTypes = {
  ortho: PropTypes.object.isRequired,
  plots: PropTypes.array,
  offset: PropTypes.shape({ dxCm: PropTypes.number, dyCm: PropTypes.number, rotDeg: PropTypes.number }).isRequired,
  onOffsetChange: PropTypes.func.isRequired,
  insetCm: PropTypes.number.isRequired,
  onInsetChange: PropTypes.func.isRequired,
  onComboChange: PropTypes.func,
  gridKey: PropTypes.any,
  cellLabels: PropTypes.bool,
  ambiguous: PropTypes.arrayOf(PropTypes.number),
  ambiguousRequest: PropTypes.number,
  busy: PropTypes.bool,
  disabled: PropTypes.bool
};

// ==============================|| FOOTPRINT ONLY ||============================== //

/**
 * Stands in for the image when the ortho is too large to render in the browser
 * (readOrtho's preview budget). The plot grid is still drawn over it, on the
 * ortho's exact extent, so a grid that misses the ortho entirely still shows.
 */
function FootprintOnly() {
  return (
    <Stack
      sx={{
        position: 'absolute',
        inset: 0,
        alignItems: 'center',
        justifyContent: 'center',
        bgcolor: 'grey.900',
        border: '1px dashed',
        borderColor: 'grey.700',
        px: 3
      }}
    >
      <Typography variant="body2" color="text.secondary" align="center" sx={{ maxWidth: 420 }}>
        This orthophoto is too large to draw in the browser, so the plots are shown on its outline. Its map copies are built after upload,
        and the flight’s page shows the image.
      </Typography>
    </Stack>
  );
}
