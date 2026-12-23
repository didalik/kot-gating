// A Gate: proves a Stellar keypair, prices an invite against it, admits on a verified on-chain payment.
// Reuses tg's own proven scheme (signInvite/verifyInvite/hashInvite, verifyPayment -- see server.ts/invite.ts for
// why this plugin duplicates @amissine/daeh's own logic rather than depending on it): the invite+memo-hashed-payment
// mechanism already running Toll Gate's demo, not a new crypto design. The one new piece Pi needs that tg doesn't is
// the nonce/signature proof-of-possession step in routes.ts, standing in for the CSR step tg's own applicants
// already go through for an unrelated reason (a Cloudflare client cert).
//
// The stranger-facing half of this (request a nonce, prove it, pay, redeem) is NOT here: a caller with zero prior Pi
// identity can't reach a tick-gated thing method at all (there is no "anonymous" PiRoamPrincipal -- confirmed by
// reading Chord's own link/host code, not assumed), so that half is a public HTTP route in routes.ts instead
// (the same SignInProviders mechanism the sign-in and radius plugins use for their own anonymous entry points), not
// a GateKind method. This contract only covers what an already-signed-in admin configures.

import { admin, int, method, obj, opt, Role, str, viewer, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { gatingPlugin } from "./plugin.ts";

/** A fresh, single-use nonce to sign: the proof-of-possession step tg gets from a CSR instead. */
export const Nonce = str({ min: 32, max: 64 });
/** A Stellar G... public key: fixed-length. */
export const StellarPk = str({ min: 56, max: 56 });
/** A base64 Ed25519 signature. */
export const Signature = str({ min: 1, max: 256 });
/** signInvite()'s own payload64.sig64 string. */
export const Invite = str({ min: 1, max: 2048 });

/** A gate's one view: admin's read/provision/configure screen. There's no stranger-facing view (see above). */
export const GateView = gatingPlugin.view("gate");

/** A gate: its own signing identity, where it pays, what it prices, and what it unlocks. */
export const GateKind = gatingPlugin.thing("gate", {
	version: 1,
	// Phase-1 scope: exactly one Gate, made once by this plugin's own server code, not by an editor -- `seed`
	// (not `make`) is Pi's own mechanism for that (`OneThing` on the server resolves it; `server.ts`'s header
	// has the live bug this replaced: an in-memory "does one exist yet" check that forgot on every restart).
	seed: { name: "Gate", input: {} },
	state: {
		"trustee-pk": str(), // this gate's own signing identity (derived once from its vaulted secret key)
		"trustee-sk-token": str(), // the Secrets vault token for the matching secret key; never the key itself
		"pay-to": StellarPk, // the owner's receiving account
		price: str(), // minimum XLM a redemption must pay
		"target-place": WorkspaceId, // the place this gate unlocks
		"grant-role": Role, // the role granted on redemption
		"expiry-seconds": int(), // how long a nonce, then a claimed invite, stays valid
	},
	methods: {
		/** Sets what this gate charges, where it pays, what it unlocks, and for how long a claim stays valid. Only
		 * the fields given change; the rest keep their current value. Admin only. */
		configure: method(
			obj({
				payTo: opt(StellarPk),
				price: opt(str()),
				targetPlace: opt(WorkspaceId),
				grantRole: opt(Role),
				expirySeconds: opt(int()),
			}),
			obj({}),
		),
		/** Generates this gate's own signing keypair (once) and stores its secret key in the vault. Admin only. */
		provisionTrustee: method(obj({}), obj({ trusteePk: StellarPk })),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["pay-to", "price", "target-place", "grant-role", "expiry-seconds"],
			atLeast: viewer,
		},
		admin: {
			label: messages.message("tickAdmin"),
			// "trustee-sk-token" is the vault token, never the secret key itself (see its state declaration above) --
			// granting it costs nothing an admin doesn't already have via provisionTrustee/configure, which already
			// amount to full control of this gate.
			gives: ["read", "trustee-pk", "trustee-sk-token", "configure", "provisionTrustee"],
			atLeast: admin,
		},
	},
});
