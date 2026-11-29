/**
 * Per-key async queue inside one process: tasks with the same key (a file
 * id) run one after another, tasks with different keys run in parallel.
 */
export class KeyedQueue {
  private readonly tails = new Map<string, Promise<unknown>>();

  /** Run `task` after every earlier task with the same key has settled. */
  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev.then(task, task);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return next;
  }

  /** Keys with queued or running work. */
  get busyKeys(): string[] {
    return [...this.tails.keys()];
  }
}

/** Process-wide queue used by `executeWrite` unless another one is passed. */
export const defaultWriteQueue = new KeyedQueue();
