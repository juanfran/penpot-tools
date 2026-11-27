import { closeTextMeasurer } from '@penpot-tools/penpot-text';
import { main } from './main.ts';

const code = await main(process.argv.slice(2), {
  io: {
    out: (s) => void process.stdout.write(s),
    err: (s) => void process.stderr.write(s),
  },
  env: process.env,
  cwd: process.cwd(),
});
await closeTextMeasurer().catch(() => undefined);
process.exitCode = code;
// Chromium helpers (layout measurement) may keep handles open.
setTimeout(() => process.exit(code), 200).unref();
