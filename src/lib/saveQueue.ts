import { serialize } from "./serialize";

interface SaveQueueOptions<T> {
  /** The value to save, read at the moment a save starts, so an old value is never sent. */
  read: () => T;
  save: (value: T) => Promise<void>;
  isSame: (a: T, b: T) => boolean;
  delayMs: number;
  /** For saves that nobody waits for. */
  onBackgroundError: (error: unknown) => void;
}

/** Saves one value: the latest wins, one save at a time, and nothing before `start`. */
export function createSaveQueue<T>(options: SaveQueueOptions<T>) {
  let saved: { value: T } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const cancelTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const push = serialize(async () => {
    const value = options.read();
    if (saved === null || options.isSame(value, saved.value)) return;
    await options.save(value);
    saved = { value };
  });

  /** Saves without waiting any longer. */
  const flush = () => {
    cancelTimer();
    if (saved !== null) push().catch(options.onBackgroundError);
  };

  return {
    /** Call it once the stored value is known. */
    start(value: T) {
      saved = { value };
    },
    /** Saves once there has been no further call for `delayMs`. */
    schedule() {
      if (saved === null) return;
      cancelTimer();
      timer = setTimeout(flush, options.delayMs);
    },
    flush,
    /** Saves now. Rejects if that fails. */
    saveNow(): Promise<void> {
      cancelTimer();
      return push();
    },
    /** What was last saved or loaded. */
    saved: (): T | null => saved?.value ?? null,
  };
}
