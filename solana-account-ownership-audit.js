import { PublicKey } from "@solana/web3.js";

const UPGRADEABLE_LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
const ASSOCIATED_TOKEN_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const MAX_RESPONSE_BYTES = 128 * 1024;

function canonicalKey(value, label) {
  if (typeof value !== "string") throw new TypeError(label + " must be a base58 public key");
  let key;
  try { key = new PublicKey(value); } catch {
    throw new TypeError(label + " must be a valid Solana public key");
  }
  if (key.toBase58() !== value) throw new TypeError(label + " must be canonical base58");
  return key;
}
function validateRpcUrl(value) {
  let url;
  try { url = new URL(value); } catch {
    throw new TypeError("Solana RPC URL must be a valid HTTPS URL");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.href.length > 2048 || url.hash) {
    throw new TypeError("Solana RPC URL must use HTTPS without credentials or fragments");
  }
  return url.toString();
}
function decodeBase64(value, maxLength, label) {
  const pattern = /^[A-Za-z0-9+/]*={0,2}$/;
  if (typeof value !== "string" || value.length > maxLength || value.length % 4 !== 0 || !pattern.test(value)) {
    throw new Error(label + " account data is malformed");
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) throw new Error(label + " account data is not canonical base64");
  return bytes;
}
function readU64LE(bytes, offset) {
  let value = 0n;
  for (let i = 7; i >= 0; i--) value = (value << 8n) | BigInt(bytes[offset + i]);
  return value;
}

/** Deterministic local PDA derivation; it does not prove account existence or ownership. */
export async function deriveProgramDerivedAddress({ programId, seeds, expectedAddress } = {}) {
  const program = canonicalKey(programId, "Program ID");
  // findProgramAddressSync appends the bump, so only 15 caller seeds fit Solana's 16-seed limit.
  if (!Array.isArray(seeds) || seeds.length < 1 || seeds.length > 15) {
    throw new TypeError("PDA derivation requires between 1 and 15 caller seeds");
  }
  const normalized = seeds.map((seed, index) => {
    if (!(seed instanceof Uint8Array) || seed.byteLength > 32) {
      throw new TypeError("PDA seed " + index + " must be a Uint8Array of at most 32 bytes");
    }
    return Buffer.from(seed);
  });
  const [address, bump] = await PublicKey.findProgramAddress(normalized, program);
  const derived = address.toBase58();
  if (expectedAddress !== undefined && canonicalKey(expectedAddress, "Expected PDA").toBase58() !== derived) {
    throw new Error("Derived PDA does not match the expected address");
  }
  return Object.freeze({
    address: derived, bump, programId: program.toBase58(), seedCount: normalized.length,
    evidenceClass: "local-deterministic-pda-derivation",
    onchainAccountOwnershipVerified: false, execution: "not-authorized"
  });
}

export async function deriveAssociatedTokenAddress({ owner, mint, tokenProgram = TOKEN_PROGRAM } = {}) {
  const ownerKey = canonicalKey(owner, "Token authority");
  const mintKey = canonicalKey(mint, "Mint");
  const tokenProgramKey = canonicalKey(tokenProgram, "Token program");
  return deriveProgramDerivedAddress({
    programId: ASSOCIATED_TOKEN_PROGRAM,
    seeds: [ownerKey.toBytes(), tokenProgramKey.toBytes(), mintKey.toBytes()]
  });
}

/** Compare parsed token-account authority/mint and, optionally, its canonical ATA PDA. */
export async function verifyTokenAccountOwnership({ account, expectedOwner, expectedMint, expectedAssociatedAddress } = {}) {
  if (!account || account.kind !== "token-account") throw new TypeError("A decoded token-account record is required");
  const owner = canonicalKey(expectedOwner, "Expected token authority").toBase58();
  const mint = canonicalKey(expectedMint, "Expected mint").toBase58();
  const address = canonicalKey(account.address, "Observed token account").toBase58();
  const observedOwner = canonicalKey(account.owner, "Observed token authority").toBase58();
  const observedMint = canonicalKey(account.mint, "Observed mint").toBase58();
  const tokenProgram = canonicalKey(account.tokenProgram, "Observed token program").toBase58();
  if (![TOKEN_PROGRAM, TOKEN_2022_PROGRAM].includes(tokenProgram)) {
    throw new Error("Observed token program is not an explicitly supported SPL Token program");
  }
  if (observedOwner !== owner) throw new Error("Token account authority does not match the expected wallet or PDA");
  if (observedMint !== mint) throw new Error("Token account mint does not match the expected mint");
  let associatedAddress = null;
  if (expectedAssociatedAddress !== undefined) {
    associatedAddress = canonicalKey(expectedAssociatedAddress, "Expected associated token account").toBase58();
    const derived = (await deriveAssociatedTokenAddress({ owner, mint, tokenProgram })).address;
    if (associatedAddress !== derived || address !== derived) {
      throw new Error("Observed token account does not match the derived associated token account PDA");
    }
  }
  return Object.freeze({
    ok: true, address, owner, mint, tokenProgram, associatedAddress,
    evidenceClass: "provider-parsed-token-account-data-and-local-pda-derivation",
    cryptographicProof: false, execution: "not-authorized"
  });
}

