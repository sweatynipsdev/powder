// Loaded data shared across pages, so switching tabs or going back doesn't refetch.

import type { DataIndex, ResortData } from '../../shared/types';
import { loadIndex, loadResort } from './data';

export const store = $state({
  index: null as DataIndex | null,
  resorts: {} as Record<string, ResortData>,
  /** Failure loading data.json. */
  error: null as string | null,
  /** Per resort, so one favorite failing in the background doesn't mark every page failed. */
  resortErrors: {} as Record<string, string>,
});

let indexPromise: Promise<void> | null = null;
const resortPromises = new Map<string, Promise<void>>();

export function ensureIndex(): Promise<void> {
  indexPromise ??= loadIndex()
    .then((d) => {
      store.index = d;
    })
    .catch((e) => {
      store.error = String(e);
      indexPromise = null;
    });
  return indexPromise;
}

export function ensureResort(id: string): Promise<void> {
  let p = resortPromises.get(id);
  if (!p) {
    p = loadResort(id)
      .then((d) => {
        store.resorts[id] = d;
        delete store.resortErrors[id];
      })
      .catch((e) => {
        store.resortErrors[id] = String(e);
        resortPromises.delete(id);
      });
    resortPromises.set(id, p);
  }
  return p;
}

/** Loads these resorts' full files (e.g. a phone's favorites), skipping any already loaded. */
export async function ensureResorts(ids: string[]): Promise<void> {
  await Promise.all(ids.map((id) => ensureResort(id)));
}

/**
 * After a refresh: take the new data.json (or fetch it) and fetch every resort already loaded
 * again. What's on screen stays until each new file arrives, and a resort that fails keeps
 * its old data.
 */
export async function reloadData(fresh?: DataIndex): Promise<void> {
  store.index = fresh ?? (await loadIndex());
  store.error = null;
  indexPromise = Promise.resolve();
  const ids = Object.keys(store.resorts);
  resortPromises.clear();
  await ensureResorts(ids);
}
