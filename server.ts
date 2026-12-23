// The gate kind on the server: configuration/provisioning (thing methods, admin-gated) plus the stranger-facing
// claim/redeem flow (a public HTTP route -- see this file's own routes registration below, and contract.ts's
// header for why that half can't be a thing method at all). Reuses tg's own proven scheme (signInvite/verifyInvite/
// hashInvite, verifyPayment -- see invite.ts's own header for why this plugin duplicates that package's logic
// instead of depending on it), identity-bound by a one-time nonce signature in place of the CSR step tg's own
// applicants go through for an unrelated reason.
//
// Known scaffold limitations:
// - `pendingNonces`/`provenIdentities` are plain in-memory Maps, not thingValue-backed state, so they don't survive
//   a restart and won't be consistent across more than one worker.
// - The public route below serves exactly one Gate at a time: `OneThing` (server.ts's own resolution of
//   contract.ts's `seed`) -- not an in-memory "did I just make one" variable, the live bug an earlier version of
//   this file had (every restart forgot it, so admin-setup made a fresh Gate each time; 6 orphaned duplicates were
//   found and removed live because of it). Routing a request to a specific one of several Gates (e.g. by ThingId in
//   the path) is deferred -- moot now that there's only ever one.
//
// A state field's own accessor (`"trustee-pk": () => trusteePk.value`, etc.) answers its *live* `Watchable`, the
// framework's own reactive wire shape (thingServer requires one per declared `state` field, whatever its ticks
// expose); a field some tick gives needs this thunk form (confirmed empirically against a real `pi-roam apply`).
//
// The routes below read state through a fresh `ctx.get(GateKind.contract, { workspace, thing })` inside a
// `runtime.host.root(...)` call each time, never a captured/reused reference or `self`: caught live, an earlier
// version of this file captured `implement()`'s own per-session value handles into a module-level `activeGate`,
// which broke with "released: ...: ended" the moment nothing else held a live reference to the gate thing (e.g. once
// the admin-setup command's own transient `host.root` hold finished) -- `implement()` only runs lazily, while
// something holds the thing, not once at plugin load. A `StoreSelf` captured the same way for `thingValue.at()`
// fails too, differently ("self.get is valid only in the factory") -- also confirmed live, not assumed. Simplest
// guess of all, also wrong, also confirmed live: that a public route's own ctx (no caller principal at all, there
// being no "anonymous" PiRoamPrincipal) is privileged the way `host.root`'s is. It isn't -- it holds zero ticks on
// anything, so `ctx.get(GateKind.contract, ...)` on it alone returns a clean, unlogged 403 the moment a gate
// actually exists (no exception, nothing in server.log -- only visible by noticing `/claim`/`/redeem` fail exactly
// when `/nonce`, which calls no Reference at all, keeps working). `host.root` is the one escape hatch that bypasses
// tick checks entirely; a plain ctx does not inherit it just for having no principal to check. So these routes
// reuse the same `ServerRuntime` registry handle the admin-setup command already proves safe to keep past its own
// `contribute()` factory call (unlike `self` itself) and call `host.root` themselves, same as that command does.
// This also resolves `trustee-sk-token`, which no tick used to grant: granting it (and `grant-role`/
// `expiry-seconds`) in contract.ts now costs nothing an admin didn't already have via provisionTrustee/configure.

