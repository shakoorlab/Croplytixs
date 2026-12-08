import { useMemo } from 'react';
import useSWR from 'swr';

import { fetcher } from './client';
import { resultsPath, useFlights, useTrial } from './trials';

// ==============================|| API - RESULTS ||============================== //

/**
 * Per-plot results for every flight of a trial — what Review, the Reviewer and
 * Traits are built on. Each processed flight carries a summary of its current
 * result (`flight.result`); the plots themselves come from
 * `GET /api/trials/{id}/flights/{fid}/results?version=n`, fetched together for
 * every flight that has one. A version's numbers never change once written, so
 * those stay cached; a review decision made here patches the cache.
 *
 * Each plot is what the processing job wrote (backend/app/pipeline/report.py):
 * `areaCm2`/`areaM2` are the watershed's canopy area (including canopy past
 * the plot's box), `cover` is canopy inside the box as % of the box,
 * `confidence` is the model's certainty over the box (0–1) and `flag` is the
 * most serious QC flag, if any. `qc` is the model's call (`pending` for a
 * flagged plot, `passed` otherwise; QcChip: "Auto-passed") until a person
 * accepts or rejects the plot: the API merges decisions in (api/decisions.js),
 * and the summary's counts follow. A plot a run measured with a reviewer's
 * brush strokes carries `corrected` and reads as accepted with
 * `decision.edited` (QcChip: "Corrected"; api/corrections.js).
 */

export const FLAG_LABELS = {
  'near-zero': 'Near-zero cover — failed plot?',
  'low-confidence': 'Low model confidence',
  'cut-by-reach': 'Canopy cut at the reach limit — may be undercounted',
  'lost-to-neighbour': 'A neighbour took canopy inside this box',
  saturated: 'Cover at ceiling — alley or weeds in the box?',
  'cover-jump': 'Cover dropped since previous date',
  'edge-artefact': 'Mask touches the plot boundary'
};

const NONE = [];
const DAY_MS = 86400000;
// The rule the Traits page states, until a trial records its planting date.
const PLANTING_BEFORE_FIRST_FLIGHT_DAYS = 21;

function plantingFor(flights) {
  const first = flights
    .map((flight) => flight.flightDate)
    .filter(Boolean)
    .sort()[0];
  if (!first) return null;
  return new Date(Date.parse(`${first}T00:00:00Z`) - PLANTING_BEFORE_FIRST_FLIGHT_DAYS * DAY_MS).toISOString().slice(0, 10);
}

async function fetchAll(paths) {
  return Promise.all(paths.map((path) => fetcher(path)));
}

/** Returns { trial, flights, anchorId, planting, isLoading, error, trialError, mutate }. Flights are newest first. */
export function useTrialResults(trialId) {
  const trialQuery = useTrial(trialId);
  const flightsQuery = useFlights(trialId);
  const flights = flightsQuery.data || NONE;

  const withResults = flights.filter((flight) => flight.result);
  const paths = withResults.map((flight) => resultsPath(trialId, flight.id, flight.result.version));
  const resultsQuery = useSWR(paths.length ? ['trial-results', ...paths] : null, ([, ...keys]) => fetchAll(keys), {
    revalidateOnFocus: false,
    revalidateIfStale: false,
    // A new version (a recompute, say) changes the key: keep showing the old
    // results until the new ones are in. They are matched to flights by id
    // below, so another trial's never show.
    keepPreviousData: true
  });

  const planting = useMemo(() => plantingFor(flights), [flights]);
  const enriched = useMemo(() => {
    const byId = new Map();
    (resultsQuery.data || []).forEach((result) => byId.set(result.flightId, result));
    return flights.map((flight) => {
      const result = byId.get(flight.id);
      const dap =
        planting && flight.flightDate
          ? Math.round((Date.parse(`${flight.flightDate}T00:00:00Z`) - Date.parse(`${planting}T00:00:00Z`)) / DAY_MS)
          : null;
      return {
        ...flight,
        dap,
        results: result
          ? { plots: result.plots, summary: result.summary, version: result.version, model: result.model, settings: result.settings }
          : null
      };
    });
  }, [flights, resultsQuery.data, planting]);

  // The newest flight with results: the one Review and the Reviewer open on.
  // (Decisions patch this cache in place, so it isn't refetched after each one.)
  const anchorId = enriched.find((flight) => flight.results)?.id || null;

  return {
    trial: trialQuery.data,
    flights: enriched,
    anchorId,
    planting,
    isLoading: trialQuery.isLoading || flightsQuery.isLoading || (paths.length > 0 && resultsQuery.isLoading),
    trialError: trialQuery.error,
    error: flightsQuery.error || resultsQuery.error,
    mutate: flightsQuery.mutate
  };
}
