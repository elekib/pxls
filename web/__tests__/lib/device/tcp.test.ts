import * as http from "node:http";
import * as net from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BluetoothLink } from "@/lib/device/bluetooth";
import type { Exec } from "@/lib/device/bluez";
import { LinkTimeoutError } from "@/lib/device/link";
import { MemoryTransport } from "@/lib/device/memory";
import { Pixoo } from "@/lib/device/pixoo";
import { probeBridge, TcpLink, TcpTransport } from "@/lib/device/tcp";
import type { PixooLink } from "@/lib/device/link";
import { Engine } from "@/lib/engine/engine";
import { frame, image } from "@/lib/protocol";

// Lets one test hand out a socket that never connects (a bridge that does not answer).
const netHooks = vi.hoisted(() => ({ create: null as null | (() => unknown) }));
vi.mock("node:net", async (orig) => {
  const actual = await orig<typeof import("node:net")>();
  return {
    ...actual,
    createConnection: (...args: Parameters<typeof actual.createConnection>) =>
      netHooks.create ? netHooks.create() : actual.createConnection(...args),
  };
});

/** An in-process stand-in for the ESP32 bridge: records bytes, one entry per connection. */
class FakeBridge {
  readonly server = net.createServer((s) => this.accept(s));
  readonly conns: { socket: net.Socket; bytes: Buffer[]; closed: boolean }[] = [];
  port = 0;

  async listen(): Promise<this> {
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.port = (this.server.address() as net.AddressInfo).port;
    return this;
  }

  private accept(socket: net.Socket) {
    const c = { socket, bytes: [] as Buffer[], closed: false };
    socket.on("data", (b) => c.bytes.push(Buffer.from(b)));
    socket.on("close", () => (c.closed = true));
    socket.on("error", () => {});
    this.conns.push(c);
  }

  received(i = 0): Buffer {
    return Buffer.concat(this.conns[i]?.bytes ?? []);
  }

  get open(): number {
    return this.conns.filter((c) => !c.closed).length;
  }

  async close(): Promise<void> {
    for (const c of this.conns) c.socket.destroy();
    await new Promise<void>((r) => this.server.close(() => r()));
  }
}

const bridges: FakeBridge[] = [];
const bridge = async () => {
  const b = await new FakeBridge().listen();
  bridges.push(b);
  return b;
};

function tcpLink(port: number, extra: Partial<ConstructorParameters<typeof TcpLink>[0]> = {}): TcpLink {
  return new TcpLink({ host: "127.0.0.1", port, connectTimeoutMs: 1000, httpPort: 1, reset: false, ...extra });
}

/** A port nothing listens on. */
async function closedPort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as net.AddressInfo;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

beforeEach(() => {
  netHooks.create = null;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(bridges.splice(0).map((b) => b.close()));
});

