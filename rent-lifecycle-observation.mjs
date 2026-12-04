const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const ASSOCIATED_TOKEN_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const TOKEN_PROGRAMS = new Set([
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
]);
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

function snapshot(value, limits = { nodes: 0 }) {
  const maxNodes = 20000;
  const maxDepth = 10;
  function visit(input, depth) {
    limits.nodes += 1;
    if (limits.nodes > maxNodes || depth > maxDepth) throw new Error("rent evidence exceeds snapshot limits");
    if (input === null || typeof input === "string" || typeof input === "boolean" ||
        (typeof input === "number" && Number.isSafeInteger(input))) return input;
    if (typeof input !== "object") throw new Error("rent evidence contains unsupported values");
    if (Array.isArray(input)) {
      if (Object.getPrototypeOf(input) !== Array.prototype) throw new Error("rent evidence array is not plain");
      const length = Object.getOwnPropertyDescriptor(input, "length")?.value;
      if (!Number.isSafeInteger(length) || length < 0 || length > 4096) throw new Error("rent evidence array length is invalid");
      const keys = Reflect.ownKeys(input);
      if (keys.length !== length + 1 || !keys.includes("length")) throw new Error("rent evidence array is sparse or decorated");
      const copy = [];
      for (let i = 0; i < length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(input, String(i));
        if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) throw new Error("rent evidence array contains an accessor or hole");
        copy.push(visit(descriptor.value, depth + 1));
      }
      return copy;
    }
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) throw new Error("rent evidence record is not plain");
    const keys = Reflect.ownKeys(input);
    if (keys.length > 64 || keys.some(key => typeof key !== "string")) throw new Error("rent evidence record has unsupported keys");
    const copy = Object.create(null);
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) throw new Error("rent evidence record contains an accessor or hidden field");
      copy[key] = visit(descriptor.value, depth + 1);
    }
    return copy;
  }
  return visit(value, 0);
}

function reject(reason) {
  return Object.freeze({
    schema: "solana-rent-lifecycle-observation/v1",
    status: "rejected",
    verified: false,
    rentLifecycleVerified: false,
    reason
  });
}

/**
 * Correlates recognized account creation/ATA/CloseAccount observations with
 * the complete finalized native balance-delta inventory. All amounts and
 * roles remain observations; this does not prove rent exemption, authorization,
 * refund attribution, or complete instruction coverage.
 */
