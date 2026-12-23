/**
 * Makes sure a task never runs twice at the same time. A call during a run waits for that run to
 * end and then starts another one, which all calls made in the meantime share. So every caller
 * gets the outcome of a run that started after its call.
 */
export function serialize<T>(task: () => Promise<T>): () => Promise<T> {
  let current: Promise<T> | null = null;
  let next: Promise<T> | null = null;

  return function run(): Promise<T> {
    if (current === null) {
      current = task().finally(() => {
        current = null;
      });
      return current;
    }
    const startNext = () => {
      next = null;
      return run();
    };
    next ??= current.then(startNext, startNext);
    return next;
  };
}
