import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';

// material-ui
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControl from '@mui/material/FormControl';
import Grid from '@mui/material/Grid';
import InputAdornment from '@mui/material/InputAdornment';
import InputLabel from '@mui/material/InputLabel';
import LinearProgress from '@mui/material/LinearProgress';
import MenuItem from '@mui/material/MenuItem';
import OutlinedInput from '@mui/material/OutlinedInput';
import Select from '@mui/material/Select';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

// project imports
import PageHeader from 'components/PageHeader';
import TrialTabs from 'sections/trials/TrialTabs';
import CompareSummary from 'sections/trials/compare/CompareSummary';
import CompareTable from 'sections/trials/compare/CompareTable';
import ComparePictures from 'sections/trials/compare/ComparePictures';
import {
  DEFAULT_THRESHOLD,
  compareCsv,
  comparePlots,
  csvFileName,
  differText,
  eligibleFlights,
  firstDirection,
  parseThreshold,
  pickPair,
  sortRows,
  versionLabel,
  versionModel
} from 'sections/trials/compareText';
import { trialSubtitle, useFlightResults, useFlights, useTrial } from 'api/trials';
import { downloadText } from 'api/traits';
import { useModelOptions } from 'api/modelOptions';

// assets
import DownloadOutlined from '@ant-design/icons/DownloadOutlined';

const NONE = [];
const mono = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.8125rem' };

// ==============================|| TRIALS - COMPARE ||============================== //

/**
 * Two result versions of one flight, plot by plot: for a member who processed
 * a flight with one model, then again with another, and wants to see where
 * they differ and judge which is right. Every run is its own stored version,
 * never changed, so this reads only what is there.
 *
 * The choice is kept in the URL (?flight=&a=&b=), so a comparison can be
 * shared and reloaded. Without one, the newest flight with two runs is shown,
 * with its newest base run against its newest global run.
 */
