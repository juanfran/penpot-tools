/**
 * File discovery: `list_files` (teams → projects → files) and the cheap
 * "does this file still exist" check `get_current_selection` and
 * `pages create-file` use when the viewer selection points at a deleted
 * file.
 */
import { UUID_RE } from '@penpot-tools/penpot-model';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { PenpotApiError } from '@penpot-tools/penpot-edit';
import { engine, type EngineContext } from '../runtime.ts';
import { readState } from '../state.ts';
import { fail, guard, ok } from './result.ts';
import { versionsReport } from './write/file-ops.ts';
import { consumersReport } from './write/library-sync.ts';
import { READ_ANNOTATIONS } from './write/schemas.ts';

export interface TeamRow {
  id: string;
  name: string;
  isDefault?: boolean;
  permissions?: { canEdit?: boolean };
}

export interface ProjectRow {
  id: string;
  name: string;
  teamId: string;
  isDefault?: boolean;
  /** Pinned by this profile (Penpot's dashboard sidebar, `update-project-pin`). */
  isPinned?: boolean;
  count?: number;
  /** Set on a project in the trash (Penpot still lists it). */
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

export function rpcOf(ctx: EngineContext): Rpc {
  return <T>(method: string, body: unknown) => ctx.client.rpc<T>(method, body);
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
    `  project "${p.name}" ${p.id}${p.isDefault ? ' · drafts' : ''}${p.isPinned ? ' · pinned' : ''} · ${total} file(s)`,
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
  const selected = (await readState()).selection?.fileId;
  if (args.projectId && !UUID_RE.test(args.projectId.trim()))
    throw new Error(
      `list_files: projectId ${JSON.stringify(args.projectId)} is not a project id: list_files without it (or with teamId) lists the projects and their ids.`,
    );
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
 * A team's trash (Penpot's dashboard "Deleted"): the deleted files by
 * project (a deleted project with its files), when Penpot purges each, and
 * the call that restores it. `get-team-deleted-files` lists files only: a
 * deleted project with no file comes back with none of them, so it is not
 * listed (Penpot's dashboard does not show it either).
 */
export async function trashReport(ctx: EngineContext, teamId: string): Promise<string> {
  const rpc = rpcOf(ctx);
  const [teams, projects, rows] = await Promise.all([
    rpc<TeamRow[]>('get-teams', {}),
    rpc<ProjectRow[]>('get-projects', { teamId }),
    rpc<Array<FileRow & { willBeDeletedAt?: string }>>('get-team-deleted-files', { teamId }),
  ]);
  const team = teams.find((t) => t.id === teamId);
  if (!team)
    throw new Error(
      `team ${teamId} is not one of the token's teams (list_files without teamId lists them).`,
    );
  const lines = [`# Trash of team "${team.name}" ${teamId}`];
  if (!rows.length) return [...lines, '(empty)'].join('\n');
  const when = (iso?: string) => (iso ? `${iso.slice(0, 10)}` : '?');
  // bounded: a team's trash can hold thousands of files and many projects
  const PER_PROJECT = 20;
  const TOTAL = 200;
  const MAX_PROJECTS = 25;
  let shown = 0;
  const byProject = new Map<string, typeof rows>();
  for (const r of rows) byProject.set(r.projectId, [...(byProject.get(r.projectId) ?? []), r]);
  const groups = [...byProject];
  if (groups.some(([pid]) => projects.find((x) => x.id === pid)?.deletedAt))
    lines.push(
      'a deleted project comes back with all its files: pages({ops:[{op:"restore-project", projectId}]}); a file of a live project: pages({fileId, ops:[{op:"restore-file"}]})',
    );
  let listed = 0;
  for (const [pid, files] of groups) {
    if (listed >= MAX_PROJECTS || shown >= TOTAL) break;
    listed++;
    const p = projects.find((x) => x.id === pid);
    const deleted = !!p?.deletedAt;
    lines.push(
      `  project "${p?.name ?? '?'}" ${pid}${deleted ? ` · deleted (purged ${when(p?.deletedAt ?? undefined)}) · ${files.length} file(s)` : ''}`,
    );
    const room = Math.max(0, Math.min(PER_PROJECT, TOTAL - shown));
    shown += Math.min(room, files.length);
    for (const f of files.slice(0, room))
      lines.push(
        `    "${f.name}" ${f.id} · purged ${when(f.willBeDeletedAt ?? (deleted ? (p?.deletedAt ?? undefined) : undefined))}`,
      );
    if (files.length > room)
      lines.push(
        `    … ${files.length - room} more file(s) of this project in the trash${deleted ? ' (restore-project brings them all back)' : ''}`,
      );
  }
  // past the detailed ones: each project by name and id (what restore-project
  // takes), in one line, still bounded
  const rest = groups.slice(listed);
  if (rest.length) {
    const MORE = 100;
    const brief = rest.slice(0, MORE).map(([pid, f]) => {
      const p = projects.find((x) => x.id === pid);
      return `"${p?.name ?? '?'}" ${pid}${p?.deletedAt ? ' (deleted)' : ''} · ${f.length}`;
    });
    lines.push(
      `  ${rest.length} more project(s) in the trash (name, id, files): ${brief.join('; ')}${rest.length > MORE ? `; … ${rest.length - MORE} more` : ''}`,
    );
  }
  return lines.join('\n');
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
        'Teams → projects → files. consumersOf for library users, versionsOf to list or compare versions, trashOf for team trash.',
      inputSchema: {
        teamId: z.string().optional(),
        projectId: z.string().optional(),
        consumersOf: z.string().optional(),
        versionsOf: z.string().optional(),
        compare: z
          .string()
          .optional()
          .describe('versionsOf file id or link required. Version id or exact label vs now'),
        with: z.string().optional().describe('Target version id or exact label'),
        pageId: z.string().optional().describe('Compare one page'),
        trashOf: z.string().optional(),
      },
      annotations: READ_ANNOTATIONS,
    },
    guard('list_files', async (args) => {
      if (
        [args.teamId, args.projectId, args.consumersOf, args.versionsOf, args.trashOf].filter(
          Boolean,
        ).length > 1
      )
        return fail('list_files: pass one of teamId, projectId, consumersOf, versionsOf, trashOf.');
      if (args.compare !== undefined && !args.versionsOf)
        return fail('list_files: compare needs versionsOf (file id or link).');
      if (args.compare === undefined && (args.with !== undefined || args.pageId !== undefined))
        return fail('list_files: with and pageId need compare and versionsOf.');
      if (args.trashOf) return ok(await trashReport(await engine(), args.trashOf));
      if (args.versionsOf) return ok(await versionsReport(await engine(), args.versionsOf, args));
      if (args.consumersOf)
        return ok(await consumersReport(await engine(), args.consumersOf, false));
      return ok(await listFiles(await engine(), args));
    }),
  );
}
