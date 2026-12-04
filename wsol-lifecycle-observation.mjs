const WSOL_MINT = "So11111111111111111111111111111111111111112";
const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const TOKEN_PROGRAMS = new Set([SPL_TOKEN_PROGRAM, TOKEN_2022_PROGRAM]);
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const MAX_U64 = (1n << 64n) - 1n;

function canonicalPubkey(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44 ||
      !/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) return false;
  let number = 0n;
  for (const char of value) number = number * 58n + BigInt(BASE58.indexOf(char));
  const bytes = [];
  while (number > 0n) { bytes.unshift(Number(number & 255n)); number >>= 8n; }
  for (let i = 0; i < value.length && value[i] === "1"; i++) bytes.unshift(0);
  return bytes.length === 32;
}

function canonicalBase58Bytes(value, expectedLength) {
  if (typeof value !== "string" || value.length < expectedLength ||
      value.length > Math.ceil(expectedLength * Math.log(256) / Math.log(58)) ||
      !/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) return false;
  let number = 0n;
  for (const char of value) number = number * 58n + BigInt(BASE58.indexOf(char));
  const bytes = [];
  while (number > 0n) { bytes.unshift(Number(number & 255n)); number >>= 8n; }
  for (let i = 0; i < value.length && value[i] === "1"; i++) bytes.unshift(0);
  return bytes.length === expectedLength;
}

function snapshot(value, limits = { nodes: 0 }) {
  function visit(input, depth) {
    limits.nodes += 1;
    if (limits.nodes > 30000 || depth > 12) throw new Error("WSOL evidence exceeds snapshot limits");
    if (input === null || typeof input === "string" || typeof input === "boolean" ||
        (typeof input === "number" && Number.isSafeInteger(input))) return input;
    if (typeof input !== "object") throw new Error("WSOL evidence contains unsupported values");
    if (Array.isArray(input)) {
      if (Object.getPrototypeOf(input) !== Array.prototype) throw new Error("WSOL evidence array is not plain");
      const length = Object.getOwnPropertyDescriptor(input, "length")?.value;
      if (!Number.isSafeInteger(length) || length < 0 || length > 4096) throw new Error("WSOL evidence array length is invalid");
      const keys = Reflect.ownKeys(input);
      if (keys.length !== length + 1 || !keys.includes("length")) throw new Error("WSOL evidence array is sparse or decorated");
      const copy = [];
      for (let i = 0; i < length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(input, String(i));
        if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) throw new Error("WSOL evidence array contains an accessor or hole");
        copy.push(visit(descriptor.value, depth + 1));
      }
      return copy;
    }
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) throw new Error("WSOL evidence record is not plain");
    const keys = Reflect.ownKeys(input);
    if (keys.length > 64 || keys.some(key => typeof key !== "string")) throw new Error("WSOL evidence record has unsupported keys");
    const copy = Object.create(null);
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) throw new Error("WSOL evidence record contains an accessor or hidden field");
      copy[key] = visit(descriptor.value, depth + 1);
    }
    return copy;
  }
  return visit(value, 0);
}

function reject(reason) {
  return Object.freeze({
    schema: "solana-wsol-lifecycle-observation/v1",
    status: "rejected",
    verified: false,
    wrappedSolLifecycleVerified: false,
    reason
  });
}

function validU64(value) {
  return typeof value === "string" && value.length <= 20 &&
    /^(?:0|[1-9][0-9]*)$/.test(value) && BigInt(value) <= MAX_U64;
}

function validSignedU64Delta(value) {
  if (typeof value !== "string" || value.length > 21 ||
      !/^(?:0|-?[1-9][0-9]*)$/.test(value)) return false;
  const amount = BigInt(value);
  return amount >= -MAX_U64 && amount <= MAX_U64;
}

/**
 * Correlates WSOL-native-mint account pre/post snapshots with finalized native
 * balance deltas and recognized SyncNative, token-transfer, native-transfer,
 * and CloseAccount observations. It deliberately does not claim historical
 * state authenticity, instruction-level attribution, or complete route flow.
 */
