// Device and config operations shared by the API routes and the UI's server
// actions.

import { getDb } from "@/lib/db/sqlite";
import { connectionInput, deviceConfig, normalizeConfig, pickKnown, type Config, type DeviceConfig } from "@/lib/config/model";
import { loadConfig, preserveSecrets, publicConfig, saveConfig } from "@/lib/config/store";
import { readConfig } from "@/lib/engine/config";
import { getEngine, getTokens, getTools } from "@/lib/engine/engine";
import { BluetoothLink } from "./bluetooth";
import type { TransportKind } from "./link";
import { createLink, resolveLinkSettings, type LinkSettings, type Source } from "./settings";
import { probeBridge, type ProbeResult } from "./tcp";
import { clearSystemCache } from "@/lib/render/beszel";
import { applyDeviceConfig, nativeMode } from "@/lib/engine/modes";

export const MAC_RE = /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/i;

export type Outcome = { ok: true; message: string } | { ok: false; status: number; error: string };

export function getConfig(): Config {
  return loadConfig(getDb());
}

/** Replace the whole config with one sent by a client (secrets preserved). */
export function updateConfig(raw: unknown): Config {
  const db = getDb();
  const stored = loadConfig(db);
  const sentAuth = !!raw && typeof raw === "object" && "beszel_auth" in raw;
  const incoming = normalizeConfig(pickKnown(raw as Record<string, unknown>));
  const authChanged = preserveSecrets(incoming, stored, sentAuth);
  // Connection settings have their own admin route; a whole-config save keeps them.
  if (stored.connection) incoming.connection = stored.connection;
  else delete incoming.connection;
  saveConfig(db, incoming);
  if (authChanged) {
    getTokens().invalidate();
    clearSystemCache();
  }
  // A new MAC takes effect right away (in Bluetooth mode), unless the user disconnected on purpose.
  const engine = getEngine();
  const status = engine.getStatus();
  if (incoming.pixoo_mac !== stored.pixoo_mac && incoming.pixoo_mac && !status.manualDisconnect && status.transport !== "tcp") {
    void engine.connectNow();
  }
  return incoming;
}

export { publicConfig };

/** Save the device config and apply it if a device is connected. */
export async function saveDeviceConfig(raw: unknown): Promise<Outcome> {
  const parsed = deviceConfig.safeParse(raw);
  if (!parsed.success) return { ok: false, status: 400, error: "Invalid device configuration" };
  const dc: DeviceConfig = parsed.data;
  dc.light_config.brightness = dc.brightness; // one brightness for both
  const db = getDb();
  const cfg = loadConfig(db);
  cfg.device_config = dc;
  saveConfig(db, cfg);

  // A running tool owns the display; the render loop applies the saved config when it ends.
  if (getTools().isActive()) {
    return { ok: true, message: "Device configuration saved; it will apply when the running tool ends" };
  }
  const engine = getEngine();
  if (engine.getStatus().device !== "connected") {
    return { ok: true, message: "Device configuration saved (no device connected)" };
  }
  try {
    await engine.run((p) => applyDeviceConfig(p, dc));
    return { ok: true, message: "Device configuration updated and applied" };
  } catch (e) {
    return { ok: false, status: 500, error: `Failed to apply device configuration: ${(e as Error).message}` };
  }
}

/**
 * Set brightness now and save it. One brightness drives both the device and
 * Light mode (whose command carries its own brightness), so the two never
 * disagree.
 */
export async function applyBrightness(percent: number): Promise<Outcome> {
  if (!Number.isFinite(percent)) return { ok: false, status: 400, error: "Invalid brightness" };
  const pct = Math.max(0, Math.min(100, Math.round(percent)));
  const db = getDb();
  const cfg = loadConfig(db);
  cfg.device_config.brightness = pct;
  cfg.device_config.light_config.brightness = pct;
  saveConfig(db, cfg);

  const engine = getEngine();
  if (engine.getStatus().device !== "connected") return { ok: true, message: "Brightness saved (no device connected)" };
  try {
    await engine.run(async (p) => {
      await p.setBrightness(pct);
      // Light mode carries its own brightness, but never overwrite a running tool.
      if (cfg.device_config.light_mode === "light" && !getTools().isActive()) await p.setMode(nativeMode(cfg.device_config)!);
    });
    return { ok: true, message: `Brightness ${pct}%` };
  } catch (e) {
    return { ok: false, status: 500, error: `Failed to set brightness: ${(e as Error).message}` };
  }
}

