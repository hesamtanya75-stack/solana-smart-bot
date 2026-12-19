import { createReadOnlyProgramIdentityResolver } from "../solana-account-ownership-audit.js";

const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const RPC_URL = process.env.SOLANA_READONLY_RPC_URL || "https://api.mainnet-beta.solana.com";
const PROGRAMS = [
  { name: "Raydium CLMM", programId: "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK" },
  { name: "Meteora DLMM", programId: "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo" },
  { name: "Orca Whirlpool", programId: "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc" }
];

const verify = createReadOnlyProgramIdentityResolver({
  rpcUrl: RPC_URL,
  expectedGenesisHash: MAINNET_GENESIS,
  timeoutMs: 10000,
  includeDeployedBytecodeHash: true
});

const results = [];
for (const program of PROGRAMS) {
  const identity = await verify({ programId: program.programId });
  results.push({ name: program.name, ...identity });
}
process.stdout.write(JSON.stringify({
  audit: "read-only-mainnet-program-identity",
  rpcUrl: RPC_URL,
  commitment: "finalized",
  transactionMethodsCalled: false,
  results
}, null, 2) + "\n");
