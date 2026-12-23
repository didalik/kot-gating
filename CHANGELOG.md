## [Unreleased]

### Added

- `kot-gating-setup`, a `ServerCommands` entry that makes a gate, provisions its trustee key, and
  configures demo defaults with no browser and no signed-in caller — invoked via
  `scripts/admin-setup.mjs` over Pi Roam's own local socket.
- `scripts/gate-demo.mjs`, a live integration test of the full nonce → claim → pay → redeem flow
  against a real Stellar testnet payment.
- `trustee-sk-token`, `grant-role` and `expiry-seconds` are now granted by the `admin` tick in
  `contract.ts`, so a privileged caller can read them through the thing's own contract.

### Fixed

- `/claim` and `/redeem` now read gate state and make every privileged call (reading the vaulted
  trustee key, completing sign-in, granting the role) through `host.root`, not the public route's
  own request context — which, having no caller principal at all, turns out to hold none of a
  gate's ticks either, not all of them. Confirmed live: `ctx.get(GateKind.contract, ...)` used to
  fail cleanly (no exception, no log line) the moment a gate actually existed.
- Removed a module-level cache of a gate's per-session value handles, which went stale
  ("released: ...: ended") once nothing else held a live reference to the gate thing.

## [0.1.0]

### Added

- First version.
