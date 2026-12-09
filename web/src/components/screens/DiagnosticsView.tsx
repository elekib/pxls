"use client";

import { DeviceTester } from "@/components/DeviceTester";
import { useToast } from "@/components/Toast";
import { DiagnosticsPage } from "./DiagnosticsPage";
import { LinkStatusCard, type LinkStatus } from "./LinkStatusCard";

/** The original Diagnostics page, plus this branch's quick tests. */
export function DiagnosticsView({ enabled, link }: { enabled: boolean; link: LinkStatus }) {
  const notify = useToast();
  return (
    <div className="space-y-6">
      <DiagnosticsPage onNotify={notify} />
      <LinkStatusCard initial={link} />
      {enabled && (
        <div>
          <DeviceTester />
        </div>
      )}
    </div>
  );
}
