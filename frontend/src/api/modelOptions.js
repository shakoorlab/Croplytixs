import useSWR from 'swr';

import useAuth from 'hooks/useAuth';
import { fetcher } from './client';
import { FALLBACK_MODEL } from 'sections/trials/modelChoice';

// ==============================|| API - MODEL OPTIONS ||============================== //

/**
 * The models a flight can be processed with, from GET /api/models (active
 * models only, Base first). Not the fixtures in api/models.js: those are for
 * the Models area, which is on hold.
 *
 * `defaultModel` is the one the API marks as default, or Base v1 when the list
 * can't be read, so the upload page still works.
 */
const opts = { revalidateOnFocus: false };

export function useModelOptions() {
  const { data, error, isLoading } = useSWR('/api/models', fetcher, opts);
  const models = Array.isArray(data) ? data : [];
  const defaultModel = models.find((model) => model.default) || models[0] || FALLBACK_MODEL;
  return { models, defaultModel, isLoading, error };
}

/**
 * Who the API thinks the signed-in user is: { uid, email, role }. `role` is
 * 'model_manager' or 'member'. Keyed by uid, so a different sign-in reads it again.
 */
export function useMe(uid) {
  return useSWR(uid ? ['/api/me', uid] : null, ([path]) => fetcher(path), opts);
}

/**
 * Whether the signed-in user is a Model manager. `isLoading` is true until
 * the API has said, so a page can wait rather than flash a refusal.
 */
export function useIsModelManager() {
  const { user } = useAuth();
  const { data: me, error } = useMe(user?.uid);
  return { isManager: me?.role === 'model_manager', isLoading: Boolean(user) && !me && !error };
}
