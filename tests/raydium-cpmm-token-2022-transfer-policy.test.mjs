import test from "node:test";
import assert from "node:assert/strict";
import { classifyRaydiumCpmmToken2022TransferPath } from "../raydium-cpmm-token-2022-transfer-policy.mjs";

const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

function input(overrides = {}) {
  return {
    tokenProgramId: TOKEN_2022_PROGRAM_ID,
    extensionTypes: [],
    defaultAccountState: null,
    pausableState: null,
    ...overrides
  };
}

test("classifies a Token-2022 mint with no transfer blockers as structurally compatible only", () => {
  const result = classifyRaydiumCpmmToken2022TransferPath(input());
  assert.equal(result.status, "raydium-token-2022-transfer-path-compatible-unverified");
  assert.equal(result.transferPathStructurallyCompatible, true);
  assert.deepEqual(result.blockers, []);
  assert.equal(result.stateEvidenceSource, "caller-supplied-unverified-claims");
  assert.equal(result.stateDependentExtensionClaimsMatchExpected, true);
  assert.equal(result.stateDependentExtensionsVerified, false);
  assert.equal(result.approved, false);
});

test("recognizes TransferFeeConfig as handled by Raydium while leaving fee semantics unverified", () => {
  const result = classifyRaydiumCpmmToken2022TransferPath(input({
    extensionTypes: [1]
  }));
  assert.equal(result.transferFeeConfigPresent, true);
  assert.equal(result.transferFeeHandledByRaydium, true);
  assert.equal(result.transferFeeEpochAndPayloadSemanticsVerified, false);
  assert.equal(result.transferPathStructurallyCompatible, true);
  assert.equal(result.approved, false);
});

test("fails closed for TransferHook because Raydium does not forward hook extra accounts", () => {
  const result = classifyRaydiumCpmmToken2022TransferPath(input({
    extensionTypes: [14]
  }));
  assert.equal(result.transferHookPresent, true);
  assert.equal(result.transferHookExtraAccountsForwarded, false);
  assert.deepEqual(result.blockers, ["transfer-hook-extra-accounts-not-forwarded"]);
  assert.equal(result.transferPathStructurallyCompatible, false);
  assert.equal(result.supportMintAssociatedDoesNotOverrideTransferBlockers, true);
});

test("fails closed for NonTransferable even if a protocol admission exception exists elsewhere", () => {
  const result = classifyRaydiumCpmmToken2022TransferPath(input({
    extensionTypes: [9]
  }));
  assert.equal(result.nonTransferable, true);
  assert.ok(result.blockers.includes("non-transferable-mint-cannot-swap"));
  assert.equal(result.approved, false);
});

test("requires default account state to be claimed Initialized without calling the claim verified", () => {
  const unknown = classifyRaydiumCpmmToken2022TransferPath(input({
    extensionTypes: [6]
  }));
  assert.deepEqual(unknown.blockers, ["default-account-state-not-proven-initialized"]);
  assert.equal(unknown.stateDependentExtensionClaimsMatchExpected, false);
  assert.equal(unknown.stateDependentExtensionsVerified, false);

  const frozen = classifyRaydiumCpmmToken2022TransferPath(input({
    extensionTypes: [6],
    defaultAccountState: "frozen"
  }));
  assert.equal(frozen.transferPathStructurallyCompatible, false);
  assert.equal(frozen.stateDependentExtensionClaimsMatchExpected, false);

  const initialized = classifyRaydiumCpmmToken2022TransferPath(input({
    extensionTypes: [6],
    defaultAccountState: "initialized"
  }));
  assert.equal(initialized.transferPathStructurallyCompatible, true);
  assert.equal(initialized.stateDependentExtensionClaimsMatchExpected, true);
  assert.equal(initialized.stateDependentExtensionsVerified, false);
});

