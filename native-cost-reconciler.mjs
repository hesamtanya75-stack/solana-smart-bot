const MAX_U64 = 18446744073709551615n;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const PUBKEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";
const COVERAGE_REQUIREMENTS = Object.freeze([
  "instructionCoverageComplete",
  "accountRolesVerified",
  "accountOwnershipVerified",
  "wrappedSolLifecycleVerified",
  "rentLifecycleVerified",
  "tipClassificationVerified",
  "otherOutflowsClassified",
  "baseFeeRateVerified",
  "computeBudgetVerified",
  "semanticCpiVerified",
  "routeValueFlowVerified",
  "noUnknownInstructions"
]);

function snapshotDenseArray(value, maxLength, minLength, name) {
  if (!Array.isArray(value)) throw new Error(name + " must be an array");
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  const lengthDescriptor = descriptors.length;
  const length = lengthDescriptor && Object.hasOwn(lengthDescriptor, "value")
    ? lengthDescriptor.value : -1;
  if (!Number.isInteger(length) || length < minLength || length > maxLength ||
      keys.length !== length + 1) {
    throw new Error(name + " is sparse, decorated, or outside its supported bounds");
  }
  const result = [];
  for (let index = 0; index < length; index++) {
    const descriptor = descriptors[String(index)];
    if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error(name + " contains a sparse or accessor-backed entry");
    }
    result.push(descriptor.value);
  }
  return result;
}

function snapshotPlainRecord(value, requiredKeys, optionalKeys, name) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(name + " must be a plain data record");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error(name + " must be a plain data record");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  if (keys.some(key => typeof key !== "string" || !allowed.has(key)) ||
      requiredKeys.some(key => !Object.hasOwn(descriptors, key))) {
    throw new Error(name + " has missing or unexpected fields");
  }
  const snapshot = Object.create(null);
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw new Error(name + " must contain only enumerable own data fields");
    }
    snapshot[key] = descriptor.value;
  }
  return snapshot;
}

function unsigned(value, name, { allowZero = true, max = MAX_U64 } = {}) {
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]*)$/.test(value) || value.length > 20) {
    throw new Error(name + " must be a canonical unsigned decimal string");
  }
  const parsed = BigInt(value);
  if ((!allowZero && parsed === 0n) || parsed > max) {
    throw new Error(name + " is outside its supported range");
  }
  return parsed;
}

function publicKey(value, name) {
  if (typeof value !== "string" || !PUBKEY.test(value)) {
    throw new Error(name + " must be a canonical public key");
  }
  let decoded = 0n;
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character);
    if (digit < 0) throw new Error(name + " must be a canonical public key");
    decoded = decoded * 58n + BigInt(digit);
  }
  let decodedBytes = 0;
  while (decoded > 0n) {
    decoded >>= 8n;
    decodedBytes++;
  }
  let leadingZeroBytes = 0;
  while (value[leadingZeroBytes] === "1") leadingZeroBytes++;
  if (leadingZeroBytes + decodedBytes !== 32) {
    throw new Error(name + " must decode to exactly 32 bytes");
  }
  return value;
}

function safeNumber(value, name) {
  if (value < 0n || value > MAX_SAFE) {
    throw new Error(name + " exceeds safe integer accounting limits");
  }
  return Number(value);
}

/**
 * Reconciles a finalized transaction's complete native-lamport movement
 * inventory. Every movement must be independently decoded, role-bound and
 * matched to the finalized per-account balance deltas by the caller.
 *
 * The reserved WSOL principal is bound to its native-token transfer leg
 * and to a separate native-lamport funding leg from the fee payer into the
 * source token account. Both legs reconcile against finalized native balances.
 * The source token account is not assumed to be the fee payer; the fee payer
 * is independently required at account index 0.
 *
 * This function is intentionally fail-closed: an incomplete coverage
 * attestation returns no usable costs. Structural instruction observations
 * alone are never sufficient to set these attestations.
 */