export function buildWsolLifecycleObservation(input) {
  try {
    const value = snapshot(input);
    const arrays = [
      "resolvedAccountKeys", "nativeBalanceDeltas", "historicalTokenAccounts",
      "syncNativeObservations", "tokenTransferObservations",
      "nativeTransferObservations", "tokenCloseObservations"
    ];
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        arrays.some(key => !Array.isArray(value[key])) ||
        !canonicalBase58Bytes(value.transactionSignature, 64) ||
        value.expectedTransactionSignature !== value.transactionSignature ||
        !Number.isSafeInteger(value.transactionSlot) || value.transactionSlot < 1 ||
        value.expectedTransactionSlot !== value.transactionSlot ||
        !Number.isSafeInteger(value.transactionAccountCount) ||
        value.transactionAccountCount < 1 || value.transactionAccountCount > 256 ||
        value.resolvedAccountKeys.length !== value.transactionAccountCount ||
        value.nativeBalanceDeltas.length !== value.transactionAccountCount ||
        value.historicalTokenAccounts.length > 256 ||
        value.syncNativeObservations.length > 512 ||
        value.tokenTransferObservations.length > 512 ||
        value.nativeTransferObservations.length > 512 ||
        value.tokenCloseObservations.length > 512) {
      return reject("invalid-or-incomplete-wsol-evidence-inventory");
    }
    const keys = value.resolvedAccountKeys;
    if (keys.some(key => !canonicalPubkey(key)) || new Set(keys).size !== keys.length) {
      return reject("resolved-account-key-inventory-invalid");
    }
    const balances = new Map();
    for (let i = 0; i < value.nativeBalanceDeltas.length; i++) {
      const row = value.nativeBalanceDeltas[i];
      if (!row || row.accountIndex !== i || row.pubkey !== keys[i] ||
          !validU64(row.preBalanceLamports) || !validU64(row.postBalanceLamports) ||
          !validSignedU64Delta(row.deltaLamports) ||
          BigInt(row.postBalanceLamports) - BigInt(row.preBalanceLamports) !== BigInt(row.deltaLamports)) {
        return reject("native-balance-delta-inventory-not-exactly-bound-to-account-keys");
      }
      balances.set(row.pubkey, row);
    }

    const historical = new Map();
    for (const account of value.historicalTokenAccounts) {
      if (!account || !canonicalPubkey(account.accountPubkey) ||
          !keys.includes(account.accountPubkey) || historical.has(account.accountPubkey) ||
          !account.preState || !account.postState ||
          account.preState.status !== "decoded-observation-not-authenticated" ||
          account.postState.status !== "decoded-observation-not-authenticated" ||
          account.preState.verified !== false || account.postState.verified !== false ||
          !canonicalPubkey(account.preState.ownerProgramId) ||
          account.preState.ownerProgramId !== account.postState.ownerProgramId ||
          account.preState.ownerProgramId !== SPL_TOKEN_PROGRAM ||
          !validU64(account.preState.lamports) || !validU64(account.postState.lamports) ||
          !validU64(account.preState.amount) || !validU64(account.postState.amount) ||
          (account.preState.isNativeReserveLamports !== null &&
            !validU64(account.preState.isNativeReserveLamports)) ||
          (account.postState.isNativeReserveLamports !== null &&
            !validU64(account.postState.isNativeReserveLamports)) ||
          !canonicalPubkey(account.preState.mint) || account.preState.mint !== account.postState.mint ||
          !canonicalPubkey(account.preState.tokenOwner) || account.preState.tokenOwner !== account.postState.tokenOwner) {
        return reject("historical-token-account-observation-invalid-or-ambiguous");
      }
      historical.set(account.accountPubkey, account);
    }

    const syncByAccount = new Map();
    for (const row of value.syncNativeObservations) {
      if (!row || !["outer", "cpi"].includes(row.scope) ||
          !Number.isInteger(row.outerInstructionIndex) || row.outerInstructionIndex < 0 ||
          row.outerInstructionIndex > 255 || row.instruction !== "SyncNative" ||
          !TOKEN_PROGRAMS.has(row.tokenProgramId) || !canonicalPubkey(row.tokenAccountPubkey) ||
          (row.scope === "cpi" && (!Number.isSafeInteger(row.invocationIndex) ||
            row.invocationIndex < 0 || !canonicalPubkey(row.parentProgramId)))) {
        return reject("malformed-sync-native-observation");
      }
      const syncKey = `${row.tokenProgramId}:${row.tokenAccountPubkey}`;
      syncByAccount.set(syncKey, (syncByAccount.get(syncKey) ?? 0) + 1);
    }
    for (const row of value.tokenTransferObservations) {
      if (!row || !["outer", "inner"].includes(row.scope) ||
          !Number.isInteger(row.outerInstructionIndex) || row.outerInstructionIndex < 0 ||
          row.outerInstructionIndex > 255 || !TOKEN_PROGRAMS.has(row.programId) ||
          !Array.isArray(row.accountPubkeys) || row.accountPubkeys.length > 256 ||
          row.accountPubkeys.some(key => !canonicalPubkey(key))) {
        return reject("malformed-token-transfer-observation");
      }
    }
    for (const row of value.nativeTransferObservations) {
      if (!row || !["outer", "cpi"].includes(row.scope) ||
          !Number.isInteger(row.outerInstructionIndex) || row.outerInstructionIndex < 0 ||
          row.outerInstructionIndex > 255 ||
          !canonicalPubkey(row.sourcePubkey) || !canonicalPubkey(row.destinationPubkey) ||
          !(validU64(row.lamports) || (row.lamports === null && row.amountSemantics === "source-account-full-drain")) ||
          (row.scope === "cpi" && (!Number.isSafeInteger(row.invocationIndex) ||
            row.invocationIndex < 0 || !canonicalPubkey(row.parentProgramId)))) {
        return reject("malformed-native-transfer-observation");
      }
    }
    for (const row of value.tokenCloseObservations) {
      if (!row || !["outer", "cpi"].includes(row.scope) ||
          !Number.isInteger(row.outerInstructionIndex) || row.outerInstructionIndex < 0 ||
          row.outerInstructionIndex > 255 || !TOKEN_PROGRAMS.has(row.tokenProgramId) ||
          !canonicalPubkey(row.closedTokenAccountPubkey) ||
          !canonicalPubkey(row.lamportDestinationPubkey) ||
          (row.scope === "cpi" && (!Number.isSafeInteger(row.invocationIndex) ||
            row.invocationIndex < 0 || !canonicalPubkey(row.parentProgramId)))) {
        return reject("malformed-token-close-observation");
      }
    }

    const wsolCandidates = [];
    for (const [pubkey, account] of historical) {
      if (account.preState.mint !== WSOL_MINT) continue;
      const transactionAccountIndex = keys.indexOf(pubkey);
      const balance = balances.get(pubkey) ?? null;
      const preReserve = account.preState.isNativeReserveLamports;
      const postReserve = account.postState.isNativeReserveLamports;
      const nativeReserveStable = preReserve !== null && postReserve !== null &&
        preReserve === postReserve;
      const preBackingResidual = preReserve === null ? null :
        (BigInt(account.preState.lamports) - BigInt(preReserve) - BigInt(account.preState.amount)).toString();
      const postBackingResidual = postReserve === null ? null :
        (BigInt(account.postState.lamports) - BigInt(postReserve) - BigInt(account.postState.amount)).toString();
      const accountBalanceMatchesHistoricalPost = balance !== null &&
        balance.postBalanceLamports === account.postState.lamports;
      const accountPreBalanceMatchesHistoricalPre = balance !== null &&
        balance.preBalanceLamports === account.preState.lamports;
      const amountDelta = BigInt(account.postState.amount) - BigInt(account.preState.amount);
      const lamportsDelta = balance === null ? null : BigInt(balance.deltaLamports);
      const nativeMovementResidual = lamportsDelta === null ? null :
        (lamportsDelta - amountDelta).toString();
      const syncCount = syncByAccount.get(`${account.preState.ownerProgramId}:${pubkey}`) ?? 0;
      const closeRows = value.tokenCloseObservations.filter(row =>
        row.tokenProgramId === account.preState.ownerProgramId &&
        row.closedTokenAccountPubkey === pubkey);
      const tokenTransfers = value.tokenTransferObservations.filter(row =>
        row.programId === account.preState.ownerProgramId &&
        row.accountPubkeys.includes(pubkey));
      const nativeTransfers = value.nativeTransferObservations.filter(row =>
        row.sourcePubkey === pubkey || row.destinationPubkey === pubkey);
      wsolCandidates.push(Object.freeze({
        tokenAccountPubkey: pubkey,
        transactionAccountIndex,
        transactionAccountKeyBound: transactionAccountIndex >= 0 && keys[transactionAccountIndex] === pubkey,
        finalizedNativeBalanceRowPresent: balance !== null,
        tokenProgramId: account.preState.ownerProgramId,
        tokenOwnerObserved: account.preState.tokenOwner,
        preLamportsObserved: account.preState.lamports,
        postLamportsObserved: account.postState.lamports,
        preAmountObserved: account.preState.amount,
        postAmountObserved: account.postState.amount,
        nativeReserveLamportsObserved: preReserve,
        nativeReserveStableObserved: nativeReserveStable,
        preBackingResidualLamports: preBackingResidual,
        postBackingResidualLamports: postBackingResidual,
        preBackingConsistentObserved: preBackingResidual === "0",
        postBackingConsistentObserved: postBackingResidual === "0",
        transactionNativeBalanceMatchesHistoricalPre: accountPreBalanceMatchesHistoricalPre,
        transactionNativeBalanceMatchesHistoricalPost: accountBalanceMatchesHistoricalPost,
        tokenAmountDeltaLamports: amountDelta.toString(),
        accountNativeLamportsDelta: balance?.deltaLamports ?? null,
        nativeMovementResidualLamports: nativeMovementResidual,
        syncNativeObservationCount: syncCount,
        tokenTransferObservationCount: tokenTransfers.length,
        nativeTransferObservationCount: nativeTransfers.length,
        closeAccountObservationCount: closeRows.length,
        closeRefundDestinations: Object.freeze([...new Set(closeRows.map(row => row.lamportDestinationPubkey))]),
        nativeMintObserved: true,
        wrappedSolLifecycleVerified: false
      }));
    }

    return Object.freeze({
      schema: "solana-wsol-lifecycle-observation/v1",
      status: "wsol-native-mint-and-balance-observations-correlated",
      verified: false,
      wrappedSolLifecycleVerified: false,
      transactionSignature: value.transactionSignature,
      transactionSlot: value.transactionSlot,
      transactionAccountCount: value.transactionAccountCount,
      wsolAccountCandidateCount: wsolCandidates.length,
      wsolAccountCandidates: Object.freeze(wsolCandidates),
      limitations: Object.freeze([
        "historical-token-account-capture-authenticity-and-event-completeness-not-verified",
        "classic-spl-token-account-decoding-does-not-cover-token-2022-extensions",
        "pre-post-backing-consistency-does-not-prove-instruction-level-lamport-attribution",
        "native-and-token-transfer-observations-may-be-incomplete-or-ambiguous",
        "close-destination-balance-delta-may-include-unrelated-inflows",
        "wsol-principal-source-and-destination-flow-not-verified",
        "route-level-cpi-semantics-and-ownership-authority-not-verified"
      ])
    });
  } catch (error) {
    return reject(error instanceof Error ? error.message : "wsol-evidence-inspection-failed");
  }
}