test("requires Pausable mint to be claimed unpaused without treating the claim as verified", () => {
  const unknown = classifyRaydiumCpmmToken2022TransferPath(input({
    extensionTypes: [26]
  }));
  assert.deepEqual(unknown.blockers, ["pausable-mint-not-proven-unpaused"]);
  assert.equal(unknown.stateDependentExtensionClaimsMatchExpected, false);
  assert.equal(unknown.stateDependentExtensionsVerified, false);

  const paused = classifyRaydiumCpmmToken2022TransferPath(input({
    extensionTypes: [26],
    pausableState: "paused"
  }));
  assert.equal(paused.transferPathStructurallyCompatible, false);
  assert.equal(paused.stateDependentExtensionClaimsMatchExpected, false);

  const unpaused = classifyRaydiumCpmmToken2022TransferPath(input({
    extensionTypes: [26],
    pausableState: "unpaused"
  }));
  assert.equal(unpaused.transferPathStructurallyCompatible, true);
  assert.equal(unpaused.stateDependentExtensionClaimsMatchExpected, true);
  assert.equal(unpaused.stateDependentExtensionsVerified, false);
});

test("combines independent blockers and rejects invalid extension IDs", () => {
  const result = classifyRaydiumCpmmToken2022TransferPath(input({
    extensionTypes: [6, 9, 14, 26]
  }));
  assert.deepEqual(result.blockers, [
    "transfer-hook-extra-accounts-not-forwarded",
    "non-transferable-mint-cannot-swap",
    "default-account-state-not-proven-initialized",
    "pausable-mint-not-proven-unpaused"
  ]);

  assert.throws(
    () => classifyRaydiumCpmmToken2022TransferPath(input({ extensionTypes: [14, 14] })),
    /must not contain duplicates/
  );
  assert.throws(
    () => classifyRaydiumCpmmToken2022TransferPath(input({ extensionTypes: [2] })),
    /unknown or invalid for Mint data/
  );
});


test("fails closed for known mint extensions without an explicitly reviewed Raydium transfer treatment", () => {
  for (const extensionType of [3, 4, 12, 16, 20, 21, 22, 23, 24]) {
    const result = classifyRaydiumCpmmToken2022TransferPath(input({
      extensionTypes: [extensionType]
    }));
    assert.equal(result.transferPathStructurallyCompatible, false, `extension ${extensionType}`);
    assert.ok(result.blockers.includes(`unsupported-transfer-extension-${extensionType}`));
    assert.equal(result.approved, false);
  }
  const permissionedBurn = classifyRaydiumCpmmToken2022TransferPath(input({
    extensionTypes: [28]
  }));
  assert.deepEqual(permissionedBurn.blockers, ["unsupported-transfer-extension-28"]);
  assert.equal(permissionedBurn.transferPathStructurallyCompatible, false);
  assert.equal(permissionedBurn.approved, false);

  assert.throws(
    () => classifyRaydiumCpmmToken2022TransferPath(input({ extensionTypes: [65535] })),
    /unknown or invalid for Mint data/
  );
});

test("classifies classic SPL Token separately and rejects unsupported programs", () => {
  const classic = classifyRaydiumCpmmToken2022TransferPath(input({
    tokenProgramId: TOKEN_PROGRAM_ID
  }));
  assert.equal(classic.transferPathStructurallyCompatible, true);
  assert.equal(classic.transferHookExtraAccountsForwarded, false);
  assert.equal(classic.stateEvidenceSource, "not-applicable");
  assert.equal(classic.stateDependentExtensionClaimsMatchExpected, true);
  assert.equal(classic.stateDependentExtensionsVerified, false);
  assert.equal(classic.approved, false);

  assert.throws(
    () => classifyRaydiumCpmmToken2022TransferPath(input({
      tokenProgramId: "11111111111111111111111111111111"
    })),
    /supported SPL Token program/
  );
});


test("does not skip a present transfer-hook extension when a Proxy lies about array length", () => {
  const extensionTypes = new Proxy([14], {
    get(target, property, receiver) {
      if (property === "length") return 0;
      return Reflect.get(target, property, receiver);
    }
  });
  const result = classifyRaydiumCpmmToken2022TransferPath(input({ extensionTypes }));
  assert.deepEqual(result.extensionTypes, [14]);
  assert.deepEqual(result.blockers, ["transfer-hook-extra-accounts-not-forwarded"]);
  assert.equal(result.transferPathStructurallyCompatible, false);
  assert.equal(result.approved, false);
});


test("classifies PermissionedBurn as a known but unsupported Raydium transfer extension", () => {
  const result = classifyRaydiumCpmmToken2022TransferPath(input({ extensionTypes: [28] }));
  assert.deepEqual(result.blockers, ["unsupported-transfer-extension-28"]);
  assert.equal(result.transferPathStructurallyCompatible, false);
  assert.equal(result.approved, false);
});
