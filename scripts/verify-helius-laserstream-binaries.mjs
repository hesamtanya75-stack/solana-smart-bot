import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const RELEASE_SHA = "379a6ba6faeb6dfcf5252a74fbeaf66e7d9cb84a";
const UPSTREAM_RUN = 41859312620;
const PACKAGES = [
  { name: "helius-laserstream", target: null },
  { name: "helius-laserstream-darwin-arm64", target: "darwin-arm64", artifact: 13338274103, artifactSha256: "d8af721f1ef21122dff028b239f860673dce424e0851eaf100f484b022f8cea7" },
  { name: "helius-laserstream-darwin-x64", target: "darwin-x64", artifact: 13338634847, artifactSha256: "e0d22a10d37f758a1ebe84ba8f9f9f89f55b2966995f3480c430035f6d8575d2" },
  { name: "helius-laserstream-linux-arm64-gnu", target: "linux-arm64-gnu", artifact: 13338358560, artifactSha256: "c3083a7783833b56d19a5ca9eeb8a0c0f32c37a69767b56500f255866129fcb5" },
  { name: "helius-laserstream-linux-arm64-musl", target: "linux-arm64-musl", artifact: 13338189758, artifactSha256: "6bce3ffdd5d4b567586b455f47c6f420a3cd41bc1e616715f01e63ff0d7e3cf6" },
  { name: "helius-laserstream-linux-x64-gnu", target: "linux-x64-gnu", artifact: 13339102630, artifactSha256: "a5100d96b1f02c21c53720fd4d8fde35c09d47fbeb975783a8aca75a70f1e6d4" },
  { name: "helius-laserstream-linux-x64-musl", target: "linux-x64-musl", artifact: 13340245148, artifactSha256: "1cf2040b53cc0ea1ed7dfed7909b604d57af6fb750bd3b09438c5e5987b4c88f" }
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

async function getBytes(url, headers = {}) {
  const response = await fetch(url, { headers, redirect: "follow" });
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
      const integrity = metadata.dist?.integrity;
      const sri = /^sha512-([A-Za-z0-9+/=]+)$/.exec(integrity || "");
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
        console.log(`PASS ${item.name}: SHA-512 verified; no native binary is expected`);
        continue;
      }

      const artifactMetadata = await getBytes(
        `https://api.github.com/repos/helius-labs/laserstream-sdk/actions/artifacts/${item.artifact}`,
        { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "solana-smart-bot-supply-chain-audit" }
      );
      const artifact = JSON.parse(artifactMetadata.toString("utf8"));
      if (artifact.expired || artifact.workflow_run?.id !== UPSTREAM_RUN || artifact.workflow_run?.head_sha !== RELEASE_SHA) {
        throw new Error(`${item.target}: GitHub artifact source/run identity mismatch or expired artifact`);
      }
      const artifactZip = await getBytes(artifact.archive_download_url, {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "solana-smart-bot-supply-chain-audit"
      });
      const archiveHash = sha256(artifactZip);
      if (archiveHash !== item.artifactSha256 || artifact.digest !== `sha256:${item.artifactSha256}`) {
        throw new Error(`${item.target}: GitHub Actions artifact archive digest mismatch`);
      }
      const zipPath = join(temp, `${item.target}.zip`);
      await writeFile(zipPath, artifactZip);
      const nativeName = `laserstream-napi.${item.target}.node`;
      const artifactEntries = run("unzip", ["-Z1", zipPath]).toString("utf8").trim().split("\n").filter(Boolean);
      const artifactEntry = findSingleNativeFile(artifactEntries, nativeName);
      const npmEntry = findSingleNativeFile(tarEntries, nativeName);
      const artifactBinary = run("unzip", ["-p", zipPath, artifactEntry]);
      const npmBinary = run("tar", ["-xOzf", tarPath, npmEntry]);
      const artifactBinaryHash = sha256(artifactBinary);
      const npmBinaryHash = sha256(npmBinary);
      if (!artifactBinary.equals(npmBinary)) {
        throw new Error(`${item.target}: npm native binary does not match the GitHub Actions artifact (npm=${npmBinaryHash}, artifact=${artifactBinaryHash})`);
      }
      results.push({ package: item.name, version: metadata.version, gitHead: metadata.gitHead, integrity: "verified", artifactArchiveSha256: archiveHash, nativeBinarySha256: npmBinaryHash, binaryMatch: true });
      console.log(`PASS ${item.name}: tarball SRI verified; native SHA-256 ${npmBinaryHash}; byte-for-byte match`);
    }
    console.log(JSON.stringify({ result: "PASS", sourceCommit: RELEASE_SHA, upstreamRun: UPSTREAM_RUN, packagesChecked: results.length, nativeBinaryComparisons: results.filter(item => item.binaryMatch).length, results }, null, 2));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
