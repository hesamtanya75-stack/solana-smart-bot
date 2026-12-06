# Solana Smart Bot — iOS foundation

This is a native SwiftUI iOS client foundation, not a web-view wrapper.

## Current scope

- Password login and the existing optional TOTP/backup-code challenge.
- Session token stored in the iOS Keychain with device-only accessibility.
- Read-only Paper Trading summary from the authenticated `GET /api/state` endpoint.
- Server logout through `POST /api/logout`.
- HTTPS-only API origin validation.
- No wallet private keys, seed phrases, signing, transaction submission, swap execution, Mainnet controls, or Paper Trading state mutation.

The initial native screen is intentionally read-only. It does not expose the web dashboard's state-writing or automation controls.

## Configure the API origin

Set the Xcode build setting `SOLANA_BOT_API_BASE_URL` to the approved HTTPS origin for the intended Worker environment. The value must be an origin only, for example `https://worker.example.com`; paths, query strings, fragments, and non-HTTPS URLs are rejected.

The repository does not currently establish a verified production API hostname, so the setting is deliberately blank. The app fails closed until an operator supplies the correct origin. Do not put passwords, tokens, RPC credentials, or other secrets in build settings.

## Build locally

Open `SolanaSmartBot.xcodeproj` in Xcode on macOS, set the API origin in the target's Build Settings, select an iOS Simulator, and build the `SolanaSmartBot` scheme.

An App Store release is not ready yet. Remaining release work includes simulator/device validation, app icon and screenshots, privacy disclosures, accessibility/localization review, an approved production API origin, Apple Developer signing, and TestFlight/App Review. No archive is uploaded and no release is submitted by CI.

## Release readiness

Track the remaining App Store requirements in [APP_STORE_RELEASE_CHECKLIST.md](./APP_STORE_RELEASE_CHECKLIST.md). The checklist distinguishes verified client behavior from backend, Apple account, privacy, and physical-device items that still require confirmation.

- Draft App Store listing copy and screenshot plan: [APP_STORE_METADATA_DRAFT.md](./APP_STORE_METADATA_DRAFT.md). This is working copy only and must be reviewed before App Store Connect submission.
