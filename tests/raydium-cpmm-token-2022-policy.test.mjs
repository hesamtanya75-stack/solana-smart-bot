import test from "node:test";
import assert from "node:assert/strict";
import { classifyRaydiumCpmmToken2022MintPolicy } from "../raydium-cpmm-token-2022-policy.mjs";

const MINT = "So11111111111111111111111111111111111111112";
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

function input(overrides = {}) {
  return {
    mintAddress: MINT,
    tokenProgramId: TOKEN_2022_PROGRAM_ID,
    extensionTypes: [],
    supportMintAssociatedEvidence: null,
    ...overrides
  };
}

function associatedEvidence(overrides = {}) {
  return {
    status: "raydium-support-mint-associated-structure-consistent-unverified",
    mintAddress: MINT,
    mintTokenProgramId: TOKEN_2022_PROGRAM_ID,
    protocolAssociationPresentInSuppliedSnapshot: true,
    canonicalPdaMatches: true,
    canonicalBumpMatches: true,
    storedMintMatches: true,
    approved: false,
    mintApprovedForTrading: false,
    ...overrides
  };
}

test("rejects mint addresses that are not canonical nonzero 32-byte public keys", () => {
  for (const mintAddress of [
    "not-a-public-key",
    "11111111111111111111111111111111",
    "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"
  ]) {
    assert.throws(
      () => classifyRaydiumCpmmToken2022MintPolicy(input({ mintAddress })),
      /canonical nonzero 32-byte mintAddress/
    );
  }
});

test("matches the pinned default Raydium Token-2022 extension allowlist", () => {
  const result = classifyRaydiumCpmmToken2022MintPolicy(input({
    extensionTypes: [1, 10, 18, 19, 25]
  }));
  assert.equal(result.defaultExtensionAllowlistMatch, true);
  assert.deepEqual(result.unsupportedExtensionTypes, []);
  assert.equal(result.upstreamAdmissionPath, "default-extension-allowlist");
  assert.equal(result.approved, false);
});

test("treats a Token-2022 mint with no extensions as default-policy compatible", () => {
  const result = classifyRaydiumCpmmToken2022MintPolicy(input());
  assert.equal(result.defaultExtensionAllowlistMatch, true);
  assert.equal(result.upstreamAdmissionPath, "default-extension-allowlist");
});

test("fails closed when a valid mint extension is outside the default allowlist and no association evidence exists", () => {
  const result = classifyRaydiumCpmmToken2022MintPolicy(input({
    extensionTypes: [3, 18]
  }));
  assert.deepEqual(result.unsupportedExtensionTypes, [3]);
  assert.equal(result.upstreamAdmissionPath, "unsupported-extension-fail-closed");
  assert.equal(result.protocolWouldUseAssociationExceptionIfEvidenceIsAuthentic, false);
  assert.equal(result.approved, false);
});

test("classifies the SupportMintAssociated exception without granting approval", () => {
  const result = classifyRaydiumCpmmToken2022MintPolicy(input({
    extensionTypes: [3, 18],
    supportMintAssociatedEvidence: associatedEvidence()
  }));
  assert.equal(result.supportMintAssociatedEvidenceShapeMatches, true);
  assert.equal(result.upstreamAdmissionPath, "support-mint-associated-exception-unverified");
  assert.equal(result.protocolWouldUseAssociationExceptionIfEvidenceIsAuthentic, true);
  assert.equal(result.supportMintAssociatedProvenanceVerified, false);
  assert.equal(result.mintApprovedForTrading, false);
  assert.equal(result.approved, false);
});

test("does not accept association evidence for a different mint or Token program", () => {
  const wrongMint = classifyRaydiumCpmmToken2022MintPolicy(input({
    extensionTypes: [3],
    supportMintAssociatedEvidence: associatedEvidence({ mintAddress: TOKEN_PROGRAM_ID })
  }));
  assert.equal(wrongMint.supportMintAssociatedEvidenceShapeMatches, false);
  assert.equal(wrongMint.upstreamAdmissionPath, "unsupported-extension-fail-closed");

  const wrongOwner = classifyRaydiumCpmmToken2022MintPolicy(input({
    extensionTypes: [3],
    supportMintAssociatedEvidence: associatedEvidence({ mintTokenProgramId: TOKEN_PROGRAM_ID })
  }));
  assert.equal(wrongOwner.supportMintAssociatedEvidenceShapeMatches, false);
  assert.equal(wrongOwner.upstreamAdmissionPath, "unsupported-extension-fail-closed");
});

