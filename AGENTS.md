# Contributing Notes

Guide for contributors and coding agents working on pxls.

## Rules

- Never commit `data/` or `.env`. They hold credentials, event logs and personal media.
- Keep "Pixoo" descriptive only (Divoom trademark). The project name is pxls.
- Preserve secret handling: never log secrets (webhook secrets, Beszel credentials, tokens, passwords) and never return them from the API.
- Device behavior needs a real Pixoo over Bluetooth. Say so in a PR if you could not test it.

## Build and run

- pxls is a single Next.js app in `web/` (UI, API and display engine in one process).
- Full stack from source: `make dev` (same as `docker compose -f compose.yaml -f compose.build.yaml up --build -d`). App on port 3030 (`PXLS_PORT`). Logs: `docker logs -f pxls`.
- Local checks in `web/`: `npm run typecheck`, `npm test`, `npm run build` (Node 22+).
- Tests live in `web/__tests__/`, mirroring `web/src/` (for example `src/lib/engine/engine.ts` is tested in `__tests__/lib/engine/engine.test.ts`). Import the code under test with `@/` paths. Do not put tests next to source files.

## Architecture

- `web/src/instrumentation.ts` starts the engine once when the server starts.
- `web/src/lib/engine/engine.ts`: process-wide `Engine` (`getEngine()`). Owns the Bluetooth link, reconnects with backoff (2 s doubling to 60 s), and serializes device work through `run()`. Never write to the device outside `run()`.
- `web/src/lib/device/`: `Pixoo` device API and transports. `link.ts` is the `PixooLink` seam the engine uses; `bluetooth.ts` (RFCOMM on this host, the default) and `tcp.ts` (a Wi-Fi bridge, contract in `docs/bridge-protocol.md`) implement it, and `settings.ts` resolves which one from the saved config over env. Never fork protocol code per transport: the same bytes go over both. `bluez.ts` runs the host-side recovery commands (`rfcomm release`, adapter reset). `rfcomm.ts` binds `/dev/rfcommN` and writes in raw TTY mode (no native addons). `memory.ts` is for tests.
- `web/src/lib/render/`: the render loop (`loop.ts`, page rotation and native keep-alive), the bitmap font and the page types. Tools pause it; webhook notifications draw over it.
- `web/src/lib/auth/`: accounts and sessions on Better Auth (`auth.ts` config, `accounts.ts` user and session management, `api.ts` guard for route handlers, `session.ts` for server components). `/api/auth/*` is served by Better Auth through an allowlist in `app/api/auth/[...all]/route.ts`; sign-in must go through it so the rate limiter applies. Every other API route calls `requireApi()` itself.
- `web/src/lib/webhooks/`: receiver, rules engine, actions, notifications and the SSRF guard for image downloads (`netGuard.ts`).
- `web/src/lib/protocol/`: packet encoders with golden-byte tests. Keep them byte-identical unless a device test says otherwise (see `docs/protocol.md`).
- Do not send a `set_color` heartbeat in native mode. It overwrites the native display and causes a clock, blank, clock flicker.

## Sign-off

Contributions use the DCO. Sign commits with `git commit -s`.
