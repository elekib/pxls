// TCP link to a Wi-Fi bridge that relays bytes to the Pixoo over Bluetooth
// (docs/bridge-protocol.md). The stream is a plain byte pipe: the same packets
// go over it as over RFCOMM. No host Bluetooth tools are used in this mode.

import * as http from "node:http";
import * as net from "node:net";
import { LinkTimeoutError, type OpenHandlers, type PixooLink } from "./link";
import { NotConnectedError, type Transport } from "./types";

export const DEFAULT_BRIDGE_PORT = 8888;
export const DEFAULT_BRIDGE_CONNECT_TIMEOUT_MS = 5_000;
export const DEFAULT_BRIDGE_HTTP_PORT = 80;
/** First TCP keepalive probe after this much idle time. */
export const KEEPALIVE_MS = 10_000;
/** release() destroys the socket, so a pending connect returns at once; this only bounds the wait. */
export const TCP_RELEASE_SETTLE_MS = 1_000;
/** The bridge's HTTP side endpoint is optional; never wait long for it. */
const HTTP_TIMEOUT_MS = 2_000;
const HTTP_MAX_BYTES = 4096;

export interface TcpOptions {
  host: string;
  port: number;
  connectTimeoutMs?: number;
  onData?: (bytes: Uint8Array) => void;
  /** Called once if the bridge closes the socket or it fails. Not called for close(). */
  onHangup?: (error?: Error) => void;
  /** Sees the socket as soon as it exists, so a pending connect can be destroyed. */
  onSocket?: (socket: net.Socket) => void;
}

export class TcpTransport implements Transport {
  private socket: net.Socket | null;

  private constructor(socket: net.Socket) {
    this.socket = socket;
  }

  static connect({ host, port, connectTimeoutMs = DEFAULT_BRIDGE_CONNECT_TIMEOUT_MS, onData, onHangup, onSocket }: TcpOptions): Promise<TcpTransport> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host, port, noDelay: true, keepAlive: true, keepAliveInitialDelay: KEEPALIVE_MS });
      onSocket?.(socket);
      // A second error (after destroy) must not crash the process.
      socket.on("error", () => {});
      const fail = (e: Error) => {
        clearTimeout(timer);
        socket.destroy();
        reject(e);
      };
      const timer = setTimeout(
        () => fail(new LinkTimeoutError(`timed out after ${Math.round(connectTimeoutMs / 1000)}s connecting to ${host}:${port}`)),
        connectTimeoutMs,
      );
      // Destroyed by release() before it connected.
      const closedEarly = () => fail(Object.assign(new Error(`connection to ${host}:${port} closed`), { code: "ECONNRESET" }));
      socket.once("error", fail);
      socket.once("close", closedEarly);
      socket.once("connect", () => {
        clearTimeout(timer);
        socket.off("error", fail);
        socket.off("close", closedEarly);
        const transport = new TcpTransport(socket);
        let hungUp = false;
        const hangup = (e?: Error) => {
          if (hungUp || !transport.isOpen) return;
          hungUp = true;
          transport.socket = null;
          socket.destroy();
          onHangup?.(e ?? new Error("bridge closed the connection"));
        };
        socket.on("data", (chunk: Buffer) => onData?.(chunk));
        socket.once("end", () => hangup());
        socket.once("error", (e) => hangup(e));
        socket.once("close", () => hangup());
        resolve(transport);
      });
    });
  }

  get isOpen(): boolean {
    return this.socket !== null;
  }

  /** Resolves once Node has handed every byte to the kernel; TCP may still split them on the wire. */
  send(bytes: Uint8Array): Promise<void> {
    const socket = this.socket;
    if (!socket || socket.destroyed) return Promise.reject(new NotConnectedError());
    return new Promise((resolve, reject) => {
      socket.write(bytes, (e) => (e ? reject(e) : resolve()));
    });
  }

  /** Destroy the socket and wait until it is closed. Idempotent. */
  async close(): Promise<void> {
    const socket = this.socket;
    if (!socket) return;
    this.socket = null;
    await destroyAndWait(socket);
  }
}

function destroyAndWait(socket: net.Socket): Promise<void> {
  if (socket.closed) return Promise.resolve();
  return new Promise((resolve) => {
    socket.once("close", () => resolve());
    socket.destroy();
  });
}

export interface TcpLinkOptions {
  host: string;
  port: number;
  connectTimeoutMs: number;
  /** Port of the bridge's optional HTTP endpoint (PIXOO_BRIDGE_HTTP_PORT). */
  httpPort: number;
  /** PXLS_ADAPTER_RESET=1: after repeated connect timeouts, ask the bridge to redo its Bluetooth link. */
  reset: boolean;
}

