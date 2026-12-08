# iOS App Store release checklist

This checklist is a release gate, not evidence that the app is ready to submit. Keep the iOS client read-only and fail-closed until each item is verified.

## Build and CI verification

- [x] Swift core unit tests passed on commit `909b70771d4674e2835eb868970baecab87aa2fb`.
- [x] iOS Simulator Debug build passed without signing on the same commit.
- [x] iOS Simulator Release build passed without signing on the same commit.
- [x] iOS device SDK Release build passed without signing on the same commit.
- [x] GitHub Actions run [#63](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47591444446) completed successfully for that exact commit.
- [x] Swift core unit tests passed on commit `d0706156cf2b5625b1506a29bd776cf51f08f27a`.
- [x] iOS Simulator Debug build passed without signing on the same commit.
- [x] iOS Simulator Release build passed without signing on the same commit.
- [x] iOS device SDK Release build passed without signing on the same commit.
- [x] GitHub Actions PR run [#70](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47591808821) completed successfully for that exact commit.
- [x] Swift core unit tests passed on commit `95863edc57d7f23a2f275acaf70c92189bc98dbd`.
- [x] iOS Simulator Debug and Release builds passed without signing on that commit.
- [x] iOS device SDK Release build passed without signing on that commit.
- [x] GitHub Actions PR run [#72](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47591914807) completed successfully for that exact commit.
- [x] Add Dynamic Type scaling for the login mark and dashboard metric values; group summary/status cards for VoiceOver reading (manual accessibility validation remains pending).
- [ ] Physical-device validation, Apple signing, archive, and TestFlight remain separate release gates and have not been performed.

## Latest verified source configuration

- The current Xcode project configuration targets iOS 17.0 and the universal iPhone/iPad device family. Info.plist enables portrait and both landscape orientations on iPhone, plus portrait-upside-down on iPad. Confirm these technical settings match the product's intended minimum OS and device/orientation support before release.
- The current project bundle identifier is `com.solanasmartbot.ios`; Apple Developer team ownership and registration remain unverified.
- [x] Exact-head Worker State Tests passed for commit `63f3cbe8b7b887842d41c00e024c90323611c21e` (run [#47593092785](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47593092785)).
- [x] Exact-head Live Order Policy Tests passed for commit `63f3cbe8b7b887842d41c00e024c90323611c21e` (run [#47593092772](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47593092772)).
- [x] Exact-head iOS Build Validation passed for commit `63f3cbe8b7b887842d41c00e024c90323611c21e` (run [#47593092827](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47593092827)).
- [x] Exact-head Worker State Tests passed for commit `38473c8fb94c71cd2fb5d3fb9633f0ce17f88ee0` (run [#47593340263](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47593340263)).
- [x] Exact-head Live Order Policy Tests passed for commit `38473c8fb94c71cd2fb5d3fb9633f0ce17f88ee0` (run [#47593340505](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47593340505)).
- [x] Exact-head iOS Build Validation passed for commit `38473c8fb94c71cd2fb5d3fb9633f0ce17f88ee0` (run [#47593340278](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47593340278)); Swift unit tests, Simulator Debug/Release, and device SDK Release all passed without signing.
- [x] Exact-head iOS Build Validation passed for commit `43376b6b56504229ffcebfbf7e340f0a09693f3b` (run [#82](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47593504618)); Swift core unit tests, Simulator Debug/Release, and device SDK Release all passed without signing.
- [ ] Re-run applicable exact-head CI after this checklist update; the successful runs above validate commit `38473c8fb94c71cd2fb5d3fb9633f0ce17f88ee0`, not the new documentation commit.

## Build and identity

- [ ] Confirm the final app name and trademark/brand usage.
- [ ] Confirm the bundle identifier is registered to the intended Apple Developer team. The current value, `com.solanasmartbot.ios`, is a placeholder until verified.
- [ ] Confirm the minimum supported iOS version and supported iPhone/iPad layouts.
- [x] Export a 1024×1024 PNG and integrate it into `Assets.xcassets/AppIcon.appiconset`, wired to the Xcode `AppIcon` build setting. Product/brand approval of the artwork is still pending.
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

- [ ] Reconcile `PRIVACY_POLICY_DRAFT.md` with the actual backend login, MFA, session, state, and logout handlers.
- [ ] Confirm what the Worker and any hosting/observability providers log, retain, and share; do not infer this from the iOS client alone.
- [ ] Complete and approve a public privacy policy covering collection, use, sharing, retention, deletion/contact methods, and third-party processors.
- [ ] Publish the approved privacy policy at a stable public HTTPS URL.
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
- The 1024×1024 PNG app icon is integrated into the Xcode asset catalog; final product/brand approval and visual review are still pending. The privacy-policy draft still needs backend/legal verification and public publication.
- Screenshots, App Store Connect privacy disclosures, physical-device testing, Apple Developer signing, TestFlight, and App Review have not been completed.

## Safety constraints

- Keep all related pull requests open and in Draft.
- Do not merge, production deploy, enable Mainnet trading/signing/submission, or change Cloudflare resources, secrets, KV, Durable Objects, or live state.


## Exact-head verification — PR #134

- [x] PR #134 head `c51f3ef5f0e2f519ba90051e9f64e31dc0da0e39` is Open and Draft; it is not merged.
- [x] iOS Build Validation run [#47593736595](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47593736595) passed on that exact head: Swift core unit tests, Simulator Debug/Release builds, and device SDK Release build all succeeded without signing.
- [x] Live Order Policy Tests run [#47593736618](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47593736618) passed on that exact head.
- [x] Worker state initialization tests run [#47593736650](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47593736650) passed on that exact head.
- [x] Stacked PR #133 head `2bfda1226783d67178dc92d50d0905a2147eac5a` is Open and Draft; its seven pull-request workflows completed successfully: Agave Historical Replay Evidence Tests, Cloudflare Worker Preview, Worker state initialization tests, Live Order Reconciliation Tests, Live Order Policy Tests, Manual funded Devnet lifecycle, and Live Order Execution Simulation Tests. In the manual workflow, explicit confirmation and funded lifecycle jobs were skipped; no funded lifecycle ran. Worker build validation was non-deploying.
- [ ] The external Deno deployment status check currently reports failure on both PR heads. It is separate from GitHub Actions CI and is not counted as a test result; no deployment was attempted by this verification.
- [ ] Re-run applicable exact-head CI after this checklist documentation commit; the successful runs above validate the pre-update PR #134 head, not the new documentation commit.


## Latest stacked-branch synchronization and metadata preflight

- [x] PR #133 remains Open/Draft/unmerged at `2bfda1226783d67178dc92d50d0905a2147eac5a`; all seven GitHub Actions pull-request workflows on that exact SHA completed successfully. The Manual funded Devnet workflow completed with explicit-confirmation and funded-lifecycle jobs skipped; no funded lifecycle was run.
- [x] PR #134 was synchronized with the latest PR #133 head using a two-parent branch synchronization commit. No pull request was merged. Synchronization commit: `3a9379ff33c6256528f800cf7513451f57028f4d`.
- [x] Verified PR #134 base is `security/settlement-proof-ledger-enforcement` at `2bfda1226783d67178dc92d50d0905a2147eac5a`; compare reports PR #134 is ahead by its iOS changes and behind by zero commits.
- [x] Updated App Store keyword draft to avoid repeating words already in the app name/subtitle. Current draft preflight: name 16/30 characters; subtitle 23/30; promotional text 65/170; description 949/4,000; keywords 54/100 ASCII bytes. Re-check in App Store Connect before submission.
- [ ] Current PR #134 head after metadata updates: `beec014f26139420beb7b1d4400b4dd28f93d576`. Exact-head iOS CI and relevant PR workflows must complete successfully before this head is considered validated. Older SHA results do not count.
- [ ] External Deno deployment status remains a separate failed status check; no deployment was attempted and it is not a GitHub Actions test result.
- [ ] Privacy policy remains a draft pending operator/legal verification, processor inventory, actual retention/deletion practices, and publication at a public HTTPS URL.
- [ ] App icon is integrated as a 1024×1024 universal asset according to the asset catalog; final visual/brand approval remains pending. Store screenshots have not been captured from a final tested build.
- [ ] Physical-device testing, Apple signing/provisioning, archive, TestFlight, and App Store submission remain unperformed and require separate explicit approval.


## Latest exact-head verification — PR #134 (2026-12-06)

Source head reviewed: `ecd8f2a1ba1f7835c6f045814111082cf0d29abb`. The following GitHub Actions results are for that exact source SHA:

- [x] Worker State Initialization Tests passed (run [#47595794934](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47595794934)); regression tests, helper syntax checks, and Wrangler Worker/Durable Object dry-run build all succeeded.
- [x] Live Order Policy Tests passed (run [#47595794926](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47595794926)).
- [ ] iOS Build Validation run [#47595794920](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47595794920) was queued at the time of this review. Do not mark Swift tests, Simulator Debug/Release, or device SDK Release as passed for this SHA until the job actually completes.
- [x] Pending TOTP expiry and malformed-timestamp cleanup added with regression tests; active TOTP credentials and unrelated profile fields are preserved.
- [x] Account deletion remains blocked by the current shared profile and singleton Paper Trading state model. See [ACCOUNT_DELETION_DESIGN.md](./ACCOUNT_DELETION_DESIGN.md). This is a design gate only; no deletion endpoint or destructive operation was added.
- [ ] Privacy policy, provider/retention inventory, support contact, legal review, and public HTTPS publication remain outstanding.
- [ ] Physical-device validation, Apple Developer team verification, signing, archive, TestFlight, screenshots from a tested build, and App Store submission remain outstanding.

The current PR head has moved since the above CI runs. Re-run and record CI only against the exact resulting head SHA after this documentation update. Earlier SHA results must not be reused as evidence for a later commit.

## Exact-head verification — PR #134 head f84fe593df65e995c294e3d6c3f754cd2a0d7392

- [x] iOS Build Validation run [#47596315024](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47596315024) passed on this exact SHA: Swift core unit tests, iOS Simulator Debug and Release builds, and iOS device SDK Release build all succeeded with code signing disabled.
- [x] Worker State Initialization Tests run [#47596315042](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47596315042) passed on this exact SHA.
- [x] Live Order Policy Tests run [#47596315021](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47596315021) passed on this exact SHA.
- [ ] The separate external Deno deployment status context reported failure. It is not a GitHub Actions test workflow and is not counted as CI test evidence; no deployment was attempted.
- [x] iPhone landscape and iPad landscape/upside-down orientation declarations were added in Info.plist; the exact-head iOS build passed.
- [ ] Physical-device validation, screenshots from a tested build, privacy-policy approval/publication, account-deletion implementation/verification, Apple signing/provisioning, archive, TestFlight, and App Store submission remain outstanding.
- [ ] Re-run exact-head CI after this checklist-only commit; the results above validate the prior SHA, not the resulting documentation commit.

No merge, deployment, signing, archive, TestFlight, App Store submission, Cloudflare resource/state change, or Mainnet capability change was performed.

## Latest exact-head verification — PR #134 (2026-12-06, login/MFA hardening)

- [x] Login handling now requires exactly one non-empty next step: an MFA challenge or a session token. Missing, empty, or simultaneous values fail closed in SessionStore.swift.
- [x] Regression tests cover login responses with neither value and with both values; neither case authenticates or stores a Keychain token.
- [x] MFA regression test asserts no session token is stored before MFA verification succeeds.
- [x] Exact-head iOS Build Validation passed on e8c9b8fe62bc6bb12893bd2b8f5212b266b1ded4 (run [#47596945347](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47596945347)): Swift core tests, Simulator Debug/Release, and device SDK Release all passed with signing disabled.
- [x] Exact-head Worker State Initialization Tests passed on the same SHA (run [#47596945362](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47596945362)).
- [x] Exact-head Live Order Policy Tests passed on the same SHA (run [#47596945361](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47596945361)).
- [ ] The separate external Deno deployment status context remains failed; it is not a GitHub Actions test workflow and no deployment was attempted.
- [ ] Re-run applicable exact-head CI after this checklist update. The results above certify e8c9b8fe62bc6bb12893bd2b8f5212b266b1ded4, not the new documentation commit.
- [ ] Privacy policy/operator/provider verification and publication, account ownership/deletion model, physical-device tests, screenshots from a tested build, Apple Developer team/bundle registration, signing, archive, TestFlight, and App Store submission remain outstanding.

PR #134 remains Open/Draft/unmerged. No merge, production deployment, signing, archive, TestFlight, App Store submission, Cloudflare/KV/Durable Object/secret/live-state mutation, or Mainnet trading/signing/submission was performed.


## Exact-head verification — PR #134 (2026-12-06, privacy draft update)

Verified source head: `eb321e66a132095dab81d9e80f963b612e3a08e7`. All three GitHub Actions workflows below completed successfully on that exact SHA:

- [x] iOS Build Validation run [#47597654434](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47597654434): Swift core unit tests, Simulator Debug/Release builds, and device SDK Release build passed with code signing disabled.
- [x] Worker State Initialization Tests run [#47597654380](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47597654380): Worker state regression tests, helper syntax checks, and Wrangler Worker/Durable Object build validation passed.
- [x] Live Order Policy Tests run [#47597654454](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47597654454): fail-closed order policy tests and non-deploying Wrangler configuration dry run passed.
- [ ] This checklist documentation update creates a new commit. Re-run applicable exact-head CI against the resulting SHA; the results above validate `eb321e66a132095dab81d9e80f963b612e3a08e7` only.
- [ ] Privacy policy operator/legal verification and public publication, account ownership/deletion design, physical-device validation, screenshots from a tested build, Apple Developer team/bundle registration, signing, archive, TestFlight, and App Store submission remain outstanding.

PR #134 remains Open/Draft/unmerged. No merge, production deployment, Apple signing/archive/TestFlight/App Store submission, Cloudflare resource/state change, or Mainnet trading/signing/submission was performed.


## Exact-head verification — PR #134 (2026-12-06, release checklist update)

Verified source head: `0084b80e3e17e8401fd13575ea593f9eb897779a`.

- [x] iOS Build Validation run [#47597915098](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47597915098) completed successfully on this exact SHA.
- [x] Swift core unit tests passed.
- [x] iOS Simulator Debug build passed without signing.
- [x] iOS Simulator Release build passed without signing.
- [x] iOS device SDK Release build passed without signing.
- [ ] This checklist update creates a new commit; applicable exact-head CI must run against the resulting SHA. The results above validate `0084b80e3e17e8401fd13575ea593f9eb897779a` only.
- [ ] The separate external Deno deployment status context reports failure. It is not a GitHub Actions test result; no deployment was attempted.
- [ ] Privacy policy operator/legal verification and publication, account ownership/deletion design, physical-device validation, tested-build screenshots, Apple Developer team/bundle registration, signing, archive, TestFlight, and App Store submission remain outstanding.

PR #134 remains Open/Draft/unmerged. No merge, production deployment, Apple signing/archive/TestFlight/App Store submission, Cloudflare resource/state change, or Mainnet trading/signing/submission was performed.


## Exact-head verification — PR #134 (2026-12-06, checklist evidence update)

Verified source head: `8cf9d63a899bfcf8ce0448f46c1b0d9a95e3c3c1`.

- [x] iOS Build Validation run [#47598068393](https://github.com/hesamtanya75-stack/solana-smart-bot/actions/runs/47598068393) completed successfully on this exact SHA.
- [x] Swift core unit tests passed.
- [x] iOS Simulator Debug build passed without signing.
- [x] iOS Simulator Release build passed without signing.
- [x] iOS device SDK Release build passed without signing.
- [ ] This checklist-only update creates a new commit; applicable CI must run against the resulting SHA. The results above validate `8cf9d63a899bfcf8ce0448f46c1b0d9a95e3c3c1` only.
- [ ] The external Deno deployment status context reports failure separately; it is not a GitHub Actions test and no deployment was attempted.
- [ ] Physical-device execution, approved privacy-policy publication, account deletion workflow/design, tested-build screenshots, Apple Developer team/bundle verification, signing, archive, TestFlight, and App Store submission remain outstanding.

PR #134 remains Open/Draft/unmerged. No merge, production deployment, Apple signing/archive/TestFlight/App Store submission, Cloudflare resource/state change, or Mainnet trading/signing/submission was performed.


## Login response fail-closed hardening — 2026-12-08

- [x] The iOS client now accepts exactly one login next step: a non-empty session token when MFA is not required, or a non-empty MFA challenge when MFA is explicitly required.
- [x] Contradictory token/challenge combinations, missing next steps, blank challenge IDs, and malformed MFA flags are rejected.
- [x] Swift regression tests cover valid password/MFA responses and malformed or contradictory response envelopes.
- [ ] Re-run iOS Build Validation and applicable PR workflows against the final commit containing both the parser change and its regression tests. Earlier successful runs do not validate this change.
- [ ] Physical-device testing, approved API origin, privacy/legal verification, Apple signing, archive, TestFlight, and App Store submission remain separate release gates.
