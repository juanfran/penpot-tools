/**
 * File discovery: `list_files` (teams → projects → files) and the cheap
 * "does this file still exist" check `get_current_selection` and
 * `pages create-file` use when the viewer selection points at a deleted
 * file.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { PenpotApiError } from '@penpot-tools/penpot-edit';
import { engine, type EngineContext } from '../runtime.ts';
import { readState } from '../state.ts';
import { fail, guard, ok } from './result.ts';
import { versionsReport } from './write/file-ops.ts';
import { consumersReport } from './write/library-sync.ts';
import { READ_ANNOTATIONS } from './write/schemas.ts';

interface TeamRow {
  id: string;
  name: string;
  isDefault?: boolean;
  permissions?: { canEdit?: boolean };
}

interface ProjectRow {
  id: string;
  name: string;
  teamId: string;
  isDefault?: boolean;
  count?: number;
  deletedAt?: string | null;
}

interface FileRow {
  id: string;
  name: string;
  projectId: string;
  modifiedAt?: string;
  isShared?: boolean;
}

type Rpc = <T>(method: string, body: unknown) => Promise<T>;

function rpcOf(ctx: EngineContext): Rpc | undefined {
  const rpc = ctx.client.rpc;
  if (!rpc) return undefined;
  return <T>(method: string, body: unknown) => rpc.call(ctx.client, method, body) as Promise<T>;
}

/** Files shown per project: few across every team, the endpoint's 10 for one team. */
const PER_PROJECT_ALL = 5;
const PER_PROJECT_TEAM = 10;

const when = (iso: unknown) =>
  typeof iso === 'string' && iso.length >= 16 ? ` · ${iso.slice(0, 16).replace('T', ' ')}` : '';

function fileLine(f: FileRow, selected: string | undefined): string {
  return `    "${f.name}" ${f.id}${when(f.modifiedAt)}${f.isShared ? ' · library' : ''}${
    f.id === selected ? ' · viewer selection' : ''
  }`;
}

function projectBlock(
  p: ProjectRow,
  files: FileRow[],
  max: number,
  selected: string | undefined,
): string[] {
  const total = Math.max(p.count ?? files.length, files.length);
  const shown = files.slice(0, max);
  const lines = [
    `  project "${p.name}" ${p.id}${p.isDefault ? ' · drafts' : ''} · ${total} file(s)`,
    ...shown.map((f) => fileLine(f, selected)),
  ];
  if (total > shown.length) {
    lines.push(`    … ${total - shown.length} more: list_files({projectId: "${p.id}"})`);
  }
  return lines;
}

const teamLine = (t: TeamRow) =>
  `team "${t.name}" ${t.id}${t.isDefault ? ' · default' : ''}${
    t.permissions?.canEdit === false ? ' · viewer role (no writes)' : ''
  }`;

export async function listFiles(
  ctx: EngineContext,
  args: { teamId?: string; projectId?: string },
): Promise<string> {
  const rpc = rpcOf(ctx);
  if (!rpc) throw new Error('this client cannot list files.');
  const selected = (await readState()).selection?.fileId;
  if (args.projectId) {
    const [project, files] = await Promise.all([
      rpc<ProjectRow>('get-project', { id: args.projectId }),
      rpc<FileRow[]>('get-project-files', { projectId: args.projectId }),
    ]);
    return projectBlock(project, files, Infinity, selected).join('\n').slice(2);
  }
  const teams = (await rpc<TeamRow[]>('get-teams', {})).filter(
    (t) => !args.teamId || t.id === args.teamId,
  );
  if (!teams.length) {
    throw new Error(
      args.teamId
        ? `team ${args.teamId} is not one of the token's teams (list_files without teamId lists them).`
        : 'the token belongs to no team.',
    );
  }
  const max = args.teamId ? PER_PROJECT_TEAM : PER_PROJECT_ALL;
  const blocks = await Promise.all(
    teams.map(async (t) => {
      const [projects, recent] = await Promise.all([
        rpc<ProjectRow[]>('get-projects', { teamId: t.id }),
        rpc<FileRow[]>('get-team-recent-files', { teamId: t.id }),
      ]);
      const lines = [teamLine(t)];
      // Drafts first, then Penpot's order (most recently modified).
      const live = projects
        .filter((p) => !p.deletedAt)
        .sort((a, b) => Number(!!b.isDefault) - Number(!!a.isDefault));
      for (const p of live) {
        const files = recent.filter((f) => f.projectId === p.id);
        lines.push(...projectBlock(p, files, max, selected));
      }
      if (!live.length) lines.push('  (no projects)');
      return lines.join('\n');
    }),
  );
  return blocks.join('\n');
}

/**
 * Whether `fileId` still exists, from `get-file-info` (one indexed row; no
 * file download). `unknown` when Penpot could not say (old instance, network).
 */
export async function fileStatus(
  ctx: EngineContext,
  fileId: string,
): Promise<'ok' | 'missing' | 'unknown'> {
  const rpc = rpcOf(ctx);
  if (!rpc) return 'unknown';
  try {
    const info = await rpc<{ deletedAt?: string | null } | null>('get-file-info', { id: fileId });
    return info && !info.deletedAt ? 'ok' : 'missing';
  } catch (err) {
    return err instanceof PenpotApiError && err.status === 404 ? 'missing' : 'unknown';
  }
}

/** The team's Drafts project id, or undefined when Penpot does not say. */
export async function draftsProject(
  ctx: EngineContext,
  teamId: string,
): Promise<string | undefined> {
  const rpc = rpcOf(ctx);
  if (!rpc) return undefined;
  try {
    const projects = await rpc<ProjectRow[]>('get-projects', { teamId });
    return projects.find((p) => p.isDefault && !p.deletedAt)?.id;
  } catch {
    return undefined;
  }
}

export function registerFilesTool(server: McpServer): void {
  server.registerTool(
    'list_files',
    {
      title: 'Teams, projects and files',
      description:
        "Teams → projects → files the token can open (id, name, last modified), newest first; marks Drafts, libraries and the viewer selection. teamId: one team; projectId: all of one project's files; consumersOf: a library's users; versionsOf: a file's saved versions.",
      inputSchema: {
        teamId: z.string().optional(),
        projectId: z.string().optional(),
        consumersOf: z.string().optional(),
        versionsOf: z.string().optional(),
      },
      annotations: READ_ANNOTATIONS,
    },
    guard('list_files', async (args) => {
      if (
        [args.teamId, args.projectId, args.consumersOf, args.versionsOf].filter(Boolean).length > 1
      )
        return fail('list_files: pass one of teamId, projectId, consumersOf, versionsOf.');
      if (args.versionsOf) return ok(await versionsReport(await engine(), args.versionsOf));
      if (args.consumersOf)
        return ok(await consumersReport(await engine(), args.consumersOf, false));
      return ok(await listFiles(await engine(), args));
    }),
  );
}
