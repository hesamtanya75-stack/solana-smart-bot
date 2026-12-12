const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const TOKEN_PROGRAMS = Object.freeze([
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
]);
const PARSED_TOKEN_PROGRAMS = Object.freeze(["spl-token", "spl-token-2022"]);
const ALLOWED_TOKEN_2022_ACCOUNT_EXTENSIONS = new Set(["immutableOwner"]);
const MAX_TOKEN_AMOUNT_DIGITS = 40;
const MAX_MINT_SUPPLY_DIGITS = 40;
const MAX_MINT_ACCOUNTS_PER_REQUEST = 100;

function validateMintAuthority(value) {
  return value === null || isValidSolanaPublicKey(value);
}

function validateMintExtensions(info, expectedProgram) {
  if (expectedProgram === TOKEN_PROGRAMS[0]) {
    return info.extensions === undefined ||
      (Array.isArray(info.extensions) && info.extensions.length === 0);
  }
  // Strict by design until each Token-2022 mint extension has an explicit
  // transfer and policy implementation. No unknown extension is accepted.
  return Array.isArray(info.extensions) && info.extensions.length === 0;
}

function validateTokenAccountExtensions(info, expectedProgram) {
  if (expectedProgram === TOKEN_PROGRAMS[0]) {
    return info.extensions === undefined ||
      (Array.isArray(info.extensions) && info.extensions.length === 0);
  }
  if (!Array.isArray(info.extensions) || info.extensions.length > 16) return false;
  const seen = new Set();
  for (const entry of info.extensions) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
        typeof entry.extension !== "string" ||
        !ALLOWED_TOKEN_2022_ACCOUNT_EXTENSIONS.has(entry.extension) ||
        seen.has(entry.extension)) return false;
    seen.add(entry.extension);
  }
  return true;
}

export function isValidSolanaPublicKey(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return false;
  let number = 0n;
  for (const char of value) {
    const digit = BASE58.indexOf(char);
    if (digit < 0) return false;
    number = number * 58n + BigInt(digit);
  }
  let bytes = 0;
  while (number > 0n) { bytes++; number >>= 8n; }
  for (const char of value) {
    if (char !== "1") break;
    bytes++;
  }
  return bytes === 32;
}


/**
 * A Solana transaction signature is a Base58 encoding of exactly 64 bytes.
 * Character and encoded-string length checks alone do not establish that.
 */
export function isValidSolanaSignature(value) {
  if (typeof value !== "string" || value.length < 64 || value.length > 88) return false;
  let number = 0n;
  for (const char of value) {
    const digit = BASE58.indexOf(char);
    if (digit < 0) return false;
    number = number * 58n + BigInt(digit);
  }
  let bytes = 0;
  while (number > 0n) { bytes++; number >>= 8n; }
  for (const char of value) {
    if (char !== "1") break;
    bytes++;
  }
  return bytes === 64;
}

function formatAtomic(amount, decimals) {
  const value = BigInt(amount);
  const scale = 10n ** BigInt(decimals);
  const whole = value / scale;
  const fraction = (value % scale).toString().padStart(decimals, "0");
  return decimals ? whole.toString() + "." + fraction : whole.toString();
}

function positiveSlot(context) {
  return Number.isSafeInteger(context?.slot) && context.slot >= 0 ? context.slot : null;
}

