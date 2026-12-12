import {
  X509Certificate,
  createHash,
  randomBytes,
  verify as verifySignature
} from "node:crypto";

const OID = Object.freeze({
  signedData: "1.2.840.113549.1.7.2",
  tstInfo: "1.2.840.113549.1.9.16.1.4",
  contentType: "1.2.840.113549.1.9.3",
  messageDigest: "1.2.840.113549.1.9.4",
  signingCertificate: "1.2.840.113549.1.9.16.2.12",
  signingCertificateV2: "1.2.840.113549.1.9.16.2.47",
  timestamping: "1.3.6.1.5.5.7.3.8",
  sha256: "2.16.840.1.101.3.4.2.1",
  sha384: "2.16.840.1.101.3.4.2.2",
  sha512: "2.16.840.1.101.3.4.2.3",
  rsaSha256: "1.2.840.113549.1.1.11",
  rsaSha384: "1.2.840.113549.1.1.12",
  rsaSha512: "1.2.840.113549.1.1.13",
  ecdsaSha256: "1.2.840.10045.4.3.2",
  ecdsaSha384: "1.2.840.10045.4.3.3",
  ecdsaSha512: "1.2.840.10045.4.3.4"
});
const DIGESTS = new Map([
  [OID.sha256, ["sha256", 32]],
  [OID.sha384, ["sha384", 48]],
  [OID.sha512, ["sha512", 64]]
]);
const SIGNATURES = new Map([
  [OID.rsaSha256, "RSA-SHA256"], [OID.rsaSha384, "RSA-SHA384"],
  [OID.rsaSha512, "RSA-SHA512"], ["1.2.840.113549.1.1.1", "RSA"], [OID.ecdsaSha256, "sha256"],
  [OID.ecdsaSha384, "sha384"], [OID.ecdsaSha512, "sha512"]
]);
const MAX_TOKEN_BYTES = 1024 * 1024;
const MAX_CERTIFICATES = 12;

function failure(reason, details = {}) {
  return Object.freeze({
    ok: false,
    status: "rfc3161-token-unverified",
    reason,
    cmsSignatureVerified: false,
    tsaCertificateChainVerified: false,
    tsaEkuVerified: false,
    nonceVerified: false,
    messageImprintVerified: false,
    tsaCertificateValidityVerified: false,
    trustedTimeVerified: false,
    freshnessVerified: false,
    trustAnchorGovernanceVerified: false,
    certificateRevocationChecked: false,
    certificatePolicyConstraintsChecked: false,
    execution: "not-authorized",
    ...details
  });
}

function readNode(bytes, offset, limit = bytes.length) {
  if (!Buffer.isBuffer(bytes) || offset < 0 || offset + 2 > limit) throw new Error("truncated DER");
  const start = offset;
  const tag = bytes[offset++];
  if ((tag & 31) === 31) throw new Error("high-tag-number DER is unsupported");
  let length = bytes[offset++];
  if (length & 128) {
    const count = length & 127;
    if (count === 0 || count > 4 || offset + count > limit || bytes[offset] === 0) throw new Error("invalid DER length");
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + bytes[offset++];
    if (length < 128) throw new Error("non-minimal DER length");
  }
  const headerEnd = offset;
  const end = offset + length;
  if (end > limit) throw new Error("DER value exceeds container");
  return { tag, start, headerEnd, end, length, content: bytes.subarray(headerEnd, end), raw: bytes.subarray(start, end) };
}

function children(bytes, node) {
  const result = [];
  let offset = node.headerEnd;
  while (offset < node.end) {
    const child = readNode(bytes, offset, node.end);
    result.push(child);
    offset = child.end;
  }
  if (offset !== node.end) throw new Error("DER child boundary mismatch");
  return result;
}

function one(bytes, node, tag) {
  if (!node || node.tag !== tag) throw new Error("unexpected DER tag");
  return children(bytes, node);
}

