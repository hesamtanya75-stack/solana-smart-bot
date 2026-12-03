# Helius LaserStream 2.0.0 Supply-Chain / Provenance Review

**Review date:** 2026-12-03  
**Package:** `helius-laserstream@2.0.0`  
**Reviewed project head:** `94b568ed363dde6d824580e15931645deeeaed4f`  
**Decision:** **HOLD — do not install or download the SDK.**

## Scope and safety

This is a metadata and repository-configuration review only. The package tarball was not downloaded, no SDK was installed, and no runtime code from the SDK was executed. No Mainnet, signing, transaction-submission, production-deployment, Cloudflare resource, secret, or live-state changes were made.

## Evidence currently present in this repository

The existing `scripts/verify-helius-laserstream-binaries.mjs` checks:

- npm registry metadata package name and version (`2.0.0`);
- `gitHead` against the pinned upstream release commit;
- HTTPS registry origin and redirect origin;
- the tarball SHA-512 SRI against downloaded tarball bytes;
- SHA-256 equality of six platform native binaries against pinned GitHub Actions artifact-derived hashes;
- expected absence of native `.node` files in the JavaScript wrapper package.

The corresponding workflow `.github/workflows/helius-laserstream-binary-parity.yml` checks out the PR commit and runs this parity script. Its workflow permissions are read-only (`contents: read`).

This is useful integrity and binary-parity evidence. It is **not, by itself, cryptographic npm provenance verification**.

## Gaps — not yet established

The existing checker does not inspect or cryptographically verify npm `dist.attestations`, Sigstore bundles, transparency-log entries, or the signer/workflow identity. It also does not independently validate that the npm publication was authorized by the expected upstream repository and workflow.

The pinned `gitHead`, npm SHA-512 integrity, and native binary hash comparisons do not prove who published the package or that the build workflow was trusted. A Git commit pointer and matching binary hashes are not substitutes for signed provenance.

The public npm package listing identifies version 2.0.0 and the upstream repository, but the evidence collected in this review does not establish a verified provenance badge, source commit, publish workflow, or public transparency-log entry for this exact package version. **This is an evidence gap, not a finding that provenance is absent.**

## Required gates before SDK installation

1. Obtain the exact npm registry metadata for `helius-laserstream@2.0.0` without fetching the package tarball. Record whether `dist.attestations` and registry signature metadata are present.
2. If an attestation exists, verify its Sigstore signature and transparency-log inclusion, then validate subject package name, version, and SHA-512 digest against the registry metadata.
3. Validate the attestation's source repository, immutable source commit, workflow path, workflow identity, and build invocation against the expected upstream release.
4. Independently inspect the upstream release workflow at the pinned commit, including action references, permissions, runner type, and publish path.
5. Record the result and explicitly close every mismatch or missing-evidence item before reconsidering installation.

If the registry exposes no verifiable provenance for this version, keep the SDK blocked unless an independently reviewed, equivalent signed provenance chain is provided.

## Current disposition

- **SDK install/download:** BLOCKED.
- **npm provenance:** NOT VERIFIED.
- **Tarball integrity/native binary parity:** existing CI check is present and passed on the reviewed project head; this does not close the provenance gate.
- **Mainnet/signing/submission:** remain disabled.
- **PR policy:** keep PR open and Draft; do not merge or deploy.
