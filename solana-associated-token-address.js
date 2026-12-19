import { PublicKey } from "@solana/web3.js";

export const ASSOCIATED_TOKEN_PROGRAM_ID =
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

export const ATA_SUPPORTED_TOKEN_PROGRAM_IDS = Object.freeze([
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
]);

function canonicalPublicKey(value) {
  if (typeof value !== "string") return null;
  try {
    const key = new PublicKey(value);
    return key.toBase58() === value ? key : null;
  } catch {
    return null;
  }
}

/**
 * Derive the canonical Associated Token Account PDA for a wallet, mint,
 * and explicitly selected token program.
 *
 * The token program is a PDA seed. Classic Token and Token-2022 therefore
 * produce different addresses for the same wallet/mint pair.
 *
 * This function is deterministic/offline only. It does not prove that the
 * mint exists, that it is owned by the selected token program, or that the
 * derived ATA exists/is initialized/on-curve-safe for a particular workflow.
 */
export function deriveAssociatedTokenAddress({ owner, mint, tokenProgramId } = {}) {
  const ownerKey = canonicalPublicKey(owner);
  const mintKey = canonicalPublicKey(mint);
  const tokenProgramKey = canonicalPublicKey(tokenProgramId);
  const associatedProgramKey = new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ID);

  if (!ownerKey || !mintKey || !tokenProgramKey ||
      !ATA_SUPPORTED_TOKEN_PROGRAM_IDS.includes(tokenProgramKey.toBase58()) ||
      ownerKey.equals(mintKey)) {
    return Object.freeze({
      ok: false,
      reason: "ATA derivation inputs are malformed or use an unsupported token program",
      verified: false,
      authorization: false
    });
  }

  try {
    const [address, bump] = PublicKey.findProgramAddressSync(
      [
        ownerKey.toBuffer(),
        tokenProgramKey.toBuffer(),
        mintKey.toBuffer()
      ],
      associatedProgramKey
    );

    return Object.freeze({
      ok: true,
      address: address.toBase58(),
      bump,
      owner: ownerKey.toBase58(),
      mint: mintKey.toBase58(),
      tokenProgramId: tokenProgramKey.toBase58(),
      associatedTokenProgramId: associatedProgramKey.toBase58(),
      derivation: "owner-token-program-mint",
      accountExistenceVerified: false,
      mintProgramOwnershipVerified: false,
      accountStateVerified: false,
      authorization: false
    });
  } catch {
    return Object.freeze({
      ok: false,
      reason: "ATA PDA derivation failed closed",
      verified: false,
      authorization: false
    });
  }
}
