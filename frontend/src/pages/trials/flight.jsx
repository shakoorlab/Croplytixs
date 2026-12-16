import PropTypes from 'prop-types';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

// material-ui
import Box from '@mui/material/Box';
import Grid from '@mui/material/Grid';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import Alert from '@mui/material/Alert';
import LinearProgress from '@mui/material/LinearProgress';
import OutlinedInput from '@mui/material/OutlinedInput';
import InputAdornment from '@mui/material/InputAdornment';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';

// project imports
import PageHeader from 'components/PageHeader';
import StatTile from 'components/StatTile';
import TrialTabs from 'sections/trials/TrialTabs';
import QcChip from 'sections/trials/QcChip';
import FlightSummary from 'sections/trials/FlightSummary';
import FlightProgress from 'sections/trials/FlightProgress';
import FlightProcessing, { FieldOverlay, useOverlayUrl } from 'sections/trials/FlightProcessing';
import { plotName } from 'sections/trials/reviewer/fieldGeometry';
import FlightDeleteAction from 'sections/trials/FlightDeleteAction';
import FieldExpandedView from 'sections/trials/FieldExpandedView';
import PlotDetailsBar from 'sections/trials/PlotDetailsBar';
import FieldMapNotice from 'sections/trials/FieldMapNotice';
import { compareFieldMap } from 'sections/trials/flight-setup/fieldMap';
import { stepPlot } from 'sections/trials/overlayGeometry';
import { arrowStep, scrollWithin } from 'sections/trials/plotSteps';
import { NESTED_PANEL_FRAMED } from 'sections/trials/surfaces';
import { useFlight, useFlightResults, useRoster, useTrial } from 'api/trials';
import { dayOf, firstFlightDate } from 'api/traits';
import { sourceLabel } from 'sections/trials/RunsTable';
import formatRelative from 'utils/formatRelative';
import { useLocalStorage } from 'hooks/useLocalStorage';
import {
  formatCm2,
  formatM2,
  formatNumber,
  formatRep,
  gridNumber,
  repLabel,
  resultMapping,
  sortByGrid
} from 'sections/trials/plotEstimate';

// assets
import SearchOutlined from '@ant-design/icons/SearchOutlined';
import PlayCircleOutlined from '@ant-design/icons/PlayCircleOutlined';
import ArrowLeftOutlined from '@ant-design/icons/ArrowLeftOutlined';

const mono = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.8125rem' };
const cell = { ...mono, whiteSpace: 'nowrap' };
const NONE = [];

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'flagged', label: 'Flagged' },
  { key: 'edited', label: 'Corrected' },
  { key: 'rejected', label: 'Rejected' }
];

// The plot table's two layouts: the canopy estimate (as the CSV has it) or every measure.
const VIEWS = [
  { key: 'estimate', label: 'Canopy estimate' },
  { key: 'detailed', label: 'Detailed' }
];
const VIEW_KEY = 'croplytix-plot-table-view';

const TOGGLE_SX = {
  '& .MuiToggleButton-root.Mui-selected': {
    color: 'primary.main',
    bgcolor: 'primary.lighter',
    borderColor: 'primary.light'
  }
};

// ---- the plot table's cells: shared by the table and the plot details row, so both read the same ----

/** The Canopy estimate layout's header cells. */
function EstimateHeader({ repHeader }) {
  return (
    <>
      <TableCell align="right">Row</TableCell>
      <TableCell align="right">Column</TableCell>
      <TableCell>Genotype</TableCell>
      <TableCell align="right">{repHeader}</TableCell>
      <TableCell align="right">Canopy (cm²)</TableCell>
      <TableCell align="right">Canopy (m²)</TableCell>
      <TableCell>Review</TableCell>
    </>
  );
}

