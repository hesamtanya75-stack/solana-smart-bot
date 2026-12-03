import { createPublicKey, verify as verifySignature } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const RELEASE_SHA = "379a6ba6faeb6dfcf5252a74fbeaf66e7d9cb84a";
const VERSION = "2.0.0";
const PACKAGES = [
  "helius-laserstream",
  "helius-laserstream-darwin-arm64",
  "helius-laserstream-darwin-x64",
  "helius-laserstream-linux-arm64-gnu",
  "helius-laserstream-linux-arm64-musl",
  "helius-laserstream-linux-x64-gnu",
  "helius-laserstream-linux-x64-musl"
];

function assertRegistryUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("npm registry returned an invalid URL");
  }
  if (url.protocol !== "https:" || url.hostname !== "registry.npmjs.org" ||
      url.username || url.password || url.port) {
    throw new Error("npm metadata must use the HTTPS npm registry origin");
  }
  return url;
}

export async function getRegistryJson(url, { allowNotFound = false } = {}) {
  assertRegistryUrl(url);
  const response = await fetch(url, {
    headers: { accept: "application/vnd.npm.install-v1+json" },
    // Never follow registry-controlled redirects: checking response.url after
    // fetch follows a redirect too late to protect the CI runner.
    redirect: "error"
  });
  assertRegistryUrl(response.url);
  if (allowNotFound && response.status === 404) return null;
  if (!response.ok) throw new Error(`GET ${url} failed: HTTP ${response.status}`);
  return response.json();
}

function activePublicKey(key, now = Date.now()) {
  if (key.keytype !== "ecdsa-sha2-nistp256" ||
      key.scheme !== "ecdsa-sha2-nistp256") return null;
  if (key.expires !== null) {
    const expiresAt = Date.parse(key.expires);
    if (!Number.isFinite(expiresAt) || expiresAt <= now) return null;
  }
  return createPublicKey({
    key: Buffer.from(key.key, "base64"),
    format: "der",
    type: "spki"
  });
}

function verifyRegistrySignatures(metadata, trustedKeys) {
  const signatures = metadata.dist?.signatures;
  if (!Array.isArray(signatures) || signatures.length === 0) {
    throw new Error(`${metadata.name}: npm registry signatures are missing`);
  }

  const payload = Buffer.from(
    `${metadata.name}@${metadata.version}:${metadata.dist.integrity}`
  );
  let verified = 0;
  for (const signature of signatures) {
    const key = trustedKeys.get(signature.keyid);
    if (!key) continue;
    const publicKey = activePublicKey(key);
    if (!publicKey) continue;
    const bytes = Buffer.from(signature.sig, "base64");
    if (!verifySignature("sha256", payload, publicKey, bytes)) {
      throw new Error(`${metadata.name}: invalid npm registry signature for key ${signature.keyid}`);
    }
    verified += 1;
  }
  if (verified === 0) {
    throw new Error(`${metadata.name}: no signature verified against an active npm registry key`);
  }
  return verified;
}

async function main() {
  const keyDocument = await getRegistryJson("https://registry.npmjs.org/-/npm/v1/keys");
  if (!Array.isArray(keyDocument.keys) || keyDocument.keys.length === 0) {
    throw new Error("npm registry signing-key document is missing keys");
  }
  const trustedKeys = new Map(keyDocument.keys.map(key => [key.keyid, key]));
  const results = [];

  for (const name of PACKAGES) {
    const metadata = await getRegistryJson(
      `https://registry.npmjs.org/${name}/${VERSION}`
    );
    if (metadata.name !== name || metadata.version !== VERSION) {
      throw new Error(`Unexpected npm registry identity for ${name}`);
    }
    if (metadata.gitHead !== RELEASE_SHA) {
      throw new Error(`${name}: gitHead does not match pinned source commit`);
    }
    if (!/^sha512-[A-Za-z0-9+/=]+$/.test(metadata.dist?.integrity || "")) {
      throw new Error(`${name}: missing or unsupported SHA-512 SRI metadata`);
    }

    const verifiedSignatures = verifyRegistrySignatures(metadata, trustedKeys);
    const attestationUrl =
      `https://registry.npmjs.org/-/npm/v1/attestations/${encodeURIComponent(`${name}@${VERSION}`)}`;
    const attestation = await getRegistryJson(attestationUrl, { allowNotFound: true });
    const metadataAttestations = metadata.dist?.attestations ?? null;
    const provenanceAvailable = Boolean(attestation || metadataAttestations);

    results.push({
      package: name,
      version: VERSION,
      gitHead: metadata.gitHead,
      integrity: "SHA-512 SRI metadata present (tarball not fetched)",
      registrySignaturesVerified: verifiedSignatures,
      provenanceAttestationAvailable: provenanceAvailable
    });
    console.log(
      `PASS ${name}: ${verifiedSignatures} npm registry signature(s) verified; ` +
      `provenance attestation ${provenanceAvailable ? "present (manual verification required)" : "not returned"}`
    );
  }

  console.log(JSON.stringify({
    result: "PASS",
    sourceCommit: RELEASE_SHA,
    packagesChecked: results.length,
    tarballsDownloaded: 0,
    registrySignaturesVerified: results.reduce(
      (total, item) => total + item.registrySignaturesVerified, 0
    ),
    provenance: "NOT VERIFIED — this check verifies npm registry signatures only",
    sdkInstallationAllowed: false,
    results
  }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
