// OKX connection, STAGE 1: READ-ONLY. It reads balances and compares a price quote.
// It never places an order, never swaps, never withdraws and never signs a Solana transaction.
// Secrets (Cloudflare only): OKX_API_KEY, OKX_SECRET_KEY, OKX_PASSPHRASE          (exchange, "Read" permission only)
//                            OKX_DEX_API_KEY, OKX_DEX_SECRET_KEY, OKX_DEX_PASSPHRASE (DEX API, developer portal)
const SOL = "11111111111111111111111111111111"; // OKX DEX uses this address for native SOL
const WSOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SAMPLE = "10000000"; // 0.01 SOL

export async function okxSign(secret, timestamp, method, pathWithQuery) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(timestamp + method + pathWithQuery)));
  return btoa(String.fromCharCode(...mac));
}

async function okxGet(host, pathWithQuery, creds) {
  const timestamp = new Date().toISOString();
  const r = await fetch(host + pathWithQuery, {
    headers: {
      "OK-ACCESS-KEY": creds.key, "OK-ACCESS-PASSPHRASE": creds.passphrase, "OK-ACCESS-TIMESTAMP": timestamp,
      "OK-ACCESS-SIGN": await okxSign(creds.secret, timestamp, "GET", pathWithQuery)
    },
    signal: AbortSignal.timeout(8000)
  });
  const body = await r.json().catch(() => null);
  if (!r.ok || body?.code !== "0") throw new Error("OKX " + r.status + " " + (body?.code || "") + " " + String(body?.msg || "").slice(0, 80));
  return body.data;
}

function credentials(env, prefix) {
  const read = name => String(env[prefix + name] || "").trim();
  const creds = { key: read("API_KEY"), secret: read("SECRET_KEY"), passphrase: read("PASSPHRASE") };
  return creds.key && creds.secret && creds.passphrase ? creds : null;
}

async function exchange(env) {
  const creds = credentials(env, "OKX_");
  if (!creds) return { configured: false };
  try {
    const data = await okxGet("https://www.okx.com", "/api/v5/account/balance", creds);
    const balances = (data?.[0]?.details || []).map(d => ({ ccy: d.ccy, amount: Number(d.cashBal) })).filter(d => d.amount > 0).slice(0, 10);
    return { configured: true, ok: true, balances };
  } catch (e) { return { configured: true, ok: false, error: String(e?.message || e).slice(0, 140) }; }
}

async function dex(env) {
  const creds = credentials(env, "OKX_DEX_");
  if (!creds) return { configured: false };
  try {
    const query = "?chainIndex=501&amount=" + SAMPLE + "&swapMode=exactIn&fromTokenAddress=" + SOL + "&toTokenAddress=" + USDC;
    const data = await okxGet("https://web3.okx.com", "/api/v6/dex/aggregator/quote" + query, creds);
    const okxOut = Number(data?.[0]?.toTokenAmount || 0) / 1e6;
    if (!(okxOut > 0)) throw new Error("OKX returned no quote");
    let jupiterOut = null;
    try {
      const j = await fetch("https://lite-api.jup.ag/swap/v1/quote?inputMint=" + WSOL + "&outputMint=" + USDC + "&amount=" + SAMPLE + "&slippageBps=50", { signal: AbortSignal.timeout(8000) });
      if (j.ok) jupiterOut = Number((await j.json()).outAmount || 0) / 1e6 || null;
    } catch { /* comparison only */ }
    return { configured: true, ok: true, okxUsdc: okxOut, jupiterUsdc: jupiterOut };
  } catch (e) { return { configured: true, ok: false, error: String(e?.message || e).slice(0, 140) }; }
}

export async function okxStatus(env) {
  const [cex, dexResult] = await Promise.all([exchange(env), dex(env)]);
  return { readOnly: true, exchange: cex, dex: dexResult };
}
