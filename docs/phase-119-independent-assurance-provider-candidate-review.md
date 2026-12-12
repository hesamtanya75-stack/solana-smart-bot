# Phase 119 — Independent Assurance Candidate Review (Gate 1)

## Scope

Read-only public-source research to identify independent security-assurance candidates and suitable cryptographic evidence formats for the Gate 1 intake. This document does not appoint a provider, establish trust, authorize an endpoint, or change runtime behavior.

## Candidate assurance organizations

The Open Compute Project Security Appraisal Framework and Enablement (OCP SAFE) page publishes a list of Security Review Providers for its program. The published list includes:

- NCC Group — https://www.nccgroup.com/
- Trail of Bits — https://trailofbits.com/

Source: https://www.opencompute.org/projects/security/ocp-safe-program/

**Important limitation:** OCP SAFE listing is evidence that these organizations are listed as review providers for that program. It is not evidence that either organization offers, operates, or has agreed to operate this project's independent policy-trust provider, trusted-time service, anti-rollback authority, producer registry, or replay attestation service. No engagement, operator identity, service endpoint, key, or assurance report has been obtained.

These organizations are therefore candidates for an independent security assessment engagement only. Any actual appointment requires direct contracting and out-of-band verification of the named legal entity, accountable security owner, scope, independence, report authenticity, and conflict-of-interest controls.

## Cryptographic evidence infrastructure

### Sigstore

Sigstore documents an identity-based signing model: Fulcio issues short-lived certificates bound to an OpenID Connect identity, while Rekor records signing events in a transparency log. Its trust root and verification material are distributed through TUF.

Sources:
- https://docs.sigstore.dev/cosign/signing/overview/
- https://docs.sigstore.dev/about/security/
- https://docs.sigstore.dev/cosign/system_config/custom_components/

**Gate 1 limitation:** This can support verification of signed evidence and signer identity under a configured trust policy. It does not independently decide this project's policy, establish that an operator is authorized to issue policy decisions, or supply the required verifier-generated single-use nonce, audience binding, policy floors, governance approvals, and revocation semantics by itself.

### in-toto Attestation Framework

The in-toto Attestation Framework defines verifiable claims about software production and supply-chain activity.

Source:
- https://github.com/in-toto/attestation

**Gate 1 limitation:** An attestation format is not an independent trust authority. The verifier must still authenticate the issuer, establish trust roots out of band, validate the statement's semantics and scope, and enforce freshness and replay protections.

## Required due diligence before any provider can be accepted

Obtain directly from the candidate through an independently verified channel:

1. Legal operator identity, named accountable security owner, governance/quorum policy, separation of duties, and conflict-of-interest statement.
2. Written service scope confirming whether the organization is an auditor, evidence issuer, or operator of a continuously available trust service. These roles must not be conflated.
3. Operator-controlled endpoint, exact verifier audience, authenticated transport profile, expected peer identity, certificate chain, and independently bootstrapped trust root.
4. Public signing key material with key ID, fingerprint, purpose, scope, validity interval, custody controls, rotation, revocation, emergency deny, and compromise recovery procedures.
5. A frozen signed-envelope specification binding provider/key identity, verifier audience, unpredictable verifier-generated single-use nonce, issue/expiry times, policy digest, environment, cluster/genesis, registry floor, monotonic sequence, approvals, and revocation state.
6. Positive and negative conformance vectors covering signature mutation, identity/audience mismatch, nonce replay, expiry, stale sequence, rollback, key rotation/revocation, outage, and malformed/oversized responses.
7. Independent assurance report and an independently authenticated delivery channel for all evidence.

## Disposition

- NCC Group and Trail of Bits: **assessment-engagement candidates only; not accepted Gate 1 providers**.
- Sigstore: **potential signature/transparency verification infrastructure; not a policy authority**.
- in-toto: **potential attestation envelope framework; not a trust authority**.
- No provider package, authenticated endpoint, peer identity, out-of-band root, signed policy envelope, or verifier-owned nonce proof has been received.
- Gate 1 remains **BLOCKED**. All five trust gates remain **BLOCKED**.
- Execution remains `not-authorized`.

## Safety

This is documentation-only. No source/runtime code, provider integration, endpoint, credential, key, secret, Cloudflare resource, or live state was changed. No deployment, signing, transaction submission, Mainnet activation, or funded Devnet lifecycle was performed. PR #133 must remain Draft/Open/unmerged. Paper Trading and Dashboard remain untouched. Deno is outside this workstream and was not inspected.
