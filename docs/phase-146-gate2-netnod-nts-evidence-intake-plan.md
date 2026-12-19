# Phase 146 — Gate 2 Netnod NTS Evidence Intake and Acceptance Plan

- Repository: `hesamtanya75-stack/solana-smart-bot`
- PR: #133 (keep Open / Draft / Unmerged)
- Branch: `security/settlement-proof-ledger-enforcement`
- Assessment baseline: `7fc23bad0bcf4a0df17b85e16384804d6d0ad5ca`
- Scope: public-source reassessment and a bounded evidence-intake plan. No provider contact, endpoint probe, trust-root pinning, credentials, runtime integration, or infrastructure changes.
- Decision: **Gate 2 remains BLOCKED. Netnod NTS remains a candidate only.**

## 1. Public-source reassessment

Netnod's current public NTS page lists `nts.netnod.se` and regional endpoints and states that NTS is available as a public service. Netnod's time-service page describes its Swedish Distributed Time Service as operated by Netnod, monitored by RISE Research Institutes of Sweden, and financed by the Swedish Post and Telecom Authority (PTS).

RFC 8915 specifies NTS Key Establishment over TLS and authenticated NTP extension fields. The protocol provides authenticated server identity, packet authentication, replay detection, and request-response consistency through a client-generated unique identifier echoed in the response.

Sources:
- Netnod NTS service and current endpoint list: https://www.netnod.se/nts/network-time-security
- Netnod time service and governance description: https://www.netnod.se/time
- Netnod NTS client setup and operational verification guidance: https://tech.netnod.se/en/time-services/NTS
- IETF RFC 8915: https://www.rfc-editor.org/rfc/rfc8915.html

These public statements support technical candidacy only. They do not prove project-specific service assurance, the selected endpoint's operational independence, acceptable uncertainty, or an approved trust relationship.

## 2. Required operator evidence packet — before any integration

Request and independently review the following from the service operator through an authenticated, independently verified channel:

1. **Operator and service identity**
   - Legal operator identity and accountable service owner.
   - Exact service name, endpoint scope, regions, support channel, and service terms.
   - Written confirmation of the operational relationship among Netnod, RISE, and PTS as applicable to the offered service.
2. **Endpoint and cryptographic identity**
   - Supported NTS-KE hostname/port and NTP service endpoint details.
   - Certificate chain, hostname-validation requirements, CA trust policy, and certificate rotation/revocation process.
   - Documented NTS implementation/version and supported algorithms.
   - Incident notification and key/certificate compromise procedures.
3. **Time quality and operations**
   - Declared time scale, leap-second handling, traceability/monitoring description, and published accuracy/uncertainty information.
   - Availability history or SLA (if any), maintenance process, outage communications, and support escalation.
   - Upstream source and regional failure-domain information sufficient to assess independence.
4. **Security and assurance**
   - Current independent assurance material available to customers, security contact, vulnerability disclosure route, and incident-response responsibilities.
   - Explicit description of what NTS authenticates and what it does not guarantee about absolute time correctness.
5. **Project-specific acceptance**
   - Written approval by the project's designated security owner.
   - Recorded endpoint, trust-bootstrap method, certificate policy, operational owner, and renewal/review date.
   - No secret or private key should be sent through chat or committed to the repository.

A public webpage, successful client connection, certificate presence, or green CI is not a substitute for this packet.

## 3. Verifier requirements after evidence acceptance

The verifier—not the caller, RPC provider, Worker clock, CI, or artifact producer—must choose the authority and enforce:

- NTS-KE TLS certificate-chain and hostname validation with explicit trust-store and rotation policy.
- NTS packet authentication and response-to-request unique-identifier matching using a cryptographically secure client-generated identifier.
- A verifier-owned request context binding the sample to the intended audience, policy decision, and bounded validity interval. The application-level audience binding is an additional local contract; RFC 8915 does not supply this policy by itself.
- Explicit maximum offset/skew, uncertainty, sample age, response lifetime, holdover, polling, and retry limits.
- Multi-source disagreement policy. Multiple hostnames or regions operated by one provider do not automatically constitute independent operators.
- Fail-closed behavior on authentication errors, stale/future samples, excessive uncertainty, source disagreement, certificate problems, rate limiting, or outage.
- Auditable evidence containing authority identity, endpoint identity, request identifier digest, sample/receive times, uncertainty, validation result, and policy version, without exposing session cookies or key material.

NTS authenticates the time exchange; it does not by itself prove the operator's upstream clock is correct, provide a project-specific nonce/audience policy, or implement a monotonic anti-rollback registry.

## 4. Reproducible conformance suite required before Gate 2 review

The eventual adapter must have independently reproducible positive and negative vectors for:

- Valid authenticated response with matching unique identifier.
- Wrong hostname, untrusted/expired certificate, invalid chain, and certificate rotation.
- Modified packet, invalid authenticator, missing or mismatched unique identifier, and replayed response.
- Stale, future, excessive-offset, excessive-uncertainty, and out-of-policy samples.
- DNS failure, TLS failure, timeout, rate limit, partial response, and provider outage.
- Two configured sources that disagree, including two endpoints sharing one administrative domain.
- Clock rollback/restart and holdover expiry.
- Caller attempts to override endpoint, authority identity, current time, trust root, or policy limits.

Tests with mocked NTS responses validate adapter logic only. At least one controlled integration/conformance test against the approved service and independent review of the trust bootstrap are required before considering promotion.

## 5. Current decision and next dependency

- Gate 2: **BLOCKED — no operator evidence packet received or accepted.**
- Netnod NTS: **public technical candidate only; not selected or trusted by this project.**
- `trustedTimeVerified: false`.
- `execution: "not-authorized"`.
- Gate 3 remains separately **BLOCKED**; this phase does not change its authority/store requirements.

Next dependency: the project owner/security approver must obtain the operator evidence packet and authorize its review. No endpoint is queried, pinned, or integrated before that review.

## 6. Explicit non-actions

- No Netnod endpoint was queried or configured.
- No account, credential, certificate pin, key, secret, or trust root was created or changed.
- No runtime or CI code was modified.
- No Cloudflare namespace, KV, Durable Object, secret, or live state was changed.
- No Deno inspection or deployment.
- No Preview or Production deployment, Mainnet activation, signing, transaction submission, or funded Devnet lifecycle.
- No merge; PR #133 remains Open / Draft / Unmerged.
