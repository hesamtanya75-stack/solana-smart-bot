/**
 * Decode the fixed 82-byte SPL Mint base layout.
 * Token-2022 extension TLVs are validated separately by token-2022-extensions.mjs.
 */
export function parseSplMintBase(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 82) {
    throw new Error("Mint base account data is truncated");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const mintAuthorityOption = view.getUint32(0, true);
  const freezeAuthorityOption = view.getUint32(46, true);
  if (mintAuthorityOption > 1 || freezeAuthorityOption > 1) {
    throw new Error("Mint authority option encoding is invalid");
  }
  if (bytes[45] !== 1) {
    throw new Error("Mint account is not initialized");
  }
  const supply = view.getBigUint64(36, true);
  const decimals = bytes[44];
  return {
    mintAuthority: mintAuthorityOption === 1,
    freezeAuthority: freezeAuthorityOption === 1,
    supplyAmount: supply.toString(),
    decimals
  };
}

export function assertMintSupplyMatches(mintBase, tokenSupply) {
  if (!mintBase || !tokenSupply ||
      typeof mintBase.supplyAmount !== "string" ||
      typeof tokenSupply.amount !== "string" ||
      mintBase.supplyAmount !== tokenSupply.amount ||
      mintBase.decimals !== tokenSupply.decimals) {
    throw new Error("Mint account and token supply disagree");
  }
  return true;
}