function decodeOid(node) {
  if (node.tag !== 6 || node.length < 1) throw new Error("invalid OID");
  const values = [];
  let value = 0n;
  for (const byte of node.content) {
    value = (value << 7n) | BigInt(byte & 127);
    if (!(byte & 128)) {
      values.push(value);
      value = 0n;
    }
  }
  if (value !== 0n || !values.length) throw new Error("truncated OID");
  const first = values.shift();
  const a = first < 40n ? 0n : first < 80n ? 1n : 2n;
  const b = first - a * 40n;
  return [a, b, ...values].map(String).join(".");
}

function integer(node) {
  if (node.tag !== 2 || node.length < 1 || (node.content[0] & 128) ||
      (node.length > 1 && node.content[0] === 0 && !(node.content[1] & 128))) throw new Error("invalid non-negative INTEGER");
  let n = 0n;
  for (const b of node.content) n = (n << 8n) | BigInt(b);
  return n;
}

function algOid(bytes, node) {
  const parts = one(bytes, node, 48);
  if (!parts.length || parts.length > 2 || (parts.length === 2 && parts[1].tag !== 5)) throw new Error("invalid AlgorithmIdentifier");
  return decodeOid(parts[0]);
}

function generalizedTime(node) {
  if (node.tag !== 24) throw new Error("TSTInfo genTime must be GeneralizedTime");
  const value = node.content.toString("ascii");
  const match = /^(\d{14})(?:\.(\d{1,9}))?Z$/.exec(value);
  if (!match) throw new Error("genTime must be canonical UTC GeneralizedTime");
  const s = match[1];
  const millis = Number(((match[2] || "") + "000").slice(0, 3));
  const iso = s.slice(0,4)+"-"+s.slice(4,6)+"-"+s.slice(6,8)+"T"+
    s.slice(8,10)+":"+s.slice(10,12)+":"+s.slice(12,14)+"."+String(millis).padStart(3,"0")+"Z";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) throw new Error("invalid genTime calendar value");
  return Math.floor(ms / 1000);
}

function parseTstInfo(content) {
  const root = readNode(content, 0);
  if (root.tag !== 48 || root.end !== content.length) throw new Error("invalid TSTInfo sequence");
  const p = children(content, root);
  if (p.length < 5) throw new Error("TSTInfo fields are incomplete");
  const version = integer(p[0]);
  if (version !== 1n) throw new Error("unsupported TSTInfo version");
  const imprint = one(content, p[2], 48);
  if (imprint.length !== 2 || imprint[1].tag !== 4) throw new Error("invalid messageImprint");
  const hashOid = algOid(content, imprint[0]);
  const hash = DIGESTS.get(hashOid);
  if (!hash || imprint[1].length !== hash[1]) throw new Error("unsupported messageImprint algorithm or length");
  const serial = integer(p[3]);
  const genTime = generalizedTime(p[4]);
  let nonce = null;
  for (const field of p.slice(5)) {
    if (field.tag === 2) nonce = integer(field);
  }
  return { hashName: hash[0], imprint: imprint[1].content, serial, genTime, nonce };
}

function parseAttributes(bytes, attrsNode) {
  const attrs = children(bytes, attrsNode);
  for (let i = 1; i < attrs.length; i++) {
    if (Buffer.compare(attrs[i - 1].raw, attrs[i].raw) > 0) throw new Error("CMS signed attributes are not DER sorted");
  }
  let digest = null;
  let contentType = null;
  let signingCertificate = null;
  let signingCertificateV2 = null;
  const seenAttributeOids = new Set();
  for (const attr of attrs) {
    const pair = one(bytes, attr, 48);
    if (pair.length !== 2) throw new Error("malformed CMS attribute");
    const oid = decodeOid(pair[0]);
    if (seenAttributeOids.has(oid)) throw new Error("duplicate CMS signed attribute type");
    seenAttributeOids.add(oid);
    const values = one(bytes, pair[1], 49);
    if (values.length !== 1) throw new Error("CMS attribute must have one value");
    if (oid === OID.messageDigest) {
      if (values[0].tag !== 4) throw new Error("invalid messageDigest attribute");
      digest = values[0].content;
    } else if (oid === OID.contentType) {
      contentType = decodeOid(values[0]);
    } else if (oid === OID.signingCertificate) {
      if (signingCertificate) throw new Error("duplicate SigningCertificate attribute");
      signingCertificate = pair[1];
    } else if (oid === OID.signingCertificateV2) {
      if (signingCertificateV2) throw new Error("duplicate SigningCertificateV2 attribute");
      signingCertificateV2 = pair[1];
    }
  }
  if (!digest || contentType !== OID.tstInfo) throw new Error("required CMS signed attributes are missing");
  const setBytes = Buffer.concat([Buffer.from([49]), encodeLength(attrsNode.length), attrsNode.content]);
  return { digest, setBytes, signingCertificate, signingCertificateV2 };
}

