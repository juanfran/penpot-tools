/** Collects what happened while applying changes locally. */
export interface ApplyReport {
  /**
   * Changes Penpot itself would also turn into a no-op (target missing,
   * invalid move…), with the reason. Not an error: the backend behaves the
   * same, but callers usually want to know.
   */
  skipped: Array<{ index: number; type: string; reason: string }>;
  /**
   * Places where the local result is known to differ from what the backend
   * computes (e.g. boolean path content). A replica with entries here should
   * be refetched before it is trusted again.
   */
  approximate: string[];
}

export class UnsupportedChangeError extends Error {
  constructor(what: string) {
    super(`applyChanges: unsupported ${what}`);
    this.name = 'UnsupportedChangeError';
  }
}

export class ApplyContext {
  readonly report: ApplyReport = { skipped: [], approximate: [] };
  index = 0;

  skip(change: { type?: string } | object, reason: string): void {
    this.report.skipped.push({
      index: this.index,
      type: (change as { type?: string }).type ?? '?',
      reason,
    });
  }

  approximate(what: string): void {
    this.report.approximate.push(what);
  }

  unsupported(what: string): never {
    throw new UnsupportedChangeError(what);
  }
}
