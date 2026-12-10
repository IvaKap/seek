/*
 * Seek — keeps every want entry backed by a wish (`domain/wantWish.ts`).
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * New entries start with auto-download on.
 *
 * Also the app's one subscription to `wishlist.state`, so the Want List can
 * show each entry's filters and auto flag and the real cadence.
 *
 * Old wishes with no entry are turned into entries ONCE per session, after
 * both lists have answered. Doing it continuously would race a removal: the
 * entry goes first, and for a moment its wish looks like an orphan.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SidecarClient } from './sidecarClient.ts';
import type { WantEntry, WantSession } from './wantStore.ts';
import { queryForEntry } from './wantStore.ts';
import type { WishFilters } from '../domain/types.ts';
import { reconcile, wishKey } from '../domain/wantWish.ts';
import { readUntilAnswered, reportFailure } from './failures.ts';

const AUTO_MIGRATED_KEY = 'seek.wish.autoDefaultApplied';
function autoMigrated(): boolean {
  try { return localStorage.getItem(AUTO_MIGRATED_KEY) === '1'; } catch { return true; }
}
function markAutoMigrated(): void {
  try { localStorage.setItem(AUTO_MIGRATED_KEY, '1'); } catch { /* private mode: skip */ }
}

export interface Wish { query: string; filters: WishFilters | null; auto: boolean }
interface WishlistState { items: Wish[]; intervalSeconds: number }

export interface WishLink {
  /** The wish backing this entry, by loose key. */
  wishFor(entry: WantEntry): Wish | undefined;
  intervalSeconds: number;
  /** How many wishes upstream is cycling through. */
  wishCount: number;
  /** Exact wish texts with auto-download on. */
  autoQueries: ReadonlySet<string>;
  setAuto(query: string, auto: boolean): void;
  setFilters(query: string, filters: WishFilters | null): void;
  /** Remove the entry AND its wish. Entry first — see the header. */
  remove(entry: WantEntry): void;
}

export function useWantWishSync(client: SidecarClient | null, want: WantSession): WishLink {
  const [state, setState] = useState<WishlistState | null>(null);
  /** Requests sent and not yet reflected in a state broadcast. */
  const inFlight = useRef(new Set<string>());
  const migrated = useRef(false);

  useEffect(() => {
    if (!client) return undefined;
    const off = client.on('wishlist.state', (d) => setState(d as WishlistState));
    const stop = readUntilAnswered<WishlistState>(client, 'wishlist.list', undefined, setState);
    return () => { off(); stop(); };
  }, [client]);

  useEffect(() => {
    if (!client || !state || !want.loaded) return;
    const plan = reconcile(want.entries, state.items.map((w) => w.query));
    const send = (cmd: 'wishlist.add' | 'wishlist.remove', query: string) => {
      const tag = `${cmd}:${wishKey(query)}`;
      if (inFlight.current.has(tag)) return;
      inFlight.current.add(tag);
      void client.request(cmd, { query })
        // Auto-download is ON for every new entry: grabbing the best copy and
        // holding it for review is the point of the list. Off per row in ⋯.
        .then(() => (cmd === 'wishlist.add'
          ? client.request('wishlist.auto', { query, auto: true }) : undefined))
        .catch(() => {}) // a remove of a wish already gone is not news
        .finally(() => inFlight.current.delete(tag));
    };
    plan.addWishes.forEach((q) => send('wishlist.add', q));
    plan.removeWishes.forEach((q) => send('wishlist.remove', q));

    if (!migrated.current) {
      migrated.current = true;
      // Title-only, verbatim: its query must equal the wish text or the next
      // pass would register a second wish beside it.
      if (plan.orphanWishes.length > 0) {
        void want.add(plan.orphanWishes.map((q) => ({ artist: '', title: q, sourceKind: 'manual' })))
          .catch((e) => reportFailure('Move wishes onto the want list', e));
      }
      /* Wishes from before auto-download was the default get it switched on,
         ONCE ever — the flag keeps a later "off" in ⋯ from being undone at
         the next launch. */
      if (!autoMigrated()) {
        state.items.filter((w) => !w.auto).forEach((w) => {
          void client.request('wishlist.auto', { query: w.query, auto: true }).catch(() => {});
        });
        markAutoMigrated();
      }
    }
  }, [client, state, want]);

  const byKey = useMemo(
    () => new Map((state?.items ?? []).map((w) => [wishKey(w.query), w])),
    [state],
  );

  const autoQueries = useMemo(
    () => new Set((state?.items ?? []).filter((w) => w.auto).map((w) => w.query)),
    [state],
  );

  const wishFor = useCallback(
    (entry: WantEntry) => byKey.get(wishKey(queryForEntry(entry))),
    [byKey],
  );

  const setAuto = useCallback((query: string, auto: boolean) => {
    void client?.request('wishlist.auto', { query, auto })
      .catch((e) => reportFailure('Auto-download', e));
  }, [client]);

  const setFilters = useCallback((query: string, filters: WishFilters | null) => {
    void client?.request('wishlist.filters', { query, filters })
      .catch((e) => reportFailure('Wish filters', e));
  }, [client]);

  const remove = useCallback((entry: WantEntry) => {
    const wish = wishFor(entry);
    want.remove([entry.id]);
    if (wish) void client?.request('wishlist.remove', { query: wish.query }).catch(() => {});
  }, [client, want, wishFor]);

  return {
    wishFor,
    intervalSeconds: state?.intervalSeconds ?? 0,
    wishCount: state?.items.length ?? 0,
    autoQueries,
    setAuto,
    setFilters,
    remove,
  };
}
