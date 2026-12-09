import { describe, expect, it } from "vitest";
import { connectionInput, isBridgeHost, normalizeConfig } from "@/lib/config/model";
import { createLink, resolveLinkSettings } from "@/lib/device/settings";
import { readConfig } from "@/lib/engine/config";

const env = (e: Record<string, string> = {}) => readConfig(e as NodeJS.ProcessEnv);

describe("resolveLinkSettings", () => {
  it("is Bluetooth with the saved MAC, then PIXOO_MAC, by default", () => {
    expect(resolveLinkSettings(env({ PIXOO_MAC: "AA:AA:AA:AA:AA:AA" }), { pixoo_mac: "" })).toMatchObject({
      transport: "bluetooth",
      mac: "AA:AA:AA:AA:AA:AA",
      source: { transport: "default", mac: "env" },
    });
    expect(resolveLinkSettings(env({ PIXOO_MAC: "AA:AA:AA:AA:AA:AA" }), { pixoo_mac: "BB:BB:BB:BB:BB:BB" })).toMatchObject({
      mac: "BB:BB:BB:BB:BB:BB",
      source: { mac: "app" },
    });
  });

  it("lets saved settings win over env, field by field, like the MAC", () => {
    const e = env({ PIXOO_TRANSPORT: "tcp", PIXOO_BRIDGE_HOST: "10.0.0.2", PIXOO_BRIDGE_PORT: "9000" });
    expect(resolveLinkSettings(e, { pixoo_mac: "" })).toMatchObject({
      transport: "tcp",
      bridgeHost: "10.0.0.2",
      bridgePort: 9000,
      source: { transport: "env", bridgeHost: "env", bridgePort: "env", bridgeConnectTimeoutMs: "default" },
    });
    const s = resolveLinkSettings(e, { pixoo_mac: "", connection: { transport: "bluetooth", bridge_host: "bridge.lan" } });
    expect(s).toMatchObject({ transport: "bluetooth", bridgeHost: "bridge.lan", bridgePort: 9000, source: { transport: "app", bridgeHost: "app", bridgePort: "env" } });
  });
});

describe("createLink", () => {
  it("needs a MAC for Bluetooth and a host for TCP", () => {
    expect(createLink(resolveLinkSettings(env(), { pixoo_mac: "" }))).toBeNull();
    expect(createLink(resolveLinkSettings(env({ PIXOO_TRANSPORT: "tcp" }), { pixoo_mac: "11:22:33:44:55:66" }))).toBeNull();
    expect(createLink(resolveLinkSettings(env(), { pixoo_mac: "11:22:33:44:55:66" }))?.describe()).toBe("bluetooth 11:22:33:44:55:66 ch1");
    expect(createLink(resolveLinkSettings(env({ PIXOO_TRANSPORT: "tcp", PIXOO_BRIDGE_HOST: "10.0.0.2" }), { pixoo_mac: "" }))?.describe()).toBe(
      "tcp 10.0.0.2:8888",
    );
  });
});

describe("connection settings validation", () => {
  it("accepts IPv4 addresses and hostnames only", () => {
    for (const h of ["192.168.68.20", "bridge", "pixoo-bridge.lan", "a.b.c"]) expect(isBridgeHost(h)).toBe(true);
    for (const h of ["", "http://bridge", "bridge:8888", "bridge/status", "10.0.0.256", "1.2.3", "-bad.lan", "a b", "::1"]) {
      expect(isBridgeHost(h)).toBe(false);
    }
  });

  it("rejects bad input instead of clamping it", () => {
    expect(connectionInput.safeParse({ transport: "tcp", bridge_host: "10.0.0.2", bridge_port: 8888 }).success).toBe(true);
    expect(connectionInput.safeParse({ transport: "tcp", bridge_host: "" }).success).toBe(true);
    expect(connectionInput.safeParse({ transport: "wifi" }).success).toBe(false);
    expect(connectionInput.safeParse({ transport: "tcp", bridge_port: 0 }).success).toBe(false);
    expect(connectionInput.safeParse({ transport: "tcp", bridge_port: 65536 }).success).toBe(false);
    expect(connectionInput.safeParse({ transport: "tcp", bridge_host: "http://10.0.0.2/" }).success).toBe(false);
  });

  it("drops invalid stored values so the env applies, and keeps the rest", () => {
    const cfg = normalizeConfig({ connection: { transport: "tcp", bridge_host: "http://x", bridge_port: 99999 } });
    expect(cfg.connection).toEqual({ transport: "tcp" });
    expect("connection" in normalizeConfig({})).toBe(false);
  });
});
