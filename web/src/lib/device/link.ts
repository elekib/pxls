// How the engine reaches the display. A link is one configured way of getting
// bytes to the Pixoo: Bluetooth RFCOMM on this host, or a TCP bridge that
// relays to the Pixoo over Bluetooth (see docs/bridge-protocol.md). The engine,
// its queue, retry/backoff and the Pixoo protocol code are the same for both;
// only open/release/reset differ.

import type { Transport } from "./types";

export const TRANSPORTS = ["bluetooth", "tcp"] as const;
export type TransportKind = (typeof TRANSPORTS)[number];

export interface OpenHandlers {
  /** Called once if the peer drops the link. Not called for close(). */
  onHangup: (error?: Error) => void;
  /** Any bytes the device sends back. They may arrive split or merged. */
  onData?: (bytes: Uint8Array) => void;
}

export interface PixooLink {
  readonly kind: TransportKind;
  /** The MAC, or host:port, for logs. */
  readonly address: string;
  /** Transport and target for status and diagnostics: `bluetooth AA:…:FF ch1`, `tcp 192.168.1.5:8888`. */
  describe(): string;
  /** Open a connection. The bytes written to it go to the Pixoo unchanged. */
  open(handlers: OpenHandlers): Promise<Transport>;
  /**
   * Free a connect attempt stuck in open(), and drop anything this link still
   * holds. Bluetooth: `rfcomm release`. TCP: destroy this link's sockets.
   */
  release(): Promise<void>;
  /** What release() frees, for logs: `rfcomm0`, `the bridge socket`. */
  readonly releaseName: string;
  /** How long to wait after release() for a blocked open() to return. */
  readonly releaseSettleMs: number;
  /** Heavier recovery after repeated connect timeouts. */
  readonly reset: {
    /** Whether the engine may run it (PXLS_ADAPTER_RESET=1). */
    enabled: boolean;
    /** `Bluetooth adapter hci0`, for logs. */
    name: string;
    /** What to tell the admin when it is not enabled. */
    hint: string;
  };
  /** Run the reset; returns how it was done. */
  resetAdapter(): Promise<string>;
}

/** A connect that gave up waiting for the peer. The engine counts it like its own connect timeout. */
export class LinkTimeoutError extends Error {
  readonly code = "ETIMEDOUT";
}
