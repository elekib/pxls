"use client";

// Diagnostics: which transport pxls uses, its target, and how the link is doing.

import { useEffect, useState } from "react";

export interface LinkStatus {
  device: string;
  error: string | null;
  transport: "bluetooth" | "tcp" | null;
  target: string | null;
  connected_at: string | null;
  failing_since: string | null;
  failed_attempts: number;
  manual_disconnect: boolean;
}

const TRANSPORT = { bluetooth: "Bluetooth (this host)", tcp: "Wi-Fi bridge (TCP)" } as const;

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col sm:flex-row sm:gap-3 py-1">
      <dt className="text-muted text-sm sm:w-40 shrink-0">{label}</dt>
      <dd className="text-ink text-sm font-mono break-all">{children}</dd>
    </div>
  );
}

export function LinkStatusCard({ initial }: { initial: LinkStatus }) {
  const [s, setS] = useState(initial);

  useEffect(() => {
    const poll = async () => {
      if (document.hidden) return;
      try {
        const r = await fetch("/api/connection-status", { cache: "no-store" });
        if (r.ok) setS(await r.json());
      } catch {
        /* keep the last status */
      }
    };
    const t = setInterval(poll, 5000);
    return () => clearInterval(t);
  }, []);

  const since = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "-");

  return (
    <section className="bg-surface rounded-2xl border border-line shadow-card p-4">
      <h3 className="font-medium mb-2">Connection</h3>
      <dl>
        <Row label="Transport">{s.transport ? TRANSPORT[s.transport] : "Not configured"}</Row>
        <Row label="Target">{s.target ?? "-"}</Row>
        <Row label="State">
          {s.device}
          {s.manual_disconnect ? " (disconnected by user)" : ""}
        </Row>
        {s.connected_at && <Row label="Connected since">{since(s.connected_at)}</Row>}
        {s.failing_since && (
          <Row label="Failing since">
            {since(s.failing_since)} ({s.failed_attempts} failed attempt{s.failed_attempts === 1 ? "" : "s"})
          </Row>
        )}
        {s.error && <Row label="Last error">{s.error}</Row>}
      </dl>
    </section>
  );
}
