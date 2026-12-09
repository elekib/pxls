// Test a Wi-Fi bridge without sending a Pixoo command (admin only: POST).

import { requireApi } from "@/lib/auth/api";
import { json, readJson } from "@/lib/auth/http";
import { testBridge } from "@/lib/device/service";

export async function POST(req: Request) {
  const me = await requireApi(req);
  if (me instanceof Response) return me;
  const r = await testBridge((await readJson<unknown>(req)) ?? {});
  return r.ok ? json(200, { target: r.target, ...r.result }) : json(r.status, { error: r.error });
}
