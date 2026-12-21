/** list_files trashOf stays bounded: 20 files per project, 200 in all, the rest counted. */
import { describe, expect, it } from 'vitest';
import type { EngineContext } from '../runtime.ts';
import { trashReport } from './files.ts';

const TEAM = '22222222-2222-4222-8222-222222222222';

function ctxWith(rows: unknown[], projects: unknown[]): EngineContext {
  const rpc = async (m: string) =>
    m === 'get-teams' ? [{ id: TEAM, name: 'Kitchen' }] : m === 'get-projects' ? projects : rows;
  return { client: { rpc } } as unknown as EngineContext;
}

describe('trashReport', () => {
  it('caps the files listed per project and in all, and says how many more', async () => {
    const projects = [
      { id: 'p1', name: 'Old', teamId: TEAM, deletedAt: '2026-12-24T00:00:00Z' },
      ...Array.from({ length: 12 }, (_, i) => ({ id: `q${i}`, name: `Q${i}`, teamId: TEAM })),
    ];
    const rows = [
      ...Array.from({ length: 25 }, (_, i) => ({ id: `f${i}`, name: `F${i}`, projectId: 'p1' })),
      ...Array.from({ length: 12 * 20 }, (_, i) => ({
        id: `g${i}`,
        name: `G${i}`,
        projectId: `q${i % 12}`,
        willBeDeletedAt: '2026-12-30T00:00:00Z',
      })),
    ];
    const text = await trashReport(ctxWith(rows, projects), TEAM);
    expect(text).toMatch(
      /… 5 more file\(s\) of this project in the trash \(restore-project brings them all back\)/,
    );
    // purge date of a deleted project's files: the project's
    expect(text).toMatch(/"F0" f0 · purged 2026-12-24/);
    const listed = text.split('\n').filter((l) => /^ {4}"/.test(l)).length;
    expect(listed).toBe(200);
  });

  it('caps the projects listed too: many deleted projects stay a short answer', async () => {
    const projects = Array.from({ length: 60 }, (_, i) => ({
      id: `d${i}`,
      name: `D${i}`,
      teamId: TEAM,
      deletedAt: '2026-12-24T00:00:00Z',
    }));
    const rows = projects.map((p, i) => ({ id: `h${i}`, name: `H${i}`, projectId: p.id }));
    const text = await trashReport(ctxWith(rows, projects), TEAM);
    expect(text.split('\n').filter((l) => /^ {2}project /.test(l))).toHaveLength(25);
    // the rest by name and id, so restore-project can reach any of them
    expect(text).toMatch(
      /35 more project\(s\) in the trash \(name, id, files\): "D25" d25 \(deleted\) · 1; /,
    );
    expect(text).toMatch(/"D59" d59 \(deleted\) · 1$/m);
    expect(text.length).toBeLessThan(9000);
  });
});
