/** Run the CLI in-process against a {@link FakePenpotClient}. */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ReplicaFile } from '@penpot-tools/penpot-edit';
import { FakePenpotClient } from '@penpot-tools/penpot-edit/testing';
import { main } from './main.ts';
import type { Runtime } from './runtime.ts';

export const SECRET = 'pt-secret-token-0123456789';
export const FIXTURES = new URL('./__fixtures__/', import.meta.url).pathname;

export interface Harness {
  client: FakePenpotClient;
  rt: Runtime;
  dir: string;
  run(...argv: string[]): Promise<{ code: number; out: string; err: string; json: any }>;
  writes(): number;
}

export function harness(files: ReplicaFile[], extra: Partial<Runtime> = {}): Harness {
  const client = new FakePenpotClient(files);
  const dir = mkdtempSync(join(tmpdir(), 'penpot-cli-'));
  let out: string[] = [];
  let err: string[] = [];
  const rt: Runtime = {
    io: { out: (s) => void out.push(s), err: (s) => void err.push(s) },
    env: { PENPOT_TOKEN: SECRET, PENPOT_TOOLS_JOURNAL_DIR: join(dir, 'journal') },
    cwd: dir,
    createClient: () => client,
    lock: { dir: join(dir, 'locks') },
    ...extra,
  };
  return {
    client,
    rt,
    dir,
    async run(...argv) {
      out = [];
      err = [];
      const code = await main(argv, rt);
      const o = out.join('');
      let json: unknown;
      try {
        json = JSON.parse(o);
      } catch {
        json = undefined;
      }
      return { code, out: o, err: err.join(''), json };
    },
    writes: () => client.calls.filter((c) => c.method === 'updateFile').length,
  };
}

export function fixture(name: string): string {
  return readFileSync(join(FIXTURES, name), 'utf8');
}