async function readBoundedText(response, maxBytes = MAX_RESPONSE_BYTES) {
  const declaredLength = response.headers?.get?.("Content-Length");
  if (declaredLength !== null && declaredLength !== undefined) {
    if (!/^\d+$/.test(declaredLength) || BigInt(declaredLength) > BigInt(maxBytes)) {
      throw new Error("Solana RPC response exceeds the configured size limit");
    }
  }

  const reader = response.body?.getReader?.();
  if (!reader) throw new Error("Solana RPC response body is not a readable stream");

  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) {
        throw new Error("Solana RPC response stream yielded an invalid chunk");
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try { await reader.cancel(); } catch {}
        throw new Error("Solana RPC response exceeds the configured size limit");
      }
      chunks.push(value);
    }
  } catch (error) {
    try { await reader.cancel(); } catch {}
    throw error;
  } finally {
    try { reader.releaseLock(); } catch {}
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Solana RPC response is not valid UTF-8");
  }
}

/**
 * Read-only upgradeable-loader identity check: cluster genesis, executable
 * program account, loader owner, canonical ProgramData PDA, ProgramData state,
 * finalized slot and optional expected upgrade authority. Only a 45-byte
 * ProgramData header slice is requested. RPC evidence is not cryptographic
 * proof of provider honesty or deployed bytecode identity.
 */
