const PUBLIC_RPC_ENDPOINTS = [
  "https://api.mainnet.solana.com",
  "https://solana-rpc.publicnode.com",
  "https://api.mainnet-beta.solana.com"
];

const ALCHEMY_HOST = "solana-mainnet.g.alchemy.com";
const ALCHEMY_KEY_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;

function isPublicHttpsRpc(value) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    const labels = host.split(".");
    const isIpv4Literal = labels.length === 4 && labels.every(label => /^[0-9]+$/.test(label));
    if (url.protocol !== "https:" || url.username || url.password) return false;
    // A trailing DNS root dot bypasses suffix checks unless rejected first
    // (for example, service.internal.). Reject absolute-name spelling so
    // private/reserved suffixes cannot evade the local-host denylist.
    if (host.endsWith(".") || !host.includes(".") || host === "localhost" || host.endsWith(".localhost") ||
        host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".lan") ||
        host.endsWith(".test") || host.endsWith(".invalid")) return false;
    // RPC providers use HTTPS/443. Reject custom ports and literal IP hosts so
    // a misconfigured secret cannot turn the Worker into a private-network proxy.
    if (url.port || isIpv4Literal || host.startsWith("[") || host.includes(":")) return false;
    return true;
  } catch {
    return false;
  }
}

function resolveAlchemyUrl(value) {
  const suppliedUrl = value.toLowerCase().startsWith("https://");
  if (!suppliedUrl && !ALCHEMY_KEY_PATTERN.test(value)) return null;

  const url = suppliedUrl
    ? value
    : "https://" + ALCHEMY_HOST + "/v2/" + value;
  try {
    const parsed = new URL(url);
    const key = parsed.pathname.startsWith("/v2/")
      ? parsed.pathname.slice(4)
      : "";
    if (parsed.protocol !== "https:" ||
        parsed.hostname !== ALCHEMY_HOST ||
        parsed.port ||
        parsed.username ||
        parsed.password ||
        parsed.search ||
        parsed.hash ||
        !ALCHEMY_KEY_PATTERN.test(key)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function resolveSolanaRpcEndpoints(env = {}) {
  const endpoints = [];
  const errors = [];
  const custom = String(env.SOLANA_RPC_URL || "").trim();

  if (custom) {
    if (isPublicHttpsRpc(custom)) {
      endpoints.push({ url: custom, label: "Configured Solana RPC", fallback: false });
    } else {
      errors.push("SOLANA_RPC_URL invalid: provide a public HTTPS RPC endpoint on port 443 without URL credentials");
    }
  }

  const alchemyConfig = String(env.ALCHEMY_API_KEY || "").trim();
  if (alchemyConfig) {
    const url = resolveAlchemyUrl(alchemyConfig);
    if (url) {
      endpoints.push({ url, label: "Alchemy Solana RPC", fallback: false });
    } else {
      errors.push("ALCHEMY_API_KEY invalid: expected a bounded key or strict Alchemy HTTPS endpoint");
    }
  }

  for (const url of PUBLIC_RPC_ENDPOINTS) {
    endpoints.push({ url, label: new URL(url).hostname, fallback: true });
  }

  const unique = [];
  const seen = new Set();
  for (const endpoint of endpoints) {
    if (seen.has(endpoint.url)) continue;
    seen.add(endpoint.url);
    unique.push(endpoint);
  }
  return { endpoints: unique, errors };
}
