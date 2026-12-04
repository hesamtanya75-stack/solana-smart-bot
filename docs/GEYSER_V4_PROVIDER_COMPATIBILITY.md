# Geyser V4 provider compatibility audit

**Review date:** 2026-12-03  
**PR:** #109  
**Reviewed bot commit:** `d636976453d90d4c5680c3242c9b35eb47df94bb`  
**Status:** source compatibility evidence only; no provider endpoint or deployed validator has been authenticated.

## Executive result

The current upstream Yellowstone gRPC implementation reviewed here does **not** consume or emit the Geyser V4 account payload. Its pinned source uses `ReplicaAccountInfoV3` for account updates and `ReplicaTransactionInfoV4` for transaction updates. It exports an account-side transaction signature and a transaction-side block index, so it may support the contract's separately reviewed V3 exact-signature join path. It is not evidence of direct V4 account-index support by a deployed provider.

Do not mark a provider, event range, historical account state, or transaction/account correlation as verified from this source review alone.

## Immutable upstream source pins

### Agave validator release

- Release: `v4.4.2`
- Source commit: `1def29ed73e3b6ab84dae0a0df02658b412ae67a`
- `Cargo.toml` pins `agave-geyser-plugin-interface = "=5.0.0"`.
- `Cargo.lock` resolves `agave-geyser-plugin-interface 5.0.0`.

Sources:
- https://github.com/anza-xyz/agave/tree/1def29ed73e3b6ab84dae0a0df02658b412ae67a
- https://raw.githubusercontent.com/anza-xyz/agave/1def29ed73e3b6ab84dae0a0df02658b412ae67a/Cargo.toml
- https://raw.githubusercontent.com/anza-xyz/agave/1def29ed73e3b6ab84dae0a0df02658b412ae67a/Cargo.lock

### Yellowstone gRPC plugin

- Plugin package version: `17.0.3`
- Source commit: `4c95bb8e1863667670162ec6eb59435e95a0e663`
- Its `Cargo.lock` resolves `agave-geyser-plugin-interface 5.0.0`.
- The commit message records the Agave 4.4.2 / plugin 17.0.3 bump.

Sources:
- https://github.com/rpcpool/yellowstone-grpc/tree/4c95bb8e1863667670162ec6eb59435e95a0e663
- https://raw.githubusercontent.com/rpcpool/yellowstone-grpc/4c95bb8e1863667670162ec6eb59435e95a0e663/yellowstone-grpc-geyser/Cargo.toml
- https://raw.githubusercontent.com/rpcpool/yellowstone-grpc/4c95bb8e1863667670162ec6eb59435e95a0e663/Cargo.lock

## Observed callback and wire mapping

At the pinned Yellowstone commit:

1. `yellowstone-grpc-geyser/src/plugin/message.rs` imports `ReplicaAccountInfoV3` and `ReplicaTransactionInfoV4`.
2. `MessageAccountInfo::from_geyser()` maps `info.txn.map(|txn| *txn.signature())` to the account notification's optional `txn_signature`, and preserves `write_version`.
3. `MessageTransactionInfo::from_geyser()` consumes `ReplicaTransactionInfoV4`, whose source carries the block `index`.
4. `yellowstone-grpc-geyser/src/plugin/entry.rs` handles account enum variant `V0_0_3` and transaction enum variant `V0_0_4`; it does not handle an account V4 variant at this source pin.
5. The plugin opts into both `account_data_notifications_enabled() == true` and `transaction_notifications_enabled() == true`; account snapshot notifications are separately disabled.
6. `yellowstone-grpc-proto/proto/geyser.proto` carries account `slot`, `is_startup`, optional `txn_signature`, and `write_version`. Its transaction notification carries `slot` and `SubscribeUpdateTransactionInfo.index`.

Pinned source files:
- https://raw.githubusercontent.com/rpcpool/yellowstone-grpc/4c95bb8e1863667670162ec6eb59435e95a0e663/yellowstone-grpc-geyser/src/plugin/message.rs
- https://raw.githubusercontent.com/rpcpool/yellowstone-grpc/4c95bb8e1863667670162ec6eb59435e95a0e663/yellowstone-grpc-geyser/src/plugin/entry.rs
- https://raw.githubusercontent.com/rpcpool/yellowstone-grpc/4c95bb8e1863667670162ec6eb59435e95a0e663/yellowstone-grpc-proto/proto/geyser.proto

## Compatibility decision

### Direct V4 account correlation

The versioned `agave-geyser-plugin-interface 8.0.0` schema reference documents `ReplicaAccountInfoV4.txn_index` and `ReplicaTransactionInfoV4.index`. This is a useful schema reference, but it is not the interface dependency pinned by the reviewed Agave v4.4.2 / Yellowstone 17.0.3 pair. Do not claim that this pair emits V4 account updates.

Versioned schema reference:
- https://docs.rs/crate/agave-geyser-plugin-interface/latest/source/src/geyser_plugin_interface.rs

### V3 exact-signature fallback

The reviewed Yellowstone mapping provides the inputs for a possible V3 join:
- account update: exact optional `txn_signature`, `slot`, `is_startup`, and `write_version`;
- transaction update: signature, `slot`, and source block `index`.

A future adapter may accept this path only after it verifies, from the exact provider build and wire schema, that account `txn_signature` is derived from the source `txn` reference without alteration. It must join by exact signature and slot to exactly one transaction notification, take the index only from that transaction notification, and reject missing, duplicate, conflicting, or ambiguous matches. It must never infer an index from callback order, local sequence, timestamps, or signature-list position.

Where the provider exposes bank identity, preserve it as source context and reject conflicting bank identities; it does not replace the required signature/slot join. Preserve startup markers and reject startup snapshots as transaction-caused writes.

## Remaining evidence gaps

- No Yellowstone endpoint/provider has been selected or independently authenticated for this project.
- No deployed provider's exact plugin build, validator binary version, interface ABI, protobuf revision, enabled filters, or account/transaction delivery guarantees have been observed.
- The reviewed upstream source commit is not proof that a hosted provider deploys that same build.
- No adapter currently ingests provider events or verifies stream continuity, reconnect gaps, backpressure/overflow, retention, or upstream completeness.
- No canonical finalized-ledger corroboration or historical pre-state/post-state proof has been performed.
- Local event digest recomputation remains a local integrity check only; provider completeness and historical account state remain false.

## Required next implementation gates

1. Select a provider only after its endpoint identity, cluster genesis hash, validator build, plugin build, interface dependency, and protobuf revision can be independently pinned.
2. Capture the actual account and transaction subscription negotiation/configuration. Require both streams and preserve the provider's raw source fields.
3. Implement separate explicit adapters for direct V4 account-index correlation and the V3 exact-signature join. Do not silently downgrade between them.
4. Add fixture and integration regressions for signature/slot/index mismatch, duplicate transaction matches, missing transaction notifications, startup snapshots, same-slot multiple account writes, write-version ordering, bank mismatch, reconnect/gap, truncation, and provider restart.
5. Corroborate retained events against an independent finalized ledger/archive before any historical account state is trusted.

Until all gates pass, keep `providerEventCompletenessVerified`, `historicalAccountStateVerified`, and all settlement/native-cost/trading attestations false.

## Safety boundary

This is a documentation-only compatibility audit. It adds no provider adapter, endpoint, credentials, Worker route, event store, Durable Object, KV, Cloudflare binding, secret, deployment, transaction composition, signing, submission, or live-state mutation. PR #109 must remain Open and Draft; do not merge or deploy.