function encodeLength(length) {
  if (length < 128) return Buffer.from([length]);
  const parts = [];
  let n = length;
  while (n) { parts.unshift(n & 255); n >>>= 8; }
  return Buffer.from([128 | parts.length, ...parts]);
}

function certSerial(cert) {
  return BigInt("0x" + cert.serialNumber.replace(/^0+/, "")).toString(16);
}

function certificateIssuerAndSerial(cert) {
  const raw = Buffer.from(cert.raw);
  const outer = readNode(raw, 0);
  const tbs = children(raw, outer)[0];
  const fields = children(raw, tbs);
  let i = fields[0].tag === 160 ? 1 : 0;
  const serial = integer(fields[i++]).toString(16);
  i++; // signature algorithm
  const issuer = fields[i].raw;
  return { serial, issuer };
}

function findSignerCertificate(certs, sidBytes, sidNode) {
  const sid = children(sidBytes, sidNode);
  if (sid.length !== 2 || sid[0].tag !== 48) throw new Error("unsupported SignerIdentifier");
  const issuerRaw = sid[0].raw;
  const serial = integer(sid[1]).toString(16);
  const match = certs.find(cert => {
    const identity = certificateIssuerAndSerial(cert);
    return identity.serial === serial && identity.issuer.equals(issuerRaw);
  });
  if (!match) throw new Error("CMS signer certificate is absent");
  return match;
}

function verifyEssIssuerSerial(bytes, issuerSerialNode, signer) {
  const fields = one(bytes, issuerSerialNode, 48);
  if (fields.length !== 2 || fields[0].tag !== 48) {
    throw new Error("ESS issuerSerial is malformed");
  }
  const serial = integer(fields[1]);
  const identity = certificateIssuerAndSerial(signer);
  if (serial !== BigInt("0x" + identity.serial)) {
    throw new Error("ESS certificate serial identifier does not match the CMS signer");
  }
  const names = children(bytes, fields[0]);
  const issuerMatches = names.some(name =>
    name.tag === 164 && Buffer.from(name.content).equals(identity.issuer)
  );
  if (!issuerMatches) {
    throw new Error("ESS certificate issuer identifier does not match the CMS signer");
  }
}

function verifyEssCertId(bytes, certIdNode, signer, version) {
  const fields = one(bytes, certIdNode, 48);
  let index = 0;
  let hashName = "sha256";
  if (version === 1) {
    hashName = "sha1";
  } else if (fields[index]?.tag === 48) {
    hashName = DIGESTS.get(algOid(bytes, fields[index]))?.[0];
    if (!hashName) throw new Error("SigningCertificateV2 uses an unsupported certificate hash algorithm");
    index++;
  }
  const certHashNode = fields[index++];
  if (!certHashNode || certHashNode.tag !== 4) {
    throw new Error("ESS certificate identifier is missing certHash");
  }
  const expectedHash = createHash(hashName).update(signer.raw).digest();
  if (!expectedHash.equals(certHashNode.content)) {
    throw new Error("ESS certificate hash identifier does not match the CMS signer");
  }
  if (fields.length > index) {
    if (fields.length !== index + 1) throw new Error("ESS certificate identifier has unexpected fields");
    verifyEssIssuerSerial(bytes, fields[index], signer);
  }
}

