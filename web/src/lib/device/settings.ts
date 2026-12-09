// The effective connection settings: what an admin saved in the app wins,
// field by field, over the env vars, which win over the defaults. This is the
// same precedence as the MAC (saved MAC first, then PIXOO_MAC).

import type { Config } from "@/lib/config/model";
import type { EngineConfig } from "@/lib/engine/config";
import { BluetoothLink } from "./bluetooth";
import type { PixooLink, TransportKind } from "./link";
import { DEFAULT_BRIDGE_CONNECT_TIMEOUT_MS, DEFAULT_BRIDGE_PORT, TcpLink } from "./tcp";

export type Source = "app" | "env" | "default";

export interface LinkSettings {
  transport: TransportKind;
  /** Bluetooth only; the bridge holds the MAC in TCP mode. */
  mac: string | null;
  channel: number;
  rfcommDev: number;
  adapterIndex: number;
  adapterReset: boolean;
  bridgeHost: string | null;
  bridgePort: number;
  bridgeConnectTimeoutMs: number;
  bridgeHttpPort: number;
  /** Where each overridable value came from, for the UI. */
  source: { transport: Source; mac: Source; bridgeHost: Source; bridgePort: Source; bridgeConnectTimeoutMs: Source };
}

export function resolveLinkSettings(env: EngineConfig, cfg: Pick<Config, "pixoo_mac" | "connection">): LinkSettings {
  const saved = cfg.connection ?? {};
  const savedMac = cfg.pixoo_mac.trim() || null;
  // An env value that differs from the default counts as set by env.
  const src = (app: unknown, envSet: boolean): Source => (app !== undefined ? "app" : envSet ? "env" : "default");
  return {
    transport: saved.transport ?? env.transport,
    mac: savedMac ?? env.mac,
    channel: env.channel,
    rfcommDev: env.rfcommDev,
    adapterIndex: env.adapterIndex,
    adapterReset: env.adapterReset,
    bridgeHost: saved.bridge_host ?? env.bridgeHost,
    bridgePort: saved.bridge_port ?? env.bridgePort,
    bridgeConnectTimeoutMs: saved.bridge_connect_timeout_ms ?? env.bridgeConnectTimeoutMs,
    bridgeHttpPort: env.bridgeHttpPort,
    source: {
      transport: src(saved.transport, env.transport !== "bluetooth"),
      mac: savedMac ? "app" : env.mac ? "env" : "default",
      bridgeHost: src(saved.bridge_host, env.bridgeHost !== null),
      bridgePort: src(saved.bridge_port, env.bridgePort !== DEFAULT_BRIDGE_PORT),
      bridgeConnectTimeoutMs: src(saved.bridge_connect_timeout_ms, env.bridgeConnectTimeoutMs !== DEFAULT_BRIDGE_CONNECT_TIMEOUT_MS),
    },
  };
}

/** The link for these settings, or null when its target is not set (no MAC, or no bridge host). */
export function createLink(s: LinkSettings): PixooLink | null {
  if (s.transport === "tcp") {
    if (!s.bridgeHost) return null;
    return new TcpLink({
      host: s.bridgeHost,
      port: s.bridgePort,
      connectTimeoutMs: s.bridgeConnectTimeoutMs,
      httpPort: s.bridgeHttpPort,
      reset: s.adapterReset,
    });
  }
  if (!s.mac) return null;
  return new BluetoothLink({ mac: s.mac, channel: s.channel, dev: s.rfcommDev, adapterIndex: s.adapterIndex, adapterReset: s.adapterReset });
}
