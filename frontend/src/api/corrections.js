import { useCallback } from 'react';
import useSWR, { useSWRConfig } from 'swr';

// project imports
import { apiFetch, fetcher } from './client';
import { flightsKey } from './trials';

// ==============================|| API - BRUSH CORRECTIONS ||============================== //

/**
 * A reviewer's brush strokes on a flight's plots (backend/app/corrections.py).
 *
 * `GET …/flights/{fid}/corrections` → { version, plots: [{ plotId, strokes,
 * revision, by, at, pending }], pending: [plotId] }, and `PUT
 * …/corrections/{plotId}` {strokes} replaces one plot's strokes ([] clears).
 *
 * A stroke is { mode: 'add' | 'erase', widthM, points: [x0, y0, x1, y1, …] } in
 * the orthophoto's coordinates: `add` paints canopy for the plot it was drawn
 * on, `erase` says it isn't canopy. Strokes don't change a result: the next run
 * of the flight lays them on before splitting the canopy (the Reviewer's
 * Recompute), and makes a new version. Until then a plot is `pending`.
 *
 * Saving is optimistic, as decisions are: the cache shows the strokes at once,
 * and saves for one plot go out one at a time, the latest strokes last, so a
 * quick run of strokes never lands out of order.
 */

export const correctionsPath = (trialId, flightId) => `${flightsKey(trialId)}/${flightId}/corrections`;
export const correctionPath = (trialId, flightId, plotId) => `${correctionsPath(trialId, flightId)}/${encodeURIComponent(plotId)}`;

const NONE = [];

/** The flight's corrections, refetched when its current result changes (what's pending depends on it). */
export function useCorrections(trialId, flightId, version) {
  const key = trialId && flightId ? [correctionsPath(trialId, flightId), version ?? null] : null;
  const query = useSWR(key, ([path]) => fetcher(path), { revalidateOnFocus: false });
  return { ...query, key, plots: query.data?.plots || NONE, pending: query.data?.pending || NONE };
}

function withPlot(data, entry) {
  if (!data) return data;
  const plots = data.plots.filter((plot) => plot.plotId !== entry.plotId);
  if (entry.strokes.length || entry.pending) plots.push(entry);
  plots.sort((a, b) => (a.plotId < b.plotId ? -1 : a.plotId > b.plotId ? 1 : 0));
  return { ...data, plots };
}

// One queue per plot: { busy, latest, done }. Module-level, so two Reviewers on
// the same flight (or a quick remount) still save in order.
const queues = new Map();

/** Returns `save(plotId, strokes)`, resolving with the server's answer once the plot's latest strokes are stored. */
export function useSaveCorrections(trialId, flightId, version) {
  const { mutate } = useSWRConfig();
  const key = trialId && flightId ? [correctionsPath(trialId, flightId), version ?? null] : null;

  return useCallback(
    (plotId, strokes) => {
      if (!key) return Promise.reject(new Error('No flight to correct.'));
      const isKey = (candidate) => Array.isArray(candidate) && candidate[0] === key[0];
      const now = new Date().toISOString();
      mutate(
        isKey,
        (data) => {
          const was = data?.plots.find((plot) => plot.plotId === plotId);
          // Clearing strokes no run has used leaves nothing to apply; the server says for sure.
          const pending = strokes.length > 0 || Boolean(was && (was.pending || was.revision));
          const next = withPlot(data, { plotId, strokes, revision: was?.revision ?? 0, by: null, at: now, pending, saving: true });
          if (!next) return next;
          const waiting = new Set(data.pending);
          if (pending) waiting.add(plotId);
          else waiting.delete(plotId);
          return { ...next, pending: [...waiting].sort() };
        },
        { revalidate: false }
      );

      const path = correctionPath(trialId, flightId, plotId);
      let queue = queues.get(path);
      if (!queue) {
        queue = { busy: false, latest: null, done: null };
        queues.set(path, queue);
      }
      queue.latest = strokes;
      if (queue.busy) return queue.done;
      queue.busy = true;
      queue.done = (async () => {
        try {
          let outcome = null;
          while (queue.latest) {
            const body = queue.latest;
            queue.latest = null;
            outcome = await apiFetch(path, { method: 'PUT', json: { strokes: body } });
          }
          mutate(isKey, (data) => (data ? { ...withPlot(data, outcome.plot), pending: outcome.pending } : data), { revalidate: false });
          return outcome;
        } catch (err) {
          queue.latest = null;
          mutate(isKey); // put back what the server has
          throw err;
        } finally {
          queue.busy = false;
        }
      })();
      return queue.done;
    },
    // key is derived from these three
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [trialId, flightId, version, mutate]
  );
}