export class TcpLink implements PixooLink {
  readonly kind = "tcp";
  readonly releaseName = "the bridge socket";
  readonly releaseSettleMs = TCP_RELEASE_SETTLE_MS;
  readonly reset: PixooLink["reset"];
  /** Every socket this link opened that is not closed yet: at most one in normal use. */
  private readonly sockets = new Set<net.Socket>();

  constructor(private readonly opts: TcpLinkOptions) {
    this.reset = {
      enabled: opts.reset,
      name: `the bridge's Bluetooth link (POST /reset-bt on ${opts.host}:${opts.httpPort})`,
      hint:
        `the bridge at ${this.address} may be unreachable or stuck. Check it is powered and on the network, ` +
        `or set PXLS_ADAPTER_RESET=1 to let pxls call the bridge's /reset-bt.`,
    };
  }

  get address(): string {
    return `${this.opts.host}:${this.opts.port}`;
  }

  describe(): string {
    return `tcp ${this.address}`;
  }

  open({ onHangup, onData }: OpenHandlers): Promise<TcpTransport> {
    return TcpTransport.connect({
      host: this.opts.host,
      port: this.opts.port,
      connectTimeoutMs: this.opts.connectTimeoutMs,
      onHangup,
      onData,
      onSocket: (s) => {
        this.sockets.add(s);
        s.once("close", () => this.sockets.delete(s));
      },
    });
  }

  /** Destroy every socket this link still holds and wait for them to close. Never runs host commands. */
  async release(): Promise<void> {
    await Promise.all([...this.sockets].map(destroyAndWait));
  }

  async resetAdapter(): Promise<string> {
    const { status } = await httpRequest(this.opts.host, this.opts.httpPort, "POST", "/reset-bt");
    if (status < 200 || status >= 300) throw new Error(`bridge answered ${status} to POST /reset-bt`);
    return `POST http://${this.opts.host}:${this.opts.httpPort}/reset-bt`;
  }

  /** Sockets still open, for tests. */
  get openSockets(): number {
    return this.sockets.size;
  }
}

export interface BridgeStatus {
  bt: string | null;
  pixoo: string | null;
  client: string | null;
  uptime_s: number | null;
  rssi: number | null;
  fw: string | null;
}

export interface ProbeResult {
  tcp: "connected" | "refused" | "timeout" | "unreachable" | "error" | "in-use";
  /** Milliseconds to connect, when it did. */
  ms: number | null;
  error: string | null;
  /** The bridge's GET /status, or null if that endpoint did not answer. */
  status: BridgeStatus | null;
}

/**
 * Check a bridge without sending a Pixoo command: open a TCP connection and
 * close it at once, then try its optional GET /status.
 */
export async function probeBridge(
  host: string,
  port: number,
  opts: { connectTimeoutMs: number; httpPort: number; skipTcp?: boolean },
): Promise<ProbeResult> {
  let result: Omit<ProbeResult, "status">;
  if (opts.skipTcp) {
    // pxls is connected to it: a second client would replace that connection.
    result = { tcp: "in-use", ms: null, error: null };
  } else {
    const started = Date.now();
    try {
      const t = await TcpTransport.connect({ host, port, connectTimeoutMs: opts.connectTimeoutMs });
      const ms = Date.now() - started;
      await t.close();
      result = { tcp: "connected", ms, error: null };
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      const tcp =
        e instanceof LinkTimeoutError ? "timeout"
        : code === "ECONNREFUSED" ? "refused"
        : code === "EHOSTUNREACH" || code === "ENETUNREACH" || code === "ENOTFOUND" || code === "EAI_AGAIN" ? "unreachable"
        : "error";
      result = { tcp, ms: null, error: (e as Error).message };
    }
  }
  const status = await bridgeStatus(host, opts.httpPort).catch(() => null);
  return { ...result, status };
}

/** GET /status from the bridge's optional HTTP endpoint. */
export async function bridgeStatus(host: string, httpPort: number): Promise<BridgeStatus> {
  const { status, body } = await httpRequest(host, httpPort, "GET", "/status");
  if (status !== 200) throw new Error(`status ${status}`);
  const o = JSON.parse(body) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 64) : null);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return { bt: str(o.bt), pixoo: str(o.pixoo), client: str(o.client), uptime_s: num(o.uptime_s), rssi: num(o.rssi), fw: str(o.fw) };
}

/** A tiny bounded HTTP request: no redirects, short timeout, small body. */
function httpRequest(host: string, port: number, method: "GET" | "POST", path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, method, path, timeout: HTTP_TIMEOUT_MS, headers: { accept: "application/json" } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        body += chunk;
        if (body.length > HTTP_MAX_BYTES) req.destroy(new Error("response too large"));
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error(`no answer from ${host}:${port} within ${HTTP_TIMEOUT_MS / 1000}s`)));
    req.on("error", reject);
    req.end();
  });
}
