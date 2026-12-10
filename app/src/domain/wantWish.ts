/*
 * Seek — one list: every want entry is backed by a wish.
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The want list is the record (artwork, source, when you saved it); upstream's
 * wishlist is the thing that keeps searching. They used to be two screens that
 * shared nothing, so tracks rotted in both. Now an entry that is not downloaded
 * always has a wish, and a downloaded one never does.
 *
 * Matched on a loose key, because upstream keys a wish by its exact text and
 * an entry's query is derived — "Burial  Untrue" and "burial untrue" are the
 * same wish to a person.
 */

import type { WantEntry } from '../data/wantStore.ts';
import { queryForEntry } from '../data/wantStore.ts';

export function wishKey(query: string): string {
  return query.replace(/\s+/g, ' ').trim().toLowerCase();
}

export interface Reconcile {
  /** Entry queries that need a wish registered. */
  addWishes: string[];
  /** Exact upstream wish texts to drop — their entry is downloaded. */
  removeWishes: string[];
  /** Exact upstream wish texts no entry claims: old wishes, to become entries. */
  orphanWishes: string[];
}

export function reconcile(
  entries: Array<Pick<WantEntry, 'artist' | 'title' | 'album' | 'status'>>,
  wishQueries: string[],
): Reconcile {
  const wishes = new Map(wishQueries.map((q) => [wishKey(q), q]));
  const claimed = new Set<string>();
  const addWishes: string[] = [];
  const removeWishes: string[] = [];

  for (const entry of entries) {
    const query = queryForEntry(entry);
    const key = wishKey(query);
    if (!key || claimed.has(key)) continue;
    claimed.add(key);
    const wish = wishes.get(key);
    if (entry.status === 'downloaded') {
      if (wish !== undefined) removeWishes.push(wish);
    } else if (wish === undefined) {
      addWishes.push(query);
    }
  }

  const orphanWishes = [...wishes].filter(([k]) => !claimed.has(k)).map(([, q]) => q);
  return { addWishes, removeWishes, orphanWishes };
}
