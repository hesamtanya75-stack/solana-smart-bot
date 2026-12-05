const DOMAIN = "solana-smart-bot:live-order-ledger:integrity:v1\\n";
function canonical(value) {
  if (Array.isArray(value)) {
    return "[" + value.map(item => item === undefined ? "null" : canonical(item)).join(",") + "]";
  }
  if (value && typeof value === "object") {
    const fields = Object.keys(value).filter(key => value[key] !== undefined).sort();
    return "{" + fields.map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}
function bytesToHex(bytes) {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}
function hexToBytes(hex) {
  if (typeof hex !== "string" || !/^(?:[a-f0-9]{2}){32}$/.test(hex)) return null;
  return Uint8Array.from(hex.match(/../g), byte => parseInt(byte, 16));
}
async function importIntegrityKey(secret) {
  if (typeof secret !== "string" || new TextEncoder().encode(secret).byteLength < 32 ||
      !globalThis.crypto?.subtle) {
    throw new Error("Ledger integrity authentication is not configured");
  }
  return globalThis.crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]
  );
}
function authenticatedBytes(entry) {
  const { integrity: _integrity, ...payload } = entry;
  return new TextEncoder().encode(DOMAIN + canonical(payload));
}
export async function sealLedgerEntry(entry, secret) {
  const key = await importIntegrityKey(secret);
  const mac = await globalThis.crypto.subtle.sign("HMAC", key, authenticatedBytes(entry));
  return { ...entry, integrity: { version: 1, mac: bytesToHex(mac) } };
}
export async function verifyLedgerEntry(entry, secret) {
  if (!entry || typeof entry !== "object" || !entry.integrity ||
      typeof entry.integrity !== "object" || Array.isArray(entry.integrity) ||
      Object.keys(entry.integrity).sort().join(",") !== "mac,version" ||
      entry.integrity.version !== 1) return false;
  const mac = hexToBytes(entry.integrity.mac);
  if (!mac) return false;
  try {
    const key = await importIntegrityKey(secret);
    return await globalThis.crypto.subtle.verify("HMAC", key, mac, authenticatedBytes(entry));
  } catch {
    return false;
  }
}
