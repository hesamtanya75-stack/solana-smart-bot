const RAW_AMOUNT = /^(0|[1-9][0-9]*)$/;
const APPROVED_TOKEN_PROGRAMS = new Set([
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
]);

function parseRawAmount(value, label) {
  if (typeof value !== "string" || !RAW_AMOUNT.test(value)) {
    throw new Error("Invalid " + label + " raw amount");
  }
  return BigInt(value);
}

/**
 * Computes exact lower bounds from Solana's bounded getTokenLargestAccounts
 * response. This is never a complete holder census: callers must fail closed
 * until a complete, independently validated holder source is available.
 */
export function assessBoundedHolderConcentration({
  mint,
  largestAccounts,
  accountInfos,
  supplyAmount,
  supplyDecimals,
  tokenProgramId
}) {
  if (typeof mint !== "string" || !mint.trim() ||
      typeof tokenProgramId !== "string" || !tokenProgramId.trim()) {
    throw new Error("Mint and token program identity are required");
  }
  if (!APPROVED_TOKEN_PROGRAMS.has(tokenProgramId)) {
    throw new Error("Mint owner program is not an approved SPL Token program");
  }
  if (!Array.isArray(largestAccounts) || largestAccounts.length === 0 ||
      largestAccounts.length > 20 || !Array.isArray(accountInfos) ||
      accountInfos.length !== largestAccounts.length) {
    throw new Error("Holder account sample is incomplete or malformed");
  }
  if (!Number.isInteger(supplyDecimals) || supplyDecimals < 0 || supplyDecimals > 255) {
    throw new Error("Invalid mint supply decimals");
  }

  const supply = parseRawAmount(supplyAmount, "supply");
  if (supply <= 0n) throw new Error("Token supply must be positive");

  const ownerBalances = new Map();
  const seenAddresses = new Set();
  let sampledTotal = 0n;

  for (let i = 0; i < largestAccounts.length; i++) {
    const tokenAccount = largestAccounts[i];
    const account = accountInfos[i];
    const info = account?.data?.parsed?.info;
    if (!tokenAccount || typeof tokenAccount.address !== "string" ||
        !tokenAccount.address.trim() || seenAddresses.has(tokenAccount.address) ||
        !account || account.owner !== tokenProgramId ||
        !info || info.mint !== mint ||
        typeof info.owner !== "string" || !info.owner.trim()) {
      throw new Error("Holder token-account metadata is incomplete or inconsistent");
    }
    seenAddresses.add(tokenAccount.address);

    if (!Number.isInteger(tokenAccount.decimals) ||
        tokenAccount.decimals !== supplyDecimals ||
        !Number.isInteger(info.tokenAmount?.decimals) ||
        info.tokenAmount.decimals !== supplyDecimals) {
      throw new Error("Holder token-account decimals do not match mint supply");
    }

    const amount = parseRawAmount(info.tokenAmount?.amount, "token-account");
    const reportedAmount = parseRawAmount(tokenAccount.amount, "largest-account");
    if (amount !== reportedAmount) {
      throw new Error("Largest-account amount does not match parsed token-account balance");
    }
    if (amount > supply) throw new Error("Token-account amount exceeds mint supply");
    sampledTotal += amount;
    ownerBalances.set(info.owner, (ownerBalances.get(info.owner) || 0n) + amount);
  }

  if (sampledTotal > supply) {
    throw new Error("Sampled token-account balances exceed mint supply");
  }

  const sorted = [...ownerBalances.values()].sort((a, b) => a === b ? 0 : a > b ? -1 : 1);
  const largest = sorted[0] || 0n;
  const topTen = sorted.slice(0, 10).reduce((sum, amount) => sum + amount, 0n);

  const largestOver30Percent = largest * 100n > supply * 30n;
  const topTenOver50Percent = topTen * 100n > supply * 50n;
  const largestHolderBps = Number((largest * 10000n) / supply);
  const topTenHolderBps = Number((topTen * 10000n) / supply);

  return {
    status: "bounded-sample",
    complete: false,
    sampleTokenAccounts: largestAccounts.length,
    sampledUniqueOwners: ownerBalances.size,
    largestHolderBps,
    topTenHolderBps,
    largestOver30Percent,
    topTenOver50Percent
  };
}
