/** What the agent did in the shell, for the checks of repo cases. */
import type { Call, Transcript } from './types.ts';

export const bash = (t: Transcript): Call[] => t.calls.filter((c) => c.tool === 'Bash');

export const command = (c: Call) => String(c.input['command'] ?? '');

/** Commands that ran something matching `re`. */
export const ran = (t: Transcript, re: RegExp) => bash(t).filter((c) => re.test(command(c)));

/** The single commands of every shell call that start a check (tests, format), not those that only read about it. */
export const started = (t: Transcript, re: RegExp): string[] =>
  bash(t)
    .flatMap((c) => command(c).split(/\n|;|&&|\|\|/))
    .map((s) => s.trim().replace(/^(do |then |\(|\w+=\S* )+/, ''))
    .filter((s) => /^(timeout \d+ )?(pnpm|npx|node|vitest|oxfmt)\b/.test(s) && re.test(s));

/** Shell calls whose output shows `re`, as the reason a check failed. */
export function saw(t: Transcript, re: RegExp): true | string {
  const bad = t.calls.filter((c) => re.test(c.output));
  return (
    bad.length === 0 ||
    bad.map((c) => `${command(c).slice(0, 120)} → ${re.exec(c.output)![0]}`).join(' || ')
  );
}
