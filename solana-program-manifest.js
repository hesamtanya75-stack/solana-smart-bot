// Immutable, fail-closed program and instruction trust root for V29.
//
// No production programs or instruction variants have been independently
// reviewed yet. Keep this manifest empty until canonical ABI, deployment
// identity, upgrade authority, account schema, ALT, and CPI evidence is signed
// off in review. Caller-supplied program IDs and Jupiter labels are never
// authority for this module.
const ENTRIES = Object.freeze([]);

const MANIFEST = Object.freeze({
  schemaVersion: 1,
  status: "blocked-no-reviewed-programs",
  entries: ENTRIES
});

const SHA256 = /^[a-f0-9]{64}$/;
const DISCRIMINATOR = /^(?:[a-f0-9]{2}){1,16}$/;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validIdentity(identity) {
  return isRecord(identity) &&
    identity.cluster === "mainnet-beta" &&
    typeof identity.programId === "string" &&
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(identity.programId) &&
    typeof identity.programDataAddress === "string" &&
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(identity.programDataAddress) &&
    typeof identity.loaderProgramId === "string" &&
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(identity.loaderProgramId) &&
    typeof identity.deployedProgramDataSha256 === "string" &&
    SHA256.test(identity.deployedProgramDataSha256) &&
    typeof identity.idlSha256 === "string" &&
    SHA256.test(identity.idlSha256) &&
    typeof identity.instructionDiscriminatorHex === "string" &&
    DISCRIMINATOR.test(identity.instructionDiscriminatorHex) &&
    typeof identity.accountSchemaSha256 === "string" &&
    SHA256.test(identity.accountSchemaSha256) &&
    (identity.upgradeAuthority === null ||
      (typeof identity.upgradeAuthority === "string" &&
       /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(identity.upgradeAuthority)));
}

/**
 * Returns metadata only; the frozen empty entries array is the intentional
 * production state until an independently reviewed manifest is approved.
 */
export function getProgramManifestStatus() {
  return Object.freeze({
    schemaVersion: MANIFEST.schemaVersion,
    status: MANIFEST.status,
    programCount: MANIFEST.entries.length,
    instructionVariantCount: MANIFEST.entries.reduce(
      (total, entry) => total + entry.instructions.length, 0
    ),
    executionAuthorization: false
  });
}

/**
 * Exact identity matching is necessary but not sufficient for transaction
 * authorization. This gate remains false for every identity while the
 * reviewed manifest is empty. The caller cannot supply or extend the manifest.
 */
export function isApprovedProgramInstruction(identity) {
  if (!validIdentity(identity)) return false;
  return MANIFEST.entries.some(entry =>
    entry.cluster === identity.cluster &&
    entry.programId === identity.programId &&
    entry.programDataAddress === identity.programDataAddress &&
    entry.loaderProgramId === identity.loaderProgramId &&
    entry.deployedProgramDataSha256 === identity.deployedProgramDataSha256 &&
    entry.idlSha256 === identity.idlSha256 &&
    entry.upgradeAuthority === identity.upgradeAuthority &&
    entry.instructions.some(instruction =>
      instruction.discriminatorHex === identity.instructionDiscriminatorHex &&
      instruction.accountSchemaSha256 === identity.accountSchemaSha256
    )
  );
}

/**
 * All-or-nothing transaction gate for a future trusted instruction decoder.
 * Input must be the complete, independently derived instruction identity list.
 * Empty, oversized, malformed, sparse, or partially unknown lists are rejected.
 * This module deliberately has no caller-supplied allowlist override.
 */
export function isApprovedInstructionSet(identities) {
  if (!Array.isArray(identities) ||
      identities.length < 1 ||
      identities.length > 64) return false;
  for (let index = 0; index < identities.length; index += 1) {
    // Array.prototype.every skips sparse slots. Require an own, present
    // identity at every index so a sparse instruction set cannot pass vacuously.
    if (!Object.prototype.hasOwnProperty.call(identities, index) ||
        !isApprovedProgramInstruction(identities[index])) {
      return false;
    }
  }
  return true;
}
