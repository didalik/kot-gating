// Mirrors @amissine/daeh's lib/invite.mjs exactly, plus the one function of lib/stellar.mjs this plugin needs
// (verifyPayment) -- not reinvented. Pi's plugin bundler refuses any dynamic import() reachable from a plugin's
// server facet (confirmed live: `plugin install` failed on it), and daeh's own stellar.mjs imports the *full*
// @stellar/stellar-sdk for its Horizon.Server client, which transitively pulls in Soroban's contract/rpc modules --
// those use import() internally and break the bundle. Duplicated here against @stellar/stellar-sdk/base (no
// Horizon.Server, no Soroban, no dynamic import) plus a plain fetch() for the one Horizon REST lookup verifyPayment
// needs, instead of patching that shared, already-deployed package from this plugin. Keep this in step with
// daeh/lib/invite.mjs and daeh/lib/stellar.mjs's own verifyPayment if either changes.

import { createHash } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk/base";

const base64ToUint8 = (str: string) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
const uint8ToBase64 = (arr: Uint8Array) => Buffer.from(arr).toString("base64");

export type InvitePayload = { applicantPk: string; expiry: string; trusteePk: string };

/** trusteeSk's own public key is derived and embedded in the payload, never taken as a separate argument, so a
 * caller can never sign an invite claiming to be someone else by mistake. expiry: an ISO 8601 instant, not a
 * lifetime. Returns the compact `payload64.sig64` shape verifyInvite/hashInvite expect. */
export function signInvite({
	trusteeSk,
	applicantPk,
	expiry,
}: {
	trusteeSk: string;
	applicantPk: string;
	expiry: string;
}): string {
	const trusteePk = Keypair.fromSecret(trusteeSk).publicKey();
	const payload64 = uint8ToBase64(Buffer.from(JSON.stringify({ applicantPk, expiry, trusteePk })));
	const sig64 = uint8ToBase64(Keypair.fromSecret(trusteeSk).sign(Buffer.from(payload64)));
	return `${payload64}.${sig64}`;
}

/** The {applicantPk, expiry, trusteePk} payload if the signature genuinely comes from trusteePk and the payload
 * wasn't altered, or null otherwise. Doesn't check expiry or who trusteePk actually is -- that's policy, done by
 * this plugin's own redeemPayment, not by this crypto layer. */
export function verifyInvite(invite: string): InvitePayload | null {
	try {
		const [payload64, sig64] = invite.split(".");
		const payload = JSON.parse(Buffer.from(base64ToUint8(payload64)).toString("utf-8")) as InvitePayload;
		const verified = Keypair.fromPublicKey(payload.trusteePk).verify(
			Buffer.from(payload64),
			Buffer.from(base64ToUint8(sig64)),
		);
		return verified ? payload : null;
	} catch {
		return null;
	}
}

/** A 32-byte SHA-256 digest of the invite's own exact string, base64-encoded the same way Horizon reports a
 * MEMO_HASH transaction memo. */
export function hashInvite(invite: string): string {
	return createHash("sha256").update(invite).digest("base64");
}

// TG_STELLAR_NETWORK isn't plumbed through here yet -- testnet only, matching this gate's own first smoke test.
const HORIZON_URL = "https://horizon-testnet.stellar.org";

/** Did a specific, already-known transaction actually carry a real payment of at least minAmount XLM from sourcePk
 * to destinationPk, memo-tagged with memoHash (a base64 MEMO_HASH, see hashInvite above)? A direct lookup by
 * txHash, not a search over sourcePk's own recent history. Returns false for a 404 the same as for any other
 * mismatch. */
export async function verifyPayment({
	txHash,
	sourcePk,
	destinationPk,
	memoHash,
	minAmount = "0",
}: {
	txHash: string;
	sourcePk: string;
	destinationPk: string;
	memoHash: string;
	minAmount?: string;
}): Promise<boolean> {
	const txRes = await fetch(`${HORIZON_URL}/transactions/${txHash}`);
	if (txRes.status === 404) return false;
	if (!txRes.ok) throw new Error(`Horizon /transactions/${txHash}: HTTP ${txRes.status}`);
	const tx = (await txRes.json()) as { successful: boolean; source_account: string; memo_type: string; memo: string };
	if (!tx.successful) return false;
	if (tx.source_account !== sourcePk) return false;
	if (tx.memo_type !== "hash" || tx.memo !== memoHash) return false;

	const opsRes = await fetch(`${HORIZON_URL}/transactions/${txHash}/operations`);
	if (!opsRes.ok) throw new Error(`Horizon /transactions/${txHash}/operations: HTTP ${opsRes.status}`);
	const opsBody = (await opsRes.json()) as {
		_embedded: { records: Array<{ type: string; asset_type: string; to: string; amount: string }> };
	};
	return opsBody._embedded.records.some(
		(op) =>
			op.type === "payment" &&
			op.asset_type === "native" &&
			op.to === destinationPk &&
			Number(op.amount) >= Number(minAmount),
	);
}
