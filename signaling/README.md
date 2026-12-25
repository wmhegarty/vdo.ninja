# Signaling server with guest approval

An optional server for a self-hosted site that should not depend on VDO.Ninja's hosted signaling. It introduces browsers to each other; video and sound never pass through it. The pages work with an unmodified `webrtc.js`.

It is based on `vdoninja_advanced.js` from [websocket_server](https://github.com/steveseguin/websocket_server) by Steve Seguin, and has the same licence, AGPL-3.0-only. The start of [server.js](server.js) lists what it adds.

It is not for use with Steve Seguin's hosted services. A site that uses it must not fall back to them.

## Rooms that need approval

- A director link with `&requireapproval` locks the room. The lock lasts until 30 days after the director last used it, so guests also wait while the director is away.
- `&roomkey=` proves who the director is. Always use one with approval. Without it, anyone who knows the room and its password can take the director's place while the director is away.
- Links with the room key, such as the OBS link the director page makes, skip the approval.
- A director can move guests straight into another locked room only if both rooms use the same key. Otherwise that room's director is asked first, and the guest stays where they are until then.
- A guest who loses the connection or reloads can return within two minutes without asking again.
- A room that its director has never opened is not locked yet. Open it before you send out the link.

## Running it

Needs Node.js 22 or newer, behind a proxy that provides HTTPS and forwards `/signaling` on the same host as the pages:

```sh
npm ci --omit=dev
ORIGINS=https://live.example.com STATE_FILE=/var/lib/signaling/rooms.json PORT=8080 node server.js
```

| Variable | Meaning |
| --- | --- |
| `ORIGINS` | Sites whose pages may connect, separated by commas. Empty allows any. |
| `STATE_FILE` | Where locked rooms are saved. Room keys are stored as hashes. Empty keeps them in memory only. |
| `RETURN_SECONDS` | How long a guest can return without asking. Default 120. |
| `PORT` | Default 8080. |

The proxy must set `X-Real-IP`, which the limit on connections per address uses, and must not let visitors choose its value.

Then let `/site-services` on the same host answer `{"signaling": true, "turn": false}`. To offer a TURN server too, replace `false` with `["username", "password", "turn:turn.example.com:3478"]`.