export async function reconcileWalletReadOnly({ owner, getBalance, getTokenAccountsByOwner, getMultipleAccounts }) {
  if (!isValidSolanaPublicKey(owner)) return { ok: false, reason: "Invalid Solana public address" };
  if (typeof getBalance !== "function" || typeof getTokenAccountsByOwner !== "function" ||
      typeof getMultipleAccounts !== "function") {
    return { ok: false, reason: "Read-only RPC functions are not configured" };
  }

  let native;
  let classic;
  let token2022;
  try {
    [native, classic, token2022] = await Promise.all([
      getBalance(owner, { commitment: "finalized" }),
      getTokenAccountsByOwner(owner, TOKEN_PROGRAMS[0], { encoding: "jsonParsed", commitment: "finalized" }),
      getTokenAccountsByOwner(owner, TOKEN_PROGRAMS[1], { encoding: "jsonParsed", commitment: "finalized" })
    ]);
  } catch {
    // Do not leak provider internals or return a partial wallet view.
    return { ok: false, reason: "Finalized wallet RPC reconciliation unavailable; no wallet snapshot returned" };
  }
  if (!native || !Number.isSafeInteger(native.value) || native.value < 0) {
    return { ok: false, reason: "Finalized native balance response is invalid" };
  }
  const nativeSlot = positiveSlot(native.context);
  const classicSlot = positiveSlot(classic?.context);
  const token2022Slot = positiveSlot(token2022?.context);
  if (nativeSlot === null || classicSlot === null || token2022Slot === null) {
    return { ok: false, reason: "Finalized wallet response is missing a valid context slot" };
  }

  const accountSets = [
    [classic, TOKEN_PROGRAMS[0]],
    [token2022, TOKEN_PROGRAMS[1]]
  ];
  const positions = new Map();
  const seenAccountAddresses = new Set();
  let accountCount = 0;
  for (const [response, expectedProgram] of accountSets) {
    const accounts = response?.value;
    if (!Array.isArray(accounts)) return { ok: false, reason: "Finalized token-account response is invalid" };
    accountCount += accounts.length;
    if (accountCount > 2000) return { ok: false, reason: "Wallet token account count exceeds safe response limit" };
    for (const item of accounts) {
      const accountAddress = item?.pubkey;
      const accountData = item?.account?.data;
      const parsed = accountData?.parsed;
      const info = parsed?.info;
      const mint = info?.mint;
      const expectedParsedProgram = PARSED_TOKEN_PROGRAMS[TOKEN_PROGRAMS.indexOf(expectedProgram)];
      if (!isValidSolanaPublicKey(accountAddress) || seenAccountAddresses.has(accountAddress)) {
        return { ok: false, reason: "Token account address is invalid or duplicated; refusing partial wallet snapshot" };
      }
      seenAccountAddresses.add(accountAddress);
      const amount = info?.tokenAmount?.amount;
      const decimals = info?.tokenAmount?.decimals;
      if (!isValidSolanaPublicKey(mint) ||
          info.owner !== owner || item?.account?.owner !== expectedProgram ||
          accountData?.program !== expectedParsedProgram || parsed?.type !== "account" ||
          info.state !== "initialized" || typeof info.isNative !== "boolean" ||
          !validateTokenAccountExtensions(info, expectedProgram) ||
          typeof amount !== "string" || amount.length > MAX_TOKEN_AMOUNT_DIGITS || !/^\d+$/.test(amount) ||
          !Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
        return { ok: false, reason: "Token account parsing failed: state, program, extensions, or parsed data failed validation; refusing partial wallet snapshot" };
      }
      const atomic = BigInt(amount);
      const existing = positions.get(mint);
      if (existing && existing.decimals !== decimals) {
        return { ok: false, reason: "Token mint returned inconsistent decimals" };
      }
      if (existing && existing.tokenProgram !== expectedProgram) {
        return { ok: false, reason: "Token mint is associated with conflicting token programs" };
      }
      positions.set(mint, {
        mint, decimals, tokenProgram: expectedProgram,
        amountAtomic: ((existing ? BigInt(existing.amountAtomic) : 0n) + atomic).toString(),
        tokenAccounts: (existing?.tokenAccounts || 0) + 1
      });
    }
  }
  const mintEntries = [...positions.values()];
  const minimumMintSlot = Math.max(classicSlot, token2022Slot);
  const mintAccounts = [];
  let mintSlot = minimumMintSlot;
  try {
    // Solana getMultipleAccounts accepts at most 100 addresses per request.
    for (let offset = 0; offset < mintEntries.length; offset += MAX_MINT_ACCOUNTS_PER_REQUEST) {
      const batch = mintEntries.slice(offset, offset + MAX_MINT_ACCOUNTS_PER_REQUEST);
      const response = await getMultipleAccounts(
        batch.map(item => item.mint),
        { encoding: "jsonParsed", commitment: "finalized", minContextSlot: mintSlot }
      );
      const responseSlot = positiveSlot(response?.context);
      if (responseSlot === null || responseSlot < mintSlot ||
          !Array.isArray(response?.value) || response.value.length !== batch.length) {
        return { ok: false, reason: "Finalized mint-state response is incomplete or stale; no wallet snapshot returned" };
      }
      mintSlot = Math.max(mintSlot, responseSlot);
      mintAccounts.push(...response.value);
    }
  } catch {
    return { ok: false, reason: "Finalized mint-state RPC verification unavailable; no wallet snapshot returned" };
  }
  const verifiedPositions = [];
  for (let index = 0; index < mintEntries.length; index++) {
    const position = mintEntries[index];
    const account = mintAccounts[index];
    const data = account?.data;
    const parsed = data?.parsed;
    const info = parsed?.info;
    const expectedParsedProgram = PARSED_TOKEN_PROGRAMS[TOKEN_PROGRAMS.indexOf(position.tokenProgram)];
    const supply = info?.supply;
    if (!account || account.executable !== false || account.owner !== position.tokenProgram ||
        data?.program !== expectedParsedProgram || parsed?.type !== "mint" ||
        info.isInitialized !== true || info.decimals !== position.decimals ||
        !validateMintAuthority(info.mintAuthority) || !validateMintAuthority(info.freezeAuthority) ||
        typeof supply !== "string" || supply.length > MAX_MINT_SUPPLY_DIGITS || !/^\d+$/.test(supply) ||
        !validateMintExtensions(info, position.tokenProgram)) {
      return { ok: false, reason: "Mint owner, initialization, decimals, authorities, supply, or extensions failed verification; no wallet snapshot returned" };
    }
    if (BigInt(position.amountAtomic) > BigInt(supply)) {
      return { ok: false, reason: "Aggregated token-account balance exceeds verified mint supply; no wallet snapshot returned" };
    }
    if (BigInt(position.amountAtomic) === 0n) continue;
    verifiedPositions.push({
      mint: position.mint,
      decimals: position.decimals,
      amountAtomic: position.amountAtomic,
      tokenAccounts: position.tokenAccounts,
      mintSupplyAtomic: supply,
      mintAuthorityPresent: info.mintAuthority !== null,
      freezeAuthorityPresent: info.freezeAuthority !== null,
      mintExtensions: []
    });
  }
  return {
    ok: true,
    mode: "read-only-wallet-reconciliation",
    execution: "not-authorized",
    owner,
    commitment: "finalized",
    native: {
      asset: "SOL",
      symbol: "SOL",
      decimals: 9,
      amountAtomic: String(native.value),
      amount: formatAtomic(String(native.value), 9)
    },
    positions: verifiedPositions.sort((a, b) => a.mint.localeCompare(b.mint)),
    tokenAccountCount: accountCount,
    tokenAccountStateVerified: true,
    mintStateVerified: true,
    mintExtensionPolicy: "no Token-2022 mint extensions accepted until explicitly implemented",
    token2022ExtensionPolicy: "immutableOwner only for token accounts; unknown and transfer-behavior extensions rejected",
    slots: {
      native: nativeSlot,
      classicToken: classicSlot,
      token2022: token2022Slot,
      mint: mintSlot,
      minimum: Math.min(nativeSlot, classicSlot, token2022Slot, mintSlot),
      maximum: Math.max(nativeSlot, classicSlot, token2022Slot, mintSlot)
    },
    consistency: "separate finalized RPC reads; context slots required and reported, not claimed atomic",
    observedAt: new Date().toISOString()
  };
}
