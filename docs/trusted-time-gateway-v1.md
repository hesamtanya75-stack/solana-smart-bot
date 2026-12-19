# Trusted Time Gateway v1 contract

## Status

The Worker-side verifier is implemented, but no gateway endpoint or signing key is
provisioned. Until both are configured and the verifier passes the runtime tests,
Paper Buy must remain fail-closed. Do not substitute `Date.now()`, an unsigned
HTTP timestamp, a provider's ordinary Date header, or an unverified time API.

## Trust boundary

The gateway must be operated independently from this Solana Smart Bot Worker and
must obtain time from a separately reviewed trusted-time source. The gateway
must not merely sign its own host clock without an independently established
time discipline. Its Ed25519 private key belongs only in the gateway's protected
secret store or KMS; it must never be placed in this repository or the bot
Worker's environment.

The bot Worker receives only:
- `TRUSTED_TIME_URL`: an HTTPS endpoint URL, with no credentials, query, or fragment.
- `TRUSTED_TIME_PUBLIC_KEY`: base64-encoded 32-byte Ed25519 public key.

These values are not currently configured. Missing or invalid values block Paper
Buy. No Cloudflare namespace, KV, Durable Object, secret, or production binding
is created or changed by this implementation.

## Request

The Worker sends a POST request with JSON content type:

```json
{ "nonce": "<64 lowercase hexadecimal characters>" }
```

The nonce is freshly generated from 32 cryptographically random bytes for each
request. The gateway must echo it exactly and must not cache or replay responses.

## Response

The gateway returns HTTP success with an `application/json` content type and
exactly these fields:

```json
{
  "nonce": "<the exact request nonce>",
  "timestampMs": 1800000000000,
  "signature": "<base64 Ed25519 signature>"
}
```

`timestampMs` is an integer Unix timestamp in milliseconds. The signature is
Ed25519 over the UTF-8 bytes of this exact canonical string (including the two
newline separators):

```text
solana-smart-bot-trusted-time-v1
<nonce>
<timestampMs as base-10 integer>
```

The gateway must sign the exact timestamp it returns and the exact nonce it
received. Unknown response fields are rejected.

## Worker verification policy

The Worker:
1. Requires an HTTPS endpoint and a valid base64 32-byte Ed25519 public key.
2. Generates a fresh 256-bit nonce and sends it in a POST request.
3. Rejects redirects, failed HTTP responses, non-JSON content, malformed fields,
   nonce mismatches, invalid signature encodings, and invalid signatures.
4. Accepts only attestations no older than 15 seconds and no more than 30
   seconds ahead of the Worker clock. Any clock disagreement outside this window
   fails closed.
5. Submits the signed proof to the existing Paper State Coordinator, which independently verifies the Ed25519 signature and atomically advances a persistent SQLite trusted-time watermark.
6. Rejects a timestamp that is equal to or earlier than the stored watermark, including replayed proofs and clock rollback across Worker restarts.
7. Uses the verified timestamp for the Paper Buy trade timestamp.

The watermark is stored under a dedicated key in the existing Paper State Coordinator Durable Object; this does not create a new namespace or alter Paper trading state. It is a durable anti-rollback checkpoint, not a second external time provider. If the coordinator cannot verify or persist the proof, Paper Buy fails closed.

The attestation is a time-integrity gate only. It does not authorize live trading,
signing, transaction submission, or production deployment.

## Before enabling Paper Buy

- Implement and independently review the gateway service and its trusted clock source.
- Generate and protect the Ed25519 private key outside this repository.
- Pin the matching public key in the Worker configuration.
- Configure the HTTPS endpoint in the intended non-production environment.
- Run the dedicated Ed25519 tests and the complete Worker/Miniflare test suite on
  the exact resulting commit SHA.
- Verify stale, future, replayed, malformed, unsigned, wrong-key, timeout, and
  provider-outage cases all fail closed.
- Keep Mainnet trading, signing, submission, and production deployment disabled.
