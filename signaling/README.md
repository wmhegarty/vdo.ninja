# Signaling server with guest approval

An optional server for a self-hosted site that should not depend on VDO.Ninja's hosted signaling. It introduces browsers to each other; video and sound never pass through it. The pages work with an unmodified `webrtc.js`.

It is based on `vdoninja_advanced.js` from [websocket_server](https://github.com/steveseguin/websocket_server) by Steve Seguin, and has the same licence, AGPL-3.0-only. The start of [server.js](server.js) lists what it adds.

It is not for use with Steve Seguin's hosted services. A site that uses it must not fall back to them.

## Rooms that need approval

- A director link with `&requireapproval` locks the room. The lock lasts until 30 days after the director last used it, so guests also wait while the director is away.
- `&roomkey=` proves who the director is. Without logins, a room with approval needs one, because otherwise anyone who knows the room and its password could take the director's place while the director is away.
- If the director turns approval on for a room that people are already in, those people wait to be let in too.
- Links with the room key, such as the OBS link the director page makes, skip the approval.
- A director can move guests straight into another locked room only if both rooms use the same key. Otherwise that room's director is asked first, and the guest stays where they are until then.
- A guest who loses the connection or reloads can return within two minutes without asking again.
- A room that its director has never opened is not locked yet. Open it before you send out the link.

## Director recovery

A disconnected Director normally reconnects after five seconds. If the same browser already has an open Director that tried to claim this room, the server gives the original connection ten seconds to return. It then retries control in place for that browser, checking the room key and any required login again. A temporary login failure in a vacant room also gets one retry after ten seconds. A different browser waiting behind an active director does not automatically take over.

## Logins

With `LOGIN_URL`, only people who are signed in can direct a room, whatever the link says. Guests need no login, but can only join rooms that a signed-in director has opened. Until then they wait. A room key still lets OBS links in without approval, but no longer makes anyone the director. Publishing without a room needs a login too; watching such a stream does not.

Everyone who can sign in is trusted with every room: they can direct it while its director is away and enter it without approval or its key. Rooms do not belong to separate accounts, so only allow people you would trust with all of them.

The server passes on the browser's cookies to `LOGIN_URL` and expects a 2xx answer for someone who is signed in, as the `/oauth2/auth` address of [oauth2-proxy](https://oauth2-proxy.github.io/oauth2-proxy/) gives. The login cookie must reach `/signaling`, so use the same host.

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
| `LOGIN_URL` | Address that checks a login. Empty means no logins. |
| `STATUS_PORT` | A second port that lists the rooms in use, with whether a director and OBS are there, how many guests are in or waiting and the names they typed. It has no login, so keep it private. Off by default. |
| `PORT` | Default 8080. |

The proxy must set `X-Real-IP`, which the limit on connections per address uses, and must not let visitors choose its value.

Then let `/site-services` on the same host answer `{"signaling": true, "turn": false}`. To offer a TURN server too, replace `false` with `["username", "password", "turn:turn.example.com:3478"]`. If the site has a page that lists its rooms, add its address, such as `"rooms": "/"`, and the director page links to it.
