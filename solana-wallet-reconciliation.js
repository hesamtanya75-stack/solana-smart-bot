const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const TOKEN_PROGRAMS = Object.freeze([
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
]);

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

function validateTokenBalanceIndexes(rows) {
  if (!Array.isArray(rows)) {
    return { ok: false, reason: "Finalized transaction token-balance arrays are missing" };
  }
  const indexes = new Set();
  const programs = new Map();
  for (const row of rows) {
    if (!Number.isSafeInteger(row?.accountIndex) || row.accountIndex < 0 ||
        indexes.has(row.accountIndex) || !isValidSolanaPublicKey(row?.mint)) {
      return { ok: false, reason: "Finalized transaction token-balance indexes or mints are malformed or duplicated" };
    }
    if (!TOKEN_PROGRAMS.includes(row?.programId)) {
      return { ok: false, reason: "Finalized transaction token program is malformed or unsupported" };
    }
    const existingProgram = programs.get(row.mint);
    if (existingProgram && existingProgram !== row.programId) {
      return { ok: false, reason: "Finalized transaction mint has inconsistent token program ownership" };
    }
    indexes.add(row.accountIndex);
    programs.set(row.mint, row.programId);
  }
  return { ok: true, programs };
}

function readOwnerMintAmount(rows, owner, mint) {
  if (!Array.isArray(rows)) return { ok: false, reason: "Finalized transaction token-balance arrays are missing" };
  let total = 0n;
  let decimals = null;
  let found = false;
  const indexes = new Set();
  for (const row of rows) {
    if (row?.mint !== mint) continue;
    if (typeof row.owner !== "string" || !isValidSolanaPublicKey(row.owner)) {
      return { ok: false, reason: "Matching-mint token-balance entry is missing a valid owner" };
    }
    if (row.owner !== owner) continue;
    if (!Number.isSafeInteger(row.accountIndex) || row.accountIndex < 0 ||
        indexes.has(row.accountIndex) ||
        !row.uiTokenAmount || typeof row.uiTokenAmount.amount !== "string" ||
        !/^\d+$/.test(row.uiTokenAmount.amount) ||
        !Number.isInteger(row.uiTokenAmount.decimals) ||
        row.uiTokenAmount.decimals < 0 || row.uiTokenAmount.decimals > 18) {
      return { ok: false, reason: "Matching owner token-balance entry is malformed or duplicated" };
    }
    if (decimals !== null && decimals !== row.uiTokenAmount.decimals) {
      return { ok: false, reason: "Matching owner token-balance decimals are inconsistent" };
    }
    indexes.add(row.accountIndex);
    decimals = row.uiTokenAmount.decimals;
    total += BigInt(row.uiTokenAmount.amount);
    found = true;
  }
  return { ok: true, found, amountAtomic: total.toString(), decimals };
}

/**
 * Verify net SPL-token settlement for one wallet from finalized transaction
 * metadata. This is a read-only evidence check, not transaction authorization.
 * Native SOL settlement is intentionally unsupported here because fee/rent
 * effects need a separate explicit accounting model.
 */
export function verifyFinalizedTokenSettlement({
  owner, inputMint, outputMint, inputAmountAtomic, minOutputAmountAtomic, transactionMeta
}) {
  if (!isValidSolanaPublicKey(owner) || !isValidSolanaPublicKey(inputMint) ||
      !isValidSolanaPublicKey(outputMint) || inputMint === outputMint ||
      inputMint === "11111111111111111111111111111111" || outputMint === "11111111111111111111111111111111" ||
      typeof inputAmountAtomic !== "string" || !/^[1-9]\d*$/.test(inputAmountAtomic) ||
      typeof minOutputAmountAtomic !== "string" || !/^[1-9]\d*$/.test(minOutputAmountAtomic)) {
    return { ok: false, reason: "Token settlement expectations are invalid" };
  }
  if (!transactionMeta || typeof transactionMeta !== "object" ||
      Array.isArray(transactionMeta) || transactionMeta.err !== null) {
    return { ok: false, reason: "Successful finalized transaction metadata is required" };
  }
  const pre = transactionMeta.preTokenBalances;
  const post = transactionMeta.postTokenBalances;
  const preIndexes = validateTokenBalanceIndexes(pre);
  const postIndexes = validateTokenBalanceIndexes(post);
  if (!preIndexes.ok) return preIndexes;
  if (!postIndexes.ok) return postIndexes;
  for (const [mint, programId] of preIndexes.programs) {
    if (postIndexes.programs.has(mint) && postIndexes.programs.get(mint) !== programId) {
      return { ok: false, reason: "Finalized transaction mint changed token program ownership" };
    }
  }
  const inputPre = readOwnerMintAmount(pre, owner, inputMint);
  const inputPost = readOwnerMintAmount(post, owner, inputMint);
  const outputPre = readOwnerMintAmount(pre, owner, outputMint);
  const outputPost = readOwnerMintAmount(post, owner, outputMint);
  for (const value of [inputPre, inputPost, outputPre, outputPost]) {
    if (!value.ok) return value;
  }
  if ((!inputPre.found && !inputPost.found) || (!outputPre.found && !outputPost.found)) {
    return { ok: false, reason: "Finalized transaction is missing owner token-balance evidence" };
  }
  const inputDecimals = inputPre.decimals ?? inputPost.decimals;
  const outputDecimals = outputPre.decimals ?? outputPost.decimals;
  if ((inputPre.decimals !== null && inputPost.decimals !== null && inputPre.decimals !== inputPost.decimals) ||
      (outputPre.decimals !== null && outputPost.decimals !== null && outputPre.decimals !== outputPost.decimals)) {
    return { ok: false, reason: "Token decimals changed across finalized transaction" };
  }
  const inputBefore = BigInt(inputPre.amountAtomic);
  const inputAfter = BigInt(inputPost.amountAtomic);
  const outputBefore = BigInt(outputPre.amountAtomic);
  const outputAfter = BigInt(outputPost.amountAtomic);
  if (inputBefore < inputAfter || outputAfter < outputBefore) {
    return { ok: false, reason: "Finalized wallet token deltas have unexpected direction" };
  }
  const inputSpent = inputBefore - inputAfter;
  const outputReceived = outputAfter - outputBefore;
  if (inputSpent !== BigInt(inputAmountAtomic) || outputReceived < BigInt(minOutputAmountAtomic)) {
    return {
      ok: false,
      reason: "Finalized wallet token deltas do not satisfy the expected swap settlement",
      inputSpentAtomic: inputSpent.toString(),
      outputReceivedAtomic: outputReceived.toString()
    };
  }
  return {
    ok: true,
    mode: "read-only-finalized-token-settlement",
    execution: "not-authorized",
    owner, inputMint, outputMint,
    inputSpentAtomic: inputSpent.toString(),
    outputReceivedAtomic: outputReceived.toString(),
    inputDecimals, outputDecimals
  };
}

