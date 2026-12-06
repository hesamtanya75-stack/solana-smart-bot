# iOS App Store release checklist

This checklist is a release gate, not evidence that the app is ready to submit. Keep the iOS client read-only and fail-closed until each item is verified.

## Build and identity

- [ ] Confirm the final app name and trademark/brand usage.
- [ ] Confirm the bundle identifier is registered to the intended Apple Developer team. The current value, `com.solanasmartbot.ios`, is a placeholder until verified.
- [ ] Confirm the minimum supported iOS version and supported iPhone/iPad layouts.
- [ ] Add the final AppIcon asset catalog and verify all required icon renditions.
- [ ] Capture current screenshots from the actual release build on supported device sizes.
- [ ] Verify version and build numbers for the intended TestFlight release.

## API and security

- [ ] Obtain explicit approval for the exact HTTPS API origin and environment. Do not guess a hostname or use a production endpoint before approval.
- [ ] Verify the API origin is configured only in the intended release configuration; never add credentials or tokens to build settings.
- [ ] Test login, MFA/TOTP, backup-code behavior, expired sessions, network failures, logout, and re-login on simulator and physical devices.
- [ ] Verify session tokens remain device-only in Keychain and authenticated responses/cookies are not persisted.
- [ ] Review transport security, server-side session expiry/revocation, rate limits, and server logging/retention.
- [ ] Confirm the app exposes no wallet key import, signing, transaction submission, swaps, Mainnet controls, or Paper Trading state mutation.
- [ ] Do not enable signing, archive distribution, upload, or deployment as part of CI until separately authorized.

## Privacy and App Store disclosures

- [ ] Document the actual data flow for password authentication, MFA challenges, session tokens, and the Paper Trading summary.
- [ ] Confirm what the Worker and any hosting/observability providers log, retain, and share; do not infer this from the iOS client alone.
- [ ] Publish a privacy policy that accurately describes server processing, retention, deletion/contact methods, and any third-party processors.
- [ ] Complete App Store Connect privacy answers from verified backend behavior and Apple's current definitions.
- [ ] Decide whether account deletion is required and implement/verify an in-app path if applicable to the account model.
- [ ] Confirm age rating, export-compliance answers, content rights, support URL, and privacy-policy URL.

## Product quality and review

- [ ] Test VoiceOver, Dynamic Type, contrast, keyboard behavior, error states, and localization.
- [ ] Verify all visible values are clearly labeled as simulated Paper Trading data, not wallet funds or live performance.
- [ ] Prepare App Store description, keywords, support information, and review notes.
- [ ] Provide Apple Review with a working review account and MFA instructions through the approved secure process, if required.
- [ ] Run a TestFlight build and complete internal acceptance testing before any public submission.

## Current known blockers

- API origin is intentionally blank and must remain blank until the approved endpoint is confirmed.
- Bundle identifier ownership/team registration has not been verified.
- Final app icon, screenshots, privacy policy, and App Store Connect disclosures are not yet complete.
- Physical-device testing, Apple Developer signing, TestFlight, and App Review have not been completed.

## Safety constraints

- Keep all related pull requests open and in Draft.
- Do not merge, production deploy, enable Mainnet trading/signing/submission, or change Cloudflare resources, secrets, KV, Durable Objects, or live state.
