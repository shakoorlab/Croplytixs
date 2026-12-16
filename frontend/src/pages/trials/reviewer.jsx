import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';

// material-ui
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Divider from '@mui/material/Divider';
import Slider from '@mui/material/Slider';
import Tooltip from '@mui/material/Tooltip';
import LinearProgress from '@mui/material/LinearProgress';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Alert from '@mui/material/Alert';

// project imports
import { FLAG_LABELS, SHOW_AUDIT, useTrialResults } from 'api/results';
import { useFlightMap } from 'api/map';
import { useDecide } from 'api/decisions';
import { useCorrections, useSaveCorrections } from 'api/corrections';
import { processFlight } from 'api/trials';
import formatRelative from 'utils/formatRelative';
import QcChip from 'sections/trials/QcChip';
import PlotView from 'sections/trials/reviewer/PlotView';
import FieldView from 'sections/trials/reviewer/FieldView';
import { jumpTo } from 'sections/trials/reviewer/fieldGeometry';
import { formatNumber, repIsAuto, resultMapping } from 'sections/trials/plotEstimate';

// assets
import CheckOutlined from '@ant-design/icons/CheckOutlined';
import CloseOutlined from '@ant-design/icons/CloseOutlined';
import EditOutlined from '@ant-design/icons/EditOutlined';
import UndoOutlined from '@ant-design/icons/UndoOutlined';
import ClearOutlined from '@ant-design/icons/ClearOutlined';
import EyeOutlined from '@ant-design/icons/EyeOutlined';
import ReloadOutlined from '@ant-design/icons/ReloadOutlined';
import AppstoreOutlined from '@ant-design/icons/AppstoreOutlined';

const mono = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' };
const NONE = [];
const OPACITIES = [0.2, 0.4, 0.6, 0.8, 1];
// Future update: the audit sample queue is offered when SHOW_AUDIT is true (api/results.js).
const QUEUE_LABELS = {
  queue: 'needs review',
  flagged: 'flagged',
  ...(SHOW_AUDIT && { audit: 'audit sample' }),
  reviewed: 'reviewed',
  all: 'all plots'
};

const DECIDED = { accepted: 'Accepted', rejected: 'Rejected' };
// Brush widths, cm across: from a leaf's edge to a weed patch.
const BRUSH_CM = [2, 4, 6, 10, 15, 20, 30, 45, 60];
const DEFAULT_BRUSH = 3;
const WORKING = ['queued', 'running'];

const fmtArea = (cm2) => `${formatNumber(cm2)} cm²`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function queueFor(plots, mode) {
  switch (mode) {
    case 'flagged':
      return plots.filter((plot) => plot.flag);
    case 'audit':
      return plots.filter((plot) => plot.audit);
    case 'reviewed':
      return plots.filter((plot) => plot.qc === 'accepted' || plot.qc === 'rejected');
    case 'all':
      return plots;
    default:
      return plots.filter((plot) => plot.qc === 'pending');
  }
}

function Key({ children }) {
  return (
    <Box
      component="kbd"
      sx={{
        ...mono,
        fontSize: '0.7rem',
        px: 0.6,
        py: 0.1,
        borderRadius: 0.5,
        border: '1px solid',
        borderColor: 'grey.300',
        bgcolor: 'grey.100',
        color: 'text.primary',
        lineHeight: 1.4
      }}
    >
      {children}
    </Box>
  );
}

function Readout({ label, value, hint, hintColor = 'text.secondary', big = false }) {
  return (
    <Stack sx={{ gap: 0.25 }}>
      <Typography variant="caption" color="text.secondary">
        {label}
      </Typography>
      <Typography variant={big ? 'h2' : 'h5'} sx={{ ...mono, lineHeight: 1.1 }}>
        {value}
      </Typography>
      {hint && (
        <Typography variant="caption" color={hintColor}>
          {hint}
        </Typography>
      )}
    </Stack>
  );
}

// ==============================|| TRIALS - REVIEWER (immersive) ||============================== //

/**
 * Full-screen, keyboard-first. The single highest-leverage screen in the
 * product, per the UX framing: a breeder checks each flagged plot's number
 * against its picture, accepts or rejects it, or fixes the canopy with the brush.
 *
 * The picture comes from the flight's map files in the bucket (PlotView, through
 * signed links). Accept and Reject are stored by the API (api/decisions.js).
 * Brush strokes are stored per plot (api/corrections.js) and show at once, but
 * the numbers only change when the flight runs again: Recompute measures every
 * plot with the strokes, as a new version, reusing the canopy map.
 */