import { randomBytes } from "node:crypto";
import {
	contribute,
	defineFacet,
	int,
	PI_WORKSPACE,
	Role,
	str,
	until,
	Workspace,
	WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { HttpResponse } from "@earendil-works/pi-roam/v1/server";
import { OneThing, ServerCommands, ServerRuntime, thingServer } from "@earendil-works/pi-roam/v1/server";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { SignInFlow, SignInProviders } from "@earendil-works/pi-roam/v1/server/sign-in";
import { Keypair } from "@stellar/stellar-sdk/base";
import { GateKind } from "./contract.ts";
import { hashInvite, signInvite, verifyInvite, verifyPayment } from "./invite.ts";
import { messages } from "./messages.ts";
import { gatingPlugin } from "./plugin.ts";

const NONCE_TTL_MS = 5 * 60_000;

const TrusteePk = gatingPlugin.thingValue(GateKind, "trustee-pk", { version: 1, schema: str(), empty: "" });
const TrusteeSkToken = gatingPlugin.thingValue(GateKind, "trustee-sk-token", { version: 1, schema: str(), empty: "" });
const PayTo = gatingPlugin.thingValue(GateKind, "pay-to", { version: 1, schema: str(), empty: "" });
const Price = gatingPlugin.thingValue(GateKind, "price", { version: 1, schema: str(), empty: "1" });
const TargetPlace = gatingPlugin.thingValue(GateKind, "target-place", {
	version: 1,
	schema: WorkspaceId,
	empty: "" as WorkspaceId,
});
const GrantRole = gatingPlugin.thingValue(GateKind, "grant-role", { version: 1, schema: Role, empty: "participant" });
const ExpirySeconds = gatingPlugin.thingValue(GateKind, "expiry-seconds", { version: 1, schema: int(), empty: 3600 });

// In-memory only -- see this file's header.
const pendingNonces = new Map<string, number>(); // nonce -> expiresAt
const provenIdentities = new Map<string, { invite: string; expiresAt: number }>(); // applicantPk -> ...

export default defineFacet((host) => {
	thingServer(host, GateKind, {
		values: [TrusteePk, TrusteeSkToken, PayTo, Price, TargetPlace, GrantRole, ExpirySeconds],
		implement: ({ thing, self }) => {
			const trusteePk = TrusteePk.at(self, thing);
			const trusteeSkToken = TrusteeSkToken.at(self, thing);
			const payTo = PayTo.at(self, thing);
			const price = Price.at(self, thing);
			const targetPlace = TargetPlace.at(self, thing);
			const grantRole = GrantRole.at(self, thing);
			const expirySeconds = ExpirySeconds.at(self, thing);

			return {
				// One accessor per declared state field, its key kebab-case to match -- required structurally, gated
				// by ticks, not here. A field some tick gives needs the thunk form (the framework's reactive wire
				// shape); one no tick gives needs the plain Watchable directly (confirmed empirically, both ways,
				// against a real `pi-roam apply`; not documented anywhere found by reading alone).
				"trustee-pk": () => trusteePk.value,
				"trustee-sk-token": () => trusteeSkToken.value,
				"pay-to": () => payTo.value,
				price: () => price.value,
				"target-place": () => targetPlace.value,
				"grant-role": () => grantRole.value,
				"expiry-seconds": () => expirySeconds.value,

				configure: async (input, ctx) => {
					if (input.payTo !== undefined) await payTo.update(() => input.payTo!, ctx);
					if (input.price !== undefined) await price.update(() => input.price!, ctx);
					if (input.targetPlace !== undefined) await targetPlace.update(() => input.targetPlace!, ctx);
					if (input.grantRole !== undefined) await grantRole.update(() => input.grantRole!, ctx);
					if (input.expirySeconds !== undefined) await expirySeconds.update(() => input.expirySeconds!, ctx);
					return {};
				},

				provisionTrustee: async (_input, ctx) => {
					if (trusteePk.value.value !== "") return { trusteePk: trusteePk.value.value }; // already provisioned
					const kp = Keypair.random();
					const secrets = await ctx.get(Secrets, {});
					const token = await secrets.put({ value: Buffer.from(kp.secret(), "utf8"), thing }, ctx);
					await trusteeSkToken.update(() => token, ctx);
					await trusteePk.update(() => kp.publicKey(), ctx);
					return { trusteePk: kp.publicKey() };
				},
			};
		},
	});

	// One-time dev/demo setup, with no browser and no signed-in caller at all: resolves the one seeded Gate (Pi
	// makes it the moment this plugin registers -- contract.ts's `seed`; `OneThing` is how server code anywhere
	// resolves a kind's seeded thing, never a locally-remembered id), provisions its trustee key, and configures
	// demo defaults. `host.root` is the same no-caller-principal escape hatch `ServerCommands` handlers get
	// everywhere else that needs one (radius's own account-sign-in commands use it the same way) -- there's no
	// "admin" to check a tick against here either, same as the public route below, just privileged by being a
	// local command instead of being public. Invoke over the data directory's own socket (see
	// scripts/admin-setup.mjs); there's no CLI subcommand for an arbitrary command name (checked: src/bin.ts has
	// no generic passthrough), only this project's own raw socket protocol (local-socket.ts's `conversation`: one
	// JSON line in, one JSON line back).
	contribute(host, gatingPlugin.id("admin-setup"), (self) => {
		const runtime = self.registry(ServerRuntime);
		self.contribute(ServerCommands, {
			name: "kot-gating-setup",
			run: async (context) =>
				runtime.value.host.root(async (ctx) => {
					const one = await ctx.get(OneThing, { kind: GateKind.name });
					const thing = await until(one.thing, (id) => id !== "", ctx);
					const gate = await ctx.get(GateKind.contract, { workspace: PI_WORKSPACE, thing });
					const { trusteePk } = await gate.provisionTrustee!({}, ctx);
					await gate.configure!(
						{ payTo: trusteePk, price: "5", targetPlace: PI_WORKSPACE, grantRole: "participant" },
						ctx,
					);
					return { thing, trusteePk };
				}, context),
		});
	});

	// The stranger-facing half: no caller here has any PiRoamPrincipal at all (there is no "anonymous" one), so
	// this can't be a tick-gated thing method -- it's a public route instead, the same SignInProviders mechanism
	// the sign-in plugin's own owner/invite links and radius's remote access use for their own anonymous entry
	// points (plugins/sign-in/owner.ts is the real, non-trivial precedent this follows). Its own ctx carries no
	// caller principal either, so privileged calls below (Secrets, SignInFlow, setRole) run with this route's own
	// authority, not a caller's -- resolving the earlier open question about whether an anonymous redeemer's own
	// ctx would carry enough privilege (it never had one to carry).
	contribute(host, gatingPlugin.id("public-route"), (self) => {
		const runtime = self.registry(ServerRuntime);
		self.contribute(SignInProviders, {
			name: "gate",
			title: messages.message("providerTitle"),
			routes: {
				"POST /nonce": async (_request, outerCtx): Promise<HttpResponse> => {
					const thing = await runtime.value.host.root(async (ctx) => {
						const one = await ctx.get(OneThing, { kind: GateKind.name });
						return one.thing.value;
					}, outerCtx);
					if (thing === "") {
						return { kind: "error", status: 404, message: "no gate configured yet" };
					}
					const nonce = randomBytes(24).toString("base64url");
					pendingNonces.set(nonce, Date.now() + NONCE_TTL_MS);
					return { kind: "json", value: { nonce } };
				},

				"POST /claim": async (request, outerCtx): Promise<HttpResponse> => {
					const body = (await request.json()) as { applicantPk?: unknown; nonce?: unknown; sig?: unknown } | null;
					if (
						typeof body?.applicantPk !== "string" ||
						typeof body.nonce !== "string" ||
						typeof body.sig !== "string"
					) {
						return { kind: "error", status: 400, message: "applicantPk, nonce and sig are required strings" };
					}
					const { applicantPk, nonce, sig } = body;

					const expiresAt = pendingNonces.get(nonce);
					if (expiresAt === undefined || expiresAt < Date.now()) {
						return { kind: "error", status: 400, message: "nonce unknown or expired" };
					}
					pendingNonces.delete(nonce); // single use

					let verified: boolean;
					try {
						verified = Keypair.fromPublicKey(applicantPk).verify(Buffer.from(nonce), Buffer.from(sig, "base64"));
					} catch {
						verified = false;
					}
					if (!verified)
						return { kind: "error", status: 400, message: "signature does not prove control of applicantPk" };

					return runtime.value.host.root(async (ctx): Promise<HttpResponse> => {
						const one = await ctx.get(OneThing, { kind: GateKind.name });
						const thing = one.thing.value;
						if (thing === "") {
							return { kind: "error", status: 404, message: "no gate configured yet" };
						}
						const gate = await ctx.get(GateKind.contract, { workspace: PI_WORKSPACE, thing });
						if (gate["trustee-pk"]!.value === "") {
							return {
								kind: "error",
								status: 409,
								message: "this gate has no trustee key yet (provisionTrustee first)",
							};
						}
						const secrets = await ctx.get(Secrets, {});
						const trusteeSkBytes = await secrets.get({ token: gate["trustee-sk-token"]!.value, thing }, ctx);
						const trusteeSk = Buffer.from(trusteeSkBytes).toString("utf8");

						const expirySeconds = gate["expiry-seconds"]!.value;
						const expiry = new Date(Date.now() + expirySeconds * 1000).toISOString();
						const invite = signInvite({ trusteeSk, applicantPk, expiry });
						provenIdentities.set(applicantPk, { invite, expiresAt: Date.now() + expirySeconds * 1000 });

						return {
							kind: "json",
							value: {
								invite,
								payTo: gate["pay-to"]!.value,
								amount: gate.price!.value,
								memoHash: hashInvite(invite),
							},
						};
					}, outerCtx);
				},

				"POST /redeem": async (request, outerCtx): Promise<HttpResponse> => {
					const body = (await request.json()) as { invite?: unknown; paymentTx?: unknown } | null;
					if (typeof body?.invite !== "string" || typeof body.paymentTx !== "string") {
						return { kind: "error", status: 400, message: "invite and paymentTx are required strings" };
					}
					const { invite, paymentTx } = body;

					const payload = verifyInvite(invite);
					if (!payload) return { kind: "json", value: { ok: false, reason: "invite signature does not verify" } };
					const { applicantPk, expiry, trusteePk: signedBy } = payload;

					if (new Date(expiry).getTime() <= Date.now()) {
						return { kind: "json", value: { ok: false, reason: `invite expired at ${expiry}` } };
					}

					const proven = provenIdentities.get(applicantPk);
					if (proven === undefined || proven.invite !== invite) {
						return {
							kind: "json",
							value: { ok: false, reason: "no proven claim for this applicantPk/invite pair" },
						};
					}

					return runtime.value.host.root(async (ctx): Promise<HttpResponse> => {
						const one = await ctx.get(OneThing, { kind: GateKind.name });
						const thing = one.thing.value;
						if (thing === "") {
							return { kind: "json", value: { ok: false, reason: "no gate configured yet" } };
						}
						const gate = await ctx.get(GateKind.contract, { workspace: PI_WORKSPACE, thing });
						if (signedBy !== gate["trustee-pk"]!.value) {
							return { kind: "json", value: { ok: false, reason: "invite not signed by this gate" } };
						}

						const paid = await verifyPayment({
							txHash: paymentTx,
							sourcePk: applicantPk,
							destinationPk: gate["pay-to"]!.value,
							memoHash: hashInvite(invite),
							minAmount: gate.price!.value,
						});
						if (!paid)
							return { kind: "json", value: { ok: false, reason: `no matching payment found at ${paymentTx}` } };

						const flow = await ctx.get(SignInFlow, {});
						const result = await flow.complete(
							{
								provider: "kot.gating.stellar",
								subject: applicantPk,
								name: `Stellar ${applicantPk.slice(0, 8)}…`,
								makes: "person",
								label: "Stellar",
								// Neither OAuth kind really fits a raw signature proof; "device" is the closer fit of the
								// two (no browser redirect involved) -- worth a cleaner third option if Pi ever adds one.
								kind: "device",
							},
							ctx,
						);
						if (result.kind !== "signed-in") {
							return {
								kind: "json",
								value: { ok: false, reason: "could not establish a person for this identity" },
							};
						}

						const workspace = await ctx.get(Workspace, { workspace: gate["target-place"]!.value });
						if (workspace === undefined) {
							return { kind: "json", value: { ok: false, reason: "the target place no longer exists" } };
						}
						await withTicks(workspace, "share")!.setRole(
							{ party: { kind: "person", person: result.person }, role: gate["grant-role"]!.value },
							ctx,
						);

						provenIdentities.delete(applicantPk); // one redemption per claim
						return { kind: "json", value: { ok: true } };
					}, outerCtx);
				},
			},
		});
	});
});
