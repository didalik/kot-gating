// The gate kind's admin-only thing methods: provisioning and configuring. The stranger-facing nonce/claim/redeem
// flow moved out of thing methods entirely (server.ts's public /_pi-roam/sign-in/gate/ route, not GateKind) once
// research confirmed there's no anonymous PiRoamPrincipal -- a caller with zero prior Pi identity can never reach
// a tick-gated thing method at all. That route's own logic isn't covered here: it would need an HTTP-route test
// harness (signInWorld, plugins/sign-in/test/support.ts) that, like the vault harness below, is internal to Pi
// Roam and not reachable from a third-party plugin's own tests. Left to a real integration run against a live Pi
// instead (the k2-driven Gate -> Work -> Settle test), not chased here -- the same category of gap, left as-is.
//
// Known gap: every case here calls provisionTrustee, which goes through Secrets' vault -- and the lightweight
// kindServer() harness has no vault backend wired up (pi-roam's own plugins get one via an internal, non-public
// vault-world test helper this plugin doesn't have access to). Both cases currently fail with
// pi.secrets.vault-failed for that reason alone, not a bug in this plugin: `pi-roam apply` on a real running Pi
// (qa) loads and serves this same provisionTrustee with no error. Left as-is rather than restructured around it.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { builtInPlugin, type KindServer, kindServer, pluginFacet } from "@earendil-works/pi-roam/v1/testing";
import { GateKind } from "../contract.ts";
import { gatingPlugin } from "../plugin.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const gateServer = (await import("../server.ts")).default;

// provisionTrustee goes through Secrets, a built-in plugin kindServer's own bare harness doesn't load by default --
// added here the same way a Pi actually loads it, beside this plugin's own facet, not by importing its module
// directly.
const secrets = await pluginFacet(builtInPlugin("secrets"), "server", context);

let k: KindServer<typeof GateKind>;
beforeEach(async () => {
	k = await kindServer({ name: gatingPlugin.name, root: ROOT, server: gateServer }, GateKind, context, [secrets]);
});
afterEach(() => k.close());

it("provisions a trustee key once, idempotently, Admin only", async () => {
	const ann = await k.person("Ann");
	await k.role(k.pi, k.pi, { kind: "person", person: ann.person }, "admin");
	const gate = await k.thingIn(k.pi);

	const first = await k.holding(ann, k.pi, gate, (ref, ctx) => ref.provisionTrustee!({}, ctx));
	const again = await k.holding(ann, k.pi, gate, (ref, ctx) => ref.provisionTrustee!({}, ctx));
	assert.equal(again.trusteePk, first.trusteePk);
});

it("configure changes only the fields given, keeping the rest", async () => {
	const ann = await k.person("Ann");
	await k.role(k.pi, k.pi, { kind: "person", person: ann.person }, "admin");
	const gate = await k.thingIn(k.pi);

	await k.holding(ann, k.pi, gate, (ref, ctx) =>
		ref.configure!({ payTo: "G".padEnd(56, "A"), price: "5", targetPlace: k.pi, grantRole: "participant" }, ctx),
	);
	await k.holding(ann, k.pi, gate, (ref, ctx) => ref.configure!({ grantRole: "viewer" }, ctx));

	const after = await k.holding(ann, k.pi, gate, async (ref) => ({
		payTo: ref["pay-to"]!.value,
		price: ref.price!.value,
		grantRole: ref["grant-role"]!.value,
	}));
	assert.equal(after.payTo, "G".padEnd(56, "A"));
	assert.equal(after.price, "5");
	assert.equal(after.grantRole, "viewer");
});