/** One plot's cells in the Canopy estimate layout. */
function EstimateCells({ plot }) {
  return (
    <>
      <TableCell sx={cell} align="right">
        {gridNumber(plot.row) ?? '—'}
      </TableCell>
      <TableCell sx={cell} align="right">
        {gridNumber(plot.col) ?? '—'}
      </TableCell>
      <TableCell sx={mono}>{plot.genotype ?? '—'}</TableCell>
      <TableCell sx={cell} align="right">
        {formatRep(plot.rep)}
      </TableCell>
      <TableCell sx={cell} align="right">
        {formatCm2(plot.areaCm2)}
      </TableCell>
      <TableCell sx={cell} align="right">
        {formatM2(plot.areaM2)}
      </TableCell>
      <TableCell>
        <QcChip qc={plot.qc} edited={plot.decision?.edited} audit={plot.audit} />
      </TableCell>
    </>
  );
}

/** The Detailed layout's header cells. */
function DetailedHeader({ repHeader }) {
  return (
    <>
      <TableCell>Plot</TableCell>
      <TableCell>Genotype</TableCell>
      <TableCell align="right">{repHeader}</TableCell>
      <TableCell align="right">Cover in box</TableCell>
      <TableCell align="right">Canopy</TableCell>
      <TableCell align="right">Past the box</TableCell>
      <TableCell align="right">Confidence</TableCell>
      <TableCell>QC</TableCell>
      <TableCell>Flag</TableCell>
    </>
  );
}

/** One plot's cells in the Detailed layout. */
function DetailedCells({ plot }) {
  return (
    <>
      <TableCell sx={{ ...cell, fontWeight: 600 }}>
        {plot.plotId}
        {plot.row != null && (
          <Typography component="span" variant="caption" color="text.secondary" sx={{ ml: 1 }}>
            r{plot.row} c{plot.col}
          </Typography>
        )}
      </TableCell>
      <TableCell sx={mono}>{plot.genotype ?? '—'}</TableCell>
      <TableCell sx={mono} align="right">
        {plot.rep ?? '—'}
      </TableCell>
      <TableCell sx={cell} align="right">
        {plot.cover.toFixed(1)}%
      </TableCell>
      <TableCell sx={cell} align="right" title={`${formatNumber(plot.areaCm2)} cm²`}>
        {plot.areaM2.toFixed(3)} m²
      </TableCell>
      <TableCell sx={cell} align="right">
        {plot.gainM2 > 0.0005 ? `+${plot.gainM2.toFixed(3)} m²` : '—'}
      </TableCell>
      <TableCell sx={mono} align="right">
        <Box component="span" sx={{ color: plot.confidence < 0.6 ? 'warning.main' : 'text.primary' }}>
          {plot.confidence.toFixed(2)}
        </Box>
      </TableCell>
      <TableCell>
        <QcChip qc={plot.qc} edited={plot.decision?.edited} audit={plot.audit} />
      </TableCell>
      <TableCell>
        <Typography variant="caption" color={plot.flag ? 'warning.main' : 'text.disabled'}>
          {plot.flagLabel || '—'}
        </Typography>
      </TableCell>
    </>
  );
}

EstimateHeader.propTypes = { repHeader: PropTypes.node };
EstimateCells.propTypes = { plot: PropTypes.object.isRequired };
DetailedHeader.propTypes = { repHeader: PropTypes.node };
DetailedCells.propTypes = { plot: PropTypes.object.isRequired };

// ==============================|| TRIALS - FLIGHT DETAIL ||============================== //

/**
 * One flight: what went in (the manifest) and what came out (per-plot
 * results). The manifest is the reproducibility record — ortho, shapefile,
 * the grid offset that was applied, the model version that was pinned — so a
 * number in the trait series can always be traced back to how it was made.
 */
