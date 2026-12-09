import { describe, expect, it } from "vitest";
import { readConfig as read } from "@/lib/engine/config";

const readConfig = (env: Record<string, string>) => read(env as NodeJS.ProcessEnv);

describe("readConfig", () => {
  it("keeps the adapter reset off by default", () => {
    expect(readConfig({})).toMatchObject({ adapterReset: false, adapterIndex: 0, rfcommDev: 0, channel: 1 });
  });

  it("reads PXLS_ADAPTER_RESET and PXLS_ADAPTER_INDEX", () => {
    expect(readConfig({ PXLS_ADAPTER_RESET: "1", PXLS_ADAPTER_INDEX: "1" })).toMatchObject({ adapterReset: true, adapterIndex: 1 });
    expect(readConfig({ PXLS_ADAPTER_RESET: "true" }).adapterReset).toBe(true);
    expect(readConfig({ PXLS_ADAPTER_RESET: "0" }).adapterReset).toBe(false);
  });

  it("ignores an invalid adapter index", () => {
    for (const v of ["-1", "256", "hci0", "1.5"]) expect(readConfig({ PXLS_ADAPTER_INDEX: v }).adapterIndex).toBe(0);
  });

  it("defaults to Bluetooth and reads the bridge settings", () => {
    expect(readConfig({})).toMatchObject({ transport: "bluetooth", bridgeHost: null, bridgePort: 8888, bridgeConnectTimeoutMs: 5000, bridgeHttpPort: 80 });
    expect(
      readConfig({
        PIXOO_TRANSPORT: "TCP",
        PIXOO_BRIDGE_HOST: " 192.168.68.20 ",
        PIXOO_BRIDGE_PORT: "9000",
        PIXOO_BRIDGE_CONNECT_TIMEOUT_MS: "2500",
        PIXOO_BRIDGE_HTTP_PORT: "8080",
      }),
    ).toMatchObject({ transport: "tcp", bridgeHost: "192.168.68.20", bridgePort: 9000, bridgeConnectTimeoutMs: 2500, bridgeHttpPort: 8080 });
  });

  it("ignores invalid bridge settings", () => {
    expect(readConfig({ PIXOO_TRANSPORT: "wifi" }).transport).toBe("bluetooth");
    for (const h of ["http://10.0.0.2", "10.0.0.2:8888", "10.0.0.256", "bridge/x", "a b"]) {
      expect(readConfig({ PIXOO_BRIDGE_HOST: h }).bridgeHost).toBeNull();
    }
    for (const p of ["0", "65536", "port"]) expect(readConfig({ PIXOO_BRIDGE_PORT: p }).bridgePort).toBe(8888);
    expect(readConfig({ PIXOO_BRIDGE_CONNECT_TIMEOUT_MS: "10" }).bridgeConnectTimeoutMs).toBe(5000);
  });
});