export function buildRentLifecycleObservation(input) {
  try {
    const value = snapshot(input);
    const requiredArrays = [
      "resolvedAccountKeys", "nativeBalanceDeltas", "nativeAccountCreationObservations",
      "associatedTokenAccountCreationObservations", "tokenCloseObservations"
    ];
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        requiredArrays.some(key => !Array.isArray(value[key])) ||
        !Number.isSafeInteger(value.transactionAccountCount) ||
        value.transactionAccountCount < 1 || value.transactionAccountCount > 256 ||
        value.resolvedAccountKeys.length !== value.transactionAccountCount ||
        value.nativeBalanceDeltas.length !== value.transactionAccountCount ||
        value.nativeAccountCreationObservations.length > 512 ||
        value.associatedTokenAccountCreationObservations.length > 512 ||
        value.tokenCloseObservations.length > 512) {
      return reject("invalid-or-incomplete-rent-evidence-inventory");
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

    const creations = value.nativeAccountCreationObservations;
    const closes = value.tokenCloseObservations;
    const atas = value.associatedTokenAccountCreationObservations;
    for (const row of creations) {
      if (!row || !["outer", "cpi"].includes(row.scope) ||
          !Number.isInteger(row.outerInstructionIndex) || row.outerInstructionIndex < 0 ||
          row.outerInstructionIndex > 255 || row.instruction !== "CreateAccount" ||
          !canonicalPubkey(row.programId) || row.programId !== SYSTEM_PROGRAM ||
          !canonicalPubkey(row.payerPubkey) || !canonicalPubkey(row.newAccountPubkey) ||
          !validU64(row.lamports) ||
          (row.scope === "cpi" && (!Number.isSafeInteger(row.invocationIndex) ||
            row.invocationIndex < 0 || !canonicalPubkey(row.parentProgramId)))) {
        return reject("malformed-native-account-creation-observation");
      }
    }
    for (const row of closes) {
      if (!row || !["outer", "cpi"].includes(row.scope) ||
          !Number.isInteger(row.outerInstructionIndex) || row.outerInstructionIndex < 0 ||
          row.outerInstructionIndex > 255 || row.instruction !== "CloseAccount" ||
          !TOKEN_PROGRAMS.has(row.tokenProgramId) ||
          (row.scope === "cpi" && (!Number.isSafeInteger(row.invocationIndex) ||
            row.invocationIndex < 0 || !canonicalPubkey(row.parentProgramId))) ||
          !canonicalPubkey(row.closedTokenAccountPubkey) ||
          !canonicalPubkey(row.lamportDestinationPubkey)) {
        return reject("malformed-token-close-observation");
      }
    }
    for (const row of atas) {
      if (!row || !["outer", "cpi"].includes(row.scope) ||
          !Number.isInteger(row.outerInstructionIndex) || row.outerInstructionIndex < 0 ||
          row.outerInstructionIndex > 255 || !["Create", "CreateIdempotent"].includes(row.instruction) ||
          row.programId !== ASSOCIATED_TOKEN_PROGRAM ||
          (row.scope === "cpi" && (!Number.isSafeInteger(row.invocationIndex) ||
            row.invocationIndex < 0 || !canonicalPubkey(row.parentProgramId))) ||
          !canonicalPubkey(row.associatedTokenAccountPubkey) ||
          !canonicalPubkey(row.funderPubkey) ||
          !canonicalPubkey(row.walletPubkey) ||
          !canonicalPubkey(row.mintPubkey)) {
        return reject("malformed-associated-token-account-creation-observation");
      }
    }

    const creationCandidates = creations.map(row => {
      const balance = balances.get(row.newAccountPubkey) ?? null;
      // Only a close in a later outer instruction is orderable from this
      // evidence. Same-instruction CPI ordering is intentionally left unlinked.
      const laterCloses = closes.filter(close =>
        close.closedTokenAccountPubkey === row.newAccountPubkey &&
        close.outerInstructionIndex > row.outerInstructionIndex
      );
      // A close is uniquely attributable only when exactly one matching
      // creation precedes it. Otherwise duplicate creation observations could
      // cause the same close/refund to be linked to multiple candidates.
      const linkedClose = laterCloses.length === 1 &&
        creations.filter(create =>
          create.newAccountPubkey === row.newAccountPubkey &&
          create.outerInstructionIndex < laterCloses[0].outerInstructionIndex
        ).length === 1
        ? laterCloses[0]
        : null;
      return Object.freeze({
        scope: row.scope,
        outerInstructionIndex: row.outerInstructionIndex,
        newAccountPubkey: row.newAccountPubkey,
        payerPubkey: row.payerPubkey,
        declaredFundingLamports: row.lamports,
        newAccountBalanceDeltaLamports: balance?.deltaLamports ?? null,
        fundingResidualLamports: balance === null ? null :
          (BigInt(balance.deltaLamports) - BigInt(row.lamports)).toString(),
        matchingCloseObservationCount: laterCloses.length,
        linkedCloseDestinationPubkey: linkedClose?.lamportDestinationPubkey ?? null,
        rentDepositVerified: false,
        rentExemptionVerified: false,
        rentRefundVerified: false
      });
    });
    const ataCandidates = atas.map(row => {
      const matches = creations.filter(create =>
        create.scope === "cpi" &&
        create.parentProgramId === ASSOCIATED_TOKEN_PROGRAM &&
        create.outerInstructionIndex === row.outerInstructionIndex &&
        create.newAccountPubkey === row.associatedTokenAccountPubkey
      );
      const balance = balances.get(row.associatedTokenAccountPubkey) ?? null;
      return Object.freeze({
        outerInstructionIndex: row.outerInstructionIndex,
        associatedTokenAccountPubkey: row.associatedTokenAccountPubkey,
        funderPubkey: row.funderPubkey,
        matchingSystemCreateAccountCount: matches.length,
        systemCreateAccountObserved: matches.length === 1,
        accountBalanceDeltaLamports: balance?.deltaLamports ?? null,
        rentDebitVerified: false,
        rentExemptionVerified: false
      });
    });
    const closeCandidates = closes.map(row => {
      const balance = balances.get(row.lamportDestinationPubkey) ?? null;
      const closed = balances.get(row.closedTokenAccountPubkey) ?? null;
      return Object.freeze({
        scope: row.scope,
        outerInstructionIndex: row.outerInstructionIndex,
        closedTokenAccountPubkey: row.closedTokenAccountPubkey,
        refundDestinationPubkey: row.lamportDestinationPubkey,
        closedAccountBalanceDeltaLamports: closed?.deltaLamports ?? null,
        destinationBalanceDeltaLamports: balance?.deltaLamports ?? null,
        matchingCreationObservationCount: creations.filter(create =>
          create.newAccountPubkey === row.closedTokenAccountPubkey &&
          create.outerInstructionIndex < row.outerInstructionIndex
        ).length,
        refundDestinationMayDifferFromFunder: true,
        rentRefundVerified: false
      });
    });

    return Object.freeze({
      schema: "solana-rent-lifecycle-observation/v1",
      status: "finalized-balance-and-instruction-observations-correlated",
      verified: false,
      rentLifecycleVerified: false,
      transactionAccountCount: value.transactionAccountCount,
      accountCreationCandidateCount: creationCandidates.length,
      associatedTokenAccountCandidateCount: ataCandidates.length,
      closeAccountCandidateCount: closeCandidates.length,
      accountCreationCandidates: Object.freeze(creationCandidates),
      associatedTokenAccountCandidates: Object.freeze(ataCandidates),
      closeAccountCandidates: Object.freeze(closeCandidates),
      limitations: Object.freeze([
        "instruction-decoder-observations-do-not-prove-complete-instruction-coverage",
        "balance-delta-correlation-does-not-attribute-lamports-to-one-instruction",
        "system-create-account-funding-is-not-proof-of-rent-exemption",
        "close-destination-delta-may-include-unrelated-inflows",
        "rent-refund-destination-may-differ-from-original-funder",
        "account-ownership-authority-and-validator-event-completeness-remain-unverified"
      ])
    });
  } catch (error) {
    return reject(error instanceof Error ? error.message : "rent-evidence-inspection-failed");
  }
}