describe("TcpTransport", () => {
  it("sends the exact Pixoo packet bytes to the bridge", async () => {
    const b = await bridge();
    const t = await TcpTransport.connect({ host: "127.0.0.1", port: b.port });
    const p = new Pixoo(t);
    await p.setBrightness(42);
    await p.setImage(image.solid(255, 0, 0));
    const expected = Buffer.concat([frame.encode(0x74, [42]), frame.encode(image.CMD_IMAGE, image.encode(image.solid(255, 0, 0)))]);
    await vi.waitFor(() => expect(b.received()).toEqual(expected));
    await t.close();
  });

  it("logs the same packets as over Bluetooth (PXLS_LOG_PACKETS)", async () => {
    const b = await bridge();
    const tcpLog: string[] = [];
    const memLog: string[] = [];
    const t = await TcpTransport.connect({ host: "127.0.0.1", port: b.port });
    await new Pixoo(t, (m) => tcpLog.push(m)).setBrightness(10);
    await new Pixoo(new MemoryTransport(), (m) => memLog.push(m)).setBrightness(10);
    expect(tcpLog).toEqual(memLog);
    await t.close();
  });

  it("delivers replies split or merged by TCP intact and in order", async () => {
    const b = await bridge();
    const got: Buffer[] = [];
    const t = await TcpTransport.connect({ host: "127.0.0.1", port: b.port, onData: (d) => got.push(Buffer.from(d)) });
    await vi.waitFor(() => expect(b.conns).toHaveLength(1));
    const reply = Buffer.from(frame.encode(0x46, [1, 2, 3, 0x0a, 0x0a]));
    const s = b.conns[0]!.socket;
    // One reply across three writes, then two replies in one write.
    s.write(reply.subarray(0, 2));
    await new Promise((r) => setTimeout(r, 10));
    s.write(reply.subarray(2, 5));
    await new Promise((r) => setTimeout(r, 10));
    s.write(Buffer.concat([reply.subarray(5), reply, reply]));
    await vi.waitFor(() => expect(Buffer.concat(got)).toEqual(Buffer.concat([reply, reply, reply])));
    await t.close();
  });

  it("writes a large packet completely even when the bridge reads it in pieces", async () => {
    const b = await bridge();
    const t = await TcpTransport.connect({ host: "127.0.0.1", port: b.port });
    const big = Uint8Array.from({ length: 256 * 1024 }, (_, i) => i & 0xff);
    await t.send(big);
    await vi.waitFor(() => expect(b.received().length).toBe(big.length));
    expect(b.received().equals(Buffer.from(big))).toBe(true);
    await t.close();
  });

  it("reports a bridge-side close as a hangup, once", async () => {
    const b = await bridge();
    const onHangup = vi.fn();
    const t = await TcpTransport.connect({ host: "127.0.0.1", port: b.port, onHangup });
    await vi.waitFor(() => expect(b.conns).toHaveLength(1));
    b.conns[0]!.socket.end();
    await vi.waitFor(() => expect(onHangup).toHaveBeenCalledTimes(1));
    expect(t.isOpen).toBe(false);
    await expect(t.send(Uint8Array.of(1))).rejects.toThrow("not connected");
    await new Promise((r) => setTimeout(r, 20));
    expect(onHangup).toHaveBeenCalledTimes(1);
  });

  it("does not report close() as a hangup, and the bridge sees the socket close", async () => {
    const b = await bridge();
    const onHangup = vi.fn();
    const t = await TcpTransport.connect({ host: "127.0.0.1", port: b.port, onHangup });
    await vi.waitFor(() => expect(b.conns).toHaveLength(1));
    await t.close();
    await t.close();
    await vi.waitFor(() => expect(b.open).toBe(0));
    expect(onHangup).not.toHaveBeenCalled();
  });

  it("fails fast on a refused connection", async () => {
    const port = await closedPort();
    await expect(TcpTransport.connect({ host: "127.0.0.1", port })).rejects.toMatchObject({ code: "ECONNREFUSED" });
  });

  it("times out a connect the bridge never answers, and destroys the socket", async () => {
    const pending = new net.Socket();
    netHooks.create = () => pending;
    const started = Date.now();
    const e = await TcpTransport.connect({ host: "192.0.2.1", port: 8888, connectTimeoutMs: 50 }).catch((x) => x);
    expect(e).toBeInstanceOf(LinkTimeoutError);
    expect(e.message).toBe("timed out after 0s connecting to 192.0.2.1:8888");
    expect(Date.now() - started).toBeLessThan(1000);
    expect(pending.destroyed).toBe(true);
  });
});

