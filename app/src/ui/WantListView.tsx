/*
 * Seek — the Want List.
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * DISCOVERY.md's bar for this screen: it should feel like a personal notebook,
 * not an inbox. So entries are grouped by where they stand in the loop rather
 * than sorted by a column, artwork is allowed to take space, and where each
 * one came from is on the row — a link you saved in October is only useful if
 * you can still tell why you saved it.
 *
 * What it deliberately does NOT do is search on its own. Every search here is
 * one the user asked for, one at a time: Soulseek throttles clients that search
 * faster than the server allows, and a "Search all" that fired twenty queries
 * at once is exactly how an account gets rate-limited.
 */

import { useMemo, useState } from 'react';
import type { WantEntry, WantSession } from '../data/wantStore.ts';
import type { WantlistState } from '../data/discoverStore.ts';
import type { WishLink } from '../data/wantWishSync.ts';
import type { WishHits } from '../data/wishHits.ts';
import type { Filters, WishFilters } from '../domain/types.ts';
import type { MenuItem, MenuRequest } from './ContextMenu.tsx';
import type { AutoClaim } from '../../../shared/protocol.ts';
import { wantlistEntries } from '../domain/wantlistImport.ts';
import { describeAutoRules, describeFilters } from '../domain/wishFilters.ts';
import type { AutoRules } from '../domain/autoWishlist.ts';
import { since } from '../domain/format.ts';
import { PROVIDER_LABEL } from '../domain/discoverUrl.ts';
import type { UrlProvider } from '../domain/discoverUrl.ts';
import {
  IconDiscogs, IconEmpty, IconFilters, IconRelease, IconSearch, SourceIcon,
} from '../icons/index.tsx';

/** Everything a row needs; App builds it once and both screens share it. */
export interface WantRowsProps {
  want: WantSession;
  link: WishLink;
  hits: WishHits;
  /** The wish's own results, ranked — or a live search if it has none yet. */
  onOpenHits(query: string): void;
  /** The search screen's filters, offered as a wish's starting point. */
  currentFilters: Filters;
  openMenu(request: MenuRequest): void;
  /** Auto-download's ledger: what is downloading, and what waits for you. */
  claims: AutoClaim[];
  /** Keep the downloaded copy — the entry becomes "Got it". */
  onApprove(query: string): void;
  /** Not this copy: drop it and keep looking. */
  onReject(query: string): void;
  /** Where the spectrogram is, for a closer look before deciding. */
  onOpenReview(): void;
}

/** The claim this entry's wish holds, if any. Skipped and rejected ones hold nothing. */
function claimOf(query: string | undefined, claims: AutoClaim[]): AutoClaim | undefined {
  if (!query) return undefined;
  return claims.find((c) => c.query === query && c.status !== 'skipped' && c.status !== 'rejected');
}

