// Sample servers for mockBackend.ts. Development only.
import type {
  AppError,
  LogLine,
  Server,
  ServerInput,
  ServiceLogEvent,
  ServiceState,
  ServiceStatus,
} from "./types";

type Args = Record<string, unknown>;
type Fail = (code: AppError["code"], message: string, more?: Partial<AppError>) => never;

const RECENT_LINES = 500;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const ERRORS: Record<string, AppError> = {
  "host-key-unknown": {
    code: "host_key_unknown",
    message:
      "This computer has not connected to web-prod-1 before, so it cannot tell whether this is the right server. Connect once with ssh in a terminal, compare the fingerprint with the one from your provider, and then check again here.",
    detail:
      "No ED25519 host key is known for web-prod-1 and you have requested strict checking.\r\nHost key verification failed.",
  },
  "host-key-changed": {
    code: "host_key_changed",
    message:
      "web-prod-1 identifies itself with a different key than before. Either the server was reinstalled, or someone is intercepting the connection. Do not continue until you have asked whoever runs the server.",
    detail: [
      "@".repeat(59),
      "@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @",
      "@".repeat(59),
      "IT IS POSSIBLE THAT SOMEONE IS DOING SOMETHING NASTY!",
      "The fingerprint for the ED25519 key sent by the remote host is",
      "SHA256:3kXbq0sample0sample0sample0sample0sample0sam.",
      "Offending ED25519 key in C:\\\\Users\\\\me/.ssh/known_hosts:12",
      "Host key verification failed.",
    ].join("\r\n"),
  },
  auth: {
    code: "ssh_auth",
    message: "web-prod-1 did not accept any of your SSH keys. Check that your key is loaded in the agent or set for this host in your SSH config.",
    detail: "deploy@web-prod-1: Permission denied (publickey).",
  },
  unreachable: {
    code: "unreachable",
    message: "web-prod-1 did not answer. Check the network and the host name.",
    detail: "ssh: connect to host web-prod-1 port 22: Connection timed out",
  },
  "sudo-refused": {
    code: "sudo_refused",
    message: "Your user on the server may not restart this service, and sudo asked for a password.",
    detail: "sudo: a password is required",
    example: "deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart nginx.service",
  },
  unconfirmed: {
    code: "unconfirmed",
    message: "The connection was lost while the service was restarting.",
    detail: "client_loop: send disconnect: Connection reset",
  },
  remote: {
    code: "remote",
    message: "The server could not restart the service.",
    detail:
      'Job for nginx.service failed because the control process exited with error code.\nSee "systemctl status nginx.service" and "journalctl -xeu nginx.service" for details.\n\u001b[31m<img src=x onerror=alert(1)>\u001b[0m \u202Etxt.exe',
  },
  "log-lost": {
    code: "unreachable",
    message: "The connection to the server was lost.",
    detail: "Timeout, server web-prod-1 not responding.",
  },
};

const status = (
  unit: string,
  state: ServiceState,
  subState: string,
  description: string,
  rest: Partial<ServiceStatus> = {},
): ServiceStatus => ({
  unit,
  state,
  subState,
  description,
  since: state === "active" ? "Tue 2026-12-22 08:11:02 UTC" : null,
  mainPid: state === "active" ? 1200 + unit.length * 37 : null,
  restarts: 0,
  result: null,
  ...rest,
});

const LONG_UNIT =
  "company-website-image-optimisation-and-search-indexing-worker@production-eu-central-1.service";

const known = new Map(
  [
    status("nginx.service", "active", "running", "A high performance web server and a reverse proxy server"),
    status("shop-api.service", "failed", "failed", "Shop API", { restarts: 5, result: "exit-code" }),
    status("shop-worker.service", "activating", "auto-restart", "Shop background worker", {
      restarts: 14,
      result: "oom-kill",
    }),
    status("postgresql.service", "active", "exited", "PostgreSQL RDBMS", { mainPid: null }),
    status("backup.service", "inactive", "dead", "Nightly <b>backup</b> \u202Egnp.exe"),
    status("old-mailer.service", "masked", "dead", "old-mailer.service"),
    status("ngnix.service", "not_found", "dead", "ngnix.service"),
    status(LONG_UNIT, "active", "running", "Optimises images and keeps the search index up to date for every shop in the region"),
  ].map((item) => [item.unit, item]),
);

function sampleServers(scene: string | null): Server[] {
  if (scene === "empty" || scene === "servers-empty") return [];
  const servers: Server[] = [
    { id: "s1", name: "Shop production", host: "web-prod-1", services: [...known.keys()] },
    { id: "s2", name: "staging", host: "staging", services: ["nginx.service", "shop-api.service"] },
    { id: "s3", name: "New server", host: "203.0.113.20", services: [] },
    {
      id: "s4",
      name: "Company website with quite a long server name",
      host: "very-long-host-name.eu-central-1.compute.internal.example.com",
      services: Array.from({ length: 50 }, (_, n) => `queue-worker@${n + 1}.service`),
    },
  ];
  if (scene !== "servers-many") return servers;
  return Array.from({ length: 100 }, (_, n) =>
    n < servers.length
      ? servers[n]!
      : { id: `m${n}`, name: `Node ${n}`, host: `node-${n}`, services: ["nginx.service"] },
  );
}

function journalLine(n: number, unit: string): string {
  const time = new Date(Date.UTC(2026, 11, 23, 6) + n * 7000).toISOString().slice(0, 19);
  const from = `${time}+0000 web-prod-1 ${unit.replace(".service", "")}[1533]:`;
  if (n === 490) return `${from} <img src=x onerror=alert(1)> <script>alert(2)</script> \u202Eis just text`;
  if (n % 23 === 0) return `${from} \u001b[31;1merror\u001b[0m upstream timed out (110: Connection timed out) while connecting to upstream`;
  if (n % 9 === 0) return `${from} \u001b[33mwarn\u001b[0m a client request body is buffered to a temporary file /var/lib/nginx/body/00000${n}`;
  return `${from} 198.51.100.${n % 250} "GET /products?page=${n} HTTP/2" 200 ${(n * 37) % 9000}`;
}