test("rejects Token-2022 account-only and unknown extension IDs in mint policy input", () => {
  for (const extensionType of [2, 5, 7, 8, 11, 13, 15, 17, 27, 65535, 0]) {
    assert.throws(
      () => classifyRaydiumCpmmToken2022MintPolicy(input({ extensionTypes: [extensionType] })),
      /unknown or non-mint extension ID/
    );
  }
});

test("rejects duplicate extension IDs", () => {
  assert.throws(
    () => classifyRaydiumCpmmToken2022MintPolicy(input({ extensionTypes: [1, 1] })),
    /must not contain duplicates/
  );
});

test("classifies classic SPL Token separately and rejects Token-2022 metadata on it", () => {
  const result = classifyRaydiumCpmmToken2022MintPolicy(input({
    tokenProgramId: TOKEN_PROGRAM_ID
  }));
  assert.equal(result.upstreamAdmissionPath, "classic-token");
  assert.equal(result.defaultExtensionAllowlistMatch, true);
  assert.equal(result.approved, false);

  assert.throws(
    () => classifyRaydiumCpmmToken2022MintPolicy(input({
      tokenProgramId: TOKEN_PROGRAM_ID,
      extensionTypes: [1]
    })),
    /cannot include Token-2022 extensions/
  );
});

test("rejects unsupported token program IDs and malformed input shapes", () => {
  assert.throws(
    () => classifyRaydiumCpmmToken2022MintPolicy(input({ tokenProgramId: "11111111111111111111111111111111" })),
    /supported SPL Token program/
  );
  assert.throws(
    () => classifyRaydiumCpmmToken2022MintPolicy({ ...input(), extra: true }),
    /missing or unsupported fields/
  );
});

test("rejects sparse arrays and accessor-backed extension metadata", () => {
  const sparse = new Array(2);
  sparse[1] = 18;
  assert.throws(
    () => classifyRaydiumCpmmToken2022MintPolicy(input({ extensionTypes: sparse })),
    /dense data array/
  );

  const accessorArray = [18];
  Object.defineProperty(accessorArray, "0", {
    enumerable: true,
    get() { throw new Error("untrusted getter executed"); }
  });
  assert.throws(
    () => classifyRaydiumCpmmToken2022MintPolicy(input({ extensionTypes: accessorArray })),
    /dense data array/
  );

  const evidence = associatedEvidence();
  Object.defineProperty(evidence, "canonicalPdaMatches", {
    enumerable: true,
    get() { throw new Error("untrusted evidence getter executed"); }
  });
  assert.throws(
    () => classifyRaydiumCpmmToken2022MintPolicy(input({
      extensionTypes: [3],
      supportMintAssociatedEvidence: evidence
    })),
    /missing a required data field/
  );
});

test("rejects SupportMintAssociated evidence with extra, symbol, or hidden fields", () => {
  const extra = associatedEvidence({ unexpected: true });
  assert.throws(
    () => classifyRaydiumCpmmToken2022MintPolicy(input({
      extensionTypes: [3],
      supportMintAssociatedEvidence: extra
    })),
    /missing or unsupported fields/
  );

  const symbolField = associatedEvidence();
  symbolField[Symbol("unexpected")] = true;
  assert.throws(
    () => classifyRaydiumCpmmToken2022MintPolicy(input({
      extensionTypes: [3],
      supportMintAssociatedEvidence: symbolField
    })),
    /missing or unsupported fields/
  );

  const hiddenField = associatedEvidence();
  Object.defineProperty(hiddenField, "reviewNote", {
    value: "unreviewed",
    enumerable: false
  });
  assert.throws(
    () => classifyRaydiumCpmmToken2022MintPolicy(input({
      extensionTypes: [3],
      supportMintAssociatedEvidence: hiddenField
    })),
    /missing or unsupported fields/
  );
});

test("does not skip a present extension when a Proxy get trap lies about array length", () => {
  const extensionTypes = new Proxy([14], {
    get(target, property, receiver) {
      if (property === "length") return 0;
      return Reflect.get(target, property, receiver);
    }
  });
  const result = classifyRaydiumCpmmToken2022MintPolicy(input({ extensionTypes }));
  assert.deepEqual(result.unsupportedExtensionTypes, [14]);
  assert.equal(result.defaultExtensionAllowlistMatch, false);
  assert.equal(result.upstreamAdmissionPath, "unsupported-extension-fail-closed");
});


test("classifies PermissionedBurn as a known but unsupported Raydium mint extension", () => {
  const result = classifyRaydiumCpmmToken2022MintPolicy(input({ extensionTypes: [28] }));
  assert.deepEqual(result.unsupportedExtensionTypes, [28]);
  assert.equal(result.upstreamAdmissionPath, "unsupported-extension-fail-closed");
  assert.equal(result.approved, false);
});
