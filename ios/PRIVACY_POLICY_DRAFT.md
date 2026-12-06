# Privacy Policy — Draft for Review

> **NOT PUBLISHED — NOT APPROVED FOR APP STORE SUBMISSION.** This working draft describes the iOS client behavior visible in this repository only. It must be reconciled with the production service, hosting/observability providers, legal entity, and actual retention/deletion practices before publication. Replace every bracketed placeholder.

**Effective date:** [DATE]  
**Service operator:** [LEGAL ENTITY / DEVELOPER NAME]  
**Privacy contact:** [PRIVACY CONTACT EMAIL]  
**Public policy URL:** [HTTPS URL TO BE PUBLISHED]

## 1. Scope and service

Solana Smart Bot for iOS is a native client for viewing simulated Paper Trading information. The current iOS client is designed to display a read-only summary. It does not provide wallet-key storage, transaction signing, swap execution, transaction submission, or Mainnet trading controls.

This notice covers the iOS app. The service operator must add any other products, websites, or integrations that share the same account or backend data.

## 2. Information processed

Based on the current iOS implementation, the app sends the following information to the configured service:

- **Account credentials:** the password entered at sign-in is sent to the service over HTTPS for authentication. The iOS client does not intentionally save the password.
- **Multi-factor authentication data:** an authenticator or backup code entered by the user is sent to the service to complete an MFA challenge.
- **Session credential:** after successful authentication, the service returns a short-lived session token. The app stores that token in the iOS Keychain using device-only, when-unlocked accessibility and sends it as a Bearer credential for authenticated requests. The app attempts to remove the token from Keychain when an unauthorized session is detected or the user signs out. If local Keychain deletion fails, the app reports that failure rather than claiming the credential was removed. The app also attempts server-side revocation during sign-out, but the server may not confirm revocation if the network request fails.
- **Paper Trading summary:** the app requests the authenticated `GET /api/state/summary` endpoint and receives only the simulated balance, aggregate trade count, automation status, paused status, and optional update timestamp. Trade rows, scanned/deferred token identifiers, and scan reports are not transferred to the iOS client by this endpoint.

The app's current source configures an ephemeral network session, disables its URL cache and cookie storage, and requests that responses not be cached. These client settings do not establish what the service or its infrastructure logs or retains.

## 2A. Additional backend data identified in source review — verification required

A repository review of the Worker source identified additional categories that the service operator must verify against the deployed configuration and actual operations before publication:

- **Account profile data:** the backend profile record can contain an email address, phone number, their verification flags, and whether TOTP is enabled.
- **Authentication and MFA records:** the backend stores session records containing an expiry time and authentication-version value. The current Worker source sets a seven-day session expiry; sessions may be revoked earlier or invalidated by an authentication-version change. MFA challenge records contain a creation time and attempt count, with a five-minute challenge expiry. The MFA configuration record can contain a TOTP secret and a backup-code hash. The profile can also temporarily contain a pending TOTP setup secret and creation timestamp while a user enrolls an authenticator. The reviewed Worker accepts confirmation only within a ten-minute window. If an expired setup is submitted for confirmation, it attempts to remove only those pending setup fields; no independent background expiry job was found in the reviewed route.
- **Security/rate-limit metadata:** the current Worker source uses the connecting IP address in legacy login/TOTP failure-counter key names in the backend state store. Separate authentication rate-limit requests use a SHA-256 hash of the connecting IP address. This means both IP-address-derived key material and hashed IP metadata are processed; the operator must confirm deployed behavior, access, and retention.
- **Paper Trading information:** the backend state can contain simulated balance, trades, automation and pause flags, scanned/deferred token identifiers, scan reports, and timestamps. The iOS client currently requests a read-only summary, but the backend stores a broader Paper Trading state.
- **Storage implementation in source:** the Worker source uses a key-value binding for sessions, profile and related authentication/security records, and a Durable Object coordinator for Paper Trading state. This describes source-level architecture only; confirm the deployed environment and all processors before publication.

These source observations do not establish production logging, analytics, crash reporting, third-party disclosures, geographic storage, or actual retention/deletion behavior. Those items remain unverified and must not be guessed.

## 3. Purposes of processing

The above information is used to authenticate the account, complete MFA, maintain and revoke the app session, retrieve the requested Paper Trading summary, protect the service, and provide support where applicable.

The service operator must confirm whether information is also used for analytics, fraud prevention, security monitoring, service improvement, legal compliance, or any other purpose, and update this notice accordingly.

## 4. Sharing and service providers

The iOS source alone does not establish which backend, hosting, infrastructure, monitoring, or support providers receive or process account information, request metadata, or Paper Trading data.

**Before publication, list each relevant service provider and its role, identify any disclosures or transfers, and confirm that appropriate contractual and privacy protections apply.** Do not publish a claim that data is never shared until this review is complete.

## 5. Retention and deletion

The app stores the session token locally in the device Keychain until logout, an unauthorized-session response, or another token-removal event. The client does not determine how long the backend retains account records, authentication events, MFA records, Paper Trading data, IP addresses, or infrastructure logs.

The ten-minute confirmation window is not, by itself, a guaranteed ten-minute physical deletion deadline for pending setup material. The operator must verify actual cleanup behavior and retention in the deployed environment before publication.

**The service operator must specify actual retention periods or criteria, the account-deletion process, what data is deleted or retained after a request, and any legally required exceptions.**

To request access, correction, or deletion, contact: [PRIVACY CONTACT EMAIL OR VERIFIED REQUEST URL]. This contact and process must be operational before publication.

## 6. Security

The app requires an HTTPS API origin, rejects HTTP redirects, uses an ephemeral URL session, avoids persistent URL caching/cookies, and stores the session token in the device-only Keychain. No security measure is perfect. The service operator must separately document backend access controls, encryption, monitoring, incident response, and retention safeguards.

## 7. Children

[CONFIRM THE SERVICE'S MINIMUM AGE AND WHETHER THE SERVICE IS DIRECTED TO CHILDREN. DO NOT PUBLISH UNTIL REVIEWED.]

## 8. International processing

[IDENTIFY COUNTRIES/REGIONS WHERE THE OPERATOR AND PROCESSORS STORE OR ACCESS PERSONAL INFORMATION, AND DESCRIBE APPLICABLE TRANSFER SAFEGUARDS.]

## 9. Changes to this notice

The operator may update this notice when the app or service changes. The published version should show its effective date and explain material changes where required.

## 10. Contact

[LEGAL ENTITY / DEVELOPER NAME]  
[POSTAL ADDRESS, IF REQUIRED]  
[PRIVACY CONTACT EMAIL]

---

## Release gate — remove this section from the public version

- [ ] Confirm the legal operator, contact details, effective date, and public HTTPS URL.
- [x] Review repository source for backend login, MFA, session, state, and logout handlers; production behavior and deployment configuration still require operator verification.
- [ ] Inventory hosting, infrastructure, observability, analytics, crash-reporting, and support processors.
- [ ] Confirm actual IP/request logging, data categories, purposes, retention, deletion, and international transfers against deployed settings and provider contracts.
- [ ] Confirm account deletion/access/correction mechanisms and response times.
- [ ] Complete Apple's App Privacy answers from verified practices across the app and all third-party partners.
- [ ] Obtain legal/privacy review and publish the final notice before App Store submission.

Apple requires a public privacy policy URL and accurate App Privacy disclosures; the policy must explain collection, use, sharing, retention, and deletion practices. This draft is not a substitute for that verification.
