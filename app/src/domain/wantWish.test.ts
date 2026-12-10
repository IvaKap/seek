import { describe, expect, it } from 'vitest';
import { reconcile, wishKey } from './wantWish.ts';

const entry = (artist: string, title: string, status = 'pending' as const, album: string | null = null) =>
  ({ artist, title, album, status }) as { artist: string; title: string; album: string | null; status: 'pending' | 'downloaded' };

describe('reconcile', () => {
  it('registers a wish for an entry that has none', () => {
    expect(reconcile([entry('Burial', 'Archangel')], [])).toEqual({
      addWishes: ['Burial Archangel'], removeWishes: [], orphanWishes: [],
    });
  });

  it('matches loosely and reports the exact upstream text', () => {
    const r = reconcile([entry('Burial', 'Archangel')], ['burial  ARCHANGEL']);
    expect(r).toEqual({ addWishes: [], removeWishes: [], orphanWishes: [] });
  });

  it('drops the wish of a downloaded entry', () => {
    const r = reconcile([entry('Burial', 'Untrue', 'downloaded' as never)], ['Burial Untrue']);
    expect(r.removeWishes).toEqual(['Burial Untrue']);
    expect(r.addWishes).toEqual([]);
  });

  it('never wishes for a downloaded entry', () => {
    expect(reconcile([entry('A', 'B', 'downloaded' as never)], []).addWishes).toEqual([]);
  });

  it('a release searches for its album', () => {
    expect(reconcile([entry('Burial', 'Archangel', 'pending', 'Untrue')], []).addWishes)
      .toEqual(['Burial Untrue']);
  });

  it('reports wishes no entry claims as orphans', () => {
    expect(reconcile([entry('A', 'B')], ['A B', 'old wish']).orphanWishes).toEqual(['old wish']);
  });

  it('an orphan stored as a title-only entry claims its wish back', () => {
    expect(reconcile([entry('', 'old  wish')], ['old wish'])).toEqual({
      addWishes: [], removeWishes: [], orphanWishes: [],
    });
  });

  it('two entries with the same query ask for one wish', () => {
    expect(reconcile([entry('A', 'B'), entry('a', 'b')], []).addWishes).toEqual(['A B']);
  });

  it('wishKey collapses space and case', () => {
    expect(wishKey('  Foo   BAR ')).toBe('foo bar');
  });
});
