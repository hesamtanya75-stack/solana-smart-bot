// Check of a Jupiter swap BEFORE it is signed. It returns warnings; live-trading.js blocks the trade on them
// (every warning blocks a BUY; only clear theft signals block a SELL, so exits do not get stuck).
// Read the result in Cloudflare logs: search for "presign".

const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
const SYSTEM = "11111111111111111111111111111111";
const BUDGET = "ComputeBudget111111111111111111111111111111";
const ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const JUPITER = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const KNOWN = new Set([...TOKEN_PROGRAMS, SYSTEM, BUDGET, ATA, JUPITER]);
const RENT_AND_FEE_ALLOWANCE = 5_000_000; // 0.005 SOL: token account rent plus base fee
const SIM_TIMEOUT_MS = 5000;

const uint = (bytes, at, len) => {
  let v = 0n;
  for (let i = len - 1; i >= 0; i--) v = (v << 8n) | BigInt(bytes[at + i] || 0);
  return v;
};
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

function parseTransaction(tx, b58) {
  let o = 0;
  const byte = () => { if (o >= tx.length) throw new Error("truncated transaction"); return tx[o++]; };
  const compact = () => {
    let v = 0;
    for (let shift = 0; shift <= 14; shift += 7) { const b = byte(); v |= (b & 127) << shift; if (!(b & 128)) return v; }
    throw new Error("bad length");
  };
  const take = n => { if (o + n > tx.length) throw new Error("truncated transaction"); return tx.slice(o, o += n); };
  const signatures = compact();
  take(64 * signatures);
  if (tx[o] & 128) o++;
  const required = byte();
  take(2);
  const keys = Array.from({ length: compact() }, () => b58(take(32)));
  take(32);
  const instructions = Array.from({ length: compact() }, () => {
    const program = keys[byte()];
    const accounts = Array.from(take(compact()), i => keys[i] || null); // null = from a lookup table
    return { program, accounts, data: take(compact()) };
  });
  return { signatures, required, keys, instructions };
}

export function inspectInstructions(parsed, { wallet, isSell, amount, maxPriorityLamports }) {
  const warnings = [];
  if (parsed.signatures !== 1 || parsed.required !== 1) warnings.push("more than one signer");
  if (parsed.keys[0] !== wallet) warnings.push("fee payer is not our wallet");
  let units = null, price = 0n, sent = 0n, jupiter = false;
  for (const { program, accounts, data } of parsed.instructions) {
    if (!KNOWN.has(program)) { warnings.push("unknown program " + program); continue; }
    if (program === JUPITER) jupiter = true;
    if (program === BUDGET && data[0] === 2) units = uint(data, 1, 4);
    if (program === BUDGET && data[0] === 3) price = uint(data, 1, 8);
    if (program === SYSTEM) {
      if (uint(data, 0, 4) !== 2n) warnings.push("unexpected system instruction");
      else if (accounts[0] === wallet) sent += uint(data, 4, 8);
    }
    if (TOKEN_PROGRAMS.includes(program)) {
      const kind = data[0];
      if (kind === 4 || kind === 13) warnings.push("token approval");
      else if (kind === 6) warnings.push("token authority change");
      else if (kind === 3 || kind === 12) warnings.push("direct token transfer");
      else if (kind === 9 && accounts[1] !== wallet) warnings.push("account closed to another address");
    }
  }
  if (!jupiter) warnings.push("no Jupiter instruction");
  if (sent > (isSell ? 0n : BigInt(amount))) warnings.push("SOL transfer larger than the trade: " + sent);
  const priority = ((units ?? 1_400_000n) * price) / 1_000_000n;
  if (priority > BigInt(maxPriorityLamports)) warnings.push("priority fee too high: " + priority);
  return warnings;
}

// Buys only: simulate and compare what leaves the wallet with what arrives.
async function simulateBuy(parsed, txB64, { wallet, amount, outputMint, minOut, maxPriorityLamports, env, rpc }) {
  const held = await rpc("getTokenAccountsByOwner", [wallet, { mint: outputMint }, { encoding: "jsonParsed" }], env);
  const before = new Map((held?.value || []).map(a => [a.pubkey, BigInt(a.account?.data?.parsed?.info?.tokenAmount?.amount || "0")]));
  for (const ix of parsed.instructions) {
    if (ix.program === ATA && ix.accounts[2] === wallet && ix.accounts[3] === outputMint && ix.accounts[1]) {
      if (!before.has(ix.accounts[1])) before.set(ix.accounts[1], 0n);
    }
  }
  const addresses = [wallet, ...before.keys()];
  const balance = await rpc("getBalance", [wallet, { commitment: "confirmed" }], env);
  const sim = await rpc("simulateTransaction", [txB64, {
    encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed",
    accounts: { encoding: "base64", addresses }
  }], env);
  const result = sim?.value;
  if (!result) return ["simulation returned nothing"];
  if (result.err) return ["simulation failed: " + JSON.stringify(result.err)];
  const warnings = [];
  const spent = BigInt(balance.value) - BigInt(result.accounts[0].lamports);
  if (spent > BigInt(amount) + BigInt(maxPriorityLamports + RENT_AND_FEE_ALLOWANCE)) warnings.push("wallet loses too much SOL: " + spent);
  if (before.size === 0) warnings.push("could not find the receiving token account");
  else {
    let gained = 0n;
    [...before.keys()].forEach((address, i) => {
      const account = result.accounts[i + 1];
      if (account) gained += uint(fromB64(account.data[0]), 64, 8) - before.get(address);
    });
    if (gained < BigInt(minOut || 0)) warnings.push("received " + gained + " tokens, expected at least " + minOut);
  }
  return warnings;
}

// Warnings that block even a sell: each one means the transaction moves or delegates our funds.
export const SELL_BLOCKERS = /^(token approval|token authority change|direct token transfer|account closed to another address|SOL transfer larger|fee payer is not|more than one signer|priority fee too high)/;
export function blockingWarnings(warnings, isSell) {
  return isSell ? warnings.filter(w => SELL_BLOCKERS.test(w)) : warnings;
}

// Never throws and never changes the transaction.
export async function shadowCheck(txB64, context) {
  let timer;
  const label = context.isSell ? "sell" : "buy";
  try {
    const parsed = parseTransaction(fromB64(txB64), context.b58);
    const warnings = inspectInstructions(parsed, context);
    if (!context.isSell) {
      const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(["simulation timed out"]), SIM_TIMEOUT_MS); });
      const simulation = simulateBuy(parsed, txB64, context)
        .catch(e => ["simulation unavailable: " + String(e?.message || e).slice(0, 120)]);
      warnings.push(...await Promise.race([simulation, timeout]));
    }
    console.log("presign " + label + " " + (warnings.length ? "WARN " + warnings.join(" | ") : "OK") + " mint=" + (context.isSell ? context.inputMint : context.outputMint));
    return warnings;
  } catch (e) {
    console.log("presign " + label + " ERROR " + String(e?.message || e).slice(0, 160));
    return ["check error"];
  } finally {
    clearTimeout(timer);
  }
}
