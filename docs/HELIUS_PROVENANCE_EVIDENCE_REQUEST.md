# Helius LaserStream 2.0.0 provenance evidence request

**Disposition:** HOLD — no SDK tarball download or installation is authorized by this request.

**Pinned release:** `helius-laserstream@2.0.0` and the six platform packages listed in `scripts/verify-helius-laserstream-binaries.mjs`.

**Pinned upstream source commit:** `379a6ba6faeb6dfcf5252a74fbeaf66e7d9cb84a`.

## Evidence requested from Helius

For the top-level package and every platform-specific package, provide:

1. The exact npm package name, version, published tarball URL, and SHA-512 digest.
2. The complete Sigstore/SLSA provenance bundle or npm provenance attestation, including the signed statement, certificate, transparency-log inclusion proof, and verification material.
3. A verifiable subject digest that exactly matches the published npm package tarball's SHA-512 SRI value.
4. The source repository URL and immutable source commit used to build the release.
5. The workflow file path, immutable workflow revision, builder identity, OIDC issuer, and invocation parameters.
6. Build environment details, dependency lockfiles, toolchain versions, and reproducibility information.
7. The mapping between each platform package and the exact native executable/library files it contains, including hashes and target triples.
8. Confirmation of whether the release was published through npm trusted publishing or another documented process, and whether any manual repackaging or post-build mutation occurred.

## Independent verification plan — only after evidence is supplied

- Verify the provenance signature and transparency-log inclusion using the official Sigstore verification tooling and documented trust roots.
- Verify the attestation subject digest against the exact npm metadata SRI value.
- Verify repository, source commit, workflow path/revision, builder identity, and build invocation against the pinned release.
- Verify each platform package is covered by the evidence; do not infer that the top-level package attestation covers optional native packages.
- Reconcile native binary hashes with the release manifest and build outputs.
- Record any missing package, mismatched digest, unverifiable identity, or unsupported build step as a blocking finding.

## Current evidence and claim boundary

The current metadata-only CI verifies npm registry ECDSA signatures against npm's published keys and checks the pinned `gitHead` and SHA-512 SRI metadata. It does **not** download package tarballs, verify their bytes against SRI, verify Sigstore provenance, prove the source-to-build-to-publish chain, or establish native binary parity.

A registry signature is not a build provenance attestation. A present attestation URL or metadata field is not sufficient; its signature, transparency inclusion, subject digest, and builder identity must be independently verified.

## Safety boundaries

- Do not download or install any Helius SDK package while this gate is open.
- Do not execute package scripts or native binaries.
- Do not connect to Helius or any provider as part of this evidence request.
- Do not change provider allowlists, credentials, Cloudflare resources, secrets, or live state.
- Do not enable Mainnet, signing, transaction submission, deployment, or trading.
- Keep PR #114 Open and Draft; do not merge.

**Acceptance:** all seven package artifacts have independently verified, matching provenance and build evidence, or the release remains blocked.
