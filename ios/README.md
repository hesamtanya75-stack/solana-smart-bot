# Solana Smart Bot — iOS foundation

This is a native SwiftUI iOS client foundation, not a web-view wrapper.

## Current scope

- Password login and the existing optional TOTP/backup-code challenge.
- Session token stored in the iOS Keychain with device-only accessibility.
- Data-minimized read-only Paper Trading summary from the authenticated `GET /api/state/summary` endpoint; trade rows and token-scan details are not transferred to the iOS client.
- Server logout through `POST /api/logout`.
- HTTPS-only API origin validation.
- No wallet private keys, seed phrases, signing, transaction submission, swap execution, Mainnet controls, or Paper Trading state mutation.

The initial native screen is intentionally read-only. It does not expose the web dashboard's state-writing or automation controls.

## Configure the API origin

Set the Xcode build setting `SOLANA_BOT_API_BASE_URL` to the approved HTTPS origin for the intended Worker environment. The value must be an origin only, for example `https://worker.example.com`; paths, query strings, fragments, and non-HTTPS URLs are rejected.

The repository does not currently establish a verified production API hostname, so the setting is deliberately blank. The app fails closed until an operator supplies the correct origin. Do not put passwords, tokens, RPC credentials, or other secrets in build settings.

## Build locally

Open `SolanaSmartBot.xcodeproj` in Xcode on macOS, set the API origin in the target's Build Settings, select an iOS Simulator, and build the `SolanaSmartBot` scheme.

An App Store release is not ready yet. Remaining release work includes simulator/device validation, final app icon product/brand approval, visual review, and screenshots, privacy disclosures, accessibility/localization review, an approved production API origin, Apple Developer signing, and TestFlight/App Review. No archive is uploaded and no release is submitted by CI.

## Release readiness

- [APP_STORE_RELEASE_CHECKLIST.md](./APP_STORE_RELEASE_CHECKLIST.md) tracks release gates and known blockers.
- [ACCOUNT_DELETION_DESIGN.md](./ACCOUNT_DELETION_DESIGN.md) documents the current shared-data ownership blocker and a non-destructive deletion lifecycle; no deletion endpoint is implemented.
- [PHYSICAL_DEVICE_TEST_PLAN.md](./PHYSICAL_DEVICE_TEST_PLAN.md) defines the gated physical-device test cases; execution requires separate explicit approval for signing and provisioning.
- [APP_STORE_METADATA_DRAFT.md](./APP_STORE_METADATA_DRAFT.md) contains working App Store listing copy and a screenshot plan; it is not approved for submission.
- [PRIVACY_POLICY_DRAFT.md](./PRIVACY_POLICY_DRAFT.md) is an internal draft only. It must be reconciled with verified backend/provider practices and approved before public publication.
- `SolanaSmartBot/Assets.xcassets/AppIcon.appiconset/AppIcon.png` is the integrated 1024×1024 App Store icon source and is wired to the Xcode `AppIcon` build setting. Product/brand approval and visual review are still pending.
- [Design/AppIcon-Concept.svg](./Design/AppIcon-Concept.svg) is the editable icon design concept; it should be treated as the artwork reference until the product owner approves the final icon.
