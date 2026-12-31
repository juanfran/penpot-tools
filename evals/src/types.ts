import type { ReplicaFile } from '@penpot-tools/penpot-edit';

/** One tool call of a run, with what it answered. */
export interface Call {
  /** Without the `mcp__penpot-viewer__` prefix. */
  tool: string;
  /** Of our MCP (not Claude Code's own tools). */
  mcp: boolean;
  input: Record<string, unknown>;
  output: string;
  images: number;
  error: boolean;
  /** Seconds between the call and its answer. */
  seconds: number;
}

export interface Transcript {
  calls: Call[];
  /** What the agent said, in order; the last one is its answer. */
  texts: string[];
  answer: string;
  turns: number;
  /** Tokens in context at the first and the last request. */
  contextStart: number;
  contextEnd: number;
  outputTokens: number;
  seconds: number;
  /** Why the run ended when it was not the agent's own end (`error_max_budget_usd`, a rate limit…). */
  aborted?: string;
}

export interface EvalFile {
  id: string;
  name: string;
  pageId: string;
  url: string;
}

/** Calls the MCP of the working tree directly (to seed a case and to look at the result). */
export type Mcp = (
  tool: string,
  args: Record<string, unknown>,
) => Promise<{ text: string; error: boolean; images: Buffer[] }>;

export interface SeedContext {
  mcp: Mcp;
  /** A new throwaway file in the test project. */
  createFile(name?: string): Promise<EvalFile>;
  /** Imports HTML into the file's first page; the ids are in the answer. */
  html(file: EvalFile, markup: string, args?: Record<string, unknown>): Promise<string>;
  /** The run's working directory. */
  dir: string;
}

export interface RunContext<Seed = Record<string, unknown>> {
  seed: Seed;
  dir: string;
  t: Transcript;
  mcp: Mcp;
  /** The stored file, as Penpot has it now. */
  file(f: EvalFile): Promise<ReplicaFile>;
  /** Penpot's render of a layer, as a PNG file for `judge`. */
  shot(f: EvalFile, layerId: string): Promise<string>;
  /** Shell command in the working directory (repo cases). */
  sh(cmd: string, timeoutMs?: number): { code: number; out: string };
  /** Asks a model that did not take part. `images`: files it looks at. */
  judge(question: string, images?: string[]): Promise<{ pass: boolean; why: string }>;
}

export interface Check<Seed = Record<string, unknown>> {
  name: string;
  /** The real-world failure this case re-creates: the case "reproduces" when one of these fails. */
  failure?: boolean;
  weight?: number;
  run(c: RunContext<Seed>): boolean | string | Promise<boolean | string>;
}

export interface EvalCase<Seed = Record<string, unknown>> {
  id: string;
  /** The failure class (evals/README.md). */
  class: string;
  /** `mcp`: a user asks for something in Penpot. `repo`: an agent develops this repo. */
  domain: 'mcp' | 'repo';
  /** What went wrong for real, and where it was seen. */
  story: string;
  prompt: string | ((seed: Seed) => string);
  seed?(c: SeedContext): Promise<Seed>;
  /** `read-only` registers no write tool. */
  mode?: 'read-only' | 'read-write';
  checks: Check<Seed>[];
  timeoutMs?: number;
}

/** A case with its seed's type inferred. */
export function defineCase<Seed = Record<string, unknown>>(c: EvalCase<Seed>): EvalCase {
  return c as unknown as EvalCase;
}
