/**
 * What every command gets: configuration (base URL, token, journal), the
 * engine objects (client, replica store, journal) and an output that never
 * prints the token. Tests build a `Runtime` with a fake client and capture
 * the output.
 */
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import {
  Journal,
  PenpotClient,
  ReplicaStore,
  penpotTextMeasurer,
  type LayoutPassOptions,
  type LockOptions,
  type PenpotWriteClient,
  type ReplicaFile,
  type TextMeasureFn,
  type Uuid,
} from '@penpot-tools/penpot-edit';
import type { MeasureFn, TextMeasurer } from '@penpot-tools/markup';
import {
  catalogWithTeamFonts,
  fetchTeamFonts,
  penpotFontCatalog,
  type FontCatalog,
} from '@penpot-tools/penpot-text';

export interface Io {
  out(text: string): void;
  err(text: string): void;
}

export interface RenderFn {
  (opts: {
    baseUrl: string;
    token: string;
    fileId: string;
    pageId: string;
    objectId?: string;
    scale?: number;
  }): Promise<{ png: Buffer; width: number; height: number; renderer: string; warnings: string[] }>;
}

export interface Runtime {
  io: Io;
  env: Record<string, string | undefined>;
  cwd: string;
  /**
   * Penpot client factory. Default: `PenpotClient` over HTTP. `onWarning`
   * prints the client's notices (unknown team features, no partial saves)
   * to stderr.
   */
  createClient?: (cfg: {
    baseUrl: string;
    token: string;
    onWarning: (message: string) => void;
  }) => PenpotWriteClient;
  /** Test doubles for markup's measurers (default: Chromium + penpot-text). */
  markup?: { measureText?: TextMeasurer; measure?: MeasureFn };
  /** Test double for `lint --measure`. */
  lintMeasure?: TextMeasureFn;
  /** Test double for `render`. Default: apps/mcp's `renderWithPenpot`. */
  render?: RenderFn;
  /** Lock options for writes (tests point them to a temp dir). */
  lock?: LockOptions;
}

/** The values of a command, from its option table (as `parseArgs` gives them). */
export type OptionValues<
  O extends Record<string, { type: 'string' | 'boolean'; multiple?: boolean }>,
> = {
  -readonly [K in keyof O]?: O[K]['type'] extends 'boolean'
    ? boolean
    : O[K] extends { multiple: true }
      ? string[]
      : string;
};

/** Bad invocation: exit code 2, usage hint. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

/** Expected failure with a readable message: exit code 1. */
export class CliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliError';
  }
}

export interface GlobalOptions {
  'base-url'?: string;
  'token-file'?: string;
  'journal-dir'?: string;
  json?: boolean;
}

