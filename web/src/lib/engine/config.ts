// Engine settings from the environment.

import { isBridgeHost } from "@/lib/config/model";
import type { TransportKind } from "@/lib/device/link";
import { DEFAULT_BRIDGE_CONNECT_TIMEOUT_MS, DEFAULT_BRIDGE_HTTP_PORT, DEFAULT_BRIDGE_PORT } from "@/lib/device/tcp";

export interface EngineConfig {
  mac: string | null;
  channel: number;
  rfcommDev: number;
  debug: boolean;
  /**
   * Power-cycle the Bluetooth adapter after repeated connect timeouts
   * (PXLS_ADAPTER_RESET=1). Off by default: it drops every Bluetooth device
   * on the host, not only the display. In TCP mode it asks the bridge to redo
   * its Bluetooth link instead.
   */
  adapterReset: boolean;
  /** N in hciN, the adapter to reset (PXLS_ADAPTER_INDEX). */
  adapterIndex: number;
  /** PIXOO_TRANSPORT: `bluetooth` (default) or `tcp`. */
  transport: TransportKind;
  /** PIXOO_BRIDGE_HOST: IPv4 address or hostname of the TCP bridge. */
  bridgeHost: string | null;
  /** PIXOO_BRIDGE_PORT, default 8888. */
  bridgePort: number;
  /** PIXOO_BRIDGE_CONNECT_TIMEOUT_MS, default 5000. */
  bridgeConnectTimeoutMs: number;
  /** PIXOO_BRIDGE_HTTP_PORT: the bridge's optional /status and /reset-bt endpoint, default 80. */
  bridgeHttpPort: number;
}

function int(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return value && Number.isInteger(n) ? n : fallback;
}

function inRange(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = int(value, fallback);
  return n >= min && n <= max ? n : fallback;
}

const flag = (value: string | undefined) => value === "1" || value === "true";

export function readConfig(env: NodeJS.ProcessEnv = process.env): EngineConfig {
  const adapterIndex = int(env.PXLS_ADAPTER_INDEX, 0);
  const host = env.PIXOO_BRIDGE_HOST?.trim() ?? "";
  return {
    mac: env.PIXOO_MAC?.trim() || null,
    channel: int(env.PIXOO_CHANNEL, 1),
    rfcommDev: int(env.PIXOO_RFCOMM_DEV, 0),
    debug: flag(env.PXLS_ENABLE_DEBUG),
    adapterReset: flag(env.PXLS_ADAPTER_RESET),
    adapterIndex: adapterIndex >= 0 && adapterIndex <= 255 ? adapterIndex : 0,
    transport: env.PIXOO_TRANSPORT?.trim().toLowerCase() === "tcp" ? "tcp" : "bluetooth",
    bridgeHost: host && isBridgeHost(host) ? host : null,
    bridgePort: inRange(env.PIXOO_BRIDGE_PORT, DEFAULT_BRIDGE_PORT, 1, 65535),
    bridgeConnectTimeoutMs: inRange(env.PIXOO_BRIDGE_CONNECT_TIMEOUT_MS, DEFAULT_BRIDGE_CONNECT_TIMEOUT_MS, 500, 60_000),
    bridgeHttpPort: inRange(env.PIXOO_BRIDGE_HTTP_PORT, DEFAULT_BRIDGE_HTTP_PORT, 1, 65535),
  };
}
