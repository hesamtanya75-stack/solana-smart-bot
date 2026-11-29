import { ed25519 } from "@noble/curves/ed25519";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const UPGRADEABLE_BPF_LOADER_ID = "BPFLoaderUpgradeab1e11111111111111111111111";
const NON_UPGRADEABLE_BPF_LOADER_IDS = new Set([
  "BPFLoader1111111111111111111111111111111111",
  "BPFLoader2111111111111111111111111111111111"
]);
const MAX_PROGRAM_ACCOUNT_BYTES = 16 * 1024 * 1024;
const MAX_PROGRAM_DATA_BYTES = 64 * 1024 * 1024;

const PDA_MARKER = new TextEncoder().encode("ProgramDerivedAddress");

function decodeBase58Bytes(value, label) {
  if (!isCanonicalPublicKey(value)) throw new Error(label + " must be a canonical 32-byte public key");
  let number = 0n;
  for (const character of value) {
    number = number * 58n + BigInt(BASE58_ALPHABET.indexOf(character));
  }
  const bytes = [];
  while (number > 0n) {
    bytes.unshift(Number(number & 255n));
    number >>= 8n;
  }
  const zeroes = value.match(/^1*/)[0].length;
  const decoded = Uint8Array.from([...new Array(zeroes).fill(0), ...bytes]);
  if (decoded.length !== 32) throw new Error(label + " must decode to exactly 32 bytes");
  return decoded;
}

function concatBytes(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function isEd25519Point(bytes) {
  try {
    ed25519.ExtendedPoint.fromHex(bytes);
    return true;
  } catch {
    return false;
  }
}

export async function deriveUpgradeableProgramDataAddress(programId, { cryptoImpl = globalThis.crypto } = {}) {
  const programBytes = decodeBase58Bytes(programId, "programId");
  const loaderBytes = decodeBase58Bytes(UPGRADEABLE_BPF_LOADER_ID, "upgradeable loader ID");
  if (!cryptoImpl?.subtle?.digest) throw new Error("WebCrypto SHA-256 is unavailable");
  for (let bump = 255; bump >= 0; bump--) {
    const message = concatBytes([
      programBytes, Uint8Array.of(bump), loaderBytes, PDA_MARKER
    ]);
    const digest = new Uint8Array(await cryptoImpl.subtle.digest("SHA-256", message));
    if (!isEd25519Point(digest)) {
      return Object.freeze({ address: encodeBase58(digest), bump });
    }
  }
  throw new Error("Unable to derive the canonical ProgramData PDA");
}

function isCanonicalPublicKey(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return false;
  let decoded = 0n;
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character);
    if (digit < 0) return false;
    decoded = decoded * 58n + BigInt(digit);
  }
  let significantBytes = 0;
  for (let remaining = decoded; remaining > 0n; remaining >>= 8n) significantBytes++;
  return value.match(/^1*/)[0].length + significantBytes === 32;
}

function readDenseProgramIds(value) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    throw new Error("Executable program IDs must be a plain dense array");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const length = descriptors.length?.value;
  if (!Number.isSafeInteger(length) || length < 1 || length > 64) {
    throw new Error("Executable program ID count is outside the supported bounds");
  }
  const keys = Reflect.ownKeys(descriptors);
  if (keys.length !== length + 1 || keys.some(key =>
    key !== "length" && (typeof key !== "string" ||
      !/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= length))) {
    throw new Error("Executable program ID array contains unsupported properties");
  }
  const snapshot = [];
  for (let index = 0; index < length; index++) {
    const descriptor = descriptors[String(index)];
    if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error("Executable program ID array must contain own data entries");
    }
    snapshot.push(descriptor.value);
  }
  return snapshot;
}

function encodeBase58(bytes) {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  let encoded = "";
  while (value > 0n) {
    const remainder = Number(value % 58n);
    encoded = BASE58_ALPHABET[remainder] + encoded;
    value /= 58n;
  }
  let leadingZeroes = 0;
  while (leadingZeroes < bytes.length && bytes[leadingZeroes] === 0) leadingZeroes++;
  return "1".repeat(leadingZeroes) + encoded;
}

