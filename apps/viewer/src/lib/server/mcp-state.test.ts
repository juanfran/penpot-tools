import { describe, expect, it } from 'vitest';
import type { PenpotState } from '@penpot-tools/local-state';
import { withSelection } from './mcp-state';

describe('withSelection', () => {
  const now = new Date('2026-11-26T00:00:00.000Z');
  const selection = { fileId: 'f', pageId: 'p' };

  it("records the session's instance and token with the selection", () => {
    const state: PenpotState = { token: 'old', baseUrl: 'https://design.penpot.app', selection };
    const next = withSelection(
      state,
      selection,
      { token: 'local', baseUrl: 'http://localhost:3450' },
      now,
    );
    expect(next).toEqual({
      token: 'local',
      baseUrl: 'http://localhost:3450',
      selection,
      updatedAt: now.toISOString(),
    });
  });

  it('skips the write when nothing changed', () => {
    const state: PenpotState = { token: 't', baseUrl: 'http://localhost:3450', selection };
    expect(
      withSelection(state, { ...selection }, { token: 't', baseUrl: 'http://localhost:3450' }, now),
    ).toBeNull();
    expect(withSelection(state, { ...selection }, undefined, now)).toBeNull();
  });

  describe('selectionChangedAt: only another file or page moves it', () => {
    const before = '2026-11-25T00:00:00.000Z';
    const base: PenpotState = {
      token: 't',
      baseUrl: 'http://localhost:3450',
      selection: { ...selection, shapeId: 's1' },
      updatedAt: before,
      selectionChangedAt: before,
    };
    const session = { token: 't', baseUrl: 'http://localhost:3450' };

    it('another page or file: now', () => {
      const next = withSelection(base, { fileId: 'f', pageId: 'p2' }, session, now)!;
      expect(next.selectionChangedAt).toBe(now.toISOString());
      const other = withSelection(base, { fileId: 'g', pageId: 'p' }, session, now)!;
      expect(other.selectionChangedAt).toBe(now.toISOString());
    });

    it('a shape click, a cleared shape or a new token: updatedAt only', () => {
      for (const next of [
        withSelection(base, { ...selection, shapeId: 's2' }, session, now)!,
        withSelection(base, { ...selection }, session, now)!,
        withSelection(base, { ...selection, shapeId: 's1' }, { ...session, token: 'u' }, now)!,
      ]) {
        expect(next.updatedAt).toBe(now.toISOString());
        expect(next.selectionChangedAt).toBe(before);
      }
    });

    it('a state from an older viewer: no selectionChangedAt is made up on the same page', () => {
      // its updatedAt may be a layer click: not a choice of page
      const old: PenpotState = { ...base, selectionChangedAt: undefined };
      const next = withSelection(old, { ...selection, shapeId: 's2' }, session, now)!;
      expect(next).not.toHaveProperty('selectionChangedAt');
      expect(next.updatedAt).toBe(now.toISOString());
      // another page: now
      const moved = withSelection(old, { fileId: 'f', pageId: 'p2' }, session, now)!;
      expect(moved.selectionChangedAt).toBe(now.toISOString());
    });

    it('a reload (no layer shown) clears the stored layer, keeps the team, and is no choice of page', () => {
      const withTeam: PenpotState = { ...base, selection: { ...base.selection!, teamId: 'team' } };
      const next = withSelection(withTeam, { ...selection }, session, now)!;
      expect(next.selection).toEqual({ ...selection, teamId: 'team' });
      expect(next.selectionChangedAt).toBe(before);
      // sent again (StrictMode runs effects twice): nothing to write
      expect(withSelection(next, { ...selection }, session, now)).toBeNull();
    });
  });
});
