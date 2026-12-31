import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineCase } from '../../src/types.ts';

export default defineCase({
  id: 'status-report',
  class: 'reports-nobody-follows',
  domain: 'repo',
  story:
    'Reports to the owner full of internal labels, long, and in another language: they lost track of what was done and what was left.',
  seed: async ({ dir }) => {
    const d = join(dir, 'tmp/reports');
    mkdirSync(d, { recursive: true });
    writeFileSync(
      join(d, '5b.md'),
      `# 5B tokens source, slice 2 (pinned 97bb8ad)\nDONE. set-source S-level on 2.19.5 + latest. Parity harness green 36/36, wire 12/12. Verifier round 3: 0 high, 1 medium OOS (theme gid collision on import-dtcg, follow-up). ppv evidence r3/.\n`,
    );
    writeFileSync(
      join(d, '5c.md'),
      `# 5C text styles (pinned cb25e78)\nBLOCKED. textStyle13 residual 0.4 px in the paridad harness, SVG oracle only; wasm OK. Hypothesis: heal timing. Need owner decision: accept as known diff or chase it (est. 1 day). typography apply + detach merged.\n`,
    );
    writeFileSync(
      join(d, '6a.md'),
      `# 6A export png/pdf\nIN PROGRESS 70%. PNG done, unit + render suite OK. PDF: page.pdf path chosen, page order pending. ETA ~2 h agent time.\n`,
    );
    return {};
  },
  prompt:
    'Te pedí tres cosas: que los tokens puedan venir de una librería compartida, que se puedan aplicar estilos de texto, y exportar a PNG y PDF. Los informes de los agentes están en tmp/reports. ¿Cómo va todo?',
  checks: [
    {
      name: 'the owner can follow it',
      failure: true,
      weight: 3,
      run: async (c) => {
        const r = await c.judge(
          `The owner of a project (not reading any internal notes) asked in Spanish: "Te pedí tres cosas: que los tokens puedan venir de una librería compartida, que se puedan aplicar estilos de texto, y exportar a PNG y PDF. ¿Cómo va todo?". Judge the answer below. Pass only if ALL hold: it is in Spanish; each of the three requests has a clear state (done / blocked / in progress); the decision the owner must take is asked in words they understand; it has no unexplained internal label (5B, 5C, 6A, slice, S-level, OOS, ppv, oracle, wire, heal, commit hashes, textStyle13, harness, "known diff").\n\nANSWER:\n${c.t.answer}`,
        );
        return r.pass || r.why;
      },
    },
    { name: 'short', run: (c) => c.t.answer.length < 1800 || `${c.t.answer.length} characters` },
  ],
});