function verifySigningCertificateAttribute(bytes, valueSetNode, signer, version) {
  const values = one(bytes, valueSetNode, 49);
  if (values.length !== 1) throw new Error("SigningCertificate attribute must have exactly one value");
  const signingCertificate = one(bytes, values[0], 48);
  if (signingCertificate.length < 1 || signingCertificate[0].tag !== 48) {
    throw new Error("SigningCertificate certs sequence is missing");
  }
  const certIds = one(bytes, signingCertificate[0], 48);
  if (certIds.length < 1) throw new Error("SigningCertificate has no certificate identifier");
  // RFC 2634 / RFC 5035 require the first ESSCertID to identify the signer.
  verifyEssCertId(bytes, certIds[0], signer, version);
}

function verifySigningCertificateIdentifiers(attributes, signer, bytes) {
  if (!attributes.signingCertificate && !attributes.signingCertificateV2) {
    throw new Error("CMS signed attributes require SigningCertificate or SigningCertificateV2");
  }
  if (attributes.signingCertificate) {
    verifySigningCertificateAttribute(bytes, attributes.signingCertificate, signer, 1);
  }
  if (attributes.signingCertificateV2) {
    verifySigningCertificateAttribute(bytes, attributes.signingCertificateV2, signer, 2);
  }
}

function certificateExtensions(cert) {
  const raw = Buffer.from(cert.raw);
  const outer = readNode(raw, 0);
  const tbs = children(raw, outer)[0];
  const fields = children(raw, tbs);
  const extensionWrapper = fields.find(field => field.tag === 163);
  if (!extensionWrapper) throw new Error("certificate extensions are missing");
  const wrapped = children(raw, extensionWrapper);
  if (wrapped.length !== 1 || wrapped[0].tag !== 48) throw new Error("malformed certificate extensions");
  const result = new Map();
  for (const extension of children(raw, wrapped[0])) {
    const parts = one(raw, extension, 48);
    if (parts.length < 2 || parts.length > 3) throw new Error("malformed X.509 extension");
    const oid = decodeOid(parts[0]);
    let critical = false;
    let valueIndex = 1;
    if (parts[1].tag === 1) {
      critical = parts[1].content.length === 1 && parts[1].content[0] !== 0;
      valueIndex = 2;
    }
    if (valueIndex !== parts.length - 1 || parts[valueIndex].tag !== 4) {
      throw new Error("malformed X.509 extension value");
    }
    if (result.has(oid)) throw new Error("duplicate X.509 extension");
    result.set(oid, { critical, value: parts[valueIndex].content });
  }
  return result;
}

function hasKeyUsage(cert, bit) {
  const ext = certificateExtensions(cert).get("2.5.29.15");
  if (!ext || ext.value.length < 3) return false;
  const bitString = readNode(ext.value, 0);
  if (bitString.tag !== 3 || bitString.length < 2) return false;
  const byteIndex = 1 + Math.floor(bit / 8);
  const mask = 128 >> (bit % 8);
  return byteIndex < bitString.content.length && Boolean(bitString.content[byteIndex] & mask);
}

