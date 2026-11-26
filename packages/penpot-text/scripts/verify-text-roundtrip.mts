/**
 * Write text shapes built + measured by penpot-text into a throwaway file on a
 * live Penpot, read them back and check that the stored content,
 * position-data and size are exactly what was sent. Deletes the file after.
 *
 *   node scripts/verify-text-roundtrip.mts [--project <projectId>] [--keep] [--json] [--png <out.png>]
 *
 * `--png` draws the STORED position-data (read back from Penpot) the way
 * Penpot's SVG renderer does, with the instance's font files.
 * `--workspace-png` opens the file in the real Penpot workspace (WASM
 * renderer), screenshots it, then reads the file again and reports whatever
 * Penpot rewrote on open (auto-size heal, position-data refresh).
 *
 * Env: PENPOT_BASE_URL (default http://localhost:3450), PENPOT_TOKEN (default:
 * token in ~/.config/penpot-tools/state.json), PENPOT_PROJECT_ID.
 */
import { writeFileSync } from 'node:fs';
import { closeTextMeasurer, renderTextsToPng, type PositionDataEntry } from '../src/index.ts';
import { BASE_URL, readToken, rpc } from './lib/penpot-rpc.mts';
import { deepDiff } from './lib/verify-text.mts';
import { screenshotWorkspace } from './lib/workspace-shot.mts';
import { verifyTextRoundTrip } from './lib/verify-text.mts';

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(`--${n}`);
const value = (n: string) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

const projectId =
  value('project') ?? process.env['PENPOT_PROJECT_ID'] ?? '08e7d139-a774-812a-8009-01b8a3e029e3';

try {
  const workspacePng = value('workspace-png');
  const keep = flag('keep') || workspacePng !== undefined;
  const result = await verifyTextRoundTrip({ projectId, keep, log: (m) => console.log(m) });
  if (flag('json')) console.log(JSON.stringify(result, null, 2));
  let failed = 0;
  for (const c of result.cases) {
    const ok = c.contentMatches && c.positionDataMatches && c.geometryMatches;
    if (!ok) failed++;
    console.log(
      `${ok ? 'OK  ' : 'FAIL'} ${c.name}: content ${c.contentMatches ? '=' : '≠'}, position-data ${c.positionDataMatches ? '=' : '≠'} (${c.sent.measured.positionData.length} fragments), size ${c.sent.measured.width}x${c.sent.measured.height}`,
    );
    for (const d of c.diffs.slice(0, 20)) console.log(`     ${d}`);
    for (const w of c.warnings) console.log(`     warning: ${w}`);
  }
  const png = value('png');
  if (png) {
    const buf = await renderTextsToPng(
      result.cases.map((c) => ({
        positionData: (c.stored['positionData'] ?? []) as PositionDataEntry[],
        x: c.stored['x'] as number,
        y: c.stored['y'] as number,
        width: c.stored['width'] as number,
        height: c.stored['height'] as number,
      })),
      { baseUrl: BASE_URL, token: readToken() },
    );
    writeFileSync(png, buf);
    console.log(`wrote ${png}`);
  }
  if (workspacePng) {
    const project = await rpc<{ teamId: string }>('get-project', { id: projectId });
    await screenshotWorkspace({
      teamId: project.teamId,
      fileId: result.fileId,
      pageId: result.pageId,
      out: workspacePng,
    });
    console.log(`wrote ${workspacePng}`);
    type F = {
      revn: number;
      data: { pagesIndex: Record<string, { objects: Record<string, Record<string, unknown>> }> };
    };
    const after = await rpc<F>('get-file', { id: result.fileId, features: result.features });
    console.log(`revn after opening in Penpot: ${after.revn}`);
    for (const c of result.cases) {
      const now = after.data.pagesIndex[result.pageId]!.objects[c.shapeId] ?? {};
      const healed = [
        ...deepDiff(c.stored['width'], now['width'], 'width', [], 0.01),
        ...deepDiff(c.stored['height'], now['height'], 'height', [], 0.01),
        ...deepDiff(c.stored['content'], now['content'], 'content'),
      ];
      const pdChanged = deepDiff(
        c.stored['positionData'],
        now['positionData'],
        'positionData',
        [],
        0.5,
      );
      console.log(
        `  ${c.name}: ${healed.length ? `Penpot changed ${healed.join('; ')}` : 'size/content untouched'}${pdChanged.length ? `; position-data rewritten (${pdChanged.length} values moved > 0.5px)` : ''}`,
      );
    }
    if (!flag('keep')) {
      await rpc('delete-file', { id: result.fileId });
      console.log(`deleted file ${result.fileId}`);
    }
  }
  if (flag('keep')) console.log(`kept file ${result.fileId} (page ${result.pageId})`);
  process.exitCode = failed ? 1 : 0;
} finally {
  await closeTextMeasurer();
}