export function createReadOnlyProgramIdentityResolver({
  rpcUrl, expectedGenesisHash, fetchImpl = fetch, timeoutMs = 5000,
  includeDeployedBytecodeHash = false
} = {}) {
  const endpoint = validateRpcUrl(rpcUrl);
  const genesisHash = canonicalKey(expectedGenesisHash, "Expected cluster genesis hash").toBase58();
  if (typeof fetchImpl !== "function" || typeof includeDeployedBytecodeHash !== "boolean" ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 15000) {
    throw new TypeError("Read-only program identity RPC configuration is invalid");
  }

  return async function verifyProgramIdentity(input = {}) {
    const program = canonicalKey(input.programId, "Program ID");
    const hasExpectedAuthority = Object.prototype.hasOwnProperty.call(input, "expectedUpgradeAuthority");
    const expectedAuthority = hasExpectedAuthority && input.expectedUpgradeAuthority !== null
      ? canonicalKey(input.expectedUpgradeAuthority, "Expected upgrade authority").toBase58()
      : null;
    const loader = new PublicKey(UPGRADEABLE_LOADER);
    let requestId = 0;

    async function rpc(method, params, { maxResponseBytes = MAX_RESPONSE_BYTES } = {}) {
      const id = ++requestId;
      let response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
          redirect: "error", signal: AbortSignal.timeout(timeoutMs)
        });
      } catch {
        throw new Error("Read-only Solana program identity RPC request failed");
      }
      if (!response?.ok) throw new Error("Read-only Solana program identity RPC returned an unsuccessful status");
      let payload;
      try { payload = JSON.parse(await readBoundedText(response, maxResponseBytes)); } catch {
        throw new Error("Read-only Solana program identity RPC returned malformed JSON");
      }
      if (payload?.jsonrpc !== "2.0" || payload.id !== id) {
        throw new Error(`Read-only Solana program identity RPC envelope mismatch for ${method}`);
      }
      if (payload.error) {
        const code = Number.isSafeInteger(payload.error.code) ? payload.error.code : "unknown";
        const message = typeof payload.error.message === "string"
          ? payload.error.message.replace(/[\r\n\t]|\\[rnt]/g, " ").slice(0, 160)
          : "provider returned a JSON-RPC error";
        throw new Error(`Read-only Solana program identity RPC ${method} failed (code ${code}): ${message}`);
      }
      if (!Object.prototype.hasOwnProperty.call(payload, "result")) {
        throw new Error(`Read-only Solana program identity RPC result is missing for ${method}`);
      }
      return payload.result;
    }

    const observedGenesisHash = await rpc("getGenesisHash", []);
    if (observedGenesisHash !== genesisHash) throw new Error("Solana RPC cluster genesis hash does not match the configured cluster");

    const programResult = await rpc("getAccountInfo", [
      program.toBase58(), { commitment: "finalized", encoding: "base64" }
    ]);
    const programSlot = programResult?.context?.slot;
    const programAccount = programResult?.value;
    if (!Number.isSafeInteger(programSlot) || programSlot < 0 || !programAccount ||
        programAccount.owner !== loader.toBase58() || programAccount.executable !== true ||
        !Array.isArray(programAccount.data) || programAccount.data.length !== 2 || programAccount.data[1] !== "base64") {
      throw new Error("Program account is missing, non-executable, wrongly owned, or malformed");
    }
    const programBytes = decodeBase64(programAccount.data[0], 256, "Program");
    if (programBytes.length !== 36 || programBytes.readUInt32LE(0) !== 2) {
      throw new Error("Program account does not contain the upgradeable-loader Program state");
    }

    const programDataAddress = new PublicKey(programBytes.subarray(4, 36));
    const [derivedProgramData] = await PublicKey.findProgramAddress([program.toBytes()], loader);
    if (!programDataAddress.equals(derivedProgramData)) throw new Error("ProgramData address does not match the canonical upgradeable-loader PDA");

    const dataResult = await rpc("getAccountInfo", [
      programDataAddress.toBase58(),
      { commitment: "finalized", encoding: "base64", minContextSlot: programSlot, dataSlice: { offset: 0, length: 45 } }
    ]);
    const dataSlot = dataResult?.context?.slot;
    const dataAccount = dataResult?.value;
    if (!Number.isSafeInteger(dataSlot) || dataSlot < programSlot || !dataAccount ||
        dataAccount.owner !== loader.toBase58() || dataAccount.executable !== false ||
        !Array.isArray(dataAccount.data) || dataAccount.data.length !== 2 || dataAccount.data[1] !== "base64") {
      throw new Error("ProgramData account is missing, executable, wrongly owned, or malformed");
    }
    const dataBytes = decodeBase64(dataAccount.data[0], 256, "ProgramData");
    if (dataBytes.length !== 45 || dataBytes.readUInt32LE(0) !== 3) {
      throw new Error("ProgramData account does not contain a complete upgradeable-loader identity header");
    }
    const deploymentSlot = readU64LE(dataBytes, 4);
    const authorityOption = dataBytes[12];
    let upgradeAuthority = null;
    if (authorityOption === 1) upgradeAuthority = new PublicKey(dataBytes.subarray(13, 45)).toBase58();
    else if (authorityOption !== 0) throw new Error("ProgramData upgrade authority option is invalid");
    if (deploymentSlot > BigInt(dataSlot)) throw new Error("ProgramData deployment slot is newer than the finalized account context");
    if (hasExpectedAuthority && upgradeAuthority !== expectedAuthority) throw new Error("Program upgrade authority does not match the expected identity");

    let deployedBytecodeSha256 = null;
    let deployedBytecodeHashObserved = false;
    if (includeDeployedBytecodeHash) {
      const fullResult = await rpc("getAccountInfo", [
        programDataAddress.toBase58(),
        { commitment: "finalized", encoding: "base64", minContextSlot: dataSlot }
      ], { maxResponseBytes: 16 * 1024 * 1024 });
      const fullSlot = fullResult?.context?.slot;
      const fullAccount = fullResult?.value;
      if (!Number.isSafeInteger(fullSlot) || fullSlot < dataSlot || !fullAccount ||
          fullAccount.owner !== loader.toBase58() || fullAccount.executable !== false ||
          !Array.isArray(fullAccount.data) || fullAccount.data.length !== 2 || fullAccount.data[1] !== "base64") {
        throw new Error("Full ProgramData account is missing, regressed, wrongly owned, or malformed");
      }
      const fullBytes = decodeBase64(fullAccount.data[0], 16 * 1024 * 1024, "Full ProgramData");
      if (fullBytes.length <= 45 || !fullBytes.subarray(0, 45).equals(dataBytes)) {
        throw new Error("Full ProgramData header does not match the finalized identity header");
      }
      const digest = await crypto.subtle.digest("SHA-256", fullBytes.subarray(45));
      deployedBytecodeSha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      deployedBytecodeHashObserved = true;
    }

    return Object.freeze({
      ok: true, programId: program.toBase58(), clusterGenesisHash: observedGenesisHash,
      loaderProgramId: loader.toBase58(), programDataAddress: programDataAddress.toBase58(),
      deploymentSlot: deploymentSlot.toString(), observedSlot: dataSlot,
      upgradeAuthority,
      immutable: upgradeAuthority === null,
      upgradeAuthorityExpectationProvided: hasExpectedAuthority,
      upgradeAuthorityMatched: hasExpectedAuthority ? upgradeAuthority === expectedAuthority : null,
      programDataHeaderOnly: !includeDeployedBytecodeHash,
      deployedBytecodeSha256,
      deployedBytecodeHashObserved,
      deployedBytecodeHashVerified: false,
      evidenceClass: "finalized-rpc-provider-account-data",
      cryptographicProof: false, execution: "not-authorized"
    });
  };
}