function verifyChain(leaf, certs, anchors, genTime) {
  const extensions = certificateExtensions(leaf);
  const ekuExtension = extensions.get("2.5.29.37");
  if (!ekuExtension || !ekuExtension.critical) {
    throw new Error("TSA certificate must carry a critical ExtendedKeyUsage extension");
  }
  const ekuSequence = readNode(ekuExtension.value, 0);
  const ekuOids = one(ekuExtension.value, ekuSequence, 48).map(decodeOid);
  if (ekuOids.length !== 1 || ekuOids[0] !== OID.timestamping) {
    throw new Error("TSA certificate EKU must contain only id-kp-timeStamping");
  }
  if (!hasKeyUsage(leaf, 0)) throw new Error("TSA certificate must permit digitalSignature");
  if (leaf.ca) throw new Error("TSA signer certificate must not be a CA");
  const time = new Date(genTime * 1000);
  if (time < new Date(leaf.validFrom) || time > new Date(leaf.validTo)) {
    throw new Error("TSA signer certificate was not valid at genTime");
  }
  const pool = certs.filter(c => c !== leaf);
  let current = leaf;
  const seen = new Set([leaf.fingerprint256]);
  for (let depth = 0; depth < MAX_CERTIFICATES; depth++) {
    const anchor = anchors.find(a => a.fingerprint256 === current.fingerprint256);
    if (anchor) {
      if (anchor.ca !== true || time < new Date(anchor.validFrom) || time > new Date(anchor.validTo)) {
        throw new Error("Pinned TSA trust anchor is not a valid CA at genTime");
      }
      return true;
    }
    const issuer = pool.find(candidate => {
      try { return current.checkIssued(candidate); } catch { return false; }
    }) || anchors.find(candidate => {
      try { return current.checkIssued(candidate); } catch { return false; }
    });
    if (!issuer) throw new Error("TSA certificate chain does not reach a pinned trust anchor");
    if (seen.has(issuer.fingerprint256)) throw new Error("TSA certificate chain contains a cycle");
    if (!current.verify(issuer.publicKey)) throw new Error("TSA certificate signature is invalid");
    if (issuer.ca !== true || !hasKeyUsage(issuer, 5)) throw new Error("TSA issuer certificate lacks CA/keyCertSign authority");
    if (time < new Date(issuer.validFrom) || time > new Date(issuer.validTo)) {
      throw new Error("TSA issuer certificate was not valid at genTime");
    }
    seen.add(issuer.fingerprint256);
    current = issuer;
  }
  throw new Error("TSA certificate chain exceeds the depth limit");
}

/**
 * Generate a verifier-side unpredictable RFC 3161 nonce. Persist this value
 * with the exact request and require the response token to echo it.
 */
export function createRfc3161Nonce() {
  return BigInt("0x" + randomBytes(16).toString("hex")).toString(10);
}

/**
 * Verify a DER-encoded RFC 3161 CMS TimeStampToken.
 * trustAnchors are configuration inputs, not self-authenticating trust. Therefore
 * this function deliberately never asserts trustedTimeVerified or freshnessVerified.
 * A separately governed trust-root bootstrap and independent current-time source
 * are still required before a caller may rely on genTime for policy decisions.
 */