/** Reads after "every", so it keeps seconds and hours. */
function span(seconds: number): string {
  if (seconds < 120) return `${seconds} seconds`;
  const m = Math.round(seconds / 60);
  if (m < 120) return `${m} minutes`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} hours` : `${Math.round(h / 24)} days`;
}

/**
 * Upstream searches ONE wish per interval, in turn (search.py
 * `_do_next_wishlist_search`), so with 35 entries each comes round every 35
 * intervals — "every 12 minutes" would promise far more.
 */
function cadence(intervalSeconds: number, count: number): string {
  if (intervalSeconds <= 0 || count === 0) return 'Seek keeps looking for everything here while it is open.';
  if (count === 1) return `Seek keeps looking every ${span(intervalSeconds)} while it is open.`;
  return `Seek keeps looking while it is open — each one comes round about every `
    + `${span(intervalSeconds * count)}.`;
}

/** `Filters` is UI-shaped and holds a Set; the wire cannot. */
function toWire(f: Filters): WishFilters {
  return { ...f, formats: [...f.formats] };
}

/** -1 ready to review · 0 new finds · 1 has copies · 2 still looking · 3 got it. */
function rank(entry: WantEntry, p: WantRowsProps): number {
  if (entry.status === 'downloaded') return 3;
  const wish = p.link.wishFor(entry);
  const claim = claimOf(wish?.query, p.claims);
  if (claim?.status === 'awaiting-review') return -1;
  if (claim) return 0;
  const hit = wish ? p.hits.byQuery[wish.query] : undefined;
  if (hit?.unseen) return 0;
  return (hit?.sources.length ?? 0) > 0 ? 1 : 2;
}

function Row({ entry, p }: { entry: WantEntry; p: WantRowsProps }) {
  const source = entry.sourceKind === 'manual' || entry.sourceKind === 'fingerprint'
    ? null
    : PROVIDER_LABEL[entry.sourceKind as UrlProvider];
  const wish = p.link.wishFor(entry);
  const hit = wish ? p.hits.byQuery[wish.query] : undefined;
  const found = hit?.sources.length ?? 0;
  const fresh = hit?.fresh.length ?? 0;
  const done = entry.status === 'downloaded';
  const claim = claimOf(wish?.query, p.claims);
  const query = wish?.query ?? p.want.queryFor(entry);

  const menu = (x: number, y: number) => {
    const items: MenuItem[] = [
      { id: 'now', label: 'Search now', run: () => p.onOpenHits(query) },
    ];
    if (wish) {
      items.push({
        id: 'auto',
        label: wish.auto ? 'Stop auto-downloading' : 'Auto-download when found',
        hint: 'held for review',
        run: () => p.link.setAuto(wish.query, !wish.auto),
      });
      items.push(wish.filters
        ? { id: 'filters', label: 'Clear filters', run: () => p.link.setFilters(wish.query, null) }
        : {
          id: 'filters', label: 'Use current search filters',
          run: () => p.link.setFilters(wish.query, toWire(p.currentFilters)),
        });
    }
    items.push(done
      ? { id: 'undone', label: 'Keep looking again', separated: true,
        run: () => p.want.update(entry.id, { status: 'pending' }) }
      : { id: 'done', label: 'Mark as got it', separated: true,
        run: () => p.want.update(entry.id, { status: 'downloaded' }) });
    if (entry.sourceUrl) {
      const url = entry.sourceUrl;
      items.push({ id: 'link', label: 'Open link', run: () => window.open(url, '_blank', 'noopener,noreferrer') });
    }
    items.push({ id: 'remove', label: 'Remove', danger: true, separated: true, run: () => p.link.remove(entry) });
    p.openMenu({ x, y, title: entry.album ?? entry.title, items });
  };

  return (
    <li
      className="want"
      data-status={entry.status}
      data-unseen={fresh > 0 ? 'true' : undefined}
      onContextMenu={(e) => { e.preventDefault(); menu(e.clientX, e.clientY); }}
    >
      <span className="want__art" aria-hidden>
        {entry.artworkUri
          ? <img className="want__img" src={entry.artworkUri} alt="" />
          : <IconRelease size={16} painted={1.3} />}
      </span>

      <span className="want__body">
        <span className="want__line">
          {entry.artist && <span className="want__artist">{entry.artist}</span>}
          <span className="want__title">{entry.album ?? entry.title}</span>
        </span>
        <span className="want__meta">
          <SourceIcon kind={entry.sourceKind} size={14} />
          <span>{source ? `From ${source}` : 'Added by hand'}</span>
          <span>·</span>
          <span>{since(entry.addedAt)}</span>
          {entry.label && <><span>·</span><span>{entry.label}</span></>}
          {entry.year !== null && <><span>·</span><span className="tnum">{entry.year}</span></>}
          {wish?.filters && <><span>·</span><span className="wish__filters">{describeFilters(wish.filters)}</span></>}
          {wish?.auto && <><span>·</span><span className="want__auto">auto</span></>}
        </span>
      </span>

      <span className="want__actions">
        {done ? (
          <span className="wish__found">Got it</span>
        ) : claim?.status === 'awaiting-review' ? (
          <>
            <button
              type="button"
              className="wish__found wish__found--new pressable"
              title={`Downloaded from ${claim.user}. Opens it with its spectrogram.`}
              onClick={p.onOpenReview}
            >
              Ready
            </button>
            <button type="button" className="btn btn--primary pressable" onClick={() => p.onApprove(claim.query)}>
              Keep
            </button>
            <button
              type="button"
              className="btn pressable"
              title="Not this copy: Seek keeps looking for another."
              onClick={() => p.onReject(claim.query)}
            >
              Try another
            </button>
          </>
        ) : claim ? (
          <span className="want__looking" title={`From ${claim.user}`}>
            {claim.status === 'analysing' ? 'Checking…' : 'Downloading…'}
          </span>
        ) : found > 0 ? (
          <button
            type="button"
            className={fresh > 0 ? 'wish__found wish__found--new pressable' : 'wish__found pressable'}
            title={`${found} files from ${hit?.peerCount ?? 0} people. Shows them, best first.`}
            onClick={() => p.onOpenHits(query)}
          >
            <span className="tnum">{fresh > 0 ? fresh : found}</span>
            {fresh > 0 ? ' new' : found === 1 ? ' copy' : ' copies'}
          </button>
        ) : (
          <span className="want__looking">Looking</span>
        )}
        <button
          type="button"
          className="want__remove pressable"
          aria-label={`More for ${entry.title}`}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            menu(r.left, r.bottom + 4);
          }}
        >
          ⋯
        </button>
      </span>
    </li>
  );
}

/**
 * One list, found first: new finds, then things with copies, then still
 * looking (newest first), with what you already got folded away at the
 * bottom. A digging session renders its own entries through this too.
 */
export function WantRows({ entries, rows }: { entries: WantEntry[]; rows: WantRowsProps }) {
  const sorted = useMemo(
    () => entries
      .map((e) => ({ e, r: rank(e, rows) }))
      .sort((a, b) => a.r - b.r || b.e.addedAt - a.e.addedAt),
    [entries, rows],
  );
  const live = sorted.filter((x) => x.r < 3).map((x) => x.e);
  const got = sorted.filter((x) => x.r === 3).map((x) => x.e);

  return (
    <>
      {live.length > 0 && (
        <ul className="wants__list">
          {live.map((entry) => <Row key={entry.id} entry={entry} p={rows} />)}
        </ul>
      )}
      {got.length > 0 && (
        <details className="wants__group">
          <summary className="wants__head">
            <span>Got it</span>
            <span className="wants__count tnum">{got.length}</span>
          </summary>
          <ul className="wants__list">
            {got.map((entry) => <Row key={entry.id} entry={entry} p={rows} />)}
          </ul>
        </details>
      )}
    </>
  );
}

/**
 * The Discogs wantlist import.
 *
 * Two steps, deliberately, exactly like the playlist import: reading someone's
 * wantlist and adding several hundred rows to their want list are different
 * decisions, and the second should be made looking at the first one's result.
 *
 * The count of what is ALREADY here is the point of the middle step. A
 * collector who imports twice wants to know the second run added four things,
 * not that it "imported 312 releases" again.
 */
function DiscogsImport({
  want, wantlist, onFetch, onClear, onOpenSettings,
}: {
  want: WantSession;
  wantlist: WantlistState | null;
  onFetch(): void;
  onClear(): void;
  onOpenSettings?(): void;
}) {
  const mapped = useMemo(
    () => (wantlist ? wantlistEntries(wantlist.items) : []),
    [wantlist],
  );

  /* Matched on the same artist+title key the importer dedups with, so the
   * number shown is the number that will actually land. */
  const already = useMemo(() => {
    const here = new Set(want.entries.map(
      (e) => `${e.artist} ${e.title}`.trim().toLowerCase(),
    ));
    return mapped.filter((e) => here.has(`${e.artist} ${e.title}`.trim().toLowerCase())).length;
  }, [want.entries, mapped]);

  const fresh = mapped.length - already;

  if (!wantlist) {
    return (
      <button type="button" className="btn pressable" onClick={onFetch}>
        <IconDiscogs size={14} painted={1.5} />
        <span>Import your Discogs wantlist</span>
      </button>
    );
  }

  if (wantlist.loading) {
    return <p className="wants__import-note">Reading your Discogs wantlist…</p>;
  }

  if (wantlist.error) {
    return (
      <div className="wants__import">
        <p className="wants__import-note" role="alert">
          {wantlist.needs === 'discogsToken'
            ? 'Seek needs a Discogs personal access token to read your wantlist.'
            : 'Could not read your Discogs wantlist.'}
        </p>
        <div className="wants__import-actions">
          {wantlist.needs === 'discogsToken' && onOpenSettings && (
            <button type="button" className="btn btn--primary pressable" onClick={onOpenSettings}>
              Open Settings
            </button>
          )}
          <button type="button" className="btn pressable" onClick={onClear}>Dismiss</button>
        </div>
      </div>
    );
  }

  return (
    <div className="wants__import">
      <p className="wants__import-note">
        <strong className="tnum">{wantlist.total}</strong>
        {wantlist.total === 1 ? ' release on ' : ' releases on '}
        {wantlist.username ? `${wantlist.username}'s ` : 'your '}
        Discogs wantlist.
        {already > 0 && (
          <>
            {' '}
            <span className="tnum">{already}</span>
            {already === 1 ? ' is' : ' are'} already here.
          </>
        )}
        {/* Same contract as the catalogue and the playlist: a truncated list
            that claims to be whole is worse than one that admits it. */}
        {!wantlist.complete && (
          <> Only the first <span className="tnum">{mapped.length}</span> were read.</>
        )}
      </p>
      <div className="wants__import-actions">
        {fresh > 0 ? (
          <button
            type="button"
            className="btn btn--primary pressable"
            onClick={() => { void want.add(mapped); onClear(); }}
          >
            Add {fresh} to the want list
          </button>
        ) : (
          <span className="wants__import-note">Nothing new to add.</span>
        )}
        <button type="button" className="btn pressable" onClick={onClear}>Cancel</button>
      </div>
    </div>
  );
}

