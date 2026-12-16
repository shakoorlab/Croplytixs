import { useEffect, useState } from 'react';
import useSWR, { mutate } from 'swr';

import { apiFetch, fetcher } from './client';
import { isBuilding } from 'sections/trials/labelSetText';

// ==============================|| API - LABEL SETS & MODEL REQUESTS ||============================== //

/**
 * Training-label sets (backend app/labelsets.py) for a member, and the Model
 * manager's queue of submissions (app/routers/model_requests.py).
 *
 * A trial's list of sets refreshes every few seconds while one of them is
 * still being built, and stops when none is. The preview waits until the
 * ticks have stopped changing for a moment, so quick ticking sends one request.
 */
const opts = { revalidateOnFocus: false };
const BUILDING_POLL_MS = 4000;
const PREVIEW_WAIT_MS = 300;

export const labelSetsKey = (trialId) => (trialId ? `/api/trials/${trialId}/label-sets` : null);

/** The trial's label sets, newest first. A null `trialId` fetches nothing. */
export function useLabelSets(trialId) {
  return useSWR(labelSetsKey(trialId), fetcher, {
    ...opts,
    refreshInterval: (sets) => (Array.isArray(sets) && sets.some(isBuilding) ? BUILDING_POLL_MS : 0)
  });
}

/**
 * What a set of these flights would hold (GET …/label-sets/preview), asked as
 * a submission, so it also says how the plots stand against earlier
 * submissions. Nothing is asked with no flight. `updating` is true from a tick
 * change until the new answer is in.
 */
export function useLabelSetPreview(trialId, flightIds) {
  const wanted = flightIds.join(',');
  const [asked, setAsked] = useState(wanted);
  useEffect(() => {
    const timer = setTimeout(() => setAsked(wanted), PREVIEW_WAIT_MS);
    return () => clearTimeout(timer);
  }, [wanted]);
  const key = trialId && wanted && asked ? `${labelSetsKey(trialId)}/preview?kind=submission&flightIds=${encodeURIComponent(asked)}` : null;
  const { data, error, isLoading, mutate: refresh } = useSWR(key, fetcher, { ...opts, keepPreviousData: true });
  return { data: key ? data : null, error: key ? error : null, updating: Boolean(key) && (asked !== wanted || isLoading), refresh };
}

/** POST …/label-sets: { kind: 'export' | 'submission', flightIds, permission }. Answers the set, queued. */
export function createLabelSet(trialId, body) {
  return apiFetch(labelSetsKey(trialId), { method: 'POST', json: body });
}

/**
 * Starts the download of a signed link. A link, not a new window: a window
 * opened after a request has finished is often blocked as a pop-up.
 */
function follow(url) {
  const link = document.createElement('a');
  link.href = url;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** Downloads a complete set's labels.zip through a short-lived signed link. */
export async function downloadLabelSet(trialId, setId) {
  const { url } = await apiFetch(`${labelSetsKey(trialId)}/${setId}/download`);
  follow(url);
}

// ---- the Model manager ------------------------------------------------------

export const modelRequestsKey = (state) => `/api/model-requests?state=${state}`;

/** Submissions of every account by review state: 'pending', 'approved', 'denied', 'revoked' or 'all'. `enabled` false fetches nothing. */
export function useModelRequests(state, enabled = true) {
  return useSWR(enabled ? modelRequestsKey(state) : null, fetcher, opts);
}

/** Reads every state's list again, after an approve or a deny. */
export function refreshModelRequests() {
  return mutate((key) => typeof key === 'string' && key.startsWith('/api/model-requests'));
}

export async function downloadModelRequest(setId) {
  const { url } = await apiFetch(`/api/model-requests/${setId}/download`);
  follow(url);
}

export function approveModelRequest(setId) {
  return apiFetch(`/api/model-requests/${setId}/approve`, { method: 'POST' });
}

/** `reason` is required (1 to 500 characters); the member sees it. */
export function denyModelRequest(setId, reason) {
  return apiFetch(`/api/model-requests/${setId}/deny`, { method: 'POST', json: { reason } });
}

/** Revoke an approved request. `reason` is required (1 to 500 characters); the member sees it. 409 while a training run is working. */
export function revokeModelRequest(setId, reason) {
  return apiFetch(`/api/model-requests/${setId}/revoke`, { method: 'POST', json: { reason } });
}