/** The commands of ipc.ts that are about servers. `scene` may be "servers-" and a key of ERRORS. */
export function mockServers(scene: string | null, fail: Fail) {
  let servers = sampleServers(scene);
  const problem = scene?.startsWith("servers-") ? scene.slice("servers-".length) : "";
  const restarting = new Set<string>();
  let checks = 0;

  const refuse = (key: string): never => {
    const { code, message, ...more } = ERRORS[key]!;
    return fail(code, message, more);
  };
  const connectionFails = ["host-key-unknown", "host-key-changed", "auth", "unreachable"];
  const restartFails = ["sudo-refused", "unconfirmed", "remote"];

  const serverById = (id: unknown) =>
    servers.find((server) => server.id === id) ?? fail("not_found", "That server no longer exists.");
  const replace = (server: Server) => {
    servers = servers.map((item) => (item.id === server.id ? server : item));
    return server;
  };

  const handlers: Record<string, (args: Args) => unknown> = {
    list_ssh_hosts: () => ["web-prod-1", "web-prod-2", "staging", "backup-box", "github.com"],
    save_server: async ({ server: raw }) => {
      await wait(150);
      const { id, name, host } = raw as ServerInput;
      if (!/^[a-z0-9][a-z0-9.:_-]*$/i.test(host)) {
        fail("invalid_input", "Enter a host alias from your SSH config or a host name, without a user name or port.");
      }
      if (id !== null) return replace({ ...serverById(id), name, host });
      const server: Server = { id: crypto.randomUUID(), name, host, services: [] };
      servers = [...servers, server];
      return server;
    },
    remove_server: ({ serverId }) => {
      serverById(serverId);
      servers = servers.filter((server) => server.id !== serverId);
    },
    add_service: ({ serverId, unit }) => {
      const server = serverById(serverId);
      const name = String(unit).trim();
      const full = name.endsWith(".service") ? name : `${name}.service`;
      if (!/^[\w@.:-]+$/.test(name)) fail("invalid_input", "That is not a systemd service name.");
      if (server.services.includes(full)) fail("invalid_input", `${full} is already in the list.`);
      return replace({ ...server, services: [...server.services, full] });
    },
    remove_service: ({ serverId, unit }) => {
      const server = serverById(serverId);
      return replace({ ...server, services: server.services.filter((item) => item !== unit) });
    },
    server_status: async ({ serverId }): Promise<ServiceStatus[]> => {
      const { services } = serverById(serverId);
      checks += 1;
      const first = checks === 1;
      await wait(900);
      if (connectionFails.includes(problem)) refuse(problem);
      if (problem === "refresh-error" && !first) refuse("unreachable");
      return services.map(
        (unit) => known.get(unit) ?? status(unit, "active", "running", `Sample service ${unit}`),
      );
    },
    restart_service: async ({ serverId, unit: raw }) => {
      const unit = String(raw);
      const key = `${String(serverId)} ${unit}`;
      if (restarting.has(key)) fail("already_running", "This service is already being restarted.");
      restarting.add(key);
      try {
        await wait(2500);
        if (connectionFails.includes(problem) || restartFails.includes(problem)) refuse(problem);
        const { description } = known.get(unit) ?? { description: unit };
        const since = `${new Date().toUTCString().replace(",", "")}`;
        known.set(unit, status(unit, "active", "running", description, { since }));
      } finally {
        restarting.delete(key);
      }
    },
  };

  /** Returns the function that ends the connection. */
  function followJournal(
    { serverId, unit: raw, live }: Args,
    send: (event: ServiceLogEvent) => void,
  ): () => void {
    serverById(serverId);
    const unit = String(raw);
    let seq = 0;
    const lines = (count: number): LogLine[] =>
      Array.from({ length: count }, () => {
        const n = seq++;
        return { seq: n, time: Date.now(), stream: "stdout", text: journalLine(n, unit) };
      });
    const state = (name: "connecting" | "live" | "done") =>
      send({ type: "state", state: name, error: null });
    const breakOff = (key: string) => send({ type: "state", state: "failed", error: ERRORS[key]! });

    send({ type: "snapshot", lines: [], capacity: 5000 });
    state("connecting");
    let ticker: ReturnType<typeof setInterval> | undefined;
    const timer = setTimeout(() => {
      if (connectionFails.includes(problem)) {
        const text = ERRORS[problem]!.detail ?? "";
        send({ type: "lines", lines: [{ seq: seq++, time: Date.now(), stream: "stderr", text }], skipped: 0 });
        return breakOff(problem);
      }
      const { state: serviceState } = known.get(unit) ?? { state: "active" };
      const silent = serviceState === "not_found" || serviceState === "masked";
      if (!silent) send({ type: "lines", lines: lines(RECENT_LINES), skipped: 0 });
      if (live !== true) return state("done");
      state("live");
      let ticks = 0;
      ticker = setInterval(() => {
        ticks += 1;
        if (problem === "log-lost" && ticks > 3) {
          clearInterval(ticker);
          return breakOff("log-lost");
        }
        if (!silent) send({ type: "lines", lines: lines(2), skipped: 0 });
      }, 600);
    }, 700);
    return () => {
      clearTimeout(timer);
      clearInterval(ticker);
    };
  }

  return { handlers, followJournal, servers: () => servers };
}