export default function FlightDetail() {
  const { trialId, flightId } = useParams();
  const navigate = useNavigate();
  const { data: trial, error: trialError } = useTrial(trialId);
  const { flight, flights = NONE, isLoading, error, mutate } = useFlight(trialId, flightId);

  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [version, setVersion] = useState(null); // null: the flight's current result
  // Remembered per browser; anything but 'detailed' (nothing stored, an old value) is the estimate.
  const { state: storedView, setState: setStoredView } = useLocalStorage(VIEW_KEY, 'estimate');
  const view = storedView === 'detailed' ? 'detailed' : 'estimate';

  // The flight record carries a summary of its current result; the plots come
  // from `GET …/flights/{fid}/results`. Without a result, the panel shows how
  // far the flight is from having one.
  // A version's plots never change, so each is fetched once and cached; the list
  // of versions (and which is current) comes from the current version's answer,
  // which is fetched afresh whenever the flight gets a new one.
  const currentQuery = useFlightResults(trialId, flight);
  const pickedQuery = useFlightResults(trialId, flight, version);
  const results = version ? pickedQuery.data : currentQuery.data;
  const resultsError = version ? pickedQuery.error : currentQuery.error;
  const versions = currentQuery.data?.versions;
  const plots = results?.plots || NONE;
  const summary = results?.summary;

  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return plots.filter((plot) => {
      if (filter === 'flagged' && !plot.flag) return false;
      if (filter === 'edited' && !plot.decision?.edited) return false;
      if (filter === 'rejected' && plot.qc !== 'rejected') return false;
      if (needle && !`${plot.plotId} g${plot.genotype} r${plot.row}c${plot.col}`.toLowerCase().includes(needle)) return false;
      return true;
    });
  }, [plots, filter, search]);
  // The Rep header follows the mapping this version ran with.
  const repHeader = repLabel(resultMapping(results, flight));

  // The shown result's plots against the trial's field map as it is now (an
  // older version too). Read-only: nothing else on the page uses it.
  const { data: roster } = useRoster(trialId);
  const fieldCheck = useMemo(() => {
    if (!roster || !results) return null;
    const mapping = resultMapping(results, flight);
    return compareFieldMap(plots, roster, {
      plotIdMapped: mapping.identity === 'single' && Boolean(mapping.plot_id),
      genotypeMapped: Boolean(mapping.genotype)
    });
  }, [roster, results, flight, plots]);
  const estimateRows = useMemo(() => (view === 'estimate' ? sortByGrid(rows) : NONE), [view, rows]);

  // One selected plot, shown on the field picture and marked in the table. It
  // stays across a version, filter or search change while the plot is in the
  // version shown; once a loaded version does not have it, it clears.
  const [picked, setPicked] = useState(null);
  const selectedId = picked && plots.some((plot) => plot.plotId === picked) ? picked : null;
  if (results && picked && !selectedId) setPicked(null);
  // Set when a plot picked on the picture is hidden by the filter or search.
  const [hiddenPick, setHiddenPick] = useState(null);
  const hiddenNote = hiddenPick && hiddenPick === selectedId && !rows.some((plot) => plot.plotId === hiddenPick);
  const [tableElement, setTableElement] = useState(null);
  const overlay = useOverlayUrl(trialId, flight?.id ?? flightId, summary ? results.version : null);
  const [zoomToPlot, setZoomToPlot] = useState(false); // the inline picture's switch, not stored
  const [expanded, setExpanded] = useState(false);
  // The expanded view steps through the plots in the order the table shows them.
  const items = view === 'estimate' ? estimateRows : rows;
  const itemIds = useMemo(() => items.map((plot) => plot.plotId), [items]);

  // The Reviewer works on the flight's current result only.
  let reviewerHref = null;
  let reviewerNote = 'Select a plot first';
  if (selectedId && results && !results.current) reviewerNote = 'The Reviewer opens the current version';
  else if (selectedId && flight?.status === 'complete') {
    reviewerHref = `/trials/${trialId}/review/session?flight=${flightId}&plot=${encodeURIComponent(selectedId)}`;
  }

  const clearSelection = () => {
    setPicked(null);
    setHiddenPick(null);
  };
  const changeFilter = (value) => {
    setFilter(value);
    setHiddenPick(null);
  };
  const changeSearch = (value) => {
    setSearch(value);
    setHiddenPick(null);
  };

  // A row click or key: select the plot, or clear it when it is already selected.
  const selectRow = (plotId) => {
    setHiddenPick(null);
    setPicked((current) => (current === plotId ? null : plotId));
  };

  /**
   * Brings the plot's table row into view inside the table's own scroll box,
   * and returns the row. Never the page: scrollIntoView would also move the
   * window, away from the picture. The sticky header hides the rows under it.
   * Not smooth: a held key must keep up.
   */
  const scrollToRow = (plotId) => {
    if (!plotId || !tableElement) return null;
    const row = Array.from(tableElement.querySelectorAll('tr[data-plot-id]')).find((element) => element.dataset.plotId === plotId);
    if (row) scrollWithin(tableElement, row, tableElement.querySelector('thead')?.offsetHeight || 0);
    return row || null;
  };

  /**
   * One step through the plots in table order (↑ ↓, and the ▲ ▼ buttons). A
   * plot hidden by the filter steps to the first or the last plot shown. At
   * either end nothing changes. Focus on a row moves to the new row.
   */
  const stepSelection = (step) => {
    const next = stepPlot(itemIds, selectedId, step);
    if (next == null) return;
    const rowFocused = Boolean(document.activeElement?.matches?.('tr[data-plot-id]'));
    setPicked(next);
    setHiddenPick(null);
    if (expanded) return; // the dialog covers the table; it scrolls on close
    const row = scrollToRow(next);
    if (rowFocused) row?.focus({ preventScroll: true });
  };

  // A click on the picture: select the plot (null clears) and bring its row into view.
  const pickOnPicture = (plotId) => {
    setPicked(plotId);
    const shown = plotId && rows.some((plot) => plot.plotId === plotId);
    setHiddenPick(plotId && !shown ? plotId : null);
    if (shown) scrollToRow(plotId);
  };

  // Back from the expanded view, once it has gone: the table shows where you
  // got to. Not on close, because the dialog then moves focus back to the
  // Expand button, which could scroll the page away from the row.
  const afterExpanded = () => scrollToRow(selectedId);

  const rowProps = (plot) => {
    const isSelected = plot.plotId === selectedId;
    return {
      hover: true,
      selected: isSelected,
      tabIndex: 0,
      'aria-selected': isSelected,
      'data-plot-id': plot.plotId,
      onClick: (event) => {
        if (!event.target.closest('button, a, input, label')) selectRow(plot.plotId);
      },
      onKeyDown: (event) => {
        if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault(); // Space must not scroll the page
        selectRow(plot.plotId);
      },
      sx: (theme) => ({
        cursor: 'pointer',
        '&:focus-visible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: -2 },
        ...(isSelected && {
          '&.Mui-selected, &.Mui-selected:hover': { bgcolor: 'primary.lighter' },
          '& > td:first-of-type': { boxShadow: `inset 3px 0 0 ${theme.palette.primary.main}` }
        })
      })
    };
  };

  // Esc clears the selection, but not while typing in a field or with a dialog or menu open.
  useEffect(() => {
    if (!selectedId) return undefined;
    const handleKey = (event) => {
      if (event.key !== 'Escape') return;
      if (document.activeElement?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (document.querySelector('[role="dialog"], .MuiModal-root')) return;
      setPicked(null);
      setHiddenPick(null);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [selectedId]);

  // ↑ ↓ step through the plots while one is selected. Not with a dialog or a
  // menu open (the expanded view has its own keys), and not where the arrows
  // already do something (arrowStep). The page must not scroll, even at an end.
  const stepRef = useRef(stepSelection);
  useEffect(() => {
    stepRef.current = stepSelection;
  });
  useEffect(() => {
    if (!selectedId) return undefined;
    const handleKey = (event) => {
      if (document.querySelector('[role="dialog"], .MuiModal-root')) return;
      const step = arrowStep(event, { hasSelection: true, activeElement: document.activeElement });
      if (step == null) return;
      event.preventDefault();
      stepRef.current(step);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [selectedId]);

  // The selected plot's row under the picture, in the table's current layout.
  const selectedPlot = selectedId ? plots.find((plot) => plot.plotId === selectedId) || null : null;
  const selectedIndex = selectedId ? itemIds.indexOf(selectedId) : -1;
  let detailsLabel = '';
  if (selectedPlot) {
    detailsLabel =
      selectedIndex >= 0
        ? `Plot ${plotName(selectedPlot)} · ${selectedIndex + 1} of ${itemIds.length}`
        : `Plot ${plotName(selectedPlot)} · not in the current filter`;
  }
  const detailsBar = (
    <PlotDetailsBar
      plot={selectedPlot}
      label={detailsLabel}
      canPrevious={stepPlot(itemIds, selectedId, -1) != null}
      canNext={stepPlot(itemIds, selectedId, 1) != null}
      onStep={stepSelection}
      header={view === 'estimate' ? <EstimateHeader repHeader={repHeader} /> : <DetailedHeader repHeader={repHeader} />}
      cells={selectedPlot && (view === 'estimate' ? <EstimateCells plot={selectedPlot} /> : <DetailedCells plot={selectedPlot} />)}
      reviewerHref={reviewerHref}
      reviewerNote={reviewerNote}
      onReviewer={() => reviewerHref && navigate(reviewerHref)}
      onClear={clearSelection}
    />
  );

  const crumbs = [
    { label: 'PlotLytix', to: '/' },
    { label: 'Field Trials', to: '/trials' },
    { label: trial?.name || trialId, to: `/trials/${trialId}` }
  ];

  // Straight to the trial's Flights table, not history.back(): a flight opened from a
  // shared link has no table behind it. The Flights tab can't do this — it is already
  // the selected tab here, and a tab only navigates when you switch to another one.
  const backToFlights = (
    <Button size="small" color="secondary" startIcon={<ArrowLeftOutlined />} onClick={() => navigate(`/trials/${trialId}`)}>
      Back to Flights
    </Button>
  );

  if (trialError) {
    return (
      <Grid container rowSpacing={2.5}>
        <Grid size={12}>
          <PageHeader crumbs={crumbs} title="Could not load trial" actions={backToFlights} />
        </Grid>
        <Grid size={12}>
          <Alert severity="error" variant="outlined">
            {trialError.message}
          </Alert>
        </Grid>
      </Grid>
    );
  }

  if (!isLoading && flight === null) {
    return (
      <Grid container rowSpacing={2.5}>
        <Grid size={12}>
          <PageHeader crumbs={crumbs} title="Flight not found" actions={backToFlights} />
        </Grid>
        <Grid size={12}>
          <Alert severity="warning" variant="outlined">
            No flight <code>{flightId}</code> in this trial. It may have been removed, or the link is stale.
          </Alert>
        </Grid>
      </Grid>
    );
  }

  return (
    <Grid container rowSpacing={2.5} columnSpacing={2.75}>
      <Grid size={12}>
        <PageHeader
          crumbs={[...crumbs, { label: flight ? `Flight ${flight.flightDate}` : 'Flight' }]}
          title={flight ? `Flight ${flight.flightDate}` : error ? 'Could not load flight' : 'Loading flight…'}
          subtitle={
            flight
              ? `${flight.captureLabel || flight.capture} · ${sourceLabel(flight)} · ${flight.plots ? `${flight.plots} plots` : 'no plot grid'} · ${flight.createdBy || 'Unknown'} · ${formatRelative(flight.createdAt)}`
              : undefined
          }
          actions={
            <Stack direction="row" sx={{ gap: 1, alignItems: 'center' }}>
              {backToFlights}
              {flight?.status === 'complete' && (
                <Button
                  variant="contained"
                  startIcon={<PlayCircleOutlined />}
                  onClick={() => navigate(`/trials/${trialId}/review?flight=${flightId}`)}
                  color={flight.flagged ? 'primary' : 'secondary'}
                >
                  {flight.flagged ? `Review ${flight.flagged} flagged` : 'Open in Review'}
                </Button>
              )}
              {/* an unfinished upload has its own Cancel upload, on the page */}
              {flight && flight.status !== 'awaiting_upload' && (
                <FlightDeleteAction
                  flight={flight}
                  variant="button"
                  onDeleted={() => navigate(`/trials/${trialId}/flights`, { replace: true })}
                />
              )}
            </Stack>
          }
        />
      </Grid>

      <Grid size={12}>
        <TrialTabs trialId={trialId} current="flights" flagged={flights.reduce((sum, candidate) => sum + (candidate.flagged || 0), 0)}>
          {error && (
            <Alert severity="error" variant="outlined" sx={{ mb: 2 }}>
              Could not load flight — {error.message}
            </Alert>
          )}
          {isLoading && <LinearProgress sx={{ height: 2, mb: 2 }} />}

          {flight && (
            <Grid container rowSpacing={2.5} columnSpacing={2.75}>
              {/* ---- what this flight is: on top, full width ---- */}
              <Grid size={12}>
                <FlightSummary
                  trialId={trialId}
                  flight={flight}
                  day={dayOf(flight.flightDate, firstFlightDate(flights))}
                  onChanged={mutate}
                  onUploadCancelled={() => navigate(`/trials/${trialId}`, { replace: true })}
                />
              </Grid>

              {/* ---- results, or how far the flight is from having them ---- */}
              <Grid size={12}>
                <Stack sx={{ gap: 2 }}>
                  <FlightProcessing
                    trialId={trialId}
                    flight={flight}
                    results={results}
                    versions={versions}
                    version={version}
                    onVersionChange={setVersion}
                    onChanged={mutate}
                  />
                  {resultsError && (
                    <Alert severity="error" variant="outlined">
                      Could not load the results — {resultsError.message}
                    </Alert>
                  )}
                  {!summary ? (
                    <FlightProgress flight={flight} />
                  ) : (
                    <Stack sx={{ gap: 2 }}>
                      <Stack direction="row" sx={{ gap: 1.5, flexWrap: 'wrap' }}>
                        <StatTile label="Plots" value={summary.plots} hint={flight.plots ? `${flight.plots} in the grid` : 'measured'} />
                        <StatTile label="Mean cover" value={`${summary.meanCover.toFixed(1)}%`} hint="canopy inside each box" />
                        <StatTile
                          label="Canopy measured"
                          value={`${summary.canopyCountedM2.toFixed(1)} m²`}
                          hint="assigned to plots, past the boxes too"
                        />
                        <StatTile
                          label="Needs review"
                          value={summary.pending}
                          hint={`${summary.flaggedTotal} flagged in total`}
                          color={summary.pending ? 'warning.main' : 'success.main'}
                        />
                      </Stack>

                      <FieldOverlay
                        url={overlay.url}
                        error={overlay.error}
                        version={results.version}
                        field={results.field}
                        plots={plots}
                        selectedId={selectedId}
                        onPick={pickOnPicture}
                        zoomToPlot={zoomToPlot}
                        onZoomToPlotChange={setZoomToPlot}
                        onExpand={() => setExpanded(true)}
                        details={detailsBar}
                      />
                      <FieldExpandedView
                        open={expanded}
                        onClose={() => setExpanded(false)}
                        onExited={afterExpanded}
                        details={detailsBar}
                        url={overlay.url}
                        version={results.version}
                        field={results.field}
                        plots={plots}
                        items={items}
                        selectedId={selectedId}
                        onSelect={(plotId) => {
                          setPicked(plotId);
                          setHiddenPick(null);
                        }}
                        flightLabel={`Flight ${flight.flightDate}`}
                        reviewerHref={reviewerHref}
                        reviewerNote={reviewerNote}
                      />

                      <FieldMapNotice
                        check={fieldCheck}
                        fieldMap={roster ? { fileName: roster.fileName, count: roster.entries.length } : null}
                      />

                      <Stack direction="row" sx={{ gap: 1.5, alignItems: 'center', flexWrap: 'wrap' }}>
                        <ToggleButtonGroup
                          exclusive
                          size="small"
                          value={filter}
                          onChange={(event, value) => value && changeFilter(value)}
                          sx={TOGGLE_SX}
                        >
                          {FILTERS.map((option) => (
                            <ToggleButton key={option.key} value={option.key}>
                              {option.label}
                            </ToggleButton>
                          ))}
                        </ToggleButtonGroup>
                        <ToggleButtonGroup
                          exclusive
                          size="small"
                          value={view}
                          onChange={(event, value) => value && setStoredView(value)}
                          aria-label="Table layout"
                          sx={TOGGLE_SX}
                        >
                          {VIEWS.map((option) => (
                            <ToggleButton key={option.key} value={option.key}>
                              {option.label}
                            </ToggleButton>
                          ))}
                        </ToggleButtonGroup>
                        <Box sx={{ flex: 1 }} />
                        <OutlinedInput
                          size="small"
                          placeholder="Plot, genotype, r5c8"
                          value={search}
                          onChange={(event) => changeSearch(event.target.value)}
                          startAdornment={
                            <InputAdornment position="start">
                              <SearchOutlined />
                            </InputAdornment>
                          }
                          sx={{ width: 220 }}
                        />
                      </Stack>

                      {hiddenNote && (
                        <Alert
                          severity="info"
                          variant="outlined"
                          action={
                            <Button
                              size="small"
                              color="inherit"
                              onClick={() => {
                                changeFilter('all');
                                changeSearch('');
                              }}
                            >
                              Show all
                            </Button>
                          }
                        >
                          Plot {plotName(plots.find((plot) => plot.plotId === selectedId))} is hidden by the current filter
                        </Alert>
                      )}

                      <TableContainer
                        ref={setTableElement}
                        sx={(theme) => ({
                          ...NESTED_PANEL_FRAMED(theme),
                          maxHeight: 560,
                          '& tbody tr:last-of-type td': { borderBottom: 0 }
                        })}
                      >
                        <Table size="small" stickyHeader>
                          {view === 'estimate' ? (
                            <>
                              <TableHead>
                                <TableRow>
                                  <EstimateHeader repHeader={repHeader} />
                                </TableRow>
                              </TableHead>
                              <TableBody>
                                {estimateRows.map((plot) => (
                                  <TableRow key={plot.plotId} {...rowProps(plot)}>
                                    <EstimateCells plot={plot} />
                                  </TableRow>
                                ))}
                                {rows.length === 0 && (
                                  <TableRow>
                                    <TableCell colSpan={7}>
                                      <Typography variant="body2" color="text.secondary" align="center" sx={{ py: 3 }}>
                                        No plots match.
                                      </Typography>
                                    </TableCell>
                                  </TableRow>
                                )}
                              </TableBody>
                            </>
                          ) : (
                            <>
                              <TableHead>
                                <TableRow>
                                  <DetailedHeader repHeader={repHeader} />
                                </TableRow>
                              </TableHead>
                              <TableBody>
                                {rows.map((plot) => (
                                  <TableRow key={plot.plotId} {...rowProps(plot)}>
                                    <DetailedCells plot={plot} />
                                  </TableRow>
                                ))}
                                {rows.length === 0 && (
                                  <TableRow>
                                    <TableCell colSpan={9}>
                                      <Typography variant="body2" color="text.secondary" align="center" sx={{ py: 3 }}>
                                        No plots match.
                                      </Typography>
                                    </TableCell>
                                  </TableRow>
                                )}
                              </TableBody>
                            </>
                          )}
                        </Table>
                      </TableContainer>
                      <Typography variant="caption" color="text.secondary" align="right">
                        {rows.length} of {plots.length} plots · canopy is the watershed’s area, including what grew past the box
                      </Typography>
                    </Stack>
                  )}
                </Stack>
              </Grid>
            </Grid>
          )}
        </TrialTabs>
      </Grid>
    </Grid>
  );
}
