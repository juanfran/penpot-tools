/**
 * Throwaway-file hygiene for the component conformance suites. `afterAll`
 * deletes what a run created even when tests fail; this also covers runs
 * that were killed (timeout, Ctrl-C) before `afterAll`: files are deleted on
 * SIGINT/SIGTERM, and every run first sweeps files of these suites left in
 * the test project by earlier runs (older than `staleMs`, so a concurrent
 * run is not disturbed).
 */
import type { Uuid } from '../../types.ts';

export const SUITE_FILE_RE =
  /^conformance-(components|components-lib|sync|legacy|legacy-lib)-(\d{4}-\d\d-\d\dT[\d:.]+Z)$/;

interface Client {
  getProjectFiles(projectId: Uuid): Promise<Array<{ id: Uuid; name: string }>>;
  deleteFile(fileId: Uuid): Promise<void>;
}

/** Delete files of these suites older than `staleMs` (default 1 h). Returns their names. */
export async function sweepStale(
  client: Client,
  projectId: Uuid,
  staleMs = 3_600_000,
): Promise<string[]> {
  const out: string[] = [];
  for (const f of await client.getProjectFiles(projectId)) {
    const m = SUITE_FILE_RE.exec(f.name);
    if (!m || Date.now() - Date.parse(m[2]!) < staleMs) continue;
    await client.deleteFile(f.id).catch(() => undefined);
    out.push(f.name);
  }
  return out;
}

/** Track files to delete; also on SIGINT/SIGTERM. Call `release()` from afterAll. */
export function trackFiles(client: Client): { add(id: Uuid): void; release(): Promise<void> } {
  const ids = new Set<Uuid>();
  const del = async () => {
    for (const id of ids) await client.deleteFile(id).catch(() => undefined);
    ids.clear();
  };
  const onSignal = (sig: NodeJS.Signals) => {
    void del().finally(() => process.kill(process.pid, sig));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  return {
    add: (id) => void ids.add(id),
    release: async () => {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      await del();
    },
  };
}