export function reconcileNativeCosts(input) {
  // Snapshot the top-level request before reading any field. Destructuring the
  // parameter directly would execute caller-supplied getters before validation.
  const request = snapshotPlainRecord(
    input,
    [],
    [
      "amountLamports", "feePayer", "transactionFeeLamports", "baseFeeLamports",
      "priorityFeeLamports", "priorityFeeSource", "computeUnitPriceMicroLamports", "computeUnitLimit",
      "nativeBalanceDeltas", "resolvedAccountKeys", "transactionAccountCount",
      "movements", "principalEvidence", "coverage"
    ],
    "Native cost reconciliation input"
  );
  const {
    amountLamports,
    feePayer,
    transactionFeeLamports,
    baseFeeLamports,
    priorityFeeLamports,
    priorityFeeSource,
    computeUnitPriceMicroLamports,
    computeUnitLimit,
    nativeBalanceDeltas,
    resolvedAccountKeys,
    transactionAccountCount,
    movements,
    principalEvidence,
    coverage
  } = request;
  if (!(typeof amountLamports === "string" || Number.isSafeInteger(amountLamports))) {
    throw new Error("amountLamports must be an exact decimal string or safe integer");
  }
  const principal = unsigned(String(amountLamports), "amountLamports", { allowZero: false });
  const payer = publicKey(feePayer, "feePayer");
  const transactionFee = unsigned(transactionFeeLamports, "transactionFeeLamports");
  const baseFee = unsigned(baseFeeLamports, "baseFeeLamports");
  const priorityFee = unsigned(priorityFeeLamports, "priorityFeeLamports");
  const feeSource = priorityFeeSource ?? "compute-unit-price";
  if (feeSource !== "compute-unit-price" && feeSource !== "v1-message-config") {
    throw new Error("priorityFeeSource is unsupported");
  }
  if (!Number.isSafeInteger(computeUnitLimit) || computeUnitLimit < 1 || computeUnitLimit > 1_400_000) {
    throw new Error("computeUnitLimit is invalid");
  }
  let price = null;
  if (feeSource === "compute-unit-price") {
    price = unsigned(computeUnitPriceMicroLamports, "computeUnitPriceMicroLamports");
    const calculatedPriority = (price * BigInt(computeUnitLimit) + 999_999n) / 1_000_000n;
    if (calculatedPriority !== priorityFee) {
      throw new Error("Finalized fee breakdown does not reconcile to the transaction fee");
    }
  } else if (!Object.hasOwn(request, "computeUnitPriceMicroLamports") || computeUnitPriceMicroLamports !== null) {
    throw new Error("V1 absolute priority fee must not be represented as a compute-unit price");
  }
  if (baseFee + priorityFee !== transactionFee) {
    throw new Error("Finalized fee breakdown does not reconcile to the transaction fee");
  }
  if (!Number.isInteger(transactionAccountCount) || transactionAccountCount < 1 || transactionAccountCount > 256) {
    throw new Error("transactionAccountCount is invalid");
  }
  const accountKeys = snapshotDenseArray(resolvedAccountKeys, 256, 1, "Resolved transaction account keys");
  if (accountKeys.length !== transactionAccountCount) {
    throw new Error("Resolved transaction account keys do not cover every finalized transaction account");
  }
  const uniqueAccountKeys = new Set(accountKeys.map((key, index) => publicKey(key, "resolved transaction account key " + index)));
  if (uniqueAccountKeys.size !== accountKeys.length || accountKeys[0] !== payer) {
    throw new Error("Resolved transaction account keys are duplicated or do not place the fee payer first");
  }
  const balanceRows = snapshotDenseArray(nativeBalanceDeltas, 256, 1, "Native balance inventory");
  if (balanceRows.length !== transactionAccountCount) {
    throw new Error("Native balance inventory does not cover every finalized transaction account");
  }
  const movementRows = snapshotDenseArray(movements, 2048, 0, "Native movement inventory");

  const balances = new Map();
  const indexes = new Set();
  for (const rawRow of balanceRows) {
    const row = snapshotPlainRecord(
      rawRow,
      ["accountIndex", "pubkey", "deltaLamports"],
      ["preBalanceLamports", "postBalanceLamports"],
      "Native balance row"
    );
    if (!row || typeof row !== "object" ||
        !Number.isInteger(row.accountIndex) || row.accountIndex < 0 || row.accountIndex > 255 ||
        indexes.has(row.accountIndex)) {
      throw new Error("Native balance inventory has an invalid or duplicate account index");
    }
    const pubkey = publicKey(row.pubkey, "native balance pubkey");
    if (accountKeys[row.accountIndex] !== pubkey) {
      throw new Error("Native balance row does not match the finalized transaction account key at its index");
    }
    const delta = typeof row.deltaLamports === "string" &&
      /^(?:0|-?[1-9][0-9]*)$/.test(row.deltaLamports)
      ? BigInt(row.deltaLamports) : null;
    if (delta === null || balances.has(pubkey)) {
      throw new Error("Native balance inventory has an invalid delta or duplicate account");
    }
    if (row.preBalanceLamports !== undefined || row.postBalanceLamports !== undefined) {
      if (row.preBalanceLamports === undefined || row.postBalanceLamports === undefined) {
        throw new Error("Native balance pre/post pair is incomplete");
      }
      const pre = unsigned(row.preBalanceLamports, "preBalanceLamports");
      const post = unsigned(row.postBalanceLamports, "postBalanceLamports");
      if (post - pre !== delta) throw new Error("Native balance delta does not match its pre/post balances");
    }
    balances.set(pubkey, { accountIndex: row.accountIndex, delta });
    indexes.add(row.accountIndex);
  }
  for (let accountIndex = 0; accountIndex < balances.size; accountIndex++) {
    if (!indexes.has(accountIndex)) {
      throw new Error("Native balance inventory has a missing transaction account index");
    }
  }
  if (!balances.has(payer) || balances.get(payer).accountIndex !== 0) {
    throw new Error("Fee payer must be the first finalized transaction account");
  }

  const principalFields = [
    "evidenceId", "inputMint", "sourceTokenAccountPubkey",
    "destinationTokenAccountPubkey", "ownerPubkey", "amountLamports",
    "verified", "semanticVerification"
  ];
  if (!principalEvidence || typeof principalEvidence !== "object" ||
      Array.isArray(principalEvidence) ||
      (Object.getPrototypeOf(principalEvidence) !== Object.prototype &&
        Object.getPrototypeOf(principalEvidence) !== null)) {
    throw new Error("Wrapped-SOL principal evidence is missing or malformed");
  }
  const principalDescriptors = Object.getOwnPropertyDescriptors(principalEvidence);
  const principalKeys = Reflect.ownKeys(principalDescriptors);
  if (principalKeys.length !== principalFields.length ||
      principalKeys.some(key => typeof key !== "string" || !principalFields.includes(key)) ||
      principalFields.some(key => !Object.hasOwn(principalDescriptors, key) ||
        !Object.hasOwn(principalDescriptors[key], "value") ||
        principalDescriptors[key].enumerable !== true)) {
    throw new Error("Wrapped-SOL principal evidence must contain only own data fields");
  }
  const principalProof = Object.fromEntries(principalFields.map(key =>
    [key, principalDescriptors[key].value]
  ));
  const principalSource = publicKey(
    principalProof.sourceTokenAccountPubkey, "principal source token account"
  );
  const principalDestination = publicKey(
    principalProof.destinationTokenAccountPubkey, "principal destination token account"
  );
  if (typeof principalProof.evidenceId !== "string" || principalProof.evidenceId.length === 0 ||
      principalProof.inputMint !== WRAPPED_SOL_MINT ||
      principalSource === principalDestination ||
      principalProof.ownerPubkey !== payer ||
      !balances.has(principalSource) || !balances.has(principalDestination) ||
      unsigned(principalProof.amountLamports, "principal evidence amount", { allowZero: false }) !== principal ||
      principalProof.verified !== true || principalProof.semanticVerification !== true) {
    throw new Error("Wrapped-SOL principal evidence does not bind the reserved input to verified token accounts");
  }

  const expected = new Map([...balances.keys()].map(key => [key, 0n]));
  expected.set(payer, -transactionFee);
  const evidenceIds = new Set();
  const rentDeposits = new Map();
  const rentRefunds = new Map();
  let principalFlows = 0;
  let principalFlowLamports = 0n;
  let principalMovement = null;
  let wsolFundingFlows = 0;
  let wsolFundingLamports = 0n;
  let wsolFundingMovement = null;
  let tipLamports = 0n;
  let rentDeposited = 0n;
  let rentRefunded = 0n;
  let otherOutflowLamports = 0n;

  const kinds = new Set([
    "token-principal", "wsol-funding", "internal-transfer", "rent-deposit", "rent-refund",
    "tip", "other-outflow", "unrelated-inflow"
  ]);
  for (const rawMovement of movementRows) {
    const movement = snapshotPlainRecord(
      rawMovement,
      ["evidenceId", "kind", "sourcePubkey", "destinationPubkey", "amountLamports", "verified"],
      ["rentId"],
      "Native movement row"
    );
    if (!movement || typeof movement !== "object" || !kinds.has(movement.kind) ||
        movement.verified !== true || typeof movement.evidenceId !== "string" ||
        movement.evidenceId.length === 0 || evidenceIds.has(movement.evidenceId)) {
      throw new Error("Native movement is unverified, malformed, or duplicated");
    }
    evidenceIds.add(movement.evidenceId);
    if (movement.kind !== "rent-deposit" && movement.kind !== "rent-refund" &&
        Object.hasOwn(movement, "rentId")) {
      throw new Error("Non-rent native movement contains an unexpected rentId");
    }
    const source = publicKey(movement.sourcePubkey, "movement source");
    const destination = publicKey(movement.destinationPubkey, "movement destination");
    if (source === destination || !expected.has(source) || !expected.has(destination)) {
      throw new Error("Native movement accounts are absent, duplicated, or identical");
    }
    const amount = unsigned(movement.amountLamports, "movement amount", { allowZero: false });
    // SPL token transfers change token-account data, not account lamports.
    // Only the native funding leg belongs in this lamport movement inventory.
    if (movement.kind !== "token-principal") {
      expected.set(source, expected.get(source) - amount);
      expected.set(destination, expected.get(destination) + amount);
    }

    if (movement.kind === "token-principal") {
      principalFlows++;
      principalFlowLamports += amount;
      principalMovement = { evidenceId: movement.evidenceId, source, destination, amount };
    } else if (movement.kind === "wsol-funding") {
      wsolFundingFlows++;
      wsolFundingLamports += amount;
      wsolFundingMovement = { source, destination, amount };
    } else if (movement.kind === "rent-deposit" || movement.kind === "rent-refund") {
      if (typeof movement.rentId !== "string" || movement.rentId.length === 0) {
        throw new Error("Rent movement is missing its stable rentId");
      }
      if (movement.kind === "rent-deposit") {
        if (rentDeposits.has(movement.rentId)) throw new Error("Rent deposit id is duplicated");
        rentDeposits.set(movement.rentId, { amount, source, destination });
        rentDeposited += amount;
      } else {
        const deposit = rentDeposits.get(movement.rentId);
        const refunded = (rentRefunds.get(movement.rentId) ?? 0n) + amount;
        if (deposit === undefined || source !== deposit.destination || refunded > deposit.amount) {
          throw new Error("Rent refund is unmatched, exceeds its verified deposit, or does not originate from the deposited account");
        }
        rentRefunds.set(movement.rentId, refunded);
        rentRefunded += amount;
      }
    } else if (movement.kind === "tip") {
      tipLamports += amount;
    } else if (movement.kind === "other-outflow") {
      otherOutflowLamports += amount;
    }
    // Internal transfers and unrelated inflows reconcile account deltas but
    // are deliberately not netted against transaction costs.
  }

  if (principalFlows !== 1 || principalFlowLamports !== principal ||
      !principalMovement || principalMovement.evidenceId !== principalProof.evidenceId ||
      principalMovement.source !== principalSource ||
      principalMovement.destination !== principalDestination ||
      principalMovement.amount !== principal) {
    throw new Error("Wrapped-SOL token principal must reconcile exactly once to the verified token-account flow");
  }
  if (wsolFundingFlows !== 1 || wsolFundingLamports !== principal ||
      !wsolFundingMovement || wsolFundingMovement.source !== payer ||
      wsolFundingMovement.destination !== principalSource ||
      wsolFundingMovement.amount !== principal) {
    throw new Error("Wrapped-SOL native funding must reconcile exactly once from the fee payer to its source token account");
  }
  for (const [rentId, refund] of rentRefunds) {
    const deposit = rentDeposits.get(rentId);
    if (deposit === undefined || refund > deposit.amount) {
      throw new Error("Rent refund is unmatched or exceeds its verified deposit");
    }
  }
  const netRent = rentDeposited - rentRefunded;
  for (const [pubkey, balance] of balances) {
    if (expected.get(pubkey) !== balance.delta) {
      throw new Error("Native account balance delta does not reconcile for " + pubkey);
    }
  }

  const coverageIsPlainObject = coverage !== null && typeof coverage === "object" &&
    !Array.isArray(coverage) &&
    (Object.getPrototypeOf(coverage) === Object.prototype || Object.getPrototypeOf(coverage) === null);
  const coverageDescriptors = coverageIsPlainObject
    ? Object.getOwnPropertyDescriptors(coverage) : null;
  const missingCoverage = COVERAGE_REQUIREMENTS.filter(key => {
    const descriptor = coverageDescriptors?.[key];
    return !descriptor || !Object.hasOwn(descriptor, "value") ||
      descriptor.enumerable !== true || descriptor.value !== true;
  });
  if (missingCoverage.length > 0) {
    return Object.freeze({
      nativeCostReconciliationComplete: false,
      allInCostsVerified: false,
      costs: null,
      blockers: Object.freeze(missingCoverage.map(key => "missing-" + key))
    });
  }

  const totalFee = baseFee + priorityFee + tipLamports + netRent + otherOutflowLamports;
  const total = principal + totalFee;
  const costs = Object.freeze({
    priorityFeeSource: feeSource,
    computeUnitPriceMicroLamports: price === null ? null : price.toString(),
    computeUnitLimit,
    maxPriorityFeeLamports: safeNumber(priorityFee, "priority fee"),
    baseFeeLamports: safeNumber(baseFee, "base fee"),
    tipLamports: safeNumber(tipLamports, "tip"),
    rentLamports: safeNumber(netRent, "net rent"),
    otherOutflowLamports: safeNumber(otherOutflowLamports, "other outflow"),
    totalFeeLamports: safeNumber(totalFee, "total fee"),
    totalLamports: safeNumber(total, "all-in cost")
  });
  return Object.freeze({
    nativeCostReconciliationComplete: true,
    allInCostsVerified: true,
    costs,
    blockers: Object.freeze([])
  });
}