export const GLOBAL_OPTIONS = {
  'base-url': { type: 'string' },
  'token-file': { type: 'string' },
  'journal-dir': { type: 'string' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;

export const DEFAULT_BASE_URL = 'https://design.penpot.app';

/** One command invocation: lazily created engine objects + output helpers. */
export class Context {
  readonly json: boolean;
  private token: string | null = null;
  private clientInstance: PenpotWriteClient | null = null;
  private storeInstance: ReplicaStore | null = null;
  private journalInstance: Journal | null = null;

  constructor(
    readonly rt: Runtime,
    readonly globals: GlobalOptions,
  ) {
    this.json = !!globals.json;
  }

  path(p: string): string {
    return isAbsolute(p) ? p : resolve(this.rt.cwd, p);
  }

  get baseUrl(): string {
    return (this.globals['base-url'] ?? this.rt.env['PENPOT_BASE_URL'] ?? DEFAULT_BASE_URL).replace(
      /\/+$/,
      '',
    );
  }

  /** `--token-file`, else `PENPOT_TOKEN`. Never printed (see `redact`). */
  getToken(): string {
    if (this.token) return this.token;
    let t: string | undefined;
    const file = this.globals['token-file'];
    if (file) {
      try {
        t = readFileSync(this.path(file), 'utf8').trim();
      } catch (err) {
        throw new CliError(
          `cannot read --token-file: ${(err as NodeJS.ErrnoException).code ?? err}`,
        );
      }
      if (!t) throw new CliError('--token-file is empty');
    } else {
      t = this.rt.env['PENPOT_TOKEN']?.trim();
    }
    if (!t) throw new UsageError('no Penpot token: set PENPOT_TOKEN or pass --token-file <path>');
    this.token = t;
    return t;
  }

  get client(): PenpotWriteClient {
    if (!this.clientInstance) {
      const cfg = {
        baseUrl: this.baseUrl,
        token: this.getToken(),
        onWarning: (message: string) => this.err(`warning: ${message}\n`),
      };
      this.clientInstance = this.rt.createClient
        ? this.rt.createClient(cfg)
        : new PenpotClient({ ...cfg, clientName: 'penpot-tools-cli/0.1.0' });
    }
    return this.clientInstance;
  }

  /** What `executeWrite` re-lays out with: texts the layout resizes are measured with penpot-text. */
  get layout(): LayoutPassOptions {
    const baseUrl = this.baseUrl;
    const token = this.getToken();
    // a text in the file's team font is measured with it (not the fallback)
    const catalogs = new Map<string, Promise<FontCatalog>>();
    const catalogFor = (teamId: string) => {
      let p = catalogs.get(teamId);
      if (!p) {
        p = fetchTeamFonts({ baseUrl, token, teamId, clientName: 'penpot-tools-cli/0.1.0' })
          .then((fonts) => (fonts.length ? catalogWithTeamFonts(fonts) : penpotFontCatalog()))
          .catch(() => penpotFontCatalog());
        catalogs.set(teamId, p);
      }
      return p;
    };
    return { measureText: penpotTextMeasurer({ baseUrl, token, catalogFor }) };
  }

  get store(): ReplicaStore {
    if (!this.storeInstance) this.storeInstance = new ReplicaStore(this.client);
    return this.storeInstance;
  }

  get journal(): Journal {
    if (!this.journalInstance) {
      const dir = this.globals['journal-dir'] ?? this.rt.env['PENPOT_TOOLS_JOURNAL_DIR'];
      this.journalInstance = new Journal(dir ? { dir: this.path(dir) } : {});
    }
    return this.journalInstance;
  }

  /** What every command that writes passes to the engine. */
  writeArgs(v: { 'dry-run'?: boolean }) {
    return {
      client: this.client,
      store: this.store,
      journal: this.journal,
      layout: this.layout,
      dryRun: !!v['dry-run'],
      ...(this.rt.lock ? { lock: this.rt.lock } : {}),
    };
  }

  async file(fileId: string): Promise<ReplicaFile> {
    return this.store.get(fileId as Uuid);
  }

  /** Remove the token from anything about to be printed. */
  redact(text: string): string {
    const t = this.token ?? this.rt.env['PENPOT_TOKEN']?.trim();
    return t && t.length >= 4 ? text.split(t).join('***') : text;
  }

  out(text: string): void {
    this.rt.io.out(this.redact(text));
  }

  err(text: string): void {
    this.rt.io.err(this.redact(text));
  }

  /** Human text, unless `--json`. */
  say(text: string): void {
    if (!this.json) this.out(text.endsWith('\n') ? text : `${text}\n`);
  }

  emitJson(value: unknown): void {
    if (this.json) this.out(`${JSON.stringify(value, null, 2)}\n`);
  }
}

/** A page by id or by name. */
export function resolvePage(file: ReplicaFile, ref: string): Uuid {
  if (file.data.pagesIndex[ref]) return ref as Uuid;
  const matches = file.data.pages.filter((id) => file.data.pagesIndex[id]?.name === ref);
  if (matches.length === 1) return matches[0]!;
  const names = file.data.pages
    .map((id) => `"${file.data.pagesIndex[id]?.name}" (${id})`)
    .join(', ');
  if (matches.length > 1) throw new CliError(`several pages are named "${ref}": ${names}`);
  throw new CliError(`page "${ref}" not found; pages: ${names || 'none'}`);
}

/** The page holding a shape. */
export function pageOfShape(file: ReplicaFile, shapeId: string): Uuid {
  for (const id of file.data.pages) {
    const objects = file.data.pagesIndex[id]?.objects as Record<string, unknown> | undefined;
    if (objects?.[shapeId]) return id;
  }
  throw new CliError(`shape ${shapeId} not found in file ${file.id}`);
}

export function requireOpt(value: string | undefined, flag: string): string {
  if (!value) throw new UsageError(`missing ${flag}`);
  return value;
}