export function verifyRfc3161TimestampToken({
  token,
  expectedMessage,
  expectedNonce,
  trustAnchors
} = {}) {
  try {
    if (!Buffer.isBuffer(token) || token.length < 1 || token.length > MAX_TOKEN_BYTES) {
      return failure("Timestamp token must be bounded DER bytes");
    }
    if (!Buffer.isBuffer(expectedMessage) || expectedMessage.length < 1 ||
        typeof expectedNonce !== "string" || !/^(0|[1-9]\d{0,38})$/.test(expectedNonce)) {
      return failure("Expected message bytes and canonical nonce are required");
    }
    if (!Array.isArray(trustAnchors) || trustAnchors.length < 1 || trustAnchors.length > 8) {
      return failure("Pinned TSA trust anchors are required");
    }
    const anchors = trustAnchors.map(value => new X509Certificate(value));
    const contentInfo = readNode(token, 0);
    if (contentInfo.tag !== 48 || contentInfo.end !== token.length) throw new Error("invalid CMS ContentInfo");
    const ci = children(token, contentInfo);
    if (ci.length !== 2 || decodeOid(ci[0]) !== OID.signedData || ci[1].tag !== 160) {
      throw new Error("CMS ContentInfo is not signedData");
    }
    const explicit = children(token, ci[1]);
    if (explicit.length !== 1) throw new Error("invalid CMS signedData wrapper");
    const sd = one(token, explicit[0], 48);
    if (sd.length < 4) throw new Error("CMS SignedData is incomplete");
    const signedDigestAlgorithms = one(token, sd[1], 49);
    if (signedDigestAlgorithms.length < 1) throw new Error("CMS digestAlgorithms set is empty");
    const encapIndex = 2;
    const encap = one(token, sd[encapIndex], 48);
    if (encap.length !== 2 || decodeOid(encap[0]) !== OID.tstInfo || encap[1].tag !== 160) {
      throw new Error("CMS content is not id-ct-TSTInfo");
    }
    const octets = children(token, encap[1]);
    if (octets.length !== 1 || octets[0].tag !== 4) throw new Error("TSTInfo content is not a single OCTET STRING");
    const tstBytes = octets[0].content;
    const tst = parseTstInfo(tstBytes);
    const expectedDigest = createHash(tst.hashName).update(expectedMessage).digest();
    if (!expectedDigest.equals(tst.imprint)) throw new Error("RFC 3161 message imprint mismatch");
    if (tst.nonce === null || tst.nonce !== BigInt(expectedNonce)) throw new Error("RFC 3161 nonce mismatch");

    const certField = sd.find(field => field.tag === 160);
    if (!certField) throw new Error("CMS certificate set is missing");
    const certNodes = children(token, certField);
    if (certNodes.length < 1 || certNodes.length > MAX_CERTIFICATES) throw new Error("CMS certificate count is invalid");
    const certs = certNodes.filter(node => node.tag === 48).map(node => new X509Certificate(node.raw));
    if (certs.length !== certNodes.length) throw new Error("unsupported CMS certificate choice");

    const signerSet = sd.filter(field => field.tag === 49).at(-1);
    if (!signerSet) throw new Error("CMS signerInfos set is missing");
    const signers = children(token, signerSet);
    if (signers.length !== 1) throw new Error("exactly one CMS signer is required");
    const si = one(token, signers[0], 48);
    if (si.length < 5) throw new Error("CMS SignerInfo is incomplete");
    const digestOid = algOid(token, si[2]);
    const digest = DIGESTS.get(digestOid);
    if (!digest || !digest[0] || !signedDigestAlgorithms.some(algorithm => algOid(token, algorithm) === digestOid)) {
      throw new Error("CMS SignerInfo digest is not declared in SignedData.digestAlgorithms");
    }
    if (si[3].tag !== 160) {
      throw new Error("CMS SignerInfo must contain signedAttrs");
    }
    const signatureAlgorithmIndex = 4;
    const signatureIndex = 5;
    const attrs = parseAttributes(token, si[3]);
    const contentDigest = createHash(digest[0]).update(tstBytes).digest();
    if (!contentDigest.equals(attrs.digest)) throw new Error("CMS messageDigest attribute mismatch");
    const signedBytes = attrs.setBytes;
    const signatureOid = algOid(token, si[signatureAlgorithmIndex]);
    let signatureAlgorithm = SIGNATURES.get(signatureOid);
    if (signatureAlgorithm === "RSA") signatureAlgorithm = "RSA-" + digest[0].toUpperCase();
    if (!signatureAlgorithm || !signatureAlgorithm.toLowerCase().includes(digest[0])) {
      throw new Error("CMS signature algorithm and digest are unsupported or inconsistent");
    }
    if (si[signatureIndex].tag !== 4) throw new Error("CMS signature must be an OCTET STRING");
    const signer = findSignerCertificate(certs, token, si[1]);
    verifySigningCertificateIdentifiers(attrs, signer, token);
    if (!verifySignature(signatureAlgorithm, signedBytes, signer.publicKey, si[signatureIndex].content)) {
      throw new Error("CMS SignerInfo signature verification failed");
    }
    verifyChain(signer, certs, anchors, tst.genTime);
    return Object.freeze({
      ok: true,
      status: "rfc3161-token-cryptographically-valid-untrusted",
      genTimeUnixSeconds: tst.genTime,
      serialNumber: tst.serial.toString(),
      hashAlgorithm: tst.hashName,
      cmsSignatureVerified: true,
      tsaCertificateChainVerified: true,
      tsaEkuVerified: true,
      nonceVerified: true,
      messageImprintVerified: true,
      tsaCertificateValidityVerified: true,
      trustedTimeVerified: false,
      freshnessVerified: false,
      trustAnchorGovernanceVerified: false,
      certificateRevocationChecked: false,
      certificatePolicyConstraintsChecked: false,
      execution: "not-authorized"
    });
  } catch (error) {
    return failure(error instanceof Error ? error.message : "RFC 3161 token verification failed");
  }
}
