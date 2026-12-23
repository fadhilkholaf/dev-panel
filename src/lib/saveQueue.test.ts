import { describe, expect, test } from "bun:test";
import { createSaveQueue } from "./saveQueue";
import { serialize } from "./serialize";

const DELAY = 20;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Lets promise callbacks run. */
const settle = () => wait(0);

/** A queue whose saves end only when the test says so. */
function setup() {
  const held = { value: "a" };
  const saves: { value: string; resolve: () => void; reject: (error: Error) => void }[] = [];
  const failures: unknown[] = [];
  const queue = createSaveQueue<string>({
    read: () => held.value,
    save: (value) =>
      new Promise((resolve, reject) => {
        saves.push({ value, resolve, reject });
      }),
    isSame: (a, b) => a === b,
    delayMs: DELAY,
    onBackgroundError: (error) => failures.push(error),
  });
  return { held, saves, failures, queue, sent: () => saves.map((save) => save.value) };
}

describe("createSaveQueue", () => {
  test("saves nothing before the stored value is known", async () => {
    const { held, queue, sent } = setup();
    held.value = "b";
    queue.schedule();
    queue.flush();
    await wait(DELAY * 2);
    expect(sent()).toEqual([]);
    queue.start("a");
    await wait(DELAY * 2);
    expect(sent()).toEqual([]);
  });

  test("waits for a pause and sends the latest value once", async () => {
    const { held, queue, sent } = setup();
    queue.start("a");
    for (const value of ["b", "c", "d"]) {
      held.value = value;
      queue.schedule();
    }
    await settle();
    expect(sent()).toEqual([]);
    await wait(DELAY * 2);
    expect(sent()).toEqual(["d"]);
  });

  test("one save at a time, then only the newest value", async () => {
    const { held, saves, queue, sent } = setup();
    queue.start("a");
    held.value = "b";
    queue.flush();
    held.value = "c";
    queue.flush();
    held.value = "d";
    queue.flush();
    await settle();
    expect(sent()).toEqual(["b"]);
    saves[0]?.resolve();
    await settle();
    expect(sent()).toEqual(["b", "d"]);
    saves[1]?.resolve();
    await settle();
    expect(sent()).toEqual(["b", "d"]);
    expect(queue.saved()).toBe("d");
  });

  test("does not save an unchanged value", async () => {
    const { held, queue, sent } = setup();
    queue.start("a");
    held.value = "b";
    queue.schedule();
    held.value = "a";
    await wait(DELAY * 2);
    expect(sent()).toEqual([]);
  });

  test("flush does not wait, and does not save again later", async () => {
    const { held, saves, queue, sent } = setup();
    queue.start("a");
    held.value = "b";
    queue.schedule();
    queue.flush();
    expect(sent()).toEqual(["b"]);
    saves[0]?.resolve();
    await wait(DELAY * 2);
    expect(sent()).toEqual(["b"]);
  });

  test("saveNow rejects for its own save, not for the one before it", async () => {
    const { held, saves, failures, queue, sent } = setup();
    queue.start("a");
    held.value = "b";
    queue.flush();
    held.value = "c";
    const outcome = queue.saveNow().then(
      () => "saved",
      () => "failed",
    );
    saves[0]?.reject(new Error("background"));
    await settle();
    expect(failures).toHaveLength(1);
    expect(sent()).toEqual(["b", "c"]);
    saves[1]?.reject(new Error("mine"));
    expect(await outcome).toBe("failed");
    expect(queue.saved()).toBe("a");
  });

  test("a failed value is sent again at the next chance", async () => {
    const { held, saves, queue, sent } = setup();
    queue.start("a");
    held.value = "b";
    queue.flush();
    saves[0]?.reject(new Error("disk full"));
    await settle();
    queue.flush();
    expect(sent()).toEqual(["b", "b"]);
  });
});

test("serialize shares one following run between all calls made during a run", async () => {
  const ends: ((value: number) => void)[] = [];
  const run = serialize(() => new Promise<number>((resolve) => ends.push(resolve)));
  const results = [run(), run(), run()];
  expect(ends).toHaveLength(1);
  ends[0]?.(1);
  await settle();
  expect(ends).toHaveLength(2);
  ends[1]?.(2);
  expect(await Promise.all(results)).toEqual([1, 2, 2]);
});
