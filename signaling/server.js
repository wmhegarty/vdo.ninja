/*
Signaling server for a self-hosted VDO.Ninja site, with guest approval.

Based on vdoninja_advanced.js from https://github.com/steveseguin/websocket_server
Copyright Steve Seguin. Changes by the maintainers of this fork.
License: AGPL-3.0-only

It introduces browsers to each other. Video and sound never pass through it.

What it adds to the original:
- Rooms can require approval. New guests wait, unable to see or reach the room, until the director lets them in.
- Only someone with the room key can become the director of a room that has one, skip the approval, or move guests in without it.
- Rooms stay locked while the director is away and when this server restarts.
- Messages pass only between browsers that share a room or already watch each other.
- With a login service, only people who are signed in can direct rooms, and guests can only join rooms those people opened.
- Limits on message size, message rate and connections, and a check that visitors come from the right site.
*/
const fs = require("fs");
const http = require("http");
const { createHash, randomUUID, timingSafeEqual } = require("crypto");
const { WebSocketServer, WebSocket } = require("ws");

const PORT = Number(process.env.PORT) || 8080;
const STATUS_PORT = Number(process.env.STATUS_PORT) || 0; // tells other programs on the same private network which rooms are in use
const ORIGINS = (process.env.ORIGINS || "").split(",").filter(Boolean); // such as https://live.example.com
const STATE_FILE = process.env.STATE_FILE || "";
const LOGIN_URL = process.env.LOGIN_URL || ""; // answers 2xx to the cookies of someone who is signed in, as oauth2-proxy's /oauth2/auth does
const LOCK_LIFETIME = 30 * 86400000; // a room's lock is forgotten this long after its director last used it
const RETURN_TIME = (Number(process.env.RETURN_SECONDS) || 120) * 1000; // a guest who drops out can return without asking again
const HEARTBEAT = 20000;
const MAX_PER_ADDRESS = 100;
const MAX_CLIENTS = 3000;
const ROOM_CAP = 100;

const clients = new Map(); // UUID -> client
const streams = new Map(); // stream ID -> client
const watchers = new Map(); // stream ID -> clients waiting for it
const rooms = new Map(); // room ID -> { members, waiting, director }
const locks = new Map(); // room ID -> { key, approval, cap, until, returning, director }
const addresses = new Map(); // IP address -> number of connections

// ---- Saved locks ----

let saveTimer = null;

function saveNow() {
	clearTimeout(saveTimer);
	saveTimer = null;
	if (!STATE_FILE) return;
	try {
		fs.writeFileSync(STATE_FILE + ".new", JSON.stringify([...locks]), { mode: 0o600 });
		fs.renameSync(STATE_FILE + ".new", STATE_FILE);
	} catch (error) {
		console.error("Could not save the room locks:", error.message);
	}
}

function save() {
	if (!saveTimer) saveTimer = setTimeout(saveNow, 500);
}

function load() {
	if (!STATE_FILE || !fs.existsSync(STATE_FILE)) return;
	// Starting with every room unlocked would be worse than not starting, so a damaged file is an error.
	JSON.parse(fs.readFileSync(STATE_FILE, "utf8")).forEach(entry => locks.set(entry[0], entry[1]));
}

function getLock(id) {
	const lock = locks.get(id);
	if (lock && lock.until < Date.now()) {
		locks.delete(id);
		save();
		return null;
	}
	return lock || null;
}

// ---- Helpers ----

function readId(input) {
	return typeof input === "string" && input.length <= 200 ? input.trim() : "";
}

function readText(input) {
	return typeof input === "string" ? input.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 100) : "";
}

function hashKey(input) {
	const key = readId(input);
	return key ? createHash("sha256").update(key).digest("hex") : "";
}

