import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const RELEASE_SHA = "379a6ba6faeb6dfcf5252a74fbeaf66e7d9cb84a";
const UPSTREAM_RUN = 41859312620;
// SHA-256 values independently calculated from the six native files extracted
// from the corresponding GitHub Actions artifacts. Archive digests are the
// GitHub artifact metadata digests and were independently checked against the
// downloaded artifact archives during this review.
const PACKAGES = [
  { name: "helius-laserstream", target: null },
  { name: "helius-laserstream-darwin-arm64", target: "darwin-arm64", artifact: 13338274103, artifactArchiveSha256: "d8af721f1ef21122dff028b239f860673dce424e0851eaf100f484b022f8cea7", nativeSha256: "a83a3226248de6681184bd0eb2528aa236ef9038d503023c82d2b8a9fb0ad516" },
  { name: "helius-laserstream-darwin-x64", target: "darwin-x64", artifact: 13338634847, artifactArchiveSha256: "e0d22a10d37f758a1ebe84ba8f9f9f89f55b2966995f3480c430035f6d8575d2", nativeSha256: "d6f4136db576e07d0d345bd5bb6c48bb65cc41b2e9e05cb012d3a96282495cb5" },
  { name: "helius-laserstream-linux-arm64-gnu", target: "linux-arm64-gnu", artifact: 13338358560, artifactArchiveSha256: "c3083a7783833b56d19a5ca9eeb8a0c0f32c37a69767b56500f255866129fcb5", nativeSha256: "65a97340ae59302969addc3fc631eb5848ae1eb99c51efc57104156f9eafca43" },
  { name: "helius-laserstream-linux-arm64-musl", target: "linux-arm64-musl", artifact: 13338189758, artifactArchiveSha256: "6bce3ffdd5d4b567586b455f47c6f420a3cd41bc1e616715f01e63ff0d7e3cf6", nativeSha256: "158fb1eaad7834713c3b855489ca4769812dc27fb93d6876aca3f4b613a8b36c" },
  { name: "helius-laserstream-linux-x64-gnu", target: "linux-x64-gnu", artifact: 13339102630, artifactArchiveSha256: "a5100d96b1f02c21c53720fd4d8fde35c09d47fbeb975783a8aca75a70f1e6d4", nativeSha256: "1b3028c93cab10ca8a8d3d9ca20de53c2d3baf5e6260d5276cfc26ddafa30bf6" },
  { name: "helius-laserstream-linux-x64-musl", target: "linux-x64-musl", artifact: 13340245148, artifactArchiveSha256: "1cf2040b53cc0ea1ed7dfed7909b604d57af6fb750bd3b09438c5e5987b4c88f", nativeSha256: "23e6c13117da40dd6bdd5569283ba092289893ea6a94870cd4ef0f3f73e5e99d" }
];

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: null, maxBuffer: 32 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} failed: ${result.stderr?.toString("utf8") || result.status}`);
  }
  return result.stdout;
}

function assertNpmRegistryUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("npm registry returned an invalid URL");
  }
  if (url.protocol !== "https:" || url.hostname !== "registry.npmjs.org" ||
      url.username || url.password || url.port) {
    throw new Error("npm metadata and tarballs must use the HTTPS npm registry origin");
  }
  return url;
}

async function getBytes(url, headers = {}) {
  assertNpmRegistryUrl(url);
  const response = await fetch(url, { headers, redirect: "follow" });
  // A registry response must not redirect the audit runner to an arbitrary
  // host, even when the initial metadata URL was trusted.
  assertNpmRegistryUrl(response.url);
  if (!response.ok) throw new Error(`GET ${url} failed: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

function findSingleNativeFile(entries, expectedName) {
  const matches = entries.filter(entry => entry.split("/").at(-1) === expectedName);
  if (matches.length !== 1) {
    throw new Error(`Expected exactly one ${expectedName}; found ${matches.length}`);
  }
  return matches[0];
}

async function main() {
  const temp = await mkdtemp(join(tmpdir(), "laserstream-binary-audit-"));
  const results = [];
  try {
    for (const item of PACKAGES) {
      const metadataUrl = `https://registry.npmjs.org/${item.name}/2.0.0`;
      const metadata = JSON.parse((await getBytes(metadataUrl, { accept: "application/vnd.npm.install-v1+json" })).toString("utf8"));
      if (metadata.name !== item.name || metadata.version !== "2.0.0") {
        throw new Error(`Unexpected registry identity for ${item.name}`);
      }
      if (metadata.gitHead !== RELEASE_SHA) {
        throw new Error(`${item.name}: gitHead does not match signed release commit`);
      }
      const sri = /^sha512-([A-Za-z0-9+/=]+)$/.exec(metadata.dist?.integrity || "");
      if (!sri) throw new Error(`${item.name}: missing or unsupported SHA-512 SRI`);

      const tarball = await getBytes(metadata.dist.tarball);
      const actualSri = createHash("sha512").update(tarball).digest("base64");
      if (actualSri !== sri[1]) throw new Error(`${item.name}: npm tarball SHA-512 integrity mismatch`);
      const tarPath = join(temp, `${item.name}.tgz`);
      await writeFile(tarPath, tarball);
      const tarEntries = run("tar", ["-tzf", tarPath]).toString("utf8").trim().split("\n").filter(Boolean);
      if (!item.target) {
        if (tarEntries.some(entry => entry.endsWith(".node"))) {
          throw new Error("Main JavaScript package unexpectedly contains a native .node binary");
        }
        results.push({ package: item.name, version: metadata.version, gitHead: metadata.gitHead, integrity: "verified", nativeBinary: "none (JavaScript wrapper)" });
        console.log(`PASS ${item.name}: npm SHA-512 verified; no native binary expected`);
        continue;
      }

      const nativeName = `laserstream-napi.${item.target}.node`;
      const npmEntry = findSingleNativeFile(tarEntries, nativeName);
      const npmBinary = run("tar", ["-xOzf", tarPath, npmEntry]);
      const npmBinaryHash = sha256(npmBinary);
      if (npmBinaryHash !== item.nativeSha256) {
        throw new Error(`${item.target}: npm native SHA-256 mismatch (npm=${npmBinaryHash}, GitHub Actions artifact #${item.artifact}=${item.nativeSha256})`);
      }
      results.push({
        package: item.name,
        version: metadata.version,
        gitHead: metadata.gitHead,
        npmIntegrity: "SHA-512 verified",
        githubActionsRun: UPSTREAM_RUN,
        githubActionsArtifact: item.artifact,
        githubArtifactArchiveSha256: item.artifactArchiveSha256,
        nativeBinarySha256: npmBinaryHash,
        binaryMatch: true
      });
      console.log(`PASS ${item.name}: npm tarball SHA-512 verified; native SHA-256 matches GitHub Actions artifact #${item.artifact}`);
    }
    console.log(JSON.stringify({
      result: "PASS",
      sourceCommit: RELEASE_SHA,
      upstreamRun: UPSTREAM_RUN,
      packagesChecked: results.length,
      nativeBinaryComparisons: results.filter(item => item.binaryMatch).length,
      results
    }, null, 2));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
