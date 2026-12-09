# Wi-Fi bridge protocol

pxls normally talks to the Pixoo over Bluetooth from the host it runs on. When
that host is out of Bluetooth range, a small **bridge** near the Pixoo can relay
the link over the local network instead: pxls connects to the bridge over TCP,
and the bridge connects to the Pixoo over Bluetooth Classic serial (SPP).

This document is the contract a bridge implements. pxls's side is
`web/src/lib/device/tcp.ts`. The intended bridge is an original ESP32 running
firmware that is not part of this repository yet; until then, the
[reference bridge](#reference-bridge-socat-on-a-linux-host) below does the same
job with `socat`.

The keywords MUST, SHOULD and MAY are used as in RFC 2119.

## 1. Transport

- Plain TCP over IPv4. Default port **8888** (pxls: `PIXOO_BRIDGE_PORT`).
- No TLS and no authentication. **The bridge is for a trusted local network
  only.** Anyone who can reach the port can drive the display. Do not expose
  it to the internet or forward it through a router.

## 2. Payload: a transparent byte pipe

- Every byte pxls writes to the TCP socket MUST be written unchanged, in order,
  to the Pixoo's Bluetooth serial link.
- Every byte the Pixoo sends on that link MUST be written unchanged, in order,
  to the TCP socket.
- The bridge MUST NOT parse, frame, buffer for framing, add to, drop or rewrite
  bytes. It does not need to know the Pixoo protocol; pxls sends exactly the
  packets it would send over Bluetooth (see [protocol.md](protocol.md)).
- TCP may split or merge writes. Neither side may assume one TCP segment is one
  Pixoo packet. The bridge SHOULD forward data as soon as it arrives rather than
  waiting to fill a buffer (pxls sets `TCP_NODELAY`; the bridge SHOULD too).
- There is no handshake, greeting or in-band control message on the TCP stream.
  The stream carries Pixoo bytes only.

## 3. Pixoo side

- The bridge connects as the Bluetooth Classic **SPP master (initiator)** to a
  configured Pixoo MAC, on RFCOMM channel **1** by default (configurable in the
  bridge).
- The Pixoo serves one Bluetooth client at a time. While the bridge is
  connected, the Divoom phone app cannot connect, and the other way round.
- Hardware: it MUST be an **original dual-mode ESP32** (for example
  ESP32-WROOM-32 or ESP32-WROVER). The ESP32-S2, S3, C3 and C6 have no
  Bluetooth Classic and cannot run SPP.

## 4. One client at a time

- The bridge serves **one** TCP client at a time.
- When a new client connects while one is active, the bridge MUST **replace**
  the old one: close the old socket, then serve the new one.

  Why replace rather than refuse: if pxls restarts, or its host drops off the
  network, the bridge may still hold the old, half-open socket for minutes.
  Refusing would lock pxls out until the bridge notices. Replacing lets the
  reconnect through.

- Bytes from the Pixoo are sent only to the current client. Bytes still queued
  for the old client are dropped.
- pxls's **Test connection** button opens a TCP connection and closes it at
  once without sending anything. If pxls is already connected to that bridge,
  it skips this step (it would replace its own connection) and reports the link
  as in use.

## 5. Link coupling

The TCP connection being open means the Bluetooth link to the Pixoo is usable.

- **While Bluetooth to the Pixoo is down, the bridge MUST NOT accept TCP
  connections**: it stops listening (or otherwise refuses), so a connect gets a
  reset/refusal. pxls then logs a refused connection and backs off (2 s doubling
  to 60 s).

  The alternative, accepting and closing at once, is NOT allowed: pxls would
  see a successful connect followed by a hangup, reset its backoff on every
  connect, and reconnect every 2 seconds while Bluetooth is down.

- If Bluetooth drops while a client is connected, the bridge MUST close the TCP
  socket (a FIN or RST). pxls treats that as "link lost" and reconnects with
  backoff, exactly as it does when a local Bluetooth link drops.
- The bridge MUST keep retrying Bluetooth on its own, with its own backoff, and
  start listening again once it is up.
- If the TCP client disconnects, the bridge SHOULD keep the Bluetooth link up,
  so the next connect is fast. It MAY drop it after a long idle period (for
  example to let the Divoom app connect).

## 6. Optional HTTP endpoint

A bridge MAY serve a small HTTP endpoint, by default on **port 80**
(pxls: `PIXOO_BRIDGE_HTTP_PORT`). pxls works fully without it. pxls gives each
request 2 seconds, never follows redirects and reads at most 4 KiB.

### `GET /status`

`200` with a JSON object:

```json
{
  "bt": "connected",
  "pixoo": "11:75:58:00:00:2C",
  "client": "192.168.1.10",
  "uptime_s": 86400,
  "rssi": -61,
  "fw": "0.1.0"
}
```

| Field | Type | Meaning |
|---|---|---|
| `bt` | `"connected"` \| `"connecting"` \| `"down"` | State of the Bluetooth link to the Pixoo |
| `pixoo` | string | The configured Pixoo MAC |
| `client` | string \| null | IP of the current TCP client, or `null` |
| `uptime_s` | number | Seconds since the bridge booted |
| `rssi` | number \| null | Bluetooth signal strength in dBm, or `null` if unknown |
| `fw` | string | Bridge firmware version |

pxls shows this on the Device page after **Test connection**. Unknown fields
are ignored; missing or mistyped fields show as unknown.

### `POST /reset-bt`

Drop the Bluetooth link to the Pixoo and set it up again. Answer `2xx` once the
reset has started (do not wait for the reconnect). Closing the current TCP
client is expected (section 5).

pxls calls this only with `PXLS_ADAPTER_RESET=1`, after 3 connect timeouts in a
row, the same rule that resets the host adapter in Bluetooth mode.

## 7. Timing pxls expects

| What | Value |
|---|---|
| TCP connect timeout | 5 s (`PIXOO_BRIDGE_CONNECT_TIMEOUT_MS`) |
| Idle | No data for any length of time is normal. pxls keeps the socket open while idle; the bridge MUST NOT close an idle client |
| Keepalive | pxls enables TCP keepalive (first probe after 10 s idle). The bridge SHOULD enable it too, to drop dead clients |
| Reconnect | pxls backs off 2 s, doubling to 60 s, and starts over at 2 s after a successful connect |
| Throughput | The render loop sends a few hundred bytes per second; an animation frame is under 1 KiB. Image packets begin with `00 0A 0A`, so the link MUST be 8-bit clean with no newline translation |

## 8. Versioning

The bridge reports its firmware version as `fw` in `GET /status`. There is no
version handshake on the TCP stream, so the stream stays a pure byte pipe. A
future change to this contract that needs pxls to behave differently will be
detected from `fw`.

## Configuring pxls

In the app: **Device → Connection → Wi-Fi bridge**, enter the bridge's address
and port, **Test connection**, then **Switch to Wi-Fi bridge**. pxls releases
the Bluetooth link and connects to the bridge without a restart. Switching back
to Bluetooth closes the socket.

Or with env vars (values saved in the app win over these, field by field, the
same way the saved MAC wins over `PIXOO_MAC`):

| Variable | Default | Purpose |
|---|---|---|
| `PIXOO_TRANSPORT` | `bluetooth` | `bluetooth` or `tcp` |
| `PIXOO_BRIDGE_HOST` | empty | IPv4 address or hostname of the bridge (no `http://`, no port) |
| `PIXOO_BRIDGE_PORT` | `8888` | Bridge TCP port |
| `PIXOO_BRIDGE_CONNECT_TIMEOUT_MS` | `5000` | TCP connect timeout (500-60000) |
| `PIXOO_BRIDGE_HTTP_PORT` | `80` | Port of the optional `/status` and `/reset-bt` endpoint |

In TCP mode pxls runs no `rfcomm`, `stty`, `btmgmt` or `hciconfig`, so the
container needs no privileges (see the README).

## Reference bridge: socat on a Linux host

Until ESP32 firmware exists, any Linux machine with a working Bluetooth link to
the Pixoo can act as the bridge. This is also the way to test TCP mode end to
end with a real Pixoo today: run it on the host that already reaches the Pixoo.

```bash
# Bind the Pixoo to /dev/rfcomm0 (channel 1), then relay it on TCP 8888.
sudo rfcomm bind 0 <PIXOO_MAC> 1
sudo socat TCP-LISTEN:8888,reuseaddr,nodelay FILE:/dev/rfcomm0,raw,echo=0
```

Then in pxls set the connection to **Wi-Fi bridge**, host `127.0.0.1` (or the
host's LAN IP) and port `8888`, and check that pages, images and tools render
on the Pixoo.

If pxls runs in a container on the same host in Bluetooth mode, stop it first or
use another `/dev/rfcommN`: two processes must not hold the same RFCOMM device.

Limits of the reference bridge compared with the contract:

- It serves one connection and then exits; wrap it in a loop
  (`while true; do socat ...; done`) or add `fork` only if you understand that
  `fork` would allow several clients at once.
- It only partly implements link coupling (section 5): it accepts while
  Bluetooth is down, and it closes the TCP socket only once socat itself sees an
  error on `/dev/rfcomm0`, which can take a while after Bluetooth drops.
- No HTTP endpoint, so **Test connection** reports the TCP result only.