describe("TcpLink", () => {
  it("describes itself and never runs host Bluetooth commands", async () => {
    const link = tcpLink(8888, { host: "192.168.68.20" });
    expect(link.describe()).toBe("tcp 192.168.68.20:8888");
    expect(link.kind).toBe("tcp");
    expect(link.releaseSettleMs).toBeLessThan(5000);
    // No sockets: release is a no-op, not `rfcomm release`.
    await link.release();
  });

  it("release() destroys an open socket and a pending connect", async () => {
    const b = await bridge();
    const link = tcpLink(b.port);
    const t = await link.open({ onHangup: () => {} });
    expect(link.openSockets).toBe(1);
    await link.release();
    expect(link.openSockets).toBe(0);
    await vi.waitFor(() => expect(b.open).toBe(0));
    expect(t.isOpen).toBe(false);

    const pending = new net.Socket();
    netHooks.create = () => pending;
    const attempt = link.open({ onHangup: () => {} });
    await link.release();
    await expect(attempt).rejects.toThrow("closed");
    expect(link.openSockets).toBe(0);
  });

  it("resets the bridge's Bluetooth link with POST /reset-bt", async () => {
    const seen: string[] = [];
    const server = http.createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      res.writeHead(204).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const httpPort = (server.address() as net.AddressInfo).port;
    const link = tcpLink(8888, { httpPort, reset: true });
    expect(link.reset.enabled).toBe(true);
    expect(await link.resetAdapter()).toBe(`POST http://127.0.0.1:${httpPort}/reset-bt`);
    expect(seen).toEqual(["POST /reset-bt"]);
    await new Promise<void>((r) => server.close(() => r()));
  });
});

