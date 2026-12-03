# SQLite power-loss recovery drill (isolated VM only)

**Status:** runbook only. No power-loss drill has been executed by this document or by ordinary Node.js process-crash tests.

## Purpose and claim boundary

This drill is intended to test SQLite WAL recovery after an abrupt virtual-machine power-off using a disposable guest and disposable virtual disk. It is stronger than killing the Node.js process because the guest OS is also interrupted, but it is **not proof of physical power-loss durability**: the hypervisor, host kernel, host filesystem, storage controller, and device write cache remain outside the guest failure boundary.

Do not describe a VM result as physical storage power-loss validation. A physical durability claim requires a separately controlled hardware/storage test that can cut power to the relevant storage stack and independently verify its cache and flush behavior.

## Hard safety boundaries

- Use a newly created, disposable VM and a newly created, dedicated virtual disk. Never attach production, developer, Cloudflare, or live-state volumes.
- Use synthetic test data only. Do not copy secrets, credentials, wallets, keys, backups, or user data into the guest.
- Keep networking disabled unless the hypervisor requires a management channel; never connect to Solana, Helius, Cloudflare, Deno Deploy, or any trading endpoint.
- Do not run this against a developer workstation's root disk or a shared CI runner filesystem.
- Do not use guest shutdown, reboot, ACPI shutdown, or process termination for the power-cut phase. The hypervisor/controller must issue an abrupt virtual power-off from outside the guest.
- Preserve the VM definition, disk image, host/hypervisor versions, storage-cache settings, and external controller logs for every run.

## Preconditions

1. Pin the exact repository commit and record its SHA, Node.js version, SQLite version, kernel, filesystem, hypervisor, host filesystem, and virtual-disk cache mode.
2. Confirm the guest has only the disposable test disk mounted for the database and test artifacts.
3. Verify the SQLite store is configured for WAL mode and `PRAGMA synchronous=FULL`. Record `PRAGMA journal_mode`, `PRAGMA synchronous`, `PRAGMA integrity_check`, and `PRAGMA foreign_key_check`.
4. Create a fresh database and explicitly initialize its checkpoint from a synthetic test anchor. Never let the test choose an implicit starting slot.
5. Take a disposable baseline snapshot before each drill case. A snapshot is a test convenience, not a substitute for the external power-cut log.

## Required test cases

Run each case from a fresh baseline, using a unique run identifier and monotonically increasing synthetic slots.

### A. Abrupt power-off before COMMIT

1. Start a writer that begins an observation/checkpoint transaction.
2. Have the writer expose an external test phase marker after the transaction has begun but before COMMIT. The controller must receive the marker independently of the guest filesystem.
3. Trigger immediate virtual power-off from the hypervisor/controller. Do not request guest shutdown.
4. Power the guest back on and allow SQLite WAL recovery to complete.
5. Verify database integrity and confirm that neither the in-flight observation nor its checkpoint advancement is present.

### B. Abrupt power-off after COMMIT returns

1. Start a new writer and submit one finalized-slot observation using the normal store API.
2. Wait until COMMIT has returned successfully and the controller has independently recorded the post-commit phase marker.
3. Trigger immediate virtual power-off from the hypervisor/controller.
4. Power the guest back on and allow SQLite WAL recovery to complete.
5. Verify that the observation and its matching checkpoint advancement are both present. They must never be split.

### C. Replay after recovery

1. Reopen the recovered database using the same pinned stream epoch.
2. Replay the last committed observation byte-for-byte.
3. Verify identity-first deduplication returns `inserted: false` and does not reapply an older checkpoint transition.
4. Submit the next contiguous finalized slot and verify exactly one atomic checkpoint advance.
5. Verify that a conflicting payload reusing the same source identity is rejected and leaves the checkpoint unchanged.

## Evidence to retain

For each case retain:
- repository commit SHA and exact test command;
- guest OS/kernel, Node.js and SQLite versions;
- hypervisor and host versions;
- virtual disk format, host filesystem, and cache/flush settings;
- external controller timestamps and phase-marker receipt;
- guest boot and filesystem recovery logs;
- pre/post `PRAGMA integrity_check` and `PRAGMA foreign_key_check` results;
- exact observation count, canonical identity keys, and checkpoint before/after;
- whether the VM was forcibly powered off by the hypervisor rather than cleanly shut down.

A run is invalid if the controller cannot prove whether the cut occurred before or after the intended phase marker, if the guest shut down cleanly, or if any non-disposable volume was attached.

## Acceptance criteria

- Every pre-COMMIT case recovers with neither partial observation nor checkpoint advancement.
- Every post-COMMIT case recovers with both the observation and matching checkpoint advancement.
- Replaying a committed identity is idempotent; conflicting bytes are rejected.
- SQLite integrity and foreign-key checks pass after each recovery.
- No case advances a checkpoint across a missing parent slot.
- All evidence is tied to the exact tested commit and storage configuration.

A passing VM drill validates recovery only within the tested guest + hypervisor + host-storage configuration. It does not prove provider completeness, historical account state, physical device power-loss durability, production suitability, or trading readiness.

## Current project gate

This runbook does not authorize a live provider connection, SDK installation, Cloudflare resource changes, state migration, deployment, signing, transaction submission, Mainnet activity, or PR merge. The Helius SDK remains blocked pending a separate provenance-risk decision. The PR must remain Open and Draft.


## Latest exact-head CI evidence — 2026-12-04

Repository: `hesamtanya75-stack/solana-smart-bot`
PR: [#114](https://github.com/hesamtanya75-stack/solana-smart-bot/pull/114)
Branch: `security/helius-laserstream-readonly-adapter-prep`
Exact tested commit: `27907234f8a3cbeee368ac4ec8c514e78d6fb75a`

All four required `pull_request` workflows completed successfully on this exact commit:

- Node tests: **885 passed, 0 failed, 0 skipped** (run 47220279436).
- Cloudflare Worker build validation: **success** (run 47220279470; build only, no deployment).
- Helius LaserStream npm registry signature verification: **success** (run 47220279452). This verifies registry signatures/metadata, not build provenance.
- Devnet signed lifecycle validation: **success** (run 47220279491). The read-only Devnet job passed; the funded lifecycle job was skipped because explicit opt-in was absent. No signing or transaction submission occurred.

The automated Node suite covers process termination, SQLite WAL recovery, backup/restore, and filesystem-full/ENOSPC behavior. These results are CI evidence only and do **not** satisfy the isolated-VM A/B/C abrupt hypervisor power-off drill in this document.

## Isolated-VM drill status — NOT RUN

No disposable VM, dedicated virtual disk, external hypervisor phase-marker receipt, abrupt hypervisor power-off, or guest reboot/recovery evidence has been produced. The available execution host previously lacked QEMU/KVM/VirtualBox/libvirt tooling and `/dev/kvm`; therefore no VM drill was attempted on that host.

The A/B/C drill remains an external prerequisite. It must run on a separately provisioned virtualization host with synthetic data, networking disabled, a dedicated disposable virtual disk, and an external controller that independently records the pre-COMMIT and post-COMMIT phase markers and issues the abrupt hypervisor power-off.

Do not describe process termination, CI tests, ENOSPC tests, or a clean guest reboot as an equivalent power-cut result. A passing VM drill validates only the tested guest/hypervisor/host-storage configuration; it is not physical storage power-loss proof or production/trading readiness.

No live or production data, credentials, wallets, provider connection, SDK package, Cloudflare/Deno resource, deployment, Mainnet, signing, transaction submission, or live-state mutation is authorized or used by this runbook. PR #114 remains Open and Draft; do not merge.