function decodeCanonicalBase64(value, maxBytes, label) {
  if (typeof value !== "string" || value.length === 0 ||
      value.length > Math.ceil(maxBytes / 3) * 4 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error(label + " is not bounded canonical base64");
  }
  const binary = atob(value);
  if (binary.length === 0 || binary.length > maxBytes ||
      btoa(binary) !== value) {
    throw new Error(label + " has invalid or non-canonical base64 bytes");
  }
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function readU32LE(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function readU64LE(bytes, offset) {
  let value = 0n;
  for (let i = 7; i >= 0; i--) value = (value << 8n) | BigInt(bytes[offset + i]);
  return value;
}

async function sha256Hex(bytes, cryptoImpl) {
  if (!cryptoImpl?.subtle?.digest) throw new Error("WebCrypto SHA-256 is unavailable");
  const digest = new Uint8Array(await cryptoImpl.subtle.digest("SHA-256", bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

function validateRpcSnapshot(response, expectedCount, label) {
  if (!response || typeof response !== "object" || Array.isArray(response) ||
      !response.context || !Number.isSafeInteger(response.context.slot) ||
      response.context.slot < 1 || !Array.isArray(response.value) ||
      response.value.length !== expectedCount) {
    throw new Error(label + " finalized RPC snapshot envelope is invalid");
  }
  return response;
}

function validateAccount(account, expectedOwner, label, maxBytes) {
  if (!account || typeof account !== "object" || Array.isArray(account) ||
      account.owner !== expectedOwner || account.executable !== (label === "program") ||
      !Number.isSafeInteger(account.lamports) || account.lamports <= 0 ||
      !Array.isArray(account.data) || account.data.length !== 2 ||
      account.data[1] !== "base64") {
    throw new Error(label + " account metadata or owner is invalid");
  }
  return decodeCanonicalBase64(account.data[0], maxBytes, label + " account data");
}

/**
 * Reads finalized executable-program identity evidence for observed instruction
 * program addresses. It hashes deployed bytes and decodes the upgradeable-loader
 * Program/ProgramData headers, but never approves a DEX or authenticates the RPC.
 */
export async function fetchFinalizedExecutableProgramEvidence(
  programIds, rpc, { cryptoImpl = globalThis.crypto } = {}
) {
  const requestedProgramIds = readDenseProgramIds(programIds);
  if (!requestedProgramIds.every(isCanonicalPublicKey) ||
      new Set(requestedProgramIds).size !== requestedProgramIds.length ||
      typeof rpc !== "function") {
    throw new Error("Executable program evidence requires unique canonical program IDs and an RPC function");
  }
  const programSnapshot = validateRpcSnapshot(
    await rpc("getMultipleAccounts", [requestedProgramIds, { commitment: "finalized", encoding: "base64" }]),
    requestedProgramIds.length,
    "program"
  );
  const records = [];
  const programDataAddresses = [];
  let programDataSnapshotSlot = null;
  for (let i = 0; i < requestedProgramIds.length; i++) {
    const account = programSnapshot.value[i];
    if (!account || typeof account !== "object" || Array.isArray(account) ||
        typeof account.owner !== "string") {
      throw new Error("Executable program account is missing or malformed");
    }
    const programBytes = validateAccount(account, account.owner, "program", MAX_PROGRAM_ACCOUNT_BYTES);
    if (account.owner === UPGRADEABLE_BPF_LOADER_ID) {
      if (programBytes.length !== 36 || readU32LE(programBytes, 0) !== 2) {
        throw new Error("Upgradeable program account state header is invalid");
      }
      const address = encodeBase58(programBytes.slice(4, 36));
      if (!isCanonicalPublicKey(address) || address === requestedProgramIds[i]) {
        throw new Error("Upgradeable program ProgramData address is invalid");
      }
      const expectedProgramData = await deriveUpgradeableProgramDataAddress(
        requestedProgramIds[i], { cryptoImpl }
      );
      if (address !== expectedProgramData.address) {
        throw new Error("Upgradeable program ProgramData address does not match its canonical loader PDA");
      }
      programDataAddresses.push(address);
      records.push({ programId: requestedProgramIds[i], loaderOwner: account.owner, programDataAddress: address, programDataAddressPdaVerified: true, programDataAddressBump: expectedProgramData.bump });
    } else if (NON_UPGRADEABLE_BPF_LOADER_IDS.has(account.owner)) {
      const deployedBinarySha256 = await sha256Hex(programBytes, cryptoImpl);
      records.push({
        programId: requestedProgramIds[i], loaderOwner: account.owner,
        programDataAddress: null, programDataAddressPdaVerified: null, programDataAddressBump: null, deploymentSlot: null,
        observedAtSlot: programSnapshot.context.slot,
        deployedBinarySha256, upgradeAuthority: null,
        upgradeAuthorityPolicy: "immutable-only"
      });
    } else {
      throw new Error("Executable program is owned by an unsupported loader");
    }
  }
  if (programDataAddresses.length > 0) {
    if (new Set(programDataAddresses).size !== programDataAddresses.length) {
      throw new Error("Multiple executable programs unexpectedly reference one ProgramData account");
    }
    const dataSnapshot = validateRpcSnapshot(
      await rpc("getMultipleAccounts", [programDataAddresses, { commitment: "finalized", encoding: "base64", minContextSlot: programSnapshot.context.slot }]),
      programDataAddresses.length,
      "ProgramData"
    );
    programDataSnapshotSlot = dataSnapshot.context.slot;
    if (dataSnapshot.context.slot < programSnapshot.context.slot) {
      throw new Error("ProgramData snapshot is older than the executable program snapshot");
    }
    let dataIndex = 0;
    for (const record of records) {
      if (!record.programDataAddress) continue;
      const account = dataSnapshot.value[dataIndex++];
      const bytes = validateAccount(account, UPGRADEABLE_BPF_LOADER_ID, "ProgramData", MAX_PROGRAM_DATA_BYTES);
      if (bytes.length < 14 || readU32LE(bytes, 0) !== 3) {
        throw new Error("Upgradeable ProgramData state header is invalid");
      }
      const deploymentSlot = readU64LE(bytes, 4);
      const authorityOption = bytes[12];
      let upgradeAuthority = null;
      let binaryOffset = 13;
      if (authorityOption === 1) {
        if (bytes.length < 46) throw new Error("ProgramData upgrade authority header is truncated");
        upgradeAuthority = encodeBase58(bytes.slice(13, 45));
        if (!isCanonicalPublicKey(upgradeAuthority)) throw new Error("ProgramData upgrade authority is invalid");
        binaryOffset = 45;
      } else if (authorityOption !== 0) {
        throw new Error("ProgramData upgrade authority option tag is invalid");
      }
      const deployedBinary = bytes.slice(binaryOffset);
      if (deployedBinary.length === 0 || deploymentSlot < 1n) {
        throw new Error("ProgramData deployment slot or deployed binary is invalid");
      }
      if (deploymentSlot > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error("ProgramData deployment slot exceeds the safe integer range");
      }
      if (deploymentSlot > BigInt(dataSnapshot.context.slot)) {
        throw new Error("ProgramData deployment slot or deployed binary is invalid");
      }
      record.deploymentSlot = Number(deploymentSlot);
      record.deployedBinarySha256 = await sha256Hex(deployedBinary, cryptoImpl);
      record.upgradeAuthority = upgradeAuthority;
      record.upgradeAuthorityPolicy = upgradeAuthority === null ? "immutable-only" : "upgrade-authority-present-unpinned";
    }
  }
  return Object.freeze({
    status: "finalized-executable-program-bytes-hashed-unverified",
    programSnapshotSlot: programSnapshot.context.slot,
    programDataSnapshotSlot,
    rpcProvenanceAuthenticated: false,
    executableProgramIdentityObserved: true,
    deployedBinaryHashesComputed: true,
    upgradeAuthorityObserved: true,
    independentBinaryReviewComplete: false,
    dexProgramIdentityVerified: false,
    approved: false,
    cpiVerification: false,
    semanticInstructionVerification: false,
    programs: Object.freeze(records.map(record => Object.freeze({ ...record })))
  });
}