export default function Reviewer() {
  const { trialId } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();

  const { trial, flights, anchorId, isLoading, error, mutate: refreshFlights } = useTrialResults(trialId);
  const decide = useDecide(trialId);
  const [saveError, setSaveError] = useState(null);
  // What this browser decided and corrected since entering, for the closing tally.
  const [session, setSession] = useState({});
  const [sessionEdits, setSessionEdits] = useState({});

  const flightId = params.get('flight') || anchorId;
  // An old link to the audit sample opens the Needs review queue while the sample is hidden.
  const asked = params.get('queue') || 'queue';
  const mode = asked === 'audit' && !SHOW_AUDIT ? 'queue' : asked;
  // Only once its plots have arrived: the queue below is frozen the first time
  // there is a flight, so freezing it before the plots load would leave it empty.
  // A flight being recomputed keeps its current result until the new one is in.
  const flight = flights.find((candidate) => candidate.id === flightId && candidate.results) || null;
  const plots = flight?.results?.plots || NONE;
  const plotsById = useMemo(() => Object.fromEntries(plots.map((plot) => [plot.plotId, plot])), [plots]);
  const mapQuery = useFlightMap(trialId, flight?.id, flight?.results?.version);
  const links = mapQuery.data;
  const corrections = useCorrections(trialId, flight?.id, flight?.results?.version);
  const saveCorrections = useSaveCorrections(trialId, flight?.id, flight?.results?.version);
  const pendingPlots = useMemo(() => new Set(corrections.pending), [corrections.pending]);

  // ---- queue: frozen on entry so accepting a plot does not pull the rug ----
  const [queue, setQueue] = useState(null);
  const [index, setIndex] = useState(0);
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (queue || !flight) return;
    const ids = queueFor(plots, mode).map((plot) => plot.plotId);
    const requested = params.get('plot');
    if (requested && plotsById[requested] && !ids.includes(requested)) ids.unshift(requested);
    setQueue(ids);
    setIndex(Math.max(ids.indexOf(requested), 0));
  }, [queue, flight, plots, mode, params, plotsById]);

  // ---- view and brush ----
  const [showMask, setShowMask] = useState(true);
  const [opacity, setOpacity] = useState(0.6);
  const [tool, setTool] = useState(null); // 'add' | 'erase' | null: the brush is down
  const [brushIndex, setBrushIndex] = useState(DEFAULT_BRUSH);
  const [starting, setStarting] = useState(false);
  // The whole field over the plot view: while it is open the brush and the plot keys rest.
  const [fullView, setFullView] = useState(false);
  const fullViewButtonRef = useRef(null);

  const current = queue && !done ? plotsById[queue[index]] : null;
  const nextPlot = queue && !done && index < queue.length - 1 ? plotsById[queue[index + 1]] : null;
  // Results made before plots carried their box and label can't be drawn.
  const drawable = Boolean(links?.result?.plotBoxes && current?.box && current?.label != null);
  const strokes = useMemo(
    () => (current && corrections.plots.find((plot) => plot.plotId === current.plotId)?.strokes) || NONE,
    [current, corrections.plots]
  );
  const strokesPending = Boolean(current && pendingPlots.has(current.plotId));

  // ---- the flight's runs ----
  const run = flight?.processing || {};
  const working = WORKING.includes(run.state);
  const runFailed = run.state === 'failed' && (run.version || 0) > (flight?.results?.version || 0);

  const canFullView = Boolean(links?.view?.url);
  const closeFullView = useCallback(() => {
    setFullView(false);
    fullViewButtonRef.current?.focus();
  }, []);
  // A plot picked on the field: its place in the queue, or a place right after this one.
  const pickPlot = useCallback(
    (plotId) => {
      if (!queue) return;
      const next = jumpTo(queue, index, plotId);
      if (next.queue !== queue) setQueue(next.queue);
      setIndex(next.index);
      setDone(false);
      closeFullView();
    },
    [queue, index, closeFullView]
  );

  const exit = useCallback(() => navigate(`/trials/${trialId}/review?flight=${flightId || ''}`), [navigate, trialId, flightId]);

  const advance = useCallback(() => {
    if (!queue) return;
    if (index < queue.length - 1) setIndex(index + 1);
    else setDone(true);
  }, [queue, index]);

  // Saved in the background: the plot shows its new status at once and the
  // queue moves on; a failed save puts the plot back and says so.
  const commit = useCallback(
    (decision) => {
      if (!current || !flight) return;
      const plot = current;
      setSaveError(null);
      setSession((value) => ({ ...value, [plot.plotId]: decision }));
      decide(flight, plot, decision).catch((err) => {
        setSaveError(`Couldn’t save plot ${plot.plotId}: ${err.message}`);
        setSession((value) => {
          const next = { ...value };
          delete next[plot.plotId];
          return next;
        });
      });
      if (decision) advance();
    },
    [current, flight, decide, advance]
  );
  const accept = useCallback(() => commit('accepted'), [commit]);
  const reject = useCallback(() => commit('rejected'), [commit]);
  const clearDecision = useCallback(() => {
    if (current?.decision && !current.decision.stale && current.decision.source !== 'correction') commit(null);
  }, [current, commit]);

  // Strokes are saved as they are drawn; the picture shows them at once.
  const saveStrokes = useCallback(
    (plotId, next) => {
      setSaveError(null);
      setSessionEdits((value) => ({ ...value, [plotId]: next.length > 0 }));
      saveCorrections(plotId, next).catch((err) => setSaveError(`Couldn’t save the brush strokes on plot ${plotId}: ${err.message}`));
    },
    [saveCorrections]
  );
  const addStroke = useCallback(
    (stroke) => {
      if (current) saveStrokes(current.plotId, [...strokes, stroke]);
    },
    [current, strokes, saveStrokes]
  );
  const undoStroke = useCallback(() => {
    if (current && strokes.length) saveStrokes(current.plotId, strokes.slice(0, -1));
  }, [current, strokes, saveStrokes]);
  const clearStrokes = useCallback(() => {
    if (current && strokes.length) saveStrokes(current.plotId, []);
  }, [current, strokes, saveStrokes]);

  // A run like any other: every plot measured again, with every plot's strokes.
  const recompute = useCallback(() => {
    if (!flight || working || starting) return;
    setSaveError(null);
    setStarting(true);
    processFlight(trialId, flight.id, { modelId: flight.result?.modelId || null })
      .then(() => refreshFlights())
      .catch((err) => setSaveError(`Couldn’t start the recompute: ${err.message}`))
      .finally(() => setStarting(false));
  }, [trialId, flight, working, starting, refreshFlights]);

  // ---- keyboard contract ----
  useEffect(() => {
    const typing = (event) => ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target?.tagName);
    const onKeyDown = (event) => {
      if (typing(event)) return;
      const key = event.key;
      if (key === 'Escape') {
        if (fullView) closeFullView();
        else if (tool) setTool(null);
        else exit();
      } else if (fullView) {
        // Only F and Esc while the field is open: the plot keys, ⌘Z included, rest.
        if (!(event.metaKey || event.ctrlKey || event.altKey) && (key === 'f' || key === 'F')) closeFullView();
      } else if ((event.metaKey || event.ctrlKey) && key.toLowerCase() === 'z') {
        event.preventDefault();
        undoStroke();
      } else if (event.metaKey || event.ctrlKey || event.altKey) {
        // leave the browser's own shortcuts alone
      } else if (key === 'f' || key === 'F') {
        if (canFullView) setFullView(true);
      } else if (key === 'ArrowRight') {
        if (queue && index < queue.length - 1) setIndex(index + 1);
      } else if (key === 'ArrowLeft') {
        if (index > 0) {
          setDone(false);
          setIndex(index - 1);
        }
      } else if (key === ' ') {
        event.preventDefault();
        setShowMask(false);
      } else if (key === 'a' || key === 'A') {
        accept();
      } else if (key === 'r' || key === 'R') {
        reject();
      } else if (key === 'u' || key === 'U') {
        clearDecision();
      } else if (key === 'e' || key === 'E') {
        setTool((value) => (value === 'add' ? null : 'add'));
      } else if (key === 'x' || key === 'X') {
        setTool((value) => (value === 'erase' ? null : 'erase'));
      } else if (key === '[') {
        setBrushIndex((value) => Math.max(0, value - 1));
      } else if (key === ']') {
        setBrushIndex((value) => Math.min(BRUSH_CM.length - 1, value + 1));
      } else if (key >= '1' && key <= '5') {
        setOpacity(OPACITIES[Number(key) - 1]);
      }
    };
    const onKeyUp = (event) => {
      if (event.key === ' ') setShowMask(true);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [exit, queue, index, tool, fullView, canFullView, closeFullView, undoStroke, accept, reject, clearDecision]);

  // ---- session tally (what this browser did since entering) ----
  const tally = useMemo(() => {
    const decisions = Object.values(session);
    return {
      accepted: decisions.filter((decision) => decision === 'accepted').length,
      rejected: decisions.filter((decision) => decision === 'rejected').length,
      corrected: Object.values(sessionEdits).filter(Boolean).length
    };
  }, [session, sessionEdits]);

  // ---------------------------------------------------------------------------

  const shell = (children) => (
    <Box
      sx={{
        position: 'fixed',
        inset: 0,
        bgcolor: 'background.default',
        color: 'text.primary',
        display: 'flex',
        flexDirection: 'column',
        zIndex: 1300,
        userSelect: 'none'
      }}
    >
      {children}
    </Box>
  );

  if ((isLoading && !queue) || (!queue && !error && flight)) {
    return shell(
      <Stack sx={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2 }}>
        <LinearProgress sx={{ width: 240, height: 2 }} />
        <Typography variant="caption" color="text.secondary">
          Loading plots…
        </Typography>
      </Stack>
    );
  }

  if (error || !flight) {
    return shell(
      <Stack sx={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2, p: 3 }}>
        <Alert severity={error ? 'error' : 'warning'} variant="outlined">
          {error ? `Could not load results — ${error.message}` : 'That flight has no results to review yet.'}
        </Alert>
        <Button variant="outlined" color="secondary" onClick={exit}>
          Back to Review
        </Button>
      </Stack>
    );
  }

  const nextVersion = (flight.resultCount || flight.results.version) + 1;
  // Recomputing, a recompute that failed, or strokes the numbers don't include yet.
  const runBanner = working ? (
    <Alert severity="info" variant="outlined" icon={false} sx={{ alignSelf: 'stretch', '& .MuiAlert-message': { width: '100%' } }}>
      <Stack sx={{ gap: 1 }}>
        <Typography variant="body2">
          Recomputing as version {run.version}
          {run.stage ? ` · ${run.stage}` : ''}. The numbers here are version {flight.results.version}’s until it finishes; strokes you draw
          now go into the next run.
        </Typography>
        <LinearProgress variant={flight.progress ? 'determinate' : 'indeterminate'} value={flight.progress || 0} sx={{ height: 3 }} />
      </Stack>
    </Alert>
  ) : runFailed ? (
    <Alert
      severity="error"
      variant="outlined"
      sx={{ alignSelf: 'stretch' }}
      action={
        <Button color="inherit" size="small" onClick={recompute} disabled={starting}>
          Try again
        </Button>
      }
    >
      The recompute didn’t finish — {flight.error || run.error || 'the job’s logs have the details'}. The numbers here are still version{' '}
      {flight.results.version}’s.
    </Alert>
  ) : corrections.pending.length > 0 ? (
    <Alert
      severity="warning"
      variant="outlined"
      sx={{ alignSelf: 'stretch', alignItems: 'center' }}
      action={
        <Button variant="contained" size="small" startIcon={<ReloadOutlined />} onClick={recompute} disabled={starting}>
          Recompute
        </Button>
      }
    >
      {plural(corrections.pending.length, 'plot has', 'plots have')} brush corrections the numbers don’t include yet. Recompute measures
      every plot again with them, as version {nextVersion}; it reuses the canopy map, so it takes about a minute.
    </Alert>
  ) : null;

  return shell(
    <>
      {/* ---- top bar ---- */}
      <Stack
        direction="row"
        sx={{
          alignItems: 'center',
          gap: 2,
          px: 2.5,
          py: 1.25,
          borderBottom: '1px solid',
          borderColor: 'divider',
          bgcolor: 'background.paper'
        }}
      >
        <Chip size="small" label={`Reviewing ${QUEUE_LABELS[mode] || mode}`} sx={{ bgcolor: 'warning.lighter', color: 'warning.main' }} />
        <Typography variant="subtitle1" sx={mono}>
          {done ? queue.length : index + 1} of {queue.length}
        </Typography>
        <Typography variant="body2" color="text.secondary" noWrap>
          {trial?.name} · {flight.flightDate} · {flight.model} · result v{flight.results.version}
        </Typography>
        <Box sx={{ flex: 1 }} />
        {canFullView && (
          <Button
            ref={fullViewButtonRef}
            size="small"
            variant={fullView ? 'contained' : 'outlined'}
            color="secondary"
            startIcon={<AppstoreOutlined />}
            onClick={() => (fullView ? closeFullView() : setFullView(true))}
            aria-label="Full view of the field"
            aria-pressed={fullView}
          >
            Full view <Box sx={{ ml: 1 }}>{<Key>F</Key>}</Box>
          </Button>
        )}
        <Typography variant="caption" color="text.secondary">
          <Key>Esc</Key> to exit
        </Typography>
        <Button size="small" variant="outlined" color="secondary" onClick={exit}>
          Exit
        </Button>
      </Stack>

      {/* ---- body ---- */}
      <Box sx={{ flex: 1, display: 'flex', minHeight: 0, position: 'relative' }}>
        {/* queue */}
        <Stack sx={{ width: 200, borderRight: '1px solid', borderColor: 'divider', overflowY: 'auto', bgcolor: 'background.paper' }}>
          {queue.map((id, i) => {
            const plot = plotsById[id];
            const active = !done && i === index;
            let glyph = '·';
            let glyphColor = 'text.disabled';
            let glyphTitle = '';
            if (pendingPlots.has(id)) {
              glyph = '✎';
              glyphColor = 'warning.main';
              glyphTitle = 'Brush strokes not measured yet';
            } else if (plot?.qc === 'accepted') {
              glyph = plot.decision?.edited ? '✎' : '✓';
              glyphColor = 'success.main';
              glyphTitle = plot.decision?.edited ? 'Corrected' : 'Accepted';
            } else if (plot?.qc === 'rejected') {
              glyph = '✕';
              glyphColor = 'error.main';
              glyphTitle = 'Rejected';
            }
            return (
              <Stack
                key={id}
                direction="row"
                onClick={() => {
                  setDone(false);
                  setIndex(i);
                }}
                sx={{
                  px: 2,
                  py: 0.75,
                  gap: 1,
                  alignItems: 'center',
                  cursor: 'pointer',
                  borderLeft: '2px solid',
                  borderColor: active ? 'primary.main' : 'transparent',
                  bgcolor: active ? 'primary.lighter' : 'transparent',
                  '&:hover': { bgcolor: active ? 'primary.lighter' : 'action.hover' }
                }}
              >
                <Typography variant="body2" sx={{ ...mono, color: active ? 'primary.main' : 'text.primary', flex: 1 }}>
                  {id}
                </Typography>
                <Typography variant="caption" color="text.secondary" noWrap>
                  {plot?.flag ? 'Flag' : plot?.audit ? 'Audit' : ''}
                </Typography>
                <Typography variant="body2" title={glyphTitle} sx={{ color: glyphColor, width: 14, textAlign: 'center' }}>
                  {glyph}
                </Typography>
              </Stack>
            );
          })}
        </Stack>

        {/* canvas */}
        {/* Hidden, not unmounted, under the full view: the plot's picture stays loaded. */}
        <Stack sx={{ flex: 1, minWidth: 0, alignItems: 'center', p: 2.5, gap: 2, overflow: 'auto', display: fullView ? 'none' : 'flex' }}>
          {/* Here rather than in the panel: the panel is gone once the queue is done,
              and the last plot's save can still fail. */}
          {saveError && (
            <Alert severity="error" variant="outlined" role="alert" onClose={() => setSaveError(null)} sx={{ alignSelf: 'stretch' }}>
              {saveError}
            </Alert>
          )}
          {runBanner}
          {done ? (
            <Stack sx={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 1.5, textAlign: 'center' }}>
              <Box sx={{ fontSize: '2.5rem', color: 'success.main', display: 'flex' }}>
                <CheckOutlined />
              </Box>
              <Typography variant="h3">Queue complete</Typography>
              <Typography variant="body1" color="text.secondary">
                {tally.accepted} accepted · {tally.rejected} rejected
                {tally.corrected ? ` · ${tally.corrected} corrected` : ''} in this session
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ maxWidth: 440 }}>
                Saved for everyone on this trial. The trait series for {flight.flightDate} leaves out the rejected plots, and the CSV marks
                each plot’s review.
                {corrections.pending.length > 0 && !working ? ' Recompute to measure the corrected plots with your strokes.' : ''}
              </Typography>
              <Stack direction="row" sx={{ gap: 1.5, mt: 1 }}>
                <Button variant="contained" onClick={exit}>
                  Back to Review
                </Button>
                <Button variant="outlined" color="secondary" onClick={() => navigate(`/trials/${trialId}/traits`)}>
                  Open Traits
                </Button>
              </Stack>
            </Stack>
          ) : (
            <>
              {drawable && (
                <Stack direction="row" sx={{ gap: 1.5, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center' }}>
                  <Tooltip title="Hold space to see the photo without the overlay">
                    <Chip
                      size="small"
                      icon={<EyeOutlined />}
                      label={showMask ? 'Overlay' : 'Original'}
                      onClick={() => setShowMask((value) => !value)}
                      sx={{ bgcolor: showMask ? 'primary.lighter' : 'grey.100', color: showMask ? 'primary.main' : 'text.secondary' }}
                    />
                  </Tooltip>
                  <ToggleButtonGroup
                    exclusive
                    size="small"
                    value={tool}
                    onChange={(event, value) => setTool(value)}
                    aria-label="Brush"
                    sx={{
                      '& .MuiToggleButton-root.Mui-selected': {
                        color: 'primary.main',
                        bgcolor: 'primary.lighter',
                        borderColor: 'primary.light'
                      }
                    }}
                  >
                    <ToggleButton value="add" aria-label="Add canopy">
                      <EditOutlined style={{ marginRight: 6 }} /> Add canopy <Box sx={{ ml: 0.75 }}>{<Key>E</Key>}</Box>
                    </ToggleButton>
                    <ToggleButton value="erase" aria-label="Erase canopy">
                      <ClearOutlined style={{ marginRight: 6 }} /> Erase <Box sx={{ ml: 0.75 }}>{<Key>X</Key>}</Box>
                    </ToggleButton>
                  </ToggleButtonGroup>
                  <Stack direction="row" sx={{ alignItems: 'center', gap: 1, width: 200 }}>
                    <Typography variant="caption" color="text.secondary" sx={{ ...mono, width: 40 }}>
                      {BRUSH_CM[brushIndex]} cm
                    </Typography>
                    <Slider
                      size="small"
                      min={0}
                      max={BRUSH_CM.length - 1}
                      step={1}
                      value={brushIndex}
                      onChange={(event, value) => setBrushIndex(value)}
                      aria-label="Brush width"
                      getAriaValueText={(value) => `${BRUSH_CM[value]} cm`}
                      sx={{ flex: 1 }}
                    />
                    <Key>[</Key>
                    <Key>]</Key>
                  </Stack>
                  <Button size="small" color="secondary" startIcon={<UndoOutlined />} onClick={undoStroke} disabled={!strokes.length}>
                    Undo stroke
                  </Button>
                  <Stack direction="row" sx={{ alignItems: 'center', gap: 0.5 }}>
                    <Typography variant="caption" color="text.secondary" sx={{ mr: 0.5 }}>
                      Opacity
                    </Typography>
                    {OPACITIES.map((value, i) => (
                      <Box
                        key={value}
                        onClick={() => setOpacity(value)}
                        sx={{
                          ...mono,
                          fontSize: '0.7rem',
                          width: 22,
                          height: 22,
                          display: 'grid',
                          placeItems: 'center',
                          borderRadius: 0.5,
                          cursor: 'pointer',
                          border: '1px solid',
                          borderColor: opacity === value ? 'primary.main' : 'grey.300',
                          color: opacity === value ? 'primary.main' : 'text.secondary'
                        }}
                      >
                        {i + 1}
                      </Box>
                    ))}
                  </Stack>
                </Stack>
              )}

              {drawable ? (
                <PlotView
                  links={links}
                  plot={current}
                  nextPlot={nextPlot}
                  plots={plots}
                  showMask={showMask}
                  opacity={opacity}
                  corrections={corrections.plots}
                  tool={fullView ? null : tool}
                  brushM={BRUSH_CM[brushIndex] / 100}
                  onStroke={addStroke}
                />
              ) : (
                <Stack sx={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2, textAlign: 'center', maxWidth: 520 }}>
                  {mapQuery.error ? (
                    <Alert severity="error" variant="outlined" sx={{ textAlign: 'left' }}>
                      Couldn’t get links to the map files — {mapQuery.error.message}
                    </Alert>
                  ) : !links ? (
                    <>
                      <LinearProgress sx={{ width: 200, height: 2 }} />
                      <Typography variant="caption" color="text.secondary">
                        Getting the map files…
                      </Typography>
                    </>
                  ) : (
                    <>
                      <Alert severity="info" variant="outlined" sx={{ textAlign: 'left' }}>
                        This result was made before plots could be drawn. Run it again from the flight’s page to add their pictures: it
                        reuses the canopy map, so it takes about a minute.
                      </Alert>
                      <Button variant="outlined" color="secondary" onClick={() => navigate(`/trials/${trialId}/flights/${flight.id}`)}>
                        Open the flight’s page
                      </Button>
                    </>
                  )}
                </Stack>
              )}
            </>
          )}
        </Stack>

        {fullView && (
          // On a small screen the field covers the queue and the panel too.
          <Box sx={{ display: 'flex', flex: 1, minWidth: 0, position: { xs: 'absolute', md: 'static' }, inset: 0, zIndex: 1 }}>
            <FieldView
              flightId={flight.id}
              version={flight.results.version}
              viewUrl={links.view.url}
              plots={plots}
              outlines={Boolean(links.result?.plotBoxes)}
              currentId={current?.plotId ?? null}
              onPick={pickPlot}
              onClose={closeFullView}
            />
          </Box>
        )}

        {/* panel */}
        {current && (
          <Stack
            sx={{
              width: 320,
              borderLeft: '1px solid',
              borderColor: 'divider',
              p: 2.5,
              gap: 2,
              overflowY: 'auto',
              bgcolor: 'background.paper'
            }}
          >
            <Stack sx={{ gap: 0.5 }}>
              <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
                <Typography variant="h3" sx={mono}>
                  {current.plotId}
                </Typography>
                <QcChip qc={current.qc} edited={current.decision?.edited} audit={current.audit} />
              </Stack>
              <Typography variant="caption" color="text.secondary">
                G{current.genotype ?? '—'} · rep {current.rep ?? '—'}
                {repIsAuto(resultMapping(flight.results, flight)) && current.rep != null ? ' (auto)' : ''} · r{current.row} c{current.col} ·{' '}
                {flight.flightDate} · {flight.model}
              </Typography>
              <Typography variant="caption" sx={{ color: current.flag ? 'warning.main' : 'text.secondary' }}>
                {current.flag ? FLAG_LABELS[current.flag] : current.audit ? 'Audit sample — the model was confident here' : 'Auto-passed'} ·
                confidence {current.confidence.toFixed(2)}
              </Typography>
            </Stack>

            <Readout
              label="Cover in box"
              big
              value={`${current.cover.toFixed(1)} %`}
              hint={
                strokesPending
                  ? 'Your brush strokes aren’t in this number yet: recompute'
                  : current.corrected
                    ? 'Measured with your brush corrections'
                    : 'Model output, unedited'
              }
              hintColor={strokesPending ? 'warning.main' : 'text.secondary'}
            />
            <Stack direction="row" sx={{ gap: 3 }}>
              <Readout label="Canopy area" value={fmtArea(current.areaCm2)} hint="Including canopy past the box" />
              <Readout label="Plot box" value={`${current.boxAreaM2.toFixed(2)} m²`} />
            </Stack>

            <Divider />

            {current.decision && (
              <Stack sx={{ gap: 0.75, alignItems: 'flex-start' }}>
                <Typography variant="body2" color={current.decision.stale ? 'warning.main' : 'text.secondary'}>
                  {current.decision.stale
                    ? `${DECIDED[current.decision.decision]} on version ${current.decision.version}; the numbers have changed since, so it needs a fresh look.`
                    : `${current.decision.source === 'correction' ? 'Corrected' : DECIDED[current.decision.decision]}${
                        current.decision.by ? ` by ${current.decision.by}` : ''
                      } · ${current.decision.saving ? 'saving…' : formatRelative(current.decision.at)}`}
                </Typography>
                {!current.decision.stale && current.decision.source !== 'correction' && (
                  <Button
                    size="small"
                    color="secondary"
                    startIcon={<UndoOutlined />}
                    onClick={clearDecision}
                    disabled={current.decision.saving || fullView}
                  >
                    Clear decision <Box sx={{ ml: 1 }}>{<Key>U</Key>}</Box>
                  </Button>
                )}
              </Stack>
            )}

            {drawable && (
              <Stack sx={{ gap: 0.75, alignItems: 'flex-start' }}>
                <Typography variant="body2" color={strokesPending ? 'warning.main' : 'text.secondary'}>
                  {strokes.length
                    ? `${plural(strokes.length, 'brush stroke', 'brush strokes')} on this plot · ${
                        strokesPending ? 'not measured yet' : 'measured in this version'
                      }`
                    : strokesPending
                      ? 'Strokes cleared · recompute to measure the plot without them'
                      : 'Wrong canopy? Paint it: E adds this plot’s canopy, X erases canopy that isn’t there.'}
                </Typography>
                {strokes.length > 0 && (
                  <Stack direction="row" sx={{ gap: 1 }}>
                    <Button size="small" color="secondary" startIcon={<UndoOutlined />} onClick={undoStroke} disabled={fullView}>
                      Undo stroke <Box sx={{ ml: 1 }}>{<Key>⌘Z</Key>}</Box>
                    </Button>
                    <Button size="small" color="secondary" startIcon={<ClearOutlined />} onClick={clearStrokes} disabled={fullView}>
                      Clear strokes
                    </Button>
                  </Stack>
                )}
              </Stack>
            )}

            <Button variant="contained" size="large" startIcon={<CheckOutlined />} onClick={accept} disabled={fullView} fullWidth>
              Accept <Box sx={{ ml: 1 }}>{<Key>A</Key>}</Box>
            </Button>
            <Button variant="outlined" color="error" startIcon={<CloseOutlined />} onClick={reject} disabled={fullView} fullWidth>
              Reject <Box sx={{ ml: 1 }}>{<Key>R</Key>}</Box>
            </Button>
            <Typography variant="caption" color="text.secondary" align="center">
              Either moves to the next plot. Rejecting leaves the plot out of the trait series and marks it in the CSV. A plot you paint
              counts as corrected once it is recomputed.
            </Typography>
          </Stack>
        )}
      </Box>

      {/* ---- keyboard contract ---- */}
      <Stack
        direction="row"
        sx={{
          px: 2.5,
          py: 0.75,
          gap: 1.5,
          alignItems: 'center',
          borderTop: '1px solid',
          borderColor: 'divider',
          flexWrap: 'wrap',
          bgcolor: 'background.paper'
        }}
      >
        {KEYS.filter(([key]) =>
          fullView
            ? FULL_VIEW_KEYS.includes(key)
            : key === 'F'
              ? canFullView
              : VIEW_KEYS.includes(key) || (drawable && !VIEW_KEYS.includes(key))
        ).map(([key, label]) => (
          <Typography key={key} variant="caption" color="text.secondary" sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
            <Key>{key}</Key> {key === 'Esc' && fullView ? 'close full view' : key === 'Esc' && tool ? 'put the brush down' : label}
          </Typography>
        ))}
      </Stack>
    </>
  );
}

// The keyboard contract, shown along the bottom: only the keys that do something
// now. Stepping, deciding and exiting always; the picture and brush keys once
// the plot is drawn; F once the map links are in. With the full view open, only
// F and Esc.
const VIEW_KEYS = ['→ ←', 'A', 'R', 'U', 'Esc'];
const FULL_VIEW_KEYS = ['F', 'Esc'];
const KEYS = [
  ['→ ←', 'next / prev'],
  ['space', 'hold original'],
  ['A', 'accept'],
  ['R', 'reject'],
  ['U', 'clear decision'],
  ['E', 'add canopy'],
  ['X', 'erase'],
  ['[ ]', 'brush width'],
  ['⌘Z', 'undo stroke'],
  ['1–5', 'opacity'],
  ['F', 'full view'],
  ['Esc', 'exit']
];
