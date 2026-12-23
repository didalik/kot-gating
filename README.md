# KoT Gating

A [Pi Roam](https://pi.dev/roam) plugin that gates a place behind a signed invite and a
memo-hashed Stellar payment.

A **Gate** is a thing with its own signing identity (a Stellar keypair), a price, a place it
unlocks, and a role it grants. A stranger with no prior identity on this Pi proves control of a
fresh Stellar keypair, gets an invite signed by the gate's trustee key, pays the quoted price with
that invite's hash as the payment memo, and redeems the invite once the payment is confirmed
on-chain — at which point they're signed in and granted the configured role in the configured
place.

The flow has four steps, each its own HTTP request:

1. `POST /_pi-roam/sign-in/gate/nonce` — issue a fresh, single-use nonce.
2. `POST /_pi-roam/sign-in/gate/claim` — prove control of a Stellar public key by signing that
   nonce, and get back a signed invite plus where and how much to pay.
3. A real Stellar payment to the quoted address, for at least the quoted amount, with the invite's
   hash as the payment memo.
4. `POST /_pi-roam/sign-in/gate/redeem` — hand back the invite and the payment's transaction hash;
   on a verified match, sign in and grant the configured role.

No step requires a browser, an OAuth redirect, or any prior identity — this is meant for an
anonymous, priced, stranger-to-participant flow (think: paying a small amount of testnet XLM to
unlock access), not an owner/admin sign-in.

## Identity and payment verification

This reuses a proven scheme (signed invite + memo-hashed Stellar payment) rather than inventing a
new one: the invite is a signed payload naming the applicant's public key and an expiry; the
payment's memo is a hash of that invite, binding the two together on-chain. See `invite.ts` for the
exact signing/verification/payment-matching logic.

## Setting up a gate

A gate is configured once by an admin, with no browser and no signed-in caller needed: a small
`ServerCommands` entry (`kot-gating-setup`, registered in `server.ts`) makes the gate thing (if
none exists yet), provisions its trustee keypair, and configures demo defaults (price, target
place, granted role). `scripts/admin-setup.mjs` invokes it over Pi Roam's own local Unix-domain
socket (`<data dir>/server.sock`) — no pi-roam package import needed, just `node:net` and the
socket's own newline-delimited JSON protocol:

```sh
node scripts/admin-setup.mjs
```

Run it again any time — it's idempotent (an existing gate and an already-provisioned trustee key
are reused, not recreated). Since the trustee key is fresh, it also funds it once via Stellar's
testnet Friendbot, so it can receive payments.

## Demo / integration test

`scripts/gate-demo.mjs` drives the full flow against a running gate, end to end, with a real
Stellar testnet payment — no mocking of the Stellar side:

```sh
GATE_BASE=http://127.0.0.1:8799 node scripts/gate-demo.mjs
```

It generates a fresh keypair, funds it via Friendbot, requests a nonce, claims an invite, submits
a real payment, and redeems it — printing `PASSED: role granted to ...` on success.

## Known limitations (current scope)

- Exactly one active gate at a time: whichever `GateKind` thing's `implement()` last ran. Routing
  a request to one of several gates by id is not yet done.
- `pendingNonces`/`provenIdentities` are in-memory only (plain `Map`s) — they don't survive a
  restart and aren't consistent across more than one worker.
- There's no stranger-facing claim/redeem UI yet (`web.tsx` is an admin-only screen: provision a
  trustee key, configure demo defaults). The flow above is API-only.

## Develop

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
npm run test:page
```
