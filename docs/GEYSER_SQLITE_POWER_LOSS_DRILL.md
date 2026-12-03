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


## CI recovery evidence — 2026-12-04

The following automated checks passed on repository commit `ad36cb58cdef35663b14d647b53faf41fae2f527` (PR #114):

- The full Node test job completed **878 tests passed, 0 failed, 0 skipped**.
- The SQLite process-termination test before COMMIT recovered without either the in-flight observation or checkpoint advance.
- The SQLite process-termination test immediately after COMMIT recovered with the observation and matching checkpoint advance.
- The disposable ext4 ENOSPC test ran (not skipped), observed the filesystem reach exhaustion, verified that the failed event/checkpoint transaction was rolled back, and reopened the database successfully after space was returned.
- The online backup/restore, committed-WAL restore, schema-contract, integrity, and foreign-key checks passed as part of the same suite.

This is useful evidence for process-crash and filesystem-full behavior in the tested CI environment. It is **not** the isolated-VM abrupt-power-off drill described above: no hypervisor power cut, guest reboot recovery, or physical storage power-loss test has been performed. Preserve that distinction in all readiness reporting.

CI references:
- Test job: https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47214838377/job/144641500441
- Devnet read-only job (also ran the same 878-test suite): https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47214838413/job/144641500711
