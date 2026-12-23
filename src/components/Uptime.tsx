import { formatUptime } from "../lib/format";
import { useNow } from "../state/clock";

/** Mount it only while the command runs: it is what keeps the shared clock ticking. */
export function Uptime({ startedAt }: { startedAt: number }) {
  return (
    <span className="numeric" title={`Running since ${new Date(startedAt).toLocaleString()}`}>
      {formatUptime(useNow() - startedAt)}
    </span>
  );
}