function sameKey(a, b) {
	return !!a && !!b && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function send(client, message) {
	if (client.ws.readyState !== WebSocket.OPEN) return;
	try {
		client.ws.send(JSON.stringify(message));
	} catch (error) {
		client.ws.terminate();
	}
}

function getRoom(id) {
	if (!rooms.has(id)) rooms.set(id, { members: new Set(), waiting: new Set(), director: null });
	return rooms.get(id);
}

function tidyRoom(id) {
	const room = rooms.get(id);
	if (room && !room.members.size && !room.waiting.size) rooms.delete(id);
}

function tellRoom(id, message, except) {
	getRoom(id).members.forEach(member => {
		if (member !== except) send(member, message);
	});
}

function describe(client) {
	const entry = { UUID: client.uuid };
	if (client.stream) entry.streamID = client.stream;
	return entry;
}

function connect(a, b) {
	a.peers.add(b.uuid);
	b.peers.add(a.uuid);
}

// Their browsers close the connection between them when they get this.
function disconnect(a, b) {
	a.peers.delete(b.uuid);
	b.peers.delete(a.uuid);
	send(a, { UUID: b.uuid, bye: true });
	send(b, { UUID: a.uuid, bye: true });
}

function mayTalk(a, b) {
	if (a.waitingFor || b.waitingFor) return false;
	return (!!a.room && a.room === b.room) || a.peers.has(b.uuid);
}

function stopWatching(client, streamID) {
	const waiting = watchers.get(streamID);
	client.watching.delete(streamID);
	if (!waiting) return;
	waiting.delete(client);
	if (!waiting.size) watchers.delete(streamID);
}

function watchLater(client, streamID) {
	if (client.watching.size >= 200) return;
	client.watching.add(streamID);
	if (!watchers.has(streamID)) watchers.set(streamID, new Set());
	watchers.get(streamID).add(client);
}

// A browser that lost its network can look connected for a while. Before it blocks someone, such as itself
// coming back, ask it for a sign of life.
function checkAlive(client, callback) {
	let done = false;
	const finish = function (alive) {
		if (done) return;
		done = true;
		clearTimeout(timer);
		client.ws.off("pong", onPong);
		client.ws.off("close", onClose);
		if (!alive) drop(client);
		callback(alive);
	};
	const onPong = () => finish(true);
	const onClose = () => finish(false);
	const timer = setTimeout(() => finish(false), 1500);
	client.ws.on("pong", onPong);
	client.ws.on("close", onClose);
	if (client.ws.readyState !== WebSocket.OPEN) {
		finish(false);
		return;
	}
	client.ws.ping();
}

// ---- Joining, waiting and approval ----

async function validLogin(cookie) {
	try {
		const answer = await fetch(LOGIN_URL, { headers: { cookie }, redirect: "manual", signal: AbortSignal.timeout(3000) });
		return answer.ok;
	} catch (error) {
		console.error("Could not check a login:", error.message);
		return false;
	}
}

function checkLogin(client, callback) {
	if (!LOGIN_URL || client.signedIn) {
		callback();
		return;
	}
	validLogin(client.cookie).then(ok => {
		client.signedIn = ok;
		callback();
	});
}

function rememberReturn(client) {
	if (!client.room) return;
	const room = rooms.get(client.room);
	const ownLock = getLock(client.room);
	if (LOGIN_URL && ownLock && room && room.director === client) {
		// Lets a show go on if the login runs out, or can't be checked, just as the director reconnects.
		// Only a checked login starts this time again, so it can't be stretched by reconnecting.
		ownLock.director = { visitor: client.visitor, until: client.signedIn ? Date.now() + RETURN_TIME : client.directUntil };
		save();
	}
	[client.room, client.home].forEach(id => {
		const lock = id && getLock(id);
		if (!lock || !lock.approval) return;
		lock.returning[client.visitor] = Date.now() + RETURN_TIME;
		save();
	});
}

function mayReturn(client, lock) {
	const until = lock.returning[client.visitor];
	return !!until && until > Date.now();
}

function enter(client, id, claim) {
	const room = getRoom(id);
	const list = { request: "listing", list: [...room.members].map(describe) };
	room.waiting.delete(client);
	client.waitingFor = "";
	client.room = id;
	client.home = client.home || id;
	if (claim === true) {
		clearTimeout(room.recovery);
		room.recovery = null;
		room.director = client;
	} else if (room.director) {
		list.director = room.director.uuid;
	}
	if (claim !== undefined) list.claim = claim;
	send(client, list);
	const notice = describe(client);
	notice.request = "someonejoined";
	if (claim === true) notice.director = true;
	tellRoom(id, notice);
	room.members.add(client);
	if (claim === false && !room.director) scheduleRecovery(id, room, client.visitor);
}

// A second Director can still be connected when the original leaves. Give the
// original socket's normal five-second reconnect first chance to reclaim the room.
function scheduleRecovery(id, room, visitor) {
	if (room.recovery) return;
	const lock = getLock(id);
	if (!lock || !lock.key) return;
	// Never promote a different browser just because it has the same room link.
	const candidates = [...room.members].filter(member => member.claimed && member.visitor === visitor &&
		member.home === id && sameKey(lock.key, member.key));
	if (!candidates.length) return;
	const timer = setTimeout(async () => {
		for (const candidate of candidates) {
			if (!room.members.has(candidate)) continue;
			const ok = !LOGIN_URL || await validLogin(candidate.cookie);
			if (rooms.get(id) !== room || room.director || room.recovery !== timer || getLock(id) !== lock) break;
			if (!ok || !room.members.has(candidate) || candidate.ws.readyState !== WebSocket.OPEN) continue;
			candidate.signedIn = !!LOGIN_URL;
			room.members.delete(candidate); // enter builds the listing from everyone else
			enter(candidate, id, true);
			room.waiting.forEach(guest => askDirector(guest));
			return;
		}
		if (room.recovery === timer) room.recovery = null;
	}, 10000);
	room.recovery = timer;
}

// Puts someone who is in the room back among those who wait to be let in.
function sendBack(client, id) {
	const room = getRoom(id);
	room.members.delete(client);
	const others = new Set([...room.members, ...[...client.peers].map(uuid => clients.get(uuid)).filter(Boolean)]);
	others.forEach(other => disconnect(client, other));
	room.waiting.add(client);
	client.room = "";
	client.home = "";
	client.waitingFor = id;
	client.askedAt = Date.now();
	send(client, client.scene ? { request: "joinpending", scene: client.scene } : { request: "joinpending" });
}

function askDirector(client) {
	const room = rooms.get(client.waitingFor || client.movingTo);
	if (!room || !room.director) return;
	const message = { request: "joinrequest", UUID: client.uuid, requestedAt: client.askedAt };
	if (client.label) message.label = client.label;
	if (client.scene) message.scene = client.scene;
	send(room.director, message);
}

function joinRoom(client, data) {
	const id = readId(data.roomid).toLowerCase();
	if (!id || client.room || client.waitingFor || client.joining) return;
	const settings = data.claimSettings && typeof data.claimSettings === "object" ? data.claimSettings : {};
	const key = hashKey(data.roomKey) || hashKey(settings.bypassKey);
	client.key = key;

	const finish = function () {
		client.joining = false;
		if (!clients.has(client.uuid)) return;
		const room = getRoom(id);
		let lock = getLock(id);
		const hasKey = !!lock && sameKey(lock.key, key);
		const wasDirector = !!lock && !!lock.director && lock.director.visitor === client.visitor && lock.director.until > Date.now();
		const directUntil = wasDirector ? lock.director.until : 0;
		const mayDirect = LOGIN_URL ? client.signedIn || wasDirector : !lock || hasKey || (!lock.key && !lock.approval);

		if (data.claim === true && !LOGIN_URL && !key && settings.requireApproval === true) {
			// Without a key or a login, anyone could take the director's place while they are away.
			tidyRoom(id);
			send(client, { request: "alert", message: "A room with approval needs a room key. Add &roomkey= and a secret of your own to the director link." });
			return;
		}
		if (data.claim === true && !room.director && mayDirect) {
			const hadApproval = !!lock && lock.approval;
			if (LOGIN_URL || key || settings.requireApproval === true) {
				lock = {
					key: key,
					approval: settings.requireApproval === true,
					cap: Math.min(Math.max(parseInt(settings.roomCap) || ROOM_CAP, 1), ROOM_CAP),
					until: Date.now() + LOCK_LIFETIME,
					returning: lock ? lock.returning : {}
				};
				locks.set(id, lock);
				save();
			} else if (lock) {
				locks.delete(id);
				save();
				lock = null;
			}
			client.directUntil = directUntil;
			if (lock && lock.approval && !hadApproval) {
				// Nobody decided about the people who are already inside.
				[...room.members].forEach(member => {
					if (!sameKey(lock.key, member.key) && !member.signedIn) sendBack(member, id);
				});
			}
			enter(client, id, true);
			[...room.waiting].forEach(guest => {
				if (lock && lock.approval && !sameKey(lock.key, guest.key)) askDirector(guest);
				else admit(guest, id);
			});
			return;
		}

		client.claimed = data.claim === true;
		const trusted = hasKey || client.signedIn || (!!lock && mayReturn(client, lock));
		const needsApproval = lock ? lock.approval : !!LOGIN_URL; // with logins, a room nobody opened yet may not be a real one
		if (!hasKey && !client.signedIn && room.members.size + room.waiting.size >= (lock ? lock.cap : ROOM_CAP)) {
			tidyRoom(id);
			send(client, { request: "alert", message: "Room is full" });
			return;
		}
		if (needsApproval && !trusted) {
			client.waitingFor = id;
			client.askedAt = Date.now();
			room.waiting.add(client);
			send(client, client.scene ? { request: "joinpending", scene: client.scene } : { request: "joinpending" });
			askDirector(client);
			return;
		}
		enter(client, id, client.claimed ? false : undefined);
	};

	if (data.claim !== true) {
		finish();
		return;
	}
	client.joining = true;
	checkLogin(client, () => {
		const director = rooms.has(id) && rooms.get(id).director;
		if (director) checkAlive(director, finish);
		else finish();
	});
}

function answerRequest(director, data) {
	const room = rooms.get(director.room);
	const guest = clients.get(data.target);
	if (!room || room.director !== director || !guest || !room.waiting.has(guest)) return;
	if (data.action === "approve") {
		admit(guest, director.room);
		return;
	}
	if (guest.movingTo) {
		stopMoving(guest); // they stay in the room they are in
		return;
	}
	room.waiting.delete(guest);
	guest.waitingFor = "";
	guest.denied = true;
	send(guest, { request: "joinrequestresult", result: "denied" });
}

// The name a guest typed, or the scene of an OBS link, so the director can see who is asking.
function introduce(client, data) {
	client.label = readText(data.label);
	client.scene = readText(data.scene);
	askDirector(client);
}

function admit(guest, id) {
	if (guest.movingTo) move(guest, id);
	else enter(guest, id, guest.claimed ? false : undefined);
}

function stopMoving(client) {
	const id = client.movingTo;
	const room = rooms.get(id);
	client.movingTo = "";
	if (!room || !room.waiting.delete(client)) return;
	if (room.director) send(room.director, { request: "joinrequestgone", UUID: client.uuid });
	tidyRoom(id);
}

function leave(client) {
	stopMoving(client);
	const id = client.room || client.waitingFor;
	if (!id) return;
	const room = getRoom(id);
	if (room.waiting.delete(client) && room.director) {
		send(room.director, { request: "joinrequestgone", UUID: client.uuid });
	}
	room.members.delete(client);
	if (room.director === client) {
		room.director = null;
		scheduleRecovery(id, room, client.visitor);
		const lock = getLock(id);
		if (lock) {
			lock.until = Date.now() + LOCK_LIFETIME;
			save();
		}
	}
	client.room = "";
	client.waitingFor = "";
	tidyRoom(id);
}

function migrate(director, data) {
	const destination = readId(data.roomid).toLowerCase();
	const guest = clients.get(data.target);
	const room = rooms.get(director.room);
	if (!destination || !guest || guest === director || !room || room.director !== director || guest.room !== director.room) return;
	stopMoving(guest);
	if (destination !== director.room) {
		// Directing one room gives no rights in another. Without its key, that room's director decides.
		const lock = getLock(destination);
		const next = getRoom(destination);
		if (next.members.size + next.waiting.size >= (lock ? lock.cap : ROOM_CAP)) {
			tidyRoom(destination);
			send(director, { request: "alert", message: "Room is full" });
			return;
		}
		if (lock && lock.approval && !director.signedIn && !sameKey(lock.key, director.key)) {
			guest.movingTo = destination;
			guest.askedAt = Date.now();
			next.waiting.add(guest);
			askDirector(guest);
			send(director, { request: "alert", message: "That room needs approval. The guest stays here until its director lets them in." });
			return;
		}
	}
	move(guest, destination);
}

function move(guest, destination) {
	leave(guest);
	const next = getRoom(destination);
	const view = { request: "transferred", list: [...next.members].map(describe) };
	if (next.director) view.director = next.director.uuid;
	guest.room = destination;
	send(guest, view);
	const notice = describe(guest);
	notice.request = "someonejoined";
	tellRoom(destination, notice);
	next.members.add(guest);
}

// ---- Streams ----

// In a room with approval, a stream name only counts if someone inside uses it. Otherwise anyone
// outside could take the name of a guest who left, and be shown in their place.
function maySee(viewer, publisher) {
	if (publisher.waitingFor) return false;
	if (publisher.room) return publisher.room === viewer.room;
	const lock = viewer.room && getLock(viewer.room);
	return !lock || !lock.approval;
}

function play(client, data) {
	const streamID = readId(data.streamID);
	if (!streamID) return;
	const publisher = streams.get(streamID);
	if (!publisher || (publisher !== client && !maySee(client, publisher))) {
		watchLater(client, streamID);
		return;
	}
	if (publisher === client) return;
	connect(client, publisher);
	send(publisher, { request: "offerSDP", UUID: client.uuid });
}

function seed(client, data) {
	const streamID = readId(data.streamID);
	if (!streamID || client.waitingFor || client.joining || (client.denied && !client.room)) return;
	if (client.stream && client.stream !== streamID) {
		send(client, { request: "alert", message: "Stream ID cannot change on an existing connection." });
		return;
	}
	const publish = function () {
		// The checks before this take a moment, so look again.
		if (!clients.has(client.uuid) || client.waitingFor || client.joining || (client.stream && client.stream !== streamID)) return;
		if (LOGIN_URL && !client.room && !client.signedIn) {
			send(client, { request: "alert", message: "This link doesn't belong to a room. Ask your host for a new one." });
			return;
		}
		if (streams.has(streamID) && streams.get(streamID) !== client) {
			send(client, { request: "alert", message: "Stream ID is already in use." });
			return;
		}
		streams.set(streamID, client);
		client.stream = streamID;
		if (client.room) {
			tellRoom(client.room, { request: "videoaddedtoroom", UUID: client.uuid, streamID: streamID }, client);
			return;
		}
		[...(watchers.get(streamID) || [])].forEach(viewer => {
			if (!maySee(viewer, client)) return;
			stopWatching(viewer, streamID);
			if (viewer === client) return;
			connect(client, viewer);
			send(client, { request: "offerSDP", UUID: viewer.uuid });
		});
	};
	const claimStream = function () {
		const holder = streams.get(streamID);
		if (holder && holder !== client) checkAlive(holder, publish);
		else publish();
	};
	if (client.room) claimStream();
	else checkLogin(client, claimStream);
}

// ---- Connections ----

function drop(client) {
	if (!clients.delete(client.uuid)) return;
	rememberReturn(client);
	leave(client);
	if (streams.get(client.stream) === client) streams.delete(client.stream);
	[...client.watching].forEach(streamID => stopWatching(client, streamID));
	client.peers.forEach(uuid => {
		const peer = clients.get(uuid);
		if (peer) peer.peers.delete(client.uuid);
	});
	const count = addresses.get(client.address) - 1;
	if (count > 0) addresses.set(client.address, count);
	else addresses.delete(client.address);
	client.ws.terminate();
}

function withinRate(client) {
	const now = Date.now();
	client.allowance = Math.min(1000, client.allowance + (now - client.lastMessage) / 10); // 100 a second, 1000 at once
	client.lastMessage = now;
	client.allowance -= 1;
	return client.allowance >= 0;
}

function receive(client, raw) {
	if (!clients.has(client.uuid)) return;
	if (!withinRate(client)) {
		drop(client);
		return;
	}
	let data;
	try {
		data = JSON.parse(raw);
	} catch (error) {
		return;
	}
	if (!data || typeof data !== "object" || Array.isArray(data)) return;
	if (!data.request) {
		const target = clients.get(data.UUID);
		if (!target || !mayTalk(client, target)) return;
		data.UUID = client.uuid;
		delete data.from;
		send(target, data);
		return;
	}
	if (data.request === "joinroom") joinRoom(client, data);
	else if (data.request === "approvejoin") answerRequest(client, data);
	else if (data.request === "introduce") introduce(client, data);
	else if (data.request === "play") play(client, data);
	else if (data.request === "seed") seed(client, data);
	else if (data.request === "migrate") migrate(client, data);
}

function readVisitor(request) {
	// A random number that only tells this server that a returning browser is the same one.
	const found = /(?:^|; *)visitor=([0-9a-f-]{36})(?:;|$)/.exec(request.headers.cookie || "");
	return found ? found[1] : "";
}

function readAddress(request) {
	return request.headers["x-real-ip"] || request.socket.remoteAddress; // the proxy in front sets x-real-ip
}

const server = http.createServer((request, response) => {
	response.writeHead(200, { "Content-Type": "text/plain" });
	response.end("Signaling server is running\n");
});

const wss = new WebSocketServer({
	server: server,
	maxPayload: 65536,
	verifyClient: function (info, callback) {
		if (ORIGINS.length && !ORIGINS.includes(info.origin)) {
			callback(false, 403);
		} else if (clients.size >= MAX_CLIENTS || (addresses.get(readAddress(info.req)) || 0) >= MAX_PER_ADDRESS) {
			callback(false, 503);
		} else {
			callback(true);
		}
	}
});

wss.on("headers", (headers, request) => {
	request.visitor = readVisitor(request);
	if (!request.visitor) {
		request.visitor = randomUUID();
		headers.push("Set-Cookie: visitor=" + request.visitor + "; Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=Strict");
	}
});

wss.on("connection", (ws, request) => {
	const client = {
		uuid: randomUUID(),
		ws: ws,
		visitor: request.visitor,
		address: readAddress(request),
		cookie: request.headers.cookie || "",
		signedIn: false,
		directUntil: 0, // set when a director came back without a checked login
		room: "",
		home: "", // the room this browser joined itself, and returns to if it reconnects after being moved
		waitingFor: "",
		movingTo: "", // a locked room that a director wants to move this browser to
		key: "",
		joining: false,
		claimed: false,
		denied: false,
		askedAt: 0,
		label: "",
		scene: "",
		stream: "",
		peers: new Set(),
		watching: new Set(),
		alive: true,
		allowance: 1000,
		lastMessage: Date.now()
	};
	clients.set(client.uuid, client);
	addresses.set(client.address, (addresses.get(client.address) || 0) + 1);
	ws.on("pong", () => {
		client.alive = true;
	});
	ws.on("close", () => drop(client));
	ws.on("error", () => drop(client));
	ws.on("message", raw => receive(client, raw));
});

setInterval(() => {
	[...clients.values()].forEach(client => {
		if (!client.alive) {
			drop(client);
			return;
		}
		client.alive = false;
		client.ws.ping();
	});
}, HEARTBEAT);

setInterval(() => {
	const now = Date.now();
	[...locks.keys()].forEach(id => {
		const lock = getLock(id);
		if (!lock) return;
		const room = rooms.get(id);
		if (room && room.director) lock.until = now + LOCK_LIFETIME;
		Object.keys(lock.returning).forEach(visitor => {
			if (lock.returning[visitor] < now) delete lock.returning[visitor];
		});
	});
	save();
}, 3600000);

function stop() {
	clients.forEach(rememberReturn);
	saveNow();
	process.exit(0);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);

function readStatus() {
	const ids = new Set([...rooms.keys(), ...locks.keys()]);
	return [...ids].map(id => {
		const room = rooms.get(id);
		const lock = getLock(id);
		const members = room ? [...room.members] : [];
		const guests = members.filter(member => member !== room.director && !member.scene && !(lock && sameKey(lock.key, member.key)));
		const waiting = room ? [...room.waiting] : [];
		const names = clients => clients.map(client => client.label).filter(Boolean);
		return {
			id: id,
			live: !!room && !!room.director,
			obs: members.some(member => member.scene),
			guests: guests.length,
			guestNames: names(guests),
			waiting: waiting.length,
			waitingNames: names(waiting),
			lastUsed: lock ? lock.until - LOCK_LIFETIME : 0
		};
	});
}

if (STATUS_PORT) {
	http.createServer((request, response) => {
		response.writeHead(200, { "Content-Type": "application/json" });
		response.end(JSON.stringify(readStatus()));
	}).listen(STATUS_PORT);
}

load();
server.listen(PORT, () => {
	console.log("Signaling server listening on port " + PORT + ", " + locks.size + " locked rooms");
});
