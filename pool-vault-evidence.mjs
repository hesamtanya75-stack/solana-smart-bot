const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const TOKEN_PROGRAMS = new Set([TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]);

function isCanonicalPublicKey(value) {
  if (typeof value !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return false;
  let number = 0n;
  for (const character of value) {
    const digit = BASE58.indexOf(character);
    if (digit < 0) return false;
    number = number * 58n + BigInt(digit);
  }
  let bytes = 0;
  while (number > 0n) { bytes++; number >>= 8n; }
  const leadingZeroes = value.match(/^1*/)[0].length;
  return bytes + leadingZeroes === 32;
}

function readPlainDataRecord(value, requiredKeys, optionalKeys = []) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error("Pool/vault evidence record must be a plain object");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.some(key => typeof key !== "string" || !allowed.has(key)) ||
      requiredKeys.some(key => !Object.hasOwn(descriptors, key))) {
    throw new Error("Pool/vault evidence contains missing or unsupported fields");
  }
  const result = Object.create(null);
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error("Pool/vault evidence cannot contain accessors or hidden fields");
    }
    result[key] = descriptor.value;
  }
  return result;
}

function assertAddress(value, field) {
  if (!isCanonicalPublicKey(value)) throw new Error(field + " must be a canonical 32-byte public key");
}

function assertFinalizedContext(commitment, contextSlot, expectedSlot) {
  if (commitment !== "finalized" || !Number.isSafeInteger(contextSlot) || contextSlot < 1 ||
      contextSlot !== expectedSlot) {
    throw new Error("Pool and vault accounts must share one finalized RPC context slot");
  }
}

/**
 * Checks consistency relationships in a caller-supplied pool/vault evidence
 * snapshot. This is not an RPC fetcher, account-data decoder, PDA verifier,
 * provenance authenticator, or DEX approval mechanism.
 */
export function evaluatePoolVaultEvidence(input) {
  const rejected = reason => Object.freeze({
    accepted: false,
    status: "rejected",
    reasons: Object.freeze([reason]),
    poolOwnershipConsistent: false,
    vaultMintMatching: false,
    vaultAuthorityMatching: false,
    tokenProgramOwnershipMatching: false,
    poolStateLayoutVerified: false,
    authenticatedRpcProvenance: false,
    approved: false,
    cpiVerification: false,
    semanticInstructionVerification: false
  });

  try {
    const evidence = readPlainDataRecord(input, [
      "programId", "inputMint", "outputMint", "pool", "vaults"
    ]);
    for (const field of ["programId", "inputMint", "outputMint"]) {
      assertAddress(evidence[field], field);
    }
    if (evidence.inputMint === evidence.outputMint) {
      throw new Error("Input and output mints must be different");
    }

    const pool = readPlainDataRecord(evidence.pool, [
      "address", "ownerProgramId", "authority", "commitment", "contextSlot"
    ]);
    for (const field of ["address", "ownerProgramId", "authority"]) {
      assertAddress(pool[field], "pool." + field);
    }
    if (pool.ownerProgramId !== evidence.programId) {
      throw new Error("Pool account owner does not match the expected DEX program ID");
    }
    if (pool.commitment !== "finalized" ||
        !Number.isSafeInteger(pool.contextSlot) || pool.contextSlot < 1) {
      throw new Error("Pool account must come from a finalized RPC context");
    }

    if (!Array.isArray(evidence.vaults) || Object.getPrototypeOf(evidence.vaults) !== Array.prototype ||
        evidence.vaults.length !== 2 || Reflect.ownKeys(evidence.vaults).length !== 3) {
      throw new Error("Exactly two dense input/output vault evidence records are required");
    }
    const vaults = [];
    for (let index = 0; index < 2; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(evidence.vaults, String(index));
      if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
        throw new Error("Vault evidence array must contain only own data entries");
      }
      const vault = readPlainDataRecord(descriptor.value, [
        "address", "ownerProgramId", "mint", "authority", "tokenProgramId",
        "commitment", "contextSlot"
      ]);
      for (const field of ["address", "ownerProgramId", "mint", "authority", "tokenProgramId"]) {
        assertAddress(vault[field], "vault." + field);
      }
      assertFinalizedContext(vault.commitment, vault.contextSlot, pool.contextSlot);
      if (!TOKEN_PROGRAMS.has(vault.tokenProgramId) ||
          vault.ownerProgramId !== vault.tokenProgramId) {
        throw new Error("Vault account owner must match a supported SPL Token program");
      }
      if (vault.authority !== pool.authority) {
        throw new Error("Vault token-account authority does not match the pool authority");
      }
      vaults.push(vault);
    }

    if (vaults[0].address === vaults[1].address) {
      throw new Error("Input and output vault addresses must be distinct");
    }
    const inputVaults = vaults.filter(vault => vault.mint === evidence.inputMint);
    const outputVaults = vaults.filter(vault => vault.mint === evidence.outputMint);
    if (inputVaults.length !== 1 || outputVaults.length !== 1) {
      throw new Error("Vault mint set must match the exact input and output mints");
    }

    return Object.freeze({
      accepted: true,
      status: "structurally-consistent-unverified",
      reasons: Object.freeze([]),
      programId: evidence.programId,
      poolAddress: pool.address,
      poolAuthority: pool.authority,
      contextSlot: pool.contextSlot,
      inputMint: evidence.inputMint,
      outputMint: evidence.outputMint,
      inputVaultAddress: inputVaults[0].address,
      outputVaultAddress: outputVaults[0].address,
      poolOwnershipConsistent: true,
      vaultMintMatching: true,
      vaultAuthorityMatching: true,
      tokenProgramOwnershipMatching: true,
      // Raw pool bytes/layout, PDA derivation, and RPC response provenance are
      // intentionally not inferred from caller-provided metadata.
      poolStateLayoutVerified: false,
      authenticatedRpcProvenance: false,
      approved: false,
      cpiVerification: false,
      semanticInstructionVerification: false
    });
  } catch (error) {
    return rejected(String(error?.message || "Pool/vault evidence could not be safely inspected"));
  }
}
