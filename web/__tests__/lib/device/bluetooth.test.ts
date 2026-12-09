// The Bluetooth link must run exactly the host commands it ran before
// transports existed: rfcomm show/release/bind, then stty raw on the TTY.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { BluetoothLink } from "@/lib/device/bluetooth";

const host = vi.hoisted(() => ({
  calls: [] as string[][],
  show: "",
  exists: false,
  opened: [] as string[],
}));

vi.mock("node:child_process", async () => {
  const { promisify: p } = await import("node:util");
  const execFile = vi.fn((cmd: string, args: string[], _opts: unknown, cb: (e: Error | null, out: string, err: string) => void) => {
    host.calls.push([cmd, ...args]);
    cb(null, cmd === "rfcomm" && args[0] === "show" ? host.show : "", "");
  });
  // Like the real execFile: promisified, it resolves { stdout, stderr }.
  Object.assign(execFile, {
    [p.custom]: (cmd: string, args: string[]) => {
      host.calls.push([cmd, ...args]);
      return Promise.resolve({ stdout: cmd === "rfcomm" && args[0] === "show" ? host.show : "", stderr: "" });
    },
  });
  return { execFile };
});

vi.mock("node:fs", async (orig) => {
  const actual = await orig<typeof import("node:fs")>();
  const open = (path: string, _flags: number, cb: (e: Error | null, fd: number) => void) => {
    host.opened.push(path);
    cb(null, 99);
  };
  const mocked = { ...actual, existsSync: () => host.exists, open, closeSync: () => {} };
  return { ...mocked, default: mocked };
});

vi.mock("node:tty", async (orig) => {
  const actual = await orig<typeof import("node:tty")>();
  const mocked = { ...actual, isatty: () => false };
  return { ...mocked, default: mocked };
});

beforeEach(() => {
  host.calls = [];
  host.show = "";
  host.exists = false;
  host.opened = [];
});

const link = (over: Partial<ConstructorParameters<typeof BluetoothLink>[0]> = {}) =>
  new BluetoothLink({ mac: "11:22:33:44:55:66", channel: 1, dev: 0, adapterIndex: 0, adapterReset: false, ...over });

describe("BluetoothLink", () => {
  it("binds, opens and sets the TTY raw on a fresh host", async () => {
    const t = await link({ channel: 3, dev: 2 }).open({ onHangup: () => {} });
    expect(host.calls).toEqual([
      ["rfcomm", "bind", "2", "11:22:33:44:55:66", "3"],
      ["stty", "-F", "/dev/rfcomm2", "raw", "-echo"],
    ]);
    expect(host.opened).toEqual(["/dev/rfcomm2"]);
    expect(t.isOpen).toBe(true);
    await t.close();
  });

  it("reuses a binding to the same MAC and rebinds one to another MAC", async () => {
    host.exists = true;
    host.show = "rfcomm0: 11:22:33:44:55:66 channel 1 clean";
    await (await link().open({ onHangup: () => {} })).close();
    expect(host.calls).toEqual([
      ["rfcomm", "show", "0"],
      ["stty", "-F", "/dev/rfcomm0", "raw", "-echo"],
    ]);

    host.calls = [];
    host.show = "rfcomm0: AA:BB:CC:DD:EE:FF channel 1 clean";
    await (await link().open({ onHangup: () => {} })).close();
    expect(host.calls).toEqual([
      ["rfcomm", "show", "0"],
      ["rfcomm", "release", "0"],
      ["rfcomm", "bind", "0", "11:22:33:44:55:66", "1"],
      ["stty", "-F", "/dev/rfcomm0", "raw", "-echo"],
    ]);
  });

  it("releases the rfcomm device and resets the configured adapter", async () => {
    const l = link({ dev: 4, adapterIndex: 1, adapterReset: true });
    await l.release();
    expect(await l.resetAdapter()).toBe("btmgmt --index 1 power off/on");
    expect(host.calls).toEqual([
      ["rfcomm", "release", "4"],
      ["btmgmt", "--index", "1", "power", "off"],
      ["btmgmt", "--index", "1", "power", "on"],
    ]);
  });

  it("describes itself for status and logs", () => {
    const l = link({ dev: 4, channel: 2 });
    expect(l.describe()).toBe("bluetooth 11:22:33:44:55:66 ch2");
    expect(l.address).toBe("11:22:33:44:55:66");
    expect(l.releaseName).toBe("rfcomm4");
    expect(l.releaseSettleMs).toBe(5000);
    expect(l.reset).toMatchObject({ enabled: false, name: "Bluetooth adapter hci0" });
  });
});
