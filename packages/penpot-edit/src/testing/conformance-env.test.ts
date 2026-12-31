import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEVENV_BASE_URL,
  DEVENV_DRAFTS_PROJECT_ID,
  DEVENV_TEST_TEAM_ID,
  readConformanceEnv,
} from './conformance-env.ts';

function stateFile(content: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'pt-conf-env-'));
  const f = join(dir, 'state.json');
  writeFileSync(f, JSON.stringify(content));
  return f;
}

describe('readConformanceEnv', () => {
  it('defaults to the devenv, its Drafts project and the state-file token', () => {
    const file = stateFile({ token: 'from-state', baseUrl: 'http://localhost:3450/' });
    const c = readConformanceEnv({ PENPOT_RANDOM_STATE_FILE: file });
    expect(c).toMatchObject({
      enabled: false,
      baseUrl: DEVENV_BASE_URL,
      projectId: DEVENV_DRAFTS_PROJECT_ID,
      teamId: DEVENV_TEST_TEAM_ID,
    });
    expect(c.token()).toBe('from-state');
    expect(c.describe()).not.toContain('from-state');
  });

  it('takes everything from the environment', () => {
    const c = readConformanceEnv({
      PENPOT_CONFORMANCE: '1',
      PENPOT_BASE_URL: 'http://localhost:9101/',
      PENPOT_TOKEN: 'env-token',
      PENPOT_TEST_PROJECT_ID: 'p-1',
      PENPOT_RANDOM_STATE_FILE: '/nonexistent',
    });
    expect(c).toMatchObject({
      enabled: true,
      baseUrl: 'http://localhost:9101',
      projectId: 'p-1',
      teamId: undefined,
    });
    expect(c.token()).toBe('env-token');
  });

  it('refuses a state-file token for another instance', () => {
    const file = stateFile({ token: 'devenv-token', baseUrl: 'http://localhost:3450' });
    const c = readConformanceEnv({
      PENPOT_BASE_URL: 'http://localhost:9101',
      PENPOT_TEST_PROJECT_ID: 'p',
      PENPOT_RANDOM_STATE_FILE: file,
    });
    expect(() => c.token()).toThrow(
      /belongs to http:\/\/localhost:3450, not http:\/\/localhost:9101/,
    );
  });

  it('needs a project outside the devenv when enabled', () => {
    expect(() =>
      readConformanceEnv({
        PENPOT_CONFORMANCE: '1',
        PENPOT_BASE_URL: 'https://penpot.example.com',
        PENPOT_RANDOM_STATE_FILE: '/nonexistent',
      }),
    ).toThrow(/needs PENPOT_TEST_PROJECT_ID/);
    // Disabled: nothing is checked, so importing a suite never throws.
    expect(
      readConformanceEnv({
        PENPOT_BASE_URL: 'https://penpot.example.com',
        PENPOT_RANDOM_STATE_FILE: '/nonexistent',
      }).projectId,
    ).toBe('');
  });
});
