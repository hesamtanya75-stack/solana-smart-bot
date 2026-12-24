// Read-only Wrapped SOL ATA inspection using the V29 evidence verifier.
// Usage: node scripts/verify-ata-readonly.mjs
// Optional RPC configuration: SOLANA_RPC_URL (HTTPS only).
// This script never signs, builds, or submits transactions.

import { pathToFileURL } from "node:url";
import evidence from "../solana-account-evidence.js";

const WSOL = evidence.WRAPPED_SOL_MINT;
const BOT_WALLET = "BUDJQYHSefZZzAJLFV26wvpbfLpqkzuVYAYBGXfjGrgy";

export async function inspectAta({ wallet = BOT_WALLET, rpcRequest } = {}) {
  if (typeof rpcRequest !== "function") {
    throw new Error("a read-only Solana RPC request function is required");
  }

  // The shared verifier fetches ATA + canonical WSOL mint in one
  // getMultipleAccounts call and validates both at one confirmed context slot.
  const result = await evidence.fetchAndVerifyWrappedSolAtaEvidence({
    wallet,
    rpcRequest
  });

  if (result?.status === "ABSENT" && result.ok === false) {
    return {
      status: "ABSENT",
      wallet: result.wallet,
      mint: result.mint,
      ata: result.derivedAta,
      slot: result.slot,
      commitment: result.commitment,
      source: result.source,
      reason: result.reason,
      executionApproved: false
    };
  }

  if (!evidence.isVerifiedWrappedSolAtaEvidence(result)) {
    return {
      status: "REJECTED",
      wallet,
      mint: WSOL,
      reason: result?.reason || "WSOL ATA evidence was not accepted"
    };
  }

  return {
    status: "VERIFIED",
    wallet: result.wallet,
    mint: result.mint,
    ata: result.derivedAta,
    tokenProgram: result.tokenProgramId,
    amount: result.amount,
    lamports: result.lamports,
    rentExemptReserveLamports: result.rentExemptReserveLamports,
    slot: result.slot,
    commitment: result.commitment,
    source: result.source,
    reason: result.reason,
    executionApproved: false
  };
}

async function main() {
  const rpcRequest = evidence.createSolanaRpcRequestFromEnv({
    env: process.env
  });
  const report = await inspectAta({ rpcRequest });
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  if (report.status !== "VERIFIED" && report.status !== "ABSENT") process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    process.stderr.write(JSON.stringify({
      status: "ERROR",
      reason: error?.message || "read-only ATA inspection failed",
      executionApproved: false
    }, null, 2) + "\n");
    process.exitCode = 1;
  });
}