export function WantListView({
  signedIn, wantlist, onFetchWantlist, onClearWantlist, onOpenSettings,
  autoRules, onOpenAutoRules, ...rows
}: WantRowsProps & {
  signedIn: boolean;
  /** The fetched Discogs wantlist, before anything is added. */
  wantlist?: WantlistState | null;
  onFetchWantlist?(): void;
  onClearWantlist?(): void;
  onOpenSettings?(): void;
  /** What auto-download accepts, said on its button. */
  autoRules?: AutoRules;
  onOpenAutoRules?(): void;
}) {
  const { want } = rows;
  const [filter, setFilter] = useState('');

  const matching = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return want.entries;
    return want.entries.filter((e) => (
      `${e.artist} ${e.title} ${e.album ?? ''} ${e.label ?? ''}`
        .toLowerCase().includes(needle)
    ));
  }, [want.entries, filter]);

  return (
    <>
      <header data-tauri-drag-region="deep" className="header header--plain">
        <h1 className="pane__title">Want List</h1>
        <p className="pane__subtitle">
          {signedIn
            ? cadence(rows.link.intervalSeconds, rows.link.wishCount)
            : 'Sign in and Seek keeps looking for everything here.'}
        </p>
        <div className="wants__tools">
          {want.entries.length > 0 && (
            <input
              className="settings__input"
              value={filter}
              placeholder="Filter the want list…"
              aria-label="Filter the want list"
              spellCheck={false}
              onChange={(e) => setFilter(e.target.value)}
            />
          )}
          {autoRules && onOpenAutoRules && (
            <button
              type="button"
              className="btn pressable"
              title="What auto-download may take, for everything on this list. Opens Settings."
              onClick={onOpenAutoRules}
            >
              <IconFilters size={14} painted={1.5} />
              <span>Auto-download: {describeAutoRules(autoRules)}</span>
            </button>
          )}
          {onFetchWantlist && onClearWantlist && (
            <DiscogsImport
              want={want}
              wantlist={wantlist ?? null}
              onFetch={onFetchWantlist}
              onClear={onClearWantlist}
              onOpenSettings={onOpenSettings}
            />
          )}
        </div>
      </header>

      <div className="pane__scroll">
        {want.entries.length === 0 ? (
          <div className="empty empty--section">
            <span className="empty__icon"><IconEmpty size={28} painted={1.3} /></span>
            <p className="empty__title">Nothing on the list</p>
            <p className="empty__body">
              Paste a YouTube, Bandcamp or Discogs link into the search field and
              press ⌥↵, or right-click any result and choose Keep looking. Seek
              searches for it on its own and notifies you when it turns up.
            </p>
          </div>
        ) : matching.length === 0 ? (
          <div className="empty empty--section">
            <span className="empty__icon"><IconSearch size={28} painted={1.3} /></span>
            <p className="empty__title">Nothing matches that</p>
            <p className="empty__body">
              {want.entries.length} {want.entries.length === 1 ? 'entry is' : 'entries are'} on
              the list — the filter is hiding {want.entries.length === 1 ? 'it' : 'them all'}.
            </p>
          </div>
        ) : (
          <div className="wants">
            <WantRows entries={matching} rows={rows} />
          </div>
        )}
      </div>
    </>
  );
}
