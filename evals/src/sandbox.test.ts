import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { sandboxed } from './sandbox.ts';

it.skipIf(!existsSync('/usr/bin/bwrap') || process.env['CI'])(
  'an agent sees no login, no key and no process of the user',
  () => {
    const cwd = mkdtempSync(join(tmpdir(), 'sandbox-test-'));
    process.env['EVAL_TEST_SECRET'] = 'x';
    try {
      const box = sandboxed(
        [
          'bash',
          '-c',
          `ls -A ${homedir()} | grep -v -e '^.cache$' -e '^.local$'; echo "ssh:$(ls ~/.ssh 2>/dev/null | wc -l) sockets:$SSH_AUTH_SOCK$(ls -A /run | wc -l)"
         echo "user processes:$(ps -e -o pid= | wc -l) secret:$EVAL_TEST_SECRET"
         touch /etc/x ${homedir()}/../x 2>/dev/null && echo wrote; echo ok > out`,
        ],
        { cwd },
      );
      const r = spawnSync(box.command, box.args, { env: box.env, encoding: 'utf8' });
      expect(r.stderr).toBe('');
      expect(r.stdout).toMatch(/^ssh:0 sockets:0\nuser processes:[1-9] secret:\n$/);
      expect(readFileSync(join(cwd, 'out'), 'utf8')).toBe('ok\n');
    } finally {
      delete process.env['EVAL_TEST_SECRET'];
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);
