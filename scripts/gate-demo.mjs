// Drives kot.gating's public claim/redeem route end-to-end against a live Pi: nonce -> claim -> a real testnet
// payment -> redeem. This stands in for "mock the claim/redeem UI" (the user's own framing): it's the real
// claim/redeem logic and real Stellar mechanics (friendbot funding, a real payment, Memo.hash -- the same pattern
// tg's own demo already runs live, not reinvented here), just scripted instead of sitting behind a web page. Run
// once the one-time admin setup (scripts/admin-setup.mjs) has provisioned and configured a Gate.

import { Asset, BASE_FEE, Horizon, Keypair, Memo, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";

const BASE = process.env.GATE_BASE ?? "http://127.0.0.1:8799";
const HORIZON_URL = "https://horizon-testnet.stellar.org";
const server = new Horizon.Server(HORIZON_URL);

async function post(path, body) {
	const res = await fetch(`${BASE}/_pi-roam/sign-in/gate${path}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body ?? {}),
	});
	const json = await res.json();
	if (!res.ok) throw new Error(`${path}: HTTP ${res.status}: ${JSON.stringify(json)}`);
	return json;
}

console.log("1. requesting nonce...");
const { nonce } = await post("/nonce");
console.log("   nonce:", nonce);

console.log("2. generating + funding a fresh stranger keypair...");
const applicant = Keypair.random();
console.log("   applicant pk:", applicant.publicKey());
const fundRes = await fetch(`https://friendbot.stellar.org?addr=${applicant.publicKey()}`);
if (!fundRes.ok) throw new Error(`friendbot funding failed: ${await fundRes.text()}`);

console.log("3. signing nonce, claiming identity...");
const sig = applicant.sign(Buffer.from(nonce)).toString("base64");
const { invite, payTo, amount, memoHash } = await post("/claim", { applicantPk: applicant.publicKey(), nonce, sig });
console.log("   invite issued; pay", amount, "XLM to", payTo);

console.log("4. submitting the real testnet payment...");
const account = await server.loadAccount(applicant.publicKey());
const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
	.addOperation(Operation.payment({ destination: payTo, asset: Asset.native(), amount }))
	.addMemo(Memo.hash(Buffer.from(memoHash, "base64")))
	.setTimeout(60)
	.build();
tx.sign(applicant);
const result = await server.submitTransaction(tx);
console.log("   paid, tx hash:", result.hash);

console.log("5. redeeming...");
const redeemed = await post("/redeem", { invite, paymentTx: result.hash });
console.log("   result:", JSON.stringify(redeemed));

if (redeemed.ok !== true) {
	console.error("FAILED: role was not granted");
	process.exit(1);
}
console.log("PASSED: role granted to", applicant.publicKey());