export async function reconcileWalletReadOnly({ owner, getBalance, getTokenAccountsByOwner }) {
  if (!isValidSolanaPublicKey(owner)) return { ok: false, reason: "Invalid Solana public address" };
  if (typeof getBalance !== "function" || typeof getTokenAccountsByOwner !== "function") {
    return { ok: false, reason: "Read-only RPC functions are not configured" };
  }

  // Read finalized snapshots in ascending context-slot order. minContextSlot
  // prevents a later RPC read from silently coming from an older bank, while
  // still making no claim that independent RPC calls form one atomic snapshot.
  const native = await getBalance(owner, { commitment: "finalized" });
  if (!native || !Number.isSafeInteger(native.value) || native.value < 0) {
    return { ok: false, reason: "Finalized native balance response is invalid" };
  }
  const nativeSlot = positiveSlot(native.context);
  if (nativeSlot === null) {
    return { ok: false, reason: "Finalized native balance is missing a valid context slot" };
  }

  const classic = await getTokenAccountsByOwner(owner, TOKEN_PROGRAMS[0], {
    encoding: "jsonParsed", commitment: "finalized", minContextSlot: nativeSlot
  });
  const classicSlot = positiveSlot(classic?.context);
  if (classicSlot === null || classicSlot < nativeSlot) {
    return { ok: false, reason: "Classic token snapshot regressed below the native finalized context slot" };
  }

  const token2022 = await getTokenAccountsByOwner(owner, TOKEN_PROGRAMS[1], {
    encoding: "jsonParsed", commitment: "finalized", minContextSlot: classicSlot
  });
  const token2022Slot = positiveSlot(token2022?.context);
  if (token2022Slot === null || token2022Slot < classicSlot) {
    return { ok: false, reason: "Token-2022 snapshot regressed below the classic-token finalized context slot" };
  }

  const accountSets = [
    [classic, TOKEN_PROGRAMS[0]],
    [token2022, TOKEN_PROGRAMS[1]]
  ];
  const positions = new Map();
  let accountCount = 0;
  for (const [response, expectedProgram] of accountSets) {
    const accounts = response?.value;
    if (!Array.isArray(accounts)) return { ok: false, reason: "Finalized token-account response is invalid" };
    accountCount += accounts.length;
    if (accountCount > 2000) return { ok: false, reason: "Wallet token account count exceeds safe response limit" };
    for (const item of accounts) {
      const info = item?.account?.data?.parsed?.info;
      const mint = info?.mint;
      const amount = info?.tokenAmount?.amount;
      const decimals = info?.tokenAmount?.decimals;
      if (!isValidSolanaPublicKey(mint) ||
          info.owner !== owner || item?.account?.owner !== expectedProgram ||
          typeof amount !== "string" || !/^\d+$/.test(amount) ||
          !Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
        return { ok: false, reason: "Token account parsing failed; refusing partial wallet snapshot" };
      }
      const atomic = BigInt(amount);
      if (atomic === 0n) continue;
      const existing = positions.get(mint);
      if (existing && existing.decimals !== decimals) {
        return { ok: false, reason: "Token mint returned inconsistent decimals" };
      }
      positions.set(mint, {
        mint, decimals,
        amountAtomic: ((existing ? BigInt(existing.amountAtomic) : 0n) + atomic).toString(),
        tokenAccounts: (existing?.tokenAccounts || 0) + 1
      });
    }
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
    positions: [...positions.values()].sort((a, b) => a.mint.localeCompare(b.mint)),
    tokenAccountCount: accountCount,
    slots: {
      native: nativeSlot,
      classicToken: classicSlot,
      token2022: token2022Slot
    },
    consistency: "sequential finalized reads with monotonic minContextSlot; not an atomic snapshot",
    observedAt: new Date().toISOString()
  };
}