/** Save the Score mode scores; update the display if Score mode is on. */
export async function applyScores(red: number, blue: number): Promise<Outcome> {
  if (!Number.isFinite(red) || !Number.isFinite(blue)) return { ok: false, status: 400, error: "Invalid score" };
  const clamp = (n: number) => Math.max(0, Math.min(999, Math.trunc(n)));
  const db = getDb();
  const cfg = loadConfig(db);
  cfg.device_config.score_config = { red_score: clamp(red), blue_score: clamp(blue) };
  saveConfig(db, cfg);
  const engine = getEngine();
  if (cfg.device_config.light_mode !== "score" || engine.getStatus().device !== "connected" || getTools().isActive()) {
    return { ok: true, message: "Scores saved" };
  }
  try {
    await engine.run((p) => p.setMode(nativeMode(cfg.device_config)!));
    return { ok: true, message: "Scores updated" };
  } catch (e) {
    return { ok: false, status: 500, error: `Failed to update scores: ${(e as Error).message}` };
  }
}

/**
 * Bluetooth mode: connect to `mac`; it is saved only if the connection
 * succeeds. Wi-Fi bridge mode: reconnect to the bridge; a MAC is refused,
 * because the bridge holds it.
 */
export async function connectDevice(mac: string): Promise<Outcome> {
  const settings = linkSettings();
  if (settings.transport === "tcp") {
    if (mac.trim()) {
      return { ok: false, status: 409, error: "The connection is set to Wi-Fi bridge; the bridge holds the MAC. Switch to Bluetooth to connect by MAC." };
    }
    return reconnectDevice();
  }
  const m = mac.trim().toUpperCase();
  if (!MAC_RE.test(m)) return { ok: false, status: 400, error: "Invalid MAC address format" };
  // A fresh link has no tool running on it.
  getTools().end();
  const link = new BluetoothLink({
    mac: m,
    channel: settings.channel,
    dev: settings.rfcommDev,
    adapterIndex: settings.adapterIndex,
    adapterReset: settings.adapterReset,
  });
  const r = await getEngine().connectNow(link);
  if (!r.ok) return { ok: false, status: 500, error: `Failed to connect to device: ${r.error}` };
  const db = getDb();
  const cfg = loadConfig(db);
  cfg.pixoo_mac = m;
  saveConfig(db, cfg);
  return { ok: true, message: `Successfully connected to device ${m}` };
}

/** Reconnect with the saved settings (the Connect button in Wi-Fi bridge mode). */
export async function reconnectDevice(): Promise<Outcome> {
  const link = createLink(linkSettings());
  if (!link) return { ok: false, status: 400, error: "No bridge host is set" };
  getTools().end();
  const r = await getEngine().connectNow();
  if (!r.ok) return { ok: false, status: 500, error: `Failed to connect to ${link.describe()}: ${r.error}` };
  return { ok: true, message: `Connected to ${link.describe()}` };
}

export async function disconnectDevice(): Promise<Outcome> {
  await getEngine().disconnect();
  return { ok: true, message: "Device disconnected. You can now use the Divoom app. Click 'Connect' to reconnect." };
}

/** Set the timezone used by the clock pages. */
export function saveTimezone(tz: string): Outcome {
  const zone = tz.trim();
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
  } catch {
    return { ok: false, status: 400, error: "Unknown timezone" };
  }
  const db = getDb();
  const cfg = loadConfig(db);
  cfg.timezone = zone;
  saveConfig(db, cfg);
  return { ok: true, message: "Timezone saved" };
}

export function connectionStatus() {
  const engine = getEngine();
  const s = engine.getStatus();
  const tools = getTools();
  const left = tools.remainingMs();
  return {
    connected: s.device === "connected",
    manual_disconnect: s.manualDisconnect,
    device: s.device,
    error: s.error,
    transport: s.transport,
    target: s.target,
    connected_at: s.connectedAt,
    failing_since: s.failingSince,
    failed_attempts: s.failedAttempts,
    // The running tool (null when none or expired) and seconds left (null
    // for tools without a timer, such as the scoreboard).
    tool_type: tools.kind(),
    tool_remaining_secs: left === null ? null : Math.ceil(left / 1000),
  };
}

/** The effective connection settings (saved values over env vars). */
export function linkSettings(): LinkSettings {
  return resolveLinkSettings(readConfig(), getConfig());
}

