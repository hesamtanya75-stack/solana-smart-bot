const RAW_AMOUNT = /^(0|[1-9][0-9]*)$/;
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_INDEX = new Map([...BASE58_ALPHABET].map((character, index) => [character, BigInt(index)]));
const TOKEN_PROGRAMS = new Set([
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
]);

function isSolanaPublicKey(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return false;
  let decoded = 0n;
  for (const character of value) {
    const digit = BASE58_INDEX.get(character);
    if (digit === undefined) return false;
    decoded = decoded * 58n + digit;
  }
  let leadingZeroBytes = 0;
  while (leadingZeroBytes < value.length && value[leadingZeroBytes] === "1") leadingZeroBytes++;
  const hex = decoded.toString(16);
  const decodedBytes = decoded === 0n ? 0 : Math.ceil(hex.length / 2);
  return leadingZeroBytes + decodedBytes === 32;
}

function amount(value, label) {
  if (typeof value !== "string" || !RAW_AMOUNT.test(value)) {
    throw new Error("Invalid " + label + " raw amount");
  }
  return BigInt(value);
}

/**
 * Validate a provider-enumerated getProgramAccounts(jsonParsed, withContext) response.
 * The Worker wires this verifier to a bounded response reader and requires the
 * mint, supply, and census to share one exact finalized slot. Reconciliation
 * detects many incomplete responses, but does not cryptographically prove that
 * an RPC provider did not censor or fabricate accounts; provider enumeration
 * remains an explicit trust boundary and must not be described as proof of
 * beneficial ownership or censorship-free completeness.
 */
export function buildHolderCensusRpcParams(mint, tokenProgramId, minContextSlot) {
  if (!isSolanaPublicKey(mint) || !TOKEN_PROGRAMS.has(tokenProgramId) ||
      !Number.isSafeInteger(minContextSlot) || minContextSlot <= 0) {
    throw new Error("Invalid holder census RPC request identity or minimum slot");
  }
  return [tokenProgramId, {
    commitment: "finalized",
    encoding: "jsonParsed",
    withContext: true,
    minContextSlot,
    filters: [{ memcmp: { offset: 0, bytes: mint } }]
  }];
}

export function assessCompleteHolderCensus({
  mint,
  tokenProgramId,
  response,
  supplyAmount,
  supplyDecimals
}) {
  if (!isSolanaPublicKey(mint) || !TOKEN_PROGRAMS.has(tokenProgramId)) {
    throw new Error("Mint and approved token program identity are required");
  }
  if (!Number.isInteger(supplyDecimals) || supplyDecimals < 0 || supplyDecimals > 255) {
    throw new Error("Invalid mint supply decimals");
  }
  const supply = amount(supplyAmount, "supply");
  if (supply <= 0n) throw new Error("Token supply must be positive");

  const slot = response?.context?.slot;
  if (!Number.isSafeInteger(slot) || slot <= 0 ||
      !Array.isArray(response.value)) {
    throw new Error("Complete holder census context or account list is invalid");
  }

  const seen = new Set();
  const ownerBalances = new Map();
  let total = 0n;

  for (const record of response.value) {
    const address = record?.pubkey;
    const account = record?.account;
    const parsedData = account?.data;
    const expectedParser = tokenProgramId === "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" ? "spl-token" : "spl-token-2022";
    const info = parsedData?.parsed?.info;
    if (!isSolanaPublicKey(address) || seen.has(address) ||
        account?.owner !== tokenProgramId ||
        parsedData?.program !== expectedParser ||
        parsedData?.parsed?.type !== "account" ||
        !info || info.mint !== mint ||
        !isSolanaPublicKey(info.owner) ||
        !["initialized", "frozen"].includes(info.state) ||
        !info.tokenAmount || info.tokenAmount.decimals !== supplyDecimals) {
      throw new Error("Holder census contains incomplete or inconsistent token-account metadata");
    }
    seen.add(address);
    const raw = amount(info.tokenAmount.amount, "token-account");
    if (raw > supply) throw new Error("Token-account amount exceeds mint supply");
    total += raw;
    if (total > supply) throw new Error("Holder census balances exceed mint supply");
    ownerBalances.set(info.owner, (ownerBalances.get(info.owner) || 0n) + raw);
  }

  if (total !== supply) {
    throw new Error("Holder census account balances do not reconcile to mint supply");
  }

  const sorted = [...ownerBalances.values()].sort((a, b) => a === b ? 0 : a > b ? -1 : 1);
  const largest = sorted[0] || 0n;
  const topTen = sorted.slice(0, 10).reduce((sum, value) => sum + value, 0n);
  return {
    status: "complete-rpc-census",
    complete: true,
    source: "getProgramAccounts",
    commitment: "finalized",
    slot,
    tokenAccounts: seen.size,
    uniqueOwners: ownerBalances.size,
    totalSupplyAmount: supply.toString(),
    accountedAmount: total.toString(),
    largestHolderAmount: largest.toString(),
    topTenHolderAmount: topTen.toString(),
    largestHolderBps: Number((largest * 10000n) / supply),
    topTenHolderBps: Number((topTen * 10000n) / supply),
    largestOver30Percent: largest * 100n > supply * 30n,
    topTenOver50Percent: topTen * 100n > supply * 50n
  };
}
