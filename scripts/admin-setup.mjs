// Invokes the kot.gating plugin's own "kot-gating-setup" ServerCommand (server.ts) over the data directory's local
// socket: no browser, no provider, no bearer token, no Chord client at all. The dropped earlier attempt (a raw Chord
// WebSocket client) hit a handshake failure that wasn't worth chasing for a one-time setup step; this is the real
// mechanism `pi-roam restart`'s own "owner-link" command uses under the hood (`src/local-socket.ts`'s `conversation`:
// connect to server.sock, write one JSON line, read one JSON line back -- confirmed by reading that file directly,
// not guessed). Local Unix-socket file permissions are the only trust boundary; no further auth is possible or
// needed here, matching `host.root`'s own no-caller-principal authority on the server side (server.ts).

import { connect } from "node:net";

const DATA_DIR = process.env.PI_DATA_DIR ?? `${process.env.HOME}/.local/share/pi/pis/default`;
const SOCKET = `${DATA_DIR}/server.sock`;

function ask(request, ms = 15_000) {
	return new Promise((resolve, reject) => {
		const socket = connect(SOCKET);
		const timer = setTimeout(() => {
			socket.destroy();
			reject(new Error(`pi-roam: no answer from ${SOCKET} within ${ms}ms`));
		}, ms);
		socket.setEncoding("utf8");
		let text = "";
		socket.once("connect", () => socket.write(`${JSON.stringify(request)}\n`));
		socket.once("error", (error) => {
			clearTimeout(timer);
			reject(error);
		});
		socket.on("data", (chunk) => {
			text += chunk;
			const end = text.indexOf("\n");
			if (end < 0) return;
			clearTimeout(timer);
			socket.destroy();
			resolve(JSON.parse(text.slice(0, end)));
		});
	});
}

const reply = await ask({ kind: "command", name: "kot-gating-setup" });
console.log(JSON.stringify(reply, null, 2));
if (reply.kind !== "answer") process.exit(1);

// A fresh trustee key has no testnet account yet -- a plain `payment` op (not `createAccount`) to it fails with
// `op_no_destination` until it's funded once. A test/demo-only concern (a real deploy would receive a real payment
// or fund itself some other way), so it lives here, not in server.ts.
const { trusteePk } = reply.value;
console.log(`funding trustee ${trusteePk} via friendbot...`);
const funded = await fetch(`https://friendbot.stellar.org?addr=${trusteePk}`);
if (!funded.ok && funded.status !== 400) {
	// 400 here usually means "already funded" (friendbot's own idempotency) -- anything else is a real failure.
	throw new Error(`friendbot funding failed: ${await funded.text()}`);
}
console.log("funded (or already was).");
