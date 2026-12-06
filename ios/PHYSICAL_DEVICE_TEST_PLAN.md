# Physical-device validation plan

Status: prepared, not executed. This plan does not authorize Apple code signing, device provisioning, archive creation, TestFlight, App Store upload, production API access, or any backend/state changes.

## Entry gates — require explicit approval

- [ ] Obtain explicit approval before enabling Apple code signing or provisioning a physical device.
- [ ] Confirm the intended test device model, iOS version, and device owner consent.
- [ ] Confirm the app bundle identifier and Apple Developer team ownership.
- [ ] Approve the exact HTTPS API origin and environment for testing. Keep the API origin blank until approved; do not guess a hostname.
- [ ] Use a dedicated non-production test account with synthetic Paper Trading data.
- [ ] Confirm MFA test procedure and a safe way to handle test credentials; never place passwords, TOTP seeds, backup codes, or session tokens in logs, screenshots, or issue comments.
- [ ] Confirm backend test data can be reset using an already-approved process; do not modify live state or run migrations.

## Device and installation record

Record only after approval and execution:

| Field | Result |
| --- | --- |
| Device model | Pending |
| iOS version | Pending |
| App version / build | Pending |
| Bundle identifier | Pending |
| API environment / approved origin | Pending |
| Test account alias (non-identifying) | Pending |
| Tester and test date | Pending |

## Functional test cases

- [ ] Fresh install launches without crashing and presents the sign-in screen.
- [ ] Invalid HTTPS origin, blank origin, non-HTTPS origin, URL path, query, and fragment fail closed without sending credentials.
- [ ] Valid sign-in succeeds against the approved test environment.
- [ ] Invalid credentials show a safe error and do not expose response bodies or secrets.
- [ ] MFA challenge appears when required; valid TOTP and backup-code flows work without persisting codes.
- [ ] Incorrect or expired MFA challenge is rejected safely.
- [ ] Successful authentication stores only the short-lived session token in device-only Keychain storage; password and MFA code are not persisted.
- [ ] Paper Trading summary loads and displays simulated balance, trade count, automation status, paused status, and timestamp only when supplied.
- [ ] UI clearly labels all figures as simulated Paper Trading data, not wallet funds or live performance.
- [ ] Refresh is read-only and does not mutate Paper Trading state.
- [ ] Offline, timeout, server error, malformed response, and unauthorized response states fail safely without showing stale data as current.
- [ ] Expired/revoked session returns to sign-in and removes the local session token.
- [ ] Sign-out attempts server logout, clears the local token even if the network is unavailable, and re-login works.
- [ ] No wallet import, seed phrase/private-key field, signing, swap, transaction submission, Mainnet control, or state mutation path is present.
- [ ] VoiceOver, Dynamic Type, contrast, keyboard navigation, and supported portrait layouts are usable.
- [ ] No credentials, session tokens, personal account details, or wallet identifiers appear in app logs, crash output, or screenshots.

## Evidence and exit criteria

- [ ] Record pass/fail per test case, app/device versions, and sanitized error details.
- [ ] Capture screenshots only from the approved test account with synthetic data; inspect them for personal or secret information before retention.
- [ ] File defects with reproduction steps and sanitized evidence; do not attach secrets or raw authentication responses.
- [ ] Repeat relevant simulator tests after fixes and verify CI against the exact resulting commit SHA.
- [ ] Obtain a separate explicit decision before any archive, distribution signing, TestFlight upload, or App Store submission.

## Current execution status

All test cases remain pending. The current GitHub Actions validation builds simulator and device SDK targets without signing; it is not physical-device execution. No Apple signing, provisioning, archive, TestFlight, or App Store submission has been performed.
