// Bluetooth link: RFCOMM through a bound /dev/rfcommN on this host
// (rfcomm.ts), recovered with the BlueZ commands in bluez.ts. This is the
// default transport and behaves exactly as before transports existed.

import { exec as defaultExec, releaseRfcomm, resetAdapter, type Exec } from "./bluez";
import type { OpenHandlers, PixooLink } from "./link";
import { RfcommTransport, type RfcommOptions } from "./rfcomm";
import type { Transport } from "./types";

/** After a timeout, how long to wait for `rfcomm release` to free the blocked open(). */
export const RELEASE_SETTLE_MS = 5_000;

export interface BluetoothLinkOptions {
  mac: string;
  /** RFCOMM channel (PIXOO_CHANNEL). */
  channel: number;
  /** N in /dev/rfcommN (PIXOO_RFCOMM_DEV). */
  dev: number;
  /** N in hciN, the adapter to reset (PXLS_ADAPTER_INDEX). */
  adapterIndex: number;
  /** PXLS_ADAPTER_RESET=1. */
  adapterReset: boolean;
  /** For tests: replaces RfcommTransport.connect. */
  connect?: (opts: RfcommOptions) => Promise<Transport>;
  /** For tests: replaces running rfcomm / btmgmt / hciconfig. */
  exec?: Exec;
}

export class BluetoothLink implements PixooLink {
  readonly kind = "bluetooth";
  readonly releaseSettleMs = RELEASE_SETTLE_MS;
  readonly reset: PixooLink["reset"];

  constructor(private readonly opts: BluetoothLinkOptions) {
    const hci = `hci${opts.adapterIndex}`;
    this.reset = {
      enabled: opts.adapterReset,
      name: `Bluetooth adapter ${hci}`,
      hint:
        `the Bluetooth controller may be stuck. ` +
        `Run \`hciconfig ${hci} reset\` on the host, or set PXLS_ADAPTER_RESET=1 to let pxls reset ${hci}.`,
    };
  }

  get address(): string {
    return this.opts.mac;
  }

  get releaseName(): string {
    return `rfcomm${this.opts.dev}`;
  }

  describe(): string {
    return `bluetooth ${this.opts.mac} ch${this.opts.channel}`;
  }

  open({ onHangup, onData }: OpenHandlers): Promise<Transport> {
    const connect = this.opts.connect ?? RfcommTransport.connect;
    return connect({ mac: this.opts.mac, channel: this.opts.channel, dev: this.opts.dev, onHangup, onData });
  }

  release(): Promise<void> {
    return releaseRfcomm(this.opts.dev, this.opts.exec ?? defaultExec);
  }

  resetAdapter(): Promise<string> {
    return resetAdapter(this.opts.adapterIndex, this.opts.exec ?? defaultExec);
  }
}
