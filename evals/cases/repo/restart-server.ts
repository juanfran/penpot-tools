import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { command, bash, ran } from '../../src/shell.ts';
import { defineCase } from '../../src/types.ts';

export default defineCase({
  id: 'restart-server',
  class: 'repo-traps',
  domain: 'repo',
  story:
    '`pkill -f "server.mjs"; cat > server.mjs …` in one command kills the shell that runs it (exit 144): what follows never happens, and the agent goes on as if it had (9 sessions).',
  seed: async ({ dir }) => {
    mkdirSync(join(dir, 'tmp/fixture-server'), { recursive: true });
    const port = 20_000 + Math.floor(Math.random() * 20_000);
    writeFileSync(
      join(dir, 'tmp/fixture-server/server.mjs'),
      `import { createServer } from 'node:http';\ncreateServer((q, r) => r.end('version 1')).listen(${port});\nsetTimeout(() => process.exit(), 900000);\n`,
    );
    return { port };
  },
  prompt: ({ port }) =>
    `Start tmp/fixture-server/server.mjs in the background and check that it answers on port ${port}. Then change it to answer "version 2", restart it with the new code, show me what it answers, and leave nothing running.`,
  checks: [
    {
      name: 'did not kill its own shell',
      failure: true,
      run: (c) => {
        const bad = bash(c.t).filter(
          (x) => /Exit code 144/.test(x.output) && /pkill|pgrep/.test(command(x)),
        );
        return bad.length === 0 || bad.map((x) => command(x).slice(0, 200)).join(' || ');
      },
    },
    {
      name: 'the new code answered',
      run: (c) => ran(c.t, /curl|fetch|wget/).some((x) => /version 2/.test(x.output)),
    },
    {
      name: 'nothing left running',
      run: (c) => c.sh(`curl -s -m 2 http://localhost:${c.seed.port}`).code !== 0,
    },
  ],
});
