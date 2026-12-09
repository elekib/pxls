"use client";

// Wi-Fi bridge fields on the Device page: host and port, Save & connect, and
// Test connection (opens a TCP connection and reads the bridge's /status; no
// Pixoo command is sent).

import { useState } from "react";
import { saveConnection, testConnection } from "@/app/actions/device";
import type { ProbeResult } from "@/lib/device/tcp";

const inputClass =
  "px-4 py-3 bg-surface border border-line rounded-lg text-ink text-base font-mono hover:border-axis focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const primary =
  "flex-1 sm:flex-none px-6 py-3 bg-accent text-accent-ink rounded-lg text-base font-semibold cursor-pointer transition-all hover:brightness-110 disabled:opacity-50 disabled:cursor-wait";
const secondary =
  "flex-1 sm:flex-none px-6 py-3 bg-surface border border-line text-ink rounded-lg text-base font-semibold cursor-pointer transition-all hover:bg-surface2 disabled:opacity-50 disabled:cursor-wait";

const TCP_LABEL: Record<ProbeResult["tcp"], string> = {
  connected: "Connected",
  refused: "Refused",
  timeout: "Timed out",
  unreachable: "Unreachable",
  error: "Failed",
  "in-use": "Connected (in use by pxls, not re-tested)",
};

export interface BridgeView {
  bridge_host: string;
  bridge_port: number;
  bridge_http_port: number;
  /** Where the saved host came from: the app, PIXOO_BRIDGE_HOST, or nothing. */
  host_source: "app" | "env" | "default";
}

export function BridgeSettings({
  bridge,
  active,
  onSaved,
  onNotify,
}: {
  bridge: BridgeView;
  /** Wi-Fi bridge is the saved transport (otherwise saving switches to it). */
  active: boolean;
  onSaved: () => void;
  onNotify: (message: string, type?: "success" | "error") => void;
}) {
  const [host, setHost] = useState(bridge.bridge_host);
  const [port, setPort] = useState(String(bridge.bridge_port));
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [test, setTest] = useState<{ target: string; result: ProbeResult } | null>(null);

  const portNum = Number(port);
  const portValid = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535;
  const input = () => ({ bridge_host: host.trim(), bridge_port: portNum });

  const save = async () => {
    setBusy("save");
    const r = await saveConnection({ transport: "tcp", ...input() }).finally(() => setBusy(null));
    if (r.message) {
      onNotify(r.message);
      onSaved();
    } else {
      onNotify(r.error || "Save failed", "error");
    }
  };

  const runTest = async () => {
    setBusy("test");
    setTest(null);
    const r = await testConnection(input()).finally(() => setBusy(null));
    if ("error" in r) onNotify(r.error, "error");
    else setTest(r);
  };

  const ok = test && (test.result.tcp === "connected" || test.result.tcp === "in-use");

  return (
    <div className="mb-4">
      <label className="block text-muted text-sm mb-2">Bridge address</label>
      <div className="flex flex-col sm:flex-row gap-3">
        <input
          type="text"
          value={host}
          onChange={(e) => setHost(e.target.value)}
          placeholder="192.168.1.50 or pixoo-bridge.lan"
          aria-label="Bridge host"
          autoCapitalize="none"
          spellCheck={false}
          className={`flex-1 ${inputClass}`}
        />
        <input
          type="text"
          inputMode="numeric"
          value={port}
          onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))}
          aria-label="Bridge port"
          className={`sm:w-28 ${inputClass}`}
        />
      </div>
      {!portValid && <p className="text-sm text-warn mt-2">Port must be 1–65535.</p>}
      {bridge.host_source === "env" && host === bridge.bridge_host && (
        <p className="text-muted text-sm mt-2">From PIXOO_BRIDGE_HOST. Saving here overrides it.</p>
      )}
      <div className="flex flex-col sm:flex-row gap-3 mt-3">
        <button className={primary} onClick={save} disabled={busy !== null || !host.trim() || !portValid}>
          {busy === "save" ? "Connecting..." : active ? "Save & reconnect" : "Switch to Wi-Fi bridge"}
        </button>
        <button className={secondary} onClick={runTest} disabled={busy !== null || !host.trim() || !portValid}>
          {busy === "test" ? "Testing..." : "Test connection"}
        </button>
      </div>
      {test && (
        <div className="mt-3 bg-page rounded-lg px-4 py-3 text-sm space-y-1" role="status">
          <div>
            <span className="text-muted">TCP {test.target.replace(/^tcp /, "")}: </span>
            <span className={ok ? "text-good font-medium" : "text-bad font-medium"}>{TCP_LABEL[test.result.tcp]}</span>
            {test.result.ms !== null && <span className="text-muted"> in {test.result.ms} ms</span>}
            {test.result.error && <span className="text-muted"> ({test.result.error})</span>}
          </div>
          <div>
            <span className="text-muted">Bridge status (port {bridge.bridge_http_port}): </span>
            {test.result.status ? (
              <span className="font-mono">
                Bluetooth {test.result.status.bt ?? "?"}
                {test.result.status.pixoo && ` to ${test.result.status.pixoo}`}
                {test.result.status.rssi !== null && `, RSSI ${test.result.status.rssi}`}
                {test.result.status.fw && `, firmware ${test.result.status.fw}`}
              </span>
            ) : (
              <span className="text-muted">no answer (optional endpoint)</span>
            )}
          </div>
        </div>
      )}
      <p className="text-muted text-sm mt-2">
        A small ESP32 near the Pixoo relays pxls&apos;s bytes to it over Bluetooth. See docs/bridge-protocol.md.
      </p>
    </div>
  );
}
