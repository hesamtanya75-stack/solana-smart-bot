const RAW_AMOUNT = /^(0|[1-9][0-9]*)$/;

function parseRawAmount(value, label) {
  if (typeof value !== "string" || !RAW_AMOUNT.test(value)) {
    throw new Error(`Invalid ${label} raw amount`);
  }
  return BigInt(value);
}

/**
 * Computes exact lower bounds from Solana's bounded getTokenLargestAccounts
 * response. The RPC method returns at most 20 token accounts, not a complete
 * holder enumeration; therefore this function NEVER marks wallet concentration
 * as verified. Callers must fail closed until a complete, independently
 * validated holder source is available.
 */
export function assessBoundedHolderConcentration({
  mint,
  largestAccounts,
  accountInfos,
  supplyAmount
}) {
  if (typeof mint !== "string" || !mint.trim()) {
    throw new Error("Mint address required for holder validation");
  }
  if (!Array.isArray(largestAccounts) || largestAccounts.length === 0 ||
      largestAccounts.length > 20 || !Array.isArray(accountInfos) ||
      accountInfos.length !== largestAccounts.length) {
    throw new Error("Holder account sample is incomplete or malformed");
  }

  const supply = parseRawAmount(supplyAmount, "supply");
  if (supply <= 0n) throw new Error("Token supply must be positive");

  const ownerBalances = new Map();
  let sampledTotal = 0n;

  for (let i = 0; i < largestAccounts.length; i++) {
    const tokenAccount = largestAccounts[i];
    const account = accountInfos[i];
    const info = account?.data?.parsed?.info;
    if (!tokenAccount || typeof tokenAccount.address !== "string" ||
        !account || !info || info.mint !== mint ||
        typeof info.owner !== "string" || !info.owner.trim()) {
      throw new Error("Holder token-account metadata is incomplete or inconsistent");
    }
    const amount = parseRawAmount(info.tokenAmount?.amount, "token-account");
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

  // Exact integer threshold comparisons; no IEEE-754 conversion is used.
  const largestOver30Percent = largest * 100n > supply * 30n;
  const topTenOver50Percent = topTen * 100n > supply * 50n;

  // Basis points are display-only lower bounds, rounded down. Safety decisions
  // above use exact BigInt cross-multiplication.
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
