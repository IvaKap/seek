// @vitest-environment jsdom
/* SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The merged list: found first, got-it folded away, a find opens its copies.
 */

import { StrictMode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { WantRows } from './WantListView.tsx';
import type { WantRowsProps } from './WantListView.tsx';
import type { WantEntry } from '../data/wantStore.ts';
import { queryForEntry } from '../data/wantStore.ts';

afterEach(cleanup);

const entry = (id: string, title: string, addedAt: number, status: WantEntry['status'] = 'pending'): WantEntry => ({
  id, artist: '', title, album: null, year: null, label: null, catalogNumber: null,
  sourceKind: 'manual', sourceUrl: null, sourceTitle: null, artworkUri: null,
  status, addedAt, searchedAt: null, notes: null, duration: null, tracklist: [], sessionId: null,
});

it('puts new finds first, then copies, then looking (newest first), got-it last', () => {
  const entries = [
    entry('a', 'looking old', 1),
    entry('b', 'has copies', 2),
    entry('c', 'looking new', 3),
    entry('d', 'new find', 0),
    entry('e', 'got it', 9, 'downloaded'),
  ];
  const onOpenHits = vi.fn();
  const hit = (n: number, unseen: boolean) => ({
    sources: new Array(n).fill({}), fresh: unseen ? new Array(n).fill({}) : [], unseen, peerCount: 1,
  });
  const props = {
    want: { queryFor: queryForEntry, update: vi.fn() },
    link: {
      wishFor: (e: WantEntry) => ({ query: e.title, filters: null, auto: false }),
      intervalSeconds: 0, wishCount: 0, setAuto: vi.fn(), setFilters: vi.fn(), remove: vi.fn(),
    },
    hits: { byQuery: { 'has copies': hit(4, false), 'new find': hit(2, true) } },
    onOpenHits,
    currentFilters: {},
    openMenu: vi.fn(),
    claims: [],
    onApprove: vi.fn(),
    onReject: vi.fn(),
    onOpenReview: vi.fn(),
  } as unknown as WantRowsProps;

  render(<StrictMode><WantRows entries={entries} rows={props} /></StrictMode>);

  const titles = screen.getAllByText(/looking|copies|find|got it/, { selector: '.want__title' })
    .map((n) => n.textContent);
  expect(titles).toEqual(['new find', 'has copies', 'looking new', 'looking old', 'got it']);
  expect(screen.getByText('Got it', { selector: '.wants__head span' }).closest('details')).not.toBeNull();

  fireEvent.click(screen.getByText('new').closest('button')!);
  expect(onOpenHits).toHaveBeenCalledWith('new find');
});

it('a downloaded copy waiting for review goes on top with Keep and Try another', () => {
  const onApprove = vi.fn();
  const onReject = vi.fn();
  const props = {
    want: { queryFor: queryForEntry, update: vi.fn() },
    link: {
      wishFor: (e: WantEntry) => ({ query: e.title, filters: null, auto: true }),
      intervalSeconds: 0, wishCount: 0, setAuto: vi.fn(), setFilters: vi.fn(), remove: vi.fn(),
    },
    hits: { byQuery: {} },
    onOpenHits: vi.fn(),
    currentFilters: {},
    openMenu: vi.fn(),
    claims: [
      { query: 'ready one', user: 'dj', transferId: 't', path: 'x.flac', status: 'awaiting-review' },
      { query: 'coming', user: 'dj', transferId: 'u', path: 'y.flac', status: 'downloading' },
    ],
    onApprove,
    onReject,
    onOpenReview: vi.fn(),
  } as unknown as WantRowsProps;

  render(<WantRows entries={[entry('a', 'coming', 5), entry('b', 'ready one', 1)]} rows={props} />);
  expect(screen.getAllByText(/ready one|coming/, { selector: '.want__title' }).map((n) => n.textContent))
    .toEqual(['ready one', 'coming']);
  expect(screen.getByText('Downloading…')).toBeTruthy();
  fireEvent.click(screen.getByText('Keep'));
  expect(onApprove).toHaveBeenCalledWith('ready one');
  fireEvent.click(screen.getByText('Try another'));
  expect(onReject).toHaveBeenCalledWith('ready one');
});
