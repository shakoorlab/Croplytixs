// ==============================|| TRIALS - DELETE RULES ||============================== //

/**
 * Pure helpers for the delete dialogs. No React and no browser, so `node --test`
 * can run them. The API applies the same busy rule (is_busy in
 * backend/app/routers/flights.py) and refuses a busy flight with a 409.
 */

const WORKING = ['queued', 'running'];

/** True when the typed text is the trial's name, exactly: same letters, same case, no extra spaces. */
export function nameMatches(typed, name) {
  return Boolean(name) && typed === name;
}

/** False while a job is working on the flight: its status, its map copies (ingest) or its processing run is queued or running. */
export function canDeleteFlight(flight) {
  if (!flight) return false;
  return !(WORKING.includes(flight.status) || WORKING.includes(flight.ingest?.state) || WORKING.includes(flight.processing?.state));
}

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/** What deleting a trial removes, for its dialog. */
export function trialDeleteText(trial) {
  const flights = trial?.flightDates || 0;
  return `${plural(flights, 'flight', 'flights')}, their results, reviews and brush corrections. This can't be undone.`;
}

/** What deleting a flight removes, for its dialog. Result versions: the flight's count, or its current version. */
export function flightDeleteText(flight) {
  const versions = flight?.resultCount || flight?.result?.version || 0;
  return `Its files, ${plural(versions, 'result version', 'result versions')}, reviews and brush corrections. This can't be undone.`;
}
