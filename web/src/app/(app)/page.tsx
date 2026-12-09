import { DevicePage } from "@/components/screens/DevicePage";
import { requireUser } from "@/lib/auth/session";
import { connectionView, getConfig } from "@/lib/device/service";
import { getEngine } from "@/lib/engine/engine";

export const dynamic = "force-dynamic";

export default async function Page() {
  await requireUser();
  const cfg = getConfig();
  const status = getEngine().getStatus();
  const c = connectionView();
  return (
    <DevicePage
      config={{ pixoo_mac: cfg.pixoo_mac, timezone: cfg.timezone, device_config: cfg.device_config }}
      connected={status.device === "connected"}
      manualDisconnect={status.manualDisconnect}
      target={status.target}
      connection={{
        transport: c.transport,
        channel: c.channel,
        bridge_host: c.bridge_host,
        bridge_port: c.bridge_port,
        bridge_http_port: c.bridge_http_port,
        host_source: c.source.bridge_host,
      }}
    />
  );
}
