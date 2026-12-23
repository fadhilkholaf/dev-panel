const pad = (value: number) => String(value).padStart(2, "0");

/** "42s", "3m 05s", "2h 14m", "3d 4h". */
export function formatUptime(ms: number): string {
  // The clock can move backwards, or tick slightly behind the backend's timestamp.
  const seconds = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (minutes === 0) return `${seconds}s`;
  if (hours === 0) return `${minutes}m ${pad(seconds % 60)}s`;
  if (hours < 24) return `${hours}h ${pad(minutes % 60)}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** Windows reports crashes as large codes that are only recognisable (and searchable) in hex. */
export function formatExitCode(code: number): string {
  if (code >= 0 && code <= 0xffff) return String(code);
  if (code < 0 && code >= -0xffff) return String(code);
  return `0x${(code >>> 0).toString(16).toUpperCase().padStart(8, "0")}`;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