export default function TrialCompare() {
  const { trialId } = useParams();
  const [params, setParams] = useSearchParams();
  const { data: trial, error: trialError } = useTrial(trialId);
  const { data: flightList, error: flightsError, isLoading: flightsLoading } = useFlights(trialId);
  const { models } = useModelOptions();

  const allFlights = Array.isArray(flightList) ? flightList : NONE;
  const flights = useMemo(() => eligibleFlights(allFlights), [allFlights]);
  const asked = params.get('flight');
  const flight = flights.find((candidate) => candidate.id === asked) || flights[0] || null;
  const flightId = flight?.id || null;

  // The list of versions comes with the flight's current result.
  const currentQuery = useFlightResults(trialId, flight);
  const current = currentQuery.data?.flightId === flightId ? currentQuery.data : null;
  const versions = current?.versions || NONE;
  const askedA = params.get('a');
  const askedB = params.get('b');
  const pair = useMemo(() => pickPair(versions, askedA, askedB, models), [versions, askedA, askedB, models]);
  const versionA = pair ? versions.find((candidate) => candidate.version === pair.a) : null;
  const versionB = pair ? versions.find((candidate) => candidate.version === pair.b) : null;

  const aQuery = useFlightResults(trialId, pair ? flight : null, pair?.a);
  const bQuery = useFlightResults(trialId, pair ? flight : null, pair?.b);
  const resultA = aQuery.data?.flightId === flightId && aQuery.data?.version === pair?.a ? aQuery.data : null;
  const resultB = bQuery.data?.flightId === flightId && bQuery.data?.version === pair?.b ? bQuery.data : null;

  const writeParams = useCallback(
    (changes) =>
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          Object.entries(changes).forEach(([key, value]) => (value == null ? next.delete(key) : next.set(key, String(value))));
          return next;
        },
        { replace: true }
      ),
    [setParams]
  );

  // Write the comparison shown into the URL, so the address can be shared as it is.
  useEffect(() => {
    if (!flightId || !pair) return;
    if (asked === flightId && askedA === String(pair.a) && askedB === String(pair.b)) return;
    writeParams({ flight: flightId, a: pair.a, b: pair.b });
  }, [flightId, pair, asked, askedA, askedB, writeParams]);

  // ---- the table ----
  const [sort, setSort] = useState({ key: 'difference', direction: firstDirection('difference') });
  const [thresholdText, setThresholdText] = useState(String(DEFAULT_THRESHOLD));
  const threshold = parseThreshold(thresholdText);
  const rows = useMemo(() => (resultA && resultB ? comparePlots(resultA, resultB) : NONE), [resultA, resultB]);
  const sorted = useMemo(() => sortRows(rows, sort.key, sort.direction), [rows, sort]);
  const order = useMemo(() => sorted.map((row) => row.plotId), [sorted]);
  const onSort = (key) =>
    setSort((previous) =>
      previous.key === key ? { key, direction: previous.direction === 'asc' ? 'desc' : 'asc' } : { key, direction: firstDirection(key) }
    );

  // The picked plot, for this flight and pair only. Until a row is picked, the top row shows.
  const pairKey = `${flightId}|${pair?.a}|${pair?.b}`;
  const [picked, setPicked] = useState({ key: null, plotId: null });
  const selectedId = picked.key === pairKey && order.includes(picked.plotId) ? picked.plotId : order[0] || null;
  const selectedRow = sorted.find((row) => row.plotId === selectedId) || null;
  const onSelect = useCallback((plotId) => setPicked({ key: pairKey, plotId }), [pairKey]);

  const labelA = versionLabel(versionA, models);
  const labelB = versionLabel(versionB, models);

  const downloadCsv = () => {
    const text = compareCsv(
      {
        trialId,
        flightId,
        versionA: pair.a,
        modelA: versionModel(versionA, models),
        versionB: pair.b,
        modelB: versionModel(versionB, models)
      },
      sorted
    );
    downloadText(csvFileName(trial?.name || trialId, flight?.flightDate, pair.a, pair.b), text);
  };

  const crumbs = [
    { label: 'PlotLytix', to: '/' },
    { label: 'Field Trials', to: '/trials' }
  ];

  if (trialError) {
    return (
      <Grid container rowSpacing={2.5}>
        <Grid size={12}>
          <PageHeader crumbs={crumbs} title="Could not load trial" />
        </Grid>
        <Grid size={12}>
          <Alert severity="error" variant="outlined">
            {trialError.message}
          </Alert>
        </Grid>
      </Grid>
    );
  }

  const error = flightsError || currentQuery.error || aQuery.error || bQuery.error;
  const loading = Boolean(flightsLoading || (flight && !current && !currentQuery.error) || (pair && (!resultA || !resultB) && !error));

  let body;
  if (flightsLoading) body = <LinearProgress />;
  else if (flightsError)
    body = (
      <Alert severity="error" variant="outlined">
        {flightsError.message}
      </Alert>
    );
  else if (!flights.length)
    body = (
      <Alert severity="info" variant="outlined">
        No flight has two runs yet. Process a flight again with another model to compare.
      </Alert>
    );
  else
    body = (
      <Stack sx={{ gap: 2 }}>
        {/* ---- what to compare ---- */}
        <Stack direction="row" sx={{ gap: 1.5, alignItems: 'center', flexWrap: 'wrap' }}>
          <FormControl size="small" sx={{ minWidth: 220 }}>
            <InputLabel id="compare-flight-label">Flight</InputLabel>
            <Select
              labelId="compare-flight-label"
              label="Flight"
              value={flightId || ''}
              onChange={(event) => writeParams({ flight: event.target.value, a: null, b: null })}
            >
              {flights.map((candidate) => (
                <MenuItem key={candidate.id} value={candidate.id}>
                  <Stack direction="row" sx={{ gap: 1, alignItems: 'center' }}>
                    <Box component="span" sx={mono}>
                      {candidate.flightDate || candidate.id}
                    </Box>
                    {(candidate.captureLabel || candidate.capture) && (
                      <Typography variant="caption" color="text.secondary">
                        {candidate.captureLabel || candidate.capture}
                      </Typography>
                    )}
                  </Stack>
                </MenuItem>
              ))}
            </Select>
          </FormControl>
          {pair &&
            [
              { side: 'a', label: 'Version A', value: pair.a, other: pair.b },
              { side: 'b', label: 'Version B', value: pair.b, other: pair.a }
            ].map(({ side, label, value, other }) => (
              <FormControl key={side} size="small" sx={{ minWidth: 240 }}>
                <InputLabel id={`compare-${side}-label`}>{label}</InputLabel>
                <Select
                  labelId={`compare-${side}-label`}
                  label={label}
                  value={value}
                  onChange={(event) =>
                    writeParams(side === 'a' ? { a: event.target.value, b: pair.b } : { a: pair.a, b: event.target.value })
                  }
                >
                  {versions.map((candidate) => (
                    <MenuItem key={candidate.version} value={candidate.version} disabled={candidate.version === other}>
                      {versionLabel(candidate, models)}
                      {candidate.current ? ' · current' : ''}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            ))}
          {pair && (
            <FormControl size="small" sx={{ width: 170 }}>
              <InputLabel htmlFor="compare-threshold">Highlight at</InputLabel>
              <OutlinedInput
                id="compare-threshold"
                label="Highlight at"
                type="number"
                value={thresholdText}
                onChange={(event) => setThresholdText(event.target.value)}
                endAdornment={<InputAdornment position="end">points</InputAdornment>}
                inputProps={{ min: 0, step: 0.5, 'aria-describedby': 'compare-differ' }}
              />
            </FormControl>
          )}
        </Stack>

        <Stack sx={{ gap: 0.25 }}>
          <Typography variant="caption" color="text.secondary">
            This shows where the two models differ. Look at the pictures to judge which is right.
          </Typography>
          <Typography variant="caption" color="text.secondary">
            Painted plots carry the same brush strokes in every run, so they differ little.
          </Typography>
        </Stack>

        {error && (
          <Alert severity="error" variant="outlined">
            {error.message}
          </Alert>
        )}
        {loading && <LinearProgress />}
        {current && !pair && (
          <Alert severity="info" variant="outlined">
            This flight needs two runs to compare.
          </Alert>
        )}

        {resultA && resultB && (
          <>
            <CompareSummary versionA={versionA} versionB={versionB} summaryA={resultA.summary} summaryB={resultB.summary} models={models} />
            <Grid container spacing={2} sx={{ alignItems: 'flex-start' }}>
              <Grid size={{ xs: 12, lg: 6 }}>
                <Stack sx={{ gap: 1 }}>
                  <Stack direction="row" sx={{ gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                    <Typography id="compare-differ" variant="body2" sx={{ mr: 'auto', fontVariantNumeric: 'tabular-nums' }}>
                      {differText(rows, threshold)}
                    </Typography>
                    <Button
                      size="small"
                      variant="outlined"
                      startIcon={<DownloadOutlined />}
                      onClick={downloadCsv}
                      disabled={!sorted.length}
                    >
                      Download CSV
                    </Button>
                  </Stack>
                  <CompareTable
                    rows={sorted}
                    sort={sort}
                    onSort={onSort}
                    threshold={threshold}
                    selectedId={selectedId}
                    onSelect={onSelect}
                    labelA={labelA}
                    labelB={labelB}
                  />
                </Stack>
              </Grid>
              <Grid size={{ xs: 12, lg: 6 }}>
                {selectedRow && (
                  <ComparePictures
                    trialId={trialId}
                    flightId={flightId}
                    versionA={versionA}
                    versionB={versionB}
                    resultA={resultA}
                    resultB={resultB}
                    models={models}
                    row={selectedRow}
                    order={order}
                    onSelect={onSelect}
                  />
                )}
              </Grid>
            </Grid>
          </>
        )}
      </Stack>
    );

  return (
    <Grid container rowSpacing={2.5} columnSpacing={2.75}>
      <Grid size={12}>
        <PageHeader
          crumbs={[...crumbs, { label: trial?.name || trialId, to: `/trials/${trialId}` }, { label: 'Compare' }]}
          title={trial?.name || 'Loading trial…'}
          subtitle={trialSubtitle(trial)}
        />
      </Grid>
      <Grid size={12}>
        <TrialTabs trialId={trialId} current="compare" flagged={allFlights.reduce((sum, candidate) => sum + (candidate.flagged || 0), 0)}>
          {body}
        </TrialTabs>
      </Grid>
    </Grid>
  );
}