describe("probeBridge", () => {
  it("connects without sending anything and reads /status", async () => {
    const b = await bridge();
    const server = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ bt: "connected", pixoo: "11:75:58:00:00:2C", client: null, uptime_s: 12, rssi: -60, fw: "0.1.0" }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const httpPort = (server.address() as net.AddressInfo).port;
    const r = await probeBridge("127.0.0.1", b.port, { connectTimeoutMs: 1000, httpPort });
    expect(r).toMatchObject({ tcp: "connected", error: null, status: { bt: "connected", rssi: -60, fw: "0.1.0" } });
    await vi.waitFor(() => expect(b.open).toBe(0));
    expect(b.received().length).toBe(0);
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("reports a refused port and a missing status endpoint", async () => {
    const port = await closedPort();
    const r = await probeBridge("127.0.0.1", port, { connectTimeoutMs: 1000, httpPort: await closedPort() });
    expect(r).toMatchObject({ tcp: "refused", ms: null, status: null });
  });

  it("skips the TCP check while pxls is using that bridge", async () => {
    const b = await bridge();
    const r = await probeBridge("127.0.0.1", b.port, { connectTimeoutMs: 1000, httpPort: await closedPort(), skipTcp: true });
    expect(r.tcp).toBe("in-use");
    expect(b.conns).toHaveLength(0);
  });
});

describe("Engine over TCP", () => {
  function engineWith(getLink: () => PixooLink | null) {
    return new Engine({ getLink }, 10, 2000, { maxRetryMs: 40 });
  }

  it("connects, sends through the queue, and reconnects with backoff after the bridge closes", async () => {
    const b = await bridge();
    const link = tcpLink(b.port);
    const engine = engineWith(() => link);
    engine.start();
    await vi.waitFor(() => expect(engine.getStatus().device).toBe("connected"));
    expect(engine.getStatus()).toMatchObject({ transport: "tcp", target: `tcp 127.0.0.1:${b.port}`, mac: null });
    await engine.run((p) => p.setBrightness(5));
    await vi.waitFor(() => expect(b.received(0)).toEqual(Buffer.from(frame.encode(0x74, [5]))));

    // The bridge lost Bluetooth and closed the socket.
    b.conns[0]!.socket.end();
    await vi.waitFor(() => expect(b.conns).toHaveLength(2));
    await vi.waitFor(() => expect(engine.getStatus().device).toBe("connected"));
    expect(b.open).toBe(1);
    await engine.run((p) => p.setBrightness(6));
    await vi.waitFor(() => expect(b.received(1)).toEqual(Buffer.from(frame.encode(0x74, [6]))));
    await engine.stop();
    await vi.waitFor(() => expect(b.open).toBe(0));
    expect(link.openSockets).toBe(0);
  });

  it("retries a refused bridge with backoff and connects when it comes up", async () => {
    const port = await closedPort();
    const engine = engineWith(() => tcpLink(port));
    engine.start();
    await vi.waitFor(() => expect(engine.getStatus().failedAttempts).toBeGreaterThanOrEqual(3));
    expect(engine.getStatus()).toMatchObject({ device: "error", error: expect.stringContaining("ECONNREFUSED") });
    const b = new FakeBridge();
    bridges.push(b);
    await new Promise<void>((r) => b.server.listen(port, "127.0.0.1", r));
    await vi.waitFor(() => expect(engine.getStatus().device).toBe("connected"));
    await engine.stop();
  });

  it("counts the bridge's connect timeout like a Bluetooth one", async () => {
    netHooks.create = () => new net.Socket();
    const engine = engineWith(() => tcpLink(8888, { connectTimeoutMs: 20 }));
    engine.start();
    await vi.waitFor(() => expect(engine.linkHealth().consecutiveTimeouts).toBeGreaterThanOrEqual(1));
    expect(engine.linkHealth().abandoned).toBe(0);
    await engine.stop();
  });

  it("switches Bluetooth to TCP and back at runtime without restart or leaks", async () => {
    const b = await bridge();
    const calls: string[][] = [];
    const exec: Exec = async (cmd, args) => {
      calls.push([cmd, ...args]);
      return { stdout: "", stderr: "" };
    };
    const bt = new MemoryTransport();
    const btLink = () =>
      new BluetoothLink({ mac: "11:22:33:44:55:66", channel: 1, dev: 0, adapterIndex: 0, adapterReset: false, exec, connect: async () => bt });
    let current: PixooLink = btLink();
    const engine = engineWith(() => current);
    engine.start();
    await vi.waitFor(() => expect(engine.getStatus()).toMatchObject({ device: "connected", target: "bluetooth 11:22:33:44:55:66 ch1" }));

    // Bluetooth -> TCP: the RFCOMM link is closed and the binding released.
    const tcp = tcpLink(b.port);
    current = tcp;
    expect(await engine.relink()).toEqual({ ok: true });
    expect(bt.isOpen).toBe(false);
    expect(calls).toEqual([["rfcomm", "release", "0"]]);
    expect(engine.getStatus()).toMatchObject({ device: "connected", transport: "tcp" });
    await vi.waitFor(() => expect(b.open).toBe(1));

    // TCP -> Bluetooth: the socket is closed; no host commands in TCP mode.
    calls.length = 0;
    current = btLink();
    expect(await engine.relink()).toEqual({ ok: true });
    await vi.waitFor(() => expect(b.open).toBe(0));
    expect(tcp.openSockets).toBe(0);
    expect(calls).toEqual([]);
    expect(engine.getStatus()).toMatchObject({ device: "connected", transport: "bluetooth" });
    await engine.stop();
  });

  it("ignores a late hangup from the old bridge after switching", async () => {
    const a = await bridge();
    const b = await bridge();
    let current: PixooLink = tcpLink(a.port);
    const engine = engineWith(() => current);
    engine.start();
    await vi.waitFor(() => expect(engine.getStatus().device).toBe("connected"));
    current = tcpLink(b.port);
    await engine.relink();
    expect(engine.getStatus()).toMatchObject({ device: "connected", target: `tcp 127.0.0.1:${b.port}` });
    // Whatever the old bridge does now must not touch the new link.
    a.conns[0]!.socket.destroy();
    await new Promise((r) => setTimeout(r, 50));
    expect(engine.getStatus().device).toBe("connected");
    expect(b.conns).toHaveLength(1);
    await engine.stop();
  });

  it("keeps a manual disconnect when the settings change", async () => {
    const b = await bridge();
    const engine = engineWith(() => tcpLink(b.port));
    engine.start();
    await vi.waitFor(() => expect(engine.getStatus().device).toBe("connected"));
    await engine.disconnect();
    await engine.relink();
    await new Promise((r) => setTimeout(r, 50));
    expect(engine.getStatus()).toMatchObject({ device: "disconnected", manualDisconnect: true });
    expect(b.open).toBe(0);
    await engine.stop();
  });
});