/** Connection settings for the Device page and GET /api/connection-config. */
export interface ConnectionView {
  transport: TransportKind;
  mac: string;
  channel: number;
  bridge_host: string;
  bridge_port: number;
  bridge_connect_timeout_ms: number;
  bridge_http_port: number;
  source: { transport: Source; mac: Source; bridge_host: Source; bridge_port: Source; bridge_connect_timeout_ms: Source };
}

export function connectionView(): ConnectionView {
  const s = linkSettings();
  return {
    transport: s.transport,
    mac: s.mac ?? "",
    channel: s.channel,
    bridge_host: s.bridgeHost ?? "",
    bridge_port: s.bridgePort,
    bridge_connect_timeout_ms: s.bridgeConnectTimeoutMs,
    bridge_http_port: s.bridgeHttpPort,
    source: {
      transport: s.source.transport,
      mac: s.source.mac,
      bridge_host: s.source.bridgeHost,
      bridge_port: s.source.bridgePort,
      bridge_connect_timeout_ms: s.source.bridgeConnectTimeoutMs,
    },
  };
}

/**
 * Save the connection settings and switch to them now: the current link is
 * dropped and released (no rfcomm binding or socket left behind) and the new
 * one connects, unless the user disconnected on purpose. No restart needed.
 */
export async function saveConnectionSettings(raw: unknown): Promise<Outcome> {
  const parsed = connectionInput.safeParse(raw);
  if (!parsed.success) return { ok: false, status: 400, error: parsed.error.issues[0]?.message ?? "Invalid connection settings" };
  const input = parsed.data;
  const db = getDb();
  const cfg = loadConfig(db);
  const next = { ...cfg.connection, transport: input.transport };
  if (input.bridge_host !== undefined) next.bridge_host = input.bridge_host || undefined;
  if (input.bridge_port !== undefined) next.bridge_port = input.bridge_port;
  if (input.bridge_connect_timeout_ms !== undefined) next.bridge_connect_timeout_ms = input.bridge_connect_timeout_ms;
  const effective = resolveLinkSettings(readConfig(), { ...cfg, connection: next });
  if (effective.transport === "tcp" && !effective.bridgeHost) return { ok: false, status: 400, error: "Enter the bridge's IP address or hostname" };

  const before = getEngine().getStatus().target;
  cfg.connection = next;
  saveConfig(db, cfg);
  const link = createLink(effective);
  const target = link?.describe() ?? (effective.transport === "bluetooth" ? "bluetooth (no MAC set)" : "tcp");
  console.log(`[engine] connection settings saved: ${target}`);
  if (before === link?.describe() && getEngine().getStatus().device === "connected") {
    return { ok: true, message: `Connection settings saved (${target})` };
  }
  // A fresh link has no tool running on it.
  getTools().end();
  const r = await getEngine().relink();
  if (getEngine().getStatus().manualDisconnect) return { ok: true, message: `Saved; using ${target} when you click Connect` };
  if (!link) return { ok: true, message: "Saved. Set a MAC address to connect over Bluetooth" };
  return r.ok
    ? { ok: true, message: `Connected over ${target}` }
    : { ok: true, message: `Saved; connecting to ${target} failed (${r.error}), retrying in the background` };
}

/**
 * Test a bridge: open a TCP connection and close it, and read its optional
 * /status. Sends no Pixoo command. If pxls is connected to that bridge now,
 * the TCP check is skipped: a second client would replace pxls's connection.
 */
export async function testBridge(raw: unknown): Promise<{ ok: true; result: ProbeResult; target: string } | { ok: false; status: number; error: string }> {
  const parsed = connectionInput.pick({ bridge_host: true, bridge_port: true, bridge_connect_timeout_ms: true }).safeParse(raw);
  if (!parsed.success) return { ok: false, status: 400, error: parsed.error.issues[0]?.message ?? "Invalid bridge address" };
  const s = linkSettings();
  const host = parsed.data.bridge_host || s.bridgeHost;
  if (!host) return { ok: false, status: 400, error: "Enter the bridge's IP address or hostname" };
  const port = parsed.data.bridge_port ?? s.bridgePort;
  const target = `tcp ${host}:${port}`;
  const status = getEngine().getStatus();
  const inUse = status.device === "connected" && status.target === target;
  const result = await probeBridge(host, port, {
    connectTimeoutMs: parsed.data.bridge_connect_timeout_ms ?? s.bridgeConnectTimeoutMs,
    httpPort: s.bridgeHttpPort,
    skipTcp: inUse,
  });
  return { ok: true, result, target };
}
