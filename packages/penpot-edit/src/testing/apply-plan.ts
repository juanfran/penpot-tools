/** Applying plans in unit tests. Not in `index.ts`: that is the package's `./testing` export, this needs vitest. */
import { expect } from 'vitest';
import type { Change } from '@penpot-tools/penpot-model';
import { applyChanges } from '../apply/index.ts';
import { compareReplicas } from '../conformance/compare.ts';
import { simulate } from '../simulate.ts';
import type { ReplicaFile, WritePlan } from '../types.ts';

/** A copy of `file` with the plan applied. */
export function applied(file: ReplicaFile, plan: { changes: Change[] }): ReplicaFile {
  const post = structuredClone(file);
  applyChanges(post, plan.changes);
  return post;
}

/** {@link applied}, for a plan that must be sound and whose inverse must put the file back. */
export function appliedChecked(file: ReplicaFile, plan: WritePlan): ReplicaFile {
  const sim = simulate(file, plan.changes);
  expect(sim.hazards).toEqual([]);
  expect(sim.structure).toEqual([]);
  expect(sim.report.skipped).toEqual([]);
  const post = applied(file, plan);
  expect(compareReplicas(applied(post, { changes: plan.inverse }), file)).toEqual([]);
  return post;
}
