// Connection settings: Bluetooth or Wi-Fi bridge. Reading is for signed-in
// users; changing them is admin only (see lib/auth/policy.ts).

import { requireApi } from "@/lib/auth/api";
import { json, readJson } from "@/lib/auth/http";
import { connectionView, saveConnectionSettings } from "@/lib/device/service";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const me = await requireApi(req);
  if (me instanceof Response) return me;
  return json(200, connectionView());
}

export async function POST(req: Request) {
  const me = await requireApi(req);
  if (me instanceof Response) return me;
  const r = await saveConnectionSettings(await readJson<unknown>(req));
  return r.ok ? json(200, { success: true, message: r.message, connection: connectionView() }) : json(r.status, { error: r.error });
}
