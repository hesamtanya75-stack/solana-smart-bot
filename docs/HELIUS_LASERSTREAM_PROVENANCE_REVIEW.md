# Helius LaserStream 2.0.0 Supply-Chain / Provenance Review

**Review date:** 2026-12-03  
**Package set:** `helius-laserstream@2.0.0` plus six platform packages  
**Pinned upstream source commit:** `379a6ba6faeb6dfcf5252a74fbeaf66e7d9cb84a`  
**Disposition:** **HOLD — do not install or download the SDK.**

## Scope and safety

The provenance review used npm version metadata, npm's public signing-key endpoint, official npm documentation, and upstream GitHub source at the pinned commit. It did not fetch package tarballs or install/execute the SDK. No Mainnet, signing, transaction-submission, production-deployment, Cloudflare resource, secret, or live-state changes were made.

The earlier binary-parity workflow did fetch npm tarballs to compare native binary bytes. To honor the stricter no-download gate while provenance remains unresolved, the workflow has now been changed to a metadata-only registry-signature check. It does not download package tarballs.

## Verified: npm registry ECDSA signatures

All seven npm version metadata records contain SHA-512 SRI metadata and registry ECDSA signatures. Their `gitHead` values all match the pinned upstream source commit.

The signatures were independently verified using the public key returned by `https://registry.npmjs.org/-/npm/v1/keys` and npm's documented payload:

```text
<package-name>@2.0.0:<dist.integrity>
```

**Result: 14/14 registry signatures verified** (two signatures per package across seven packages).

npm documents these as registry signatures. They help detect package-content tampering by a registry mirror or proxy, but they do not prove which source and build workflow produced the package. See [About ECDSA registry signatures](https://docs.npmjs.com/about-registry-signatures).

## Provenance: not verified

The exact-version npm attestation endpoint returned HTTP 404 for all seven packages, both encoded and literal `@` URL forms. The version metadata does not expose a `dist.attestations` field.

The upstream repository at the pinned source commit resolves to `helius-labs/laserstream-sdk`. Its `.github/workflows/ci.yml` release job calls `python3 scripts/release.py publish-npm`. At that commit, `scripts/release.py` invokes:

```text
npm publish <tarball> --tag <channel> --access public
```

The command does not pass `--provenance`. The workflow has `id-token: write` and passes an `NPM_TOKEN`, but those facts alone do not establish npm trusted publishing or a Sigstore provenance statement. The upstream `verify-release` routine checks package visibility and `gitHead`, but does not verify npm Sigstore bundles or transparency-log entries.

This evidence supports the conclusion that **public provenance is not currently verifiable for this exact release**. It does not prove that a private or alternate attestation exists elsewhere; no such evidence has been supplied.

npm's [provenance documentation](https://docs.npmjs.com/generating-provenance-statements) distinguishes provenance attestations from registry signatures. Its [npm audit signatures documentation](https://docs.npmjs.com/cli/v12/commands/npm-audit/) explains that the CLI verifies registry signatures and any available provenance attestations.

## Required gates before reconsidering SDK installation

1. Helius must provide a verifiable provenance attestation for each package in the release, or an equivalent independently verifiable build-to-publish chain.
2. Verify Sigstore signature and transparency-log inclusion.
3. Verify the attestation subject package name, version, and SHA-512 digest against npm metadata.
4. Verify source repository, immutable commit, workflow path, workflow identity, and build invocation against the pinned upstream release.
5. Independently review any missing or conflicting release evidence and record explicit closure.

If these gates cannot be met, keep the SDK blocked.

## Current disposition

- **npm registry ECDSA signatures:** VERIFIED (14/14).
- **npm source/build provenance:** NOT VERIFIED.
- **SDK install/download:** BLOCKED.
- **Metadata-only CI:** verifies registry signatures; does not claim provenance or download tarballs.
- **Historical binary parity:** previously checked on an earlier project SHA; it is not being rerun while the no-download gate remains active.
- **Mainnet/signing/submission:** remain disabled.
- **PR policy:** keep PR open and Draft; do not merge or deploy.


## Latest exact-head revalidation — 2026-12-04

PR #114 exact head at this review checkpoint: `eaf1bc1614ae18a66e83e61f4d6539b3540beb19`.

The four required `pull_request` workflows completed successfully on that exact commit:
- Node test suite: **885 passed, 0 failed, 0 skipped** (run 47221025937).
- Cloudflare Worker validation: **success** (run 47221025970); Wrangler ran `deploy --dry-run` and exited without deployment.
- Helius registry-signature verification: **success** (run 47221025892).
- Devnet signed lifecycle validation: **success** (run 47221025965); read-only preflight passed. Funded lifecycle was skipped because explicit `workflow_dispatch` opt-in was absent.

The exact-head Helius job log confirms, for all seven v2.0.0 package metadata records:
- two npm registry signatures verified per package (**14 total**);
- `gitHead` equals pinned upstream commit `379a6ba6faeb6dfcf5252a74fbeaf66e7d9cb84a`;
- SHA-512 SRI metadata is present, but package tarballs were not fetched;
- provenance attestation is unavailable for every package.

Thus the current exact-head result remains **registry signatures VERIFIED; build provenance NOT VERIFIED**. A signed upstream release tag/commit does not bind each published platform tarball digest to its native build job. The missing artifact-subject-to-build provenance remains a blocking gate.

The Devnet read-only preflight also reports that public RPC rate-limited holder enumeration; holder concentration remains unvalidated. No signing or transaction submission occurred (`transactionsSubmitted: 0`). This is unrelated to the Helius SDK provenance decision.

Keep `sdkInstallationAllowed: false`. Do not download/install tarballs, execute package scripts/native code, connect to a provider, merge PR #114, deploy, enable Mainnet, sign or submit transactions, mutate Cloudflare/Deno resources or secrets, or migrate live state. PR #114 remains Open and Draft.
