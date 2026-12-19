# Phase 120 — Provider Candidate Scope Correction and Gate 1 Due-Diligence Matrix

## Purpose

Clarify the role of independent security-assessment firms versus an operational independent trust provider. This is public-source due diligence only. No candidate has been contacted, contracted, appointed, or accepted as a Gate 1 authority.

## Scope correction: OCP SAFE

The OCP SAFE program describes its Security Review Providers as independent third-party firms accredited to conduct firmware and hardware security conformance reviews. Its provider list includes NCC Group and Trail of Bits.

Sources:
- https://www.opencompute.org/projects/security/ocp-safe-program/
- https://github.com/opencomputeproject/OCP-Security-SAFE/blob/main/Documentation/security_review_providers.md

This accreditation/listing must not be represented as blockchain-specific accreditation, nor as approval to operate this project's policy trust provider, trusted-time authority, anti-rollback authority, producer registry, or replay attestation service.

## Candidate 1: Trail of Bits

Official service descriptions:
- Blockchain security: https://trailofbits.com/services/blockchain/
- Cryptography: https://trailofbits.com/services/cryptography/
- General services: https://trailofbits.com/services

Publicly described capabilities include blockchain system reviews, Solana ecosystem experience, node and off-chain infrastructure assessment, protocol and cryptographic implementation review, adversarial testing, and written findings/remediation.

**Assessment:** Strong candidate to request an independent technical security assessment of the trust-provider protocol specification, signature envelope, nonce/replay controls, verifier implementation, and Solana-related integration boundaries.

**Not established:** No evidence that Trail of Bits operates a continuously available independent policy authority or trusted-time/anti-rollback service for this project. No operator identity, endpoint, peer identity, signing key, signed policy envelope, or commitment to provide such a service has been received.

## Candidate 2: NCC Group

Official service descriptions:
- Blockchain security: https://www.nccgroup.com/technical-assurance/blockchain-security/

Publicly described capabilities include smart-contract and Web3 application security assessment, replay-attack review, crypto-custody and operational security assessment, key-management and approval-workflow review, threat modeling, and resilience assessment.

**Assessment:** Strong candidate to request an independent operational-security and custody review, including key custody, privileged roles, approval workflows, insider risks, trust boundaries, and recovery controls.

**Not established:** No evidence that NCC Group operates a continuously available independent policy authority or trusted-time/anti-rollback service for this project. No operator identity, endpoint, peer identity, signing key, signed policy envelope, or commitment to provide such a service has been received.

## Role separation

Do not conflate these three roles:

1. **Independent assessor:** reviews design, implementation, controls, and evidence; issues a report.
2. **Evidence-signing issuer:** signs a scoped attestation under a defined identity, key, governance, and revocation policy.
3. **Operational trust authority:** runs the authenticated service that issues fresh policy/time/sequence evidence and enforces its governance continuously.

An assessor's report does not automatically make the assessor the policy issuer or operational trust authority. A signature framework does not appoint an operator.

## Recommended due-diligence sequence

1. If the project owner chooses to pursue an external review, request proposals from Trail of Bits for blockchain/cryptography protocol review and from NCC Group for operational/custody review.
2. Require each proposal to state exact scope, independence/conflict controls, named accountable lead, methodology, deliverables, report authenticity, and retest conditions.
3. Ask separately whether either firm offers an operational trust service matching Gate 1. Do not assume that an audit practice provides such a service.
4. If an operational provider is proposed, obtain the full Gate 1 operator package: legal identity, endpoint, authenticated peer identity, out-of-band trust-root bootstrap, public key/fingerprint, signed envelope schema, verifier-owned nonce, audience binding, expiry, sequence/anti-rollback, revocation/rotation, outage behavior, and negative conformance vectors.
5. Independently authenticate all artifacts and review the service contract and threat model before any code integration.

## Disposition

- Trail of Bits: **candidate independent blockchain/cryptography assessor**.
- NCC Group: **candidate independent blockchain/operational/custody assessor**.
- Neither firm is accepted as Gate 1's operational trust provider.
- No contact or engagement has been initiated.
- Gate 1 remains **BLOCKED**; Gates 2–5 remain **BLOCKED**.
- Execution remains `not-authorized`.

## Safety

Documentation-only. No source/runtime code, endpoints, credentials, keys, secrets, Cloudflare resources, or live state changed. No deployment, signing, transaction submission, Mainnet activation, or funded Devnet lifecycle occurred. PR #133 remains Draft/Open/unmerged. Paper Trading and Dashboard remain untouched. Deno is outside this workstream and was not inspected.
