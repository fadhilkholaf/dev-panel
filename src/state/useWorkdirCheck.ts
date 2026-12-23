import { useEffect, useState } from "react";
import { checkWorkdir, toAppError } from "../lib/ipc";
import type { WorkdirCheck } from "../lib/types";

const DEBOUNCE_MS = 250;

export type WorkdirResult = { check: WorkdirCheck } | { error: string };

/** Null until the backend has answered for exactly this folder. */
export function useWorkdirCheck(projectId: string, cwd: string): WorkdirResult | null {
  const [answer, setAnswer] = useState<{ cwd: string; result: WorkdirResult } | null>(null);

  useEffect(() => {
    let active = true;
    const settle = (result: WorkdirResult) => {
      if (active) setAnswer({ cwd, result });
    };
    const timer = setTimeout(() => {
      checkWorkdir(projectId, cwd).then(
        (check) => settle({ check }),
        (error: unknown) => settle({ error: toAppError(error).message }),
      );
    }, DEBOUNCE_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [projectId, cwd]);

  return answer?.cwd === cwd ? answer.result : null;
}
