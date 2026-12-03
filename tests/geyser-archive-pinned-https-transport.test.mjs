import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { createServer as createHttpsServer, request as httpsRequest } from "node:https";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createPinnedArchiveHttpsTransport,
  isPublicUnicastAddress
} from "../geyser-archive-pinned-https-transport.mjs";

const ENDPOINT = "https://archive.example/rpc";

function successfulRequestStub(capture = {}) {
  return (options, onResponse) => {
    capture.options = options;
    const req = new EventEmitter();
    req.destroy = error => {
      if (error) req.emit("error", error);
    };
    req.end = body => {
      capture.body = Buffer.from(body).toString("utf8");
      const socket = new EventEmitter();
      req.emit("socket", socket);
      options.lookup(options.hostname, {}, (error, address, family) => {
        capture.lookupError = error;
        capture.socketAddress = address;
        capture.socketFamily = family;
        socket.emit("secureConnect");
        if (error) {
          req.emit("error", error);
          return;
        }
        const response = new EventEmitter();
        response.statusCode = 200;
        response.destroy = () => {};
        response.resume = () => {};
        onResponse(response);
        queueMicrotask(() => {
          response.emit("data", Buffer.from('{"jsonrpc":"2.0","id":1,"result":"ok"}'));
          response.emit("end");
        });
      });
    };
    return req;
  };
}

test("accepts only globally routable IPv4 and global-unicast IPv6", () => {
  for (const address of ["8.8.8.8", "1.1.1.1"]) {
    assert.equal(isPublicUnicastAddress(address, 4), true, address);
  }
  for (const address of ["2606:4700:4700::1111", "2001:4860:4860::8888"]) {
    assert.equal(isPublicUnicastAddress(address, 6), true, address);
  }
  const rejected = [
    ["0.0.0.0", 4], ["127.0.0.1", 4], ["10.0.0.1", 4],
    ["172.16.0.1", 4], ["192.168.1.1", 4], ["169.254.1.1", 4],
    ["100.64.0.1", 4], ["198.18.0.1", 4], ["192.0.2.1", 4],
    ["224.0.0.1", 4], ["255.255.255.255", 4], ["8.8.8.8", 6],
    ["::", 6], ["::1", 6], ["fe80::1", 6], ["fc00::1", 6],
    ["ff02::1", 6], ["::ffff:8.8.8.8", 6], ["2001:db8::1", 6],
    ["2606:4700::1%eth0", 6], ["2001:4860::1", 4]
  ];
  for (const [address, family] of rejected) {
    assert.equal(isPublicUnicastAddress(address, family), false, address);
  }
});

test("pins the actual socket lookup to a validated address and retains TLS hostname verification", async () => {
  const capture = {};
  let currentDnsAnswer = "8.8.8.8";
  const transport = createPinnedArchiveHttpsTransport({
    resolver: async (hostname, options) => {
      assert.equal(hostname, "archive.example");
      assert.deepEqual(options, { all: true, verbatim: true });
      return [
        { address: currentDnsAnswer, family: 4 },
        { address: "2606:4700:4700::1111", family: 6 }
      ];
    },
    // Simulate DNS changing to a private address after validation but before
    // https.request invokes its socket lookup callback.
    requestImpl: (options, onResponse) => {
      currentDnsAnswer = "127.0.0.1";
      return successfulRequestStub(capture)(options, onResponse);
    }
  });
  const body = await transport(ENDPOINT, '{"jsonrpc":"2.0"}', { requestTimeoutMs: 1000 });
  assert.match(body, /"result":"ok"/);
  assert.equal(currentDnsAnswer, "127.0.0.1");
  assert.equal(capture.socketAddress, "8.8.8.8");
  assert.equal(capture.socketFamily, 4);
  assert.equal(capture.options.hostname, "archive.example");
  assert.equal(capture.options.servername, "archive.example");
  assert.equal(capture.options.rejectUnauthorized, true);
  assert.equal(capture.options.checkServerIdentity instanceof Function, true);
  assert.equal(capture.options.agent, false);
  assert.equal(capture.options.method, "POST");
  assert.equal(capture.options.lookup instanceof Function, true);
});

test("fails closed for mixed public and private DNS answers before opening a socket", async () => {
  let requests = 0;
  const transport = createPinnedArchiveHttpsTransport({
    resolver: async () => [
      { address: "8.8.8.8", family: 4 },
      { address: "127.0.0.1", family: 4 }
    ],
    requestImpl: () => { requests++; throw new Error("must not connect"); }
  });
  await assert.rejects(transport(ENDPOINT, "{}"), /non-public or malformed/);
  assert.equal(requests, 0);
});

test("rejects empty, malformed, and family-mismatched DNS answers", async () => {
  for (const answers of [
    [],
    [{ address: "not-an-ip", family: 4 }],
    [{ address: "8.8.8.8", family: 6 }],
    [{ address: "8.8.8.8" }]
  ]) {
    const transport = createPinnedArchiveHttpsTransport({
      resolver: async () => answers,
      requestImpl: () => { throw new Error("must not connect"); }
    });
    await assert.rejects(transport(ENDPOINT, "{}"), /DNS/);
  }
});

test("bounds DNS lookup time and fails closed", async () => {
  const transport = createPinnedArchiveHttpsTransport({
    resolver: () => new Promise(() => {}),
    dnsTimeoutMs: 100,
    requestImpl: () => { throw new Error("must not connect"); }
  });
  const outcome = transport(ENDPOINT, "{}").then(() => null, error => error);
  await new Promise(resolve => setTimeout(resolve, 150));
  const error = await outcome;
  assert.ok(error instanceof Error);
  assert.match(error.message, /DNS lookup timed out/);
});

test("re-resolves each request and rejects a rebinding answer before a second connection", async () => {
  let lookups = 0;
  let requests = 0;
  const transport = createPinnedArchiveHttpsTransport({
    resolver: async () => {
      lookups++;
      return lookups === 1
        ? [{ address: "8.8.8.8", family: 4 }]
        : [{ address: "127.0.0.1", family: 4 }];
    },
    requestImpl: options => {
      requests++;
      const req = new EventEmitter();
      req.destroy = error => { if (error) req.emit("error", error); };
      req.end = () => {
        const socket = new EventEmitter();
        req.emit("socket", socket);
        options.lookup(options.hostname, {}, (error, address) => {
          assert.equal(error, null);
          assert.equal(address, "8.8.8.8");
          socket.emit("secureConnect");
          const response = new EventEmitter();
          response.statusCode = 200;
          response.destroy = () => {};
          optionsResponse(response);
        });
      };
      function optionsResponse(response) {
        // A successful, bounded empty response is enough for the transport test.
        const original = response.emit.bind(response);
        queueMicrotask(() => {
          original("end");
        });
        // requestImpl has no access to the response callback in this branch;
        // the first request is exercised by the socket pinning test above.
      }
      return req;
    }
  });
  // The resolver must be consulted again even when the previous request failed.
  await assert.rejects(transport(ENDPOINT, "{}", { requestTimeoutMs: 100 }), /total request timed out/);
  await assert.rejects(transport(ENDPOINT, "{}"), /non-public or malformed/);
  assert.equal(lookups, 2);
  assert.equal(requests, 1);
});

test("rejects redirects and response bodies above the configured byte limit", async () => {
  const redirectTransport = createPinnedArchiveHttpsTransport({
    resolver: async () => [{ address: "8.8.8.8", family: 4 }],
    requestImpl: (_options, onResponse) => {
      const req = new EventEmitter();
      req.destroy = error => { if (error) req.emit("error", error); };
      req.end = () => {
        const response = new EventEmitter();
        response.statusCode = 302;
        response.destroy = () => {};
        onResponse(response);
      };
      return req;
    }
  });
  await assert.rejects(redirectTransport(ENDPOINT, "{}"), /redirects are not permitted/);

  const oversizedTransport = createPinnedArchiveHttpsTransport({
    maxResponseBytes: 1024,
    resolver: async () => [{ address: "8.8.8.8", family: 4 }],
    requestImpl: (_options, onResponse) => {
      const req = new EventEmitter();
      req.destroy = error => { if (error) req.emit("error", error); };
      req.end = () => {
        const response = new EventEmitter();
        response.statusCode = 200;
        response.destroy = () => {};
        onResponse(response);
        queueMicrotask(() => response.emit("data", Buffer.alloc(1025)));
      };
      return req;
    }
  });
  await assert.rejects(oversizedTransport(ENDPOINT, "{}"), /size limit/);
});

test("includes a stalled DNS lookup inside the total request deadline", async () => {
  let requestCalls = 0;
  const transport = createPinnedArchiveHttpsTransport({
    dnsTimeoutMs: 5_000,
    resolver: () => new Promise(() => {}),
    requestImpl: () => {
      requestCalls++;
      throw new Error("must not connect after the request deadline");
    }
  });
  const outcome = transport(ENDPOINT, "{}", { requestTimeoutMs: 100 })
    .then(() => null, error => error);
  // Keep the event loop alive while the bounded DNS deadline expires.
  await new Promise(resolve => setTimeout(resolve, 150));
  const error = await outcome;
  assert.ok(error instanceof Error);
  assert.match(error.message, /total request timed out during DNS lookup/);
  assert.equal(requestCalls, 0);
});

test("construction performs no DNS resolution or HTTPS request", () => {
  let dnsCalls = 0;
  let requestCalls = 0;
  createPinnedArchiveHttpsTransport({
    resolver: async () => { dnsCalls++; return [{ address: "8.8.8.8", family: 4 }]; },
    requestImpl: () => { requestCalls++; throw new Error("unexpected request"); }
  });
  assert.equal(dnsCalls, 0);
  assert.equal(requestCalls, 0);
});


test("bounds the socket connect and TLS handshake phase", async () => {
  const transport = createPinnedArchiveHttpsTransport({
    connectTimeoutMs: 100,
    resolver: async () => [{ address: "8.8.8.8", family: 4 }],
    requestImpl: () => {
      const req = new EventEmitter();
      req.destroy = error => { if (error) req.emit("error", error); };
      req.end = () => {
        // Socket exists, but deliberately never completes the TLS handshake.
        req.emit("socket", new EventEmitter());
      };
      return req;
    }
  });
  const outcome = transport(ENDPOINT, "{}", { requestTimeoutMs: 1000 })
    .then(() => null, error => error);
  await new Promise(resolve => setTimeout(resolve, 150));
  const error = await outcome;
  assert.ok(error instanceof Error);
  assert.match(error.message, /connect or TLS handshake timed out/);
});


test("closes non-success HTTP responses without draining an unbounded body", async () => {
  let responseDestroyed = false;
  let requestDestroyed = false;
  const transport = createPinnedArchiveHttpsTransport({
    resolver: async () => [{ address: "8.8.8.8", family: 4 }],
    requestImpl: (_options, onResponse) => {
      const req = new EventEmitter();
      req.destroy = () => { requestDestroyed = true; };
      req.end = () => {
        const response = new EventEmitter();
        response.statusCode = 503;
        response.destroy = () => { responseDestroyed = true; };
        response.resume = () => { throw new Error("must not drain an unbounded error body"); };
        onResponse(response);
      };
      return req;
    }
  });
  await assert.rejects(transport(ENDPOINT, "{}"), /HTTP request failed/);
  assert.equal(responseDestroyed, true);
  assert.equal(requestDestroyed, true);
});


test("uses the pinned lookup on a real TLS socket and verifies the original hostname", async () => {
  const fixtureDir = mkdtempSync(join(tmpdir(), "archive-rpc-tls-"));
  const certPath = join(fixtureDir, "cert.pem");
  const keyPath = join(fixtureDir, "key.pem");
  let server;
  try {
    execFileSync("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes",
      "-keyout", keyPath, "-out", certPath, "-days", "2",
      "-subj", "/CN=archive.example",
      "-addext", "subjectAltName=DNS:archive.example"
    ], { stdio: "ignore" });
    const cert = readFileSync(certPath);
    const key = readFileSync(keyPath);
    const serverState = { remoteAddress: null, servername: null, requests: 0 };
    server = createHttpsServer({ key, cert }, (req, res) => {
      serverState.requests++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"jsonrpc":"2.0","id":1,"result":"tls-ok"}');
    });
    server.on("secureConnection", socket => {
      serverState.remoteAddress = socket.remoteAddress;
      serverState.servername = socket.servername;
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = server.address().port;

    const resolver = async hostname => {
      assert.equal(hostname, "archive.example");
      return [{ address: "127.0.0.1", family: 4 }];
    };
    const addressValidator = (address, family) => address === "127.0.0.1" && family === 4;
    const requestImpl = (options, onResponse) => httpsRequest({
      ...options,
      port,
      ca: cert
    }, onResponse);

    const transport = createPinnedArchiveHttpsTransport({
      resolver,
      addressValidatorForTests: addressValidator,
      requestImpl,
      connectTimeoutMs: 2000
    });
    const responseText = await transport(ENDPOINT, '{"jsonrpc":"2.0"}', {
      requestTimeoutMs: 3000
    });
    assert.match(responseText, /tls-ok/);
    assert.equal(serverState.remoteAddress, "127.0.0.1");
    assert.equal(serverState.servername, "archive.example");
    assert.equal(serverState.requests, 1);

    const wrongHostnameTransport = createPinnedArchiveHttpsTransport({
      resolver: async hostname => {
        assert.equal(hostname, "wrong.example");
        return [{ address: "127.0.0.1", family: 4 }];
      },
      addressValidatorForTests: addressValidator,
      requestImpl,
      connectTimeoutMs: 2000
    });
    await assert.rejects(
      wrongHostnameTransport("https://wrong.example/rpc", "{}", { requestTimeoutMs: 3000 }),
      /hostname|altname|certificate/i
    );
  } finally {
    if (server?.listening) {
      server.closeAllConnections?.();
      server.close();
      await once(server, "close");
    }
    rmSync(fixtureDir, { recursive: true, force: true });
  }
});


test("pins an IPv6 socket lookup to the exact validated global-unicast address", async () => {
  const capture = {};
  const expectedAddress = "2606:4700:4700::1111";
  const transport = createPinnedArchiveHttpsTransport({
    resolver: async hostname => {
      assert.equal(hostname, "archive.example");
      return [
        { address: expectedAddress, family: 6 },
        { address: "8.8.8.8", family: 4 }
      ];
    },
    requestImpl: successfulRequestStub(capture)
  });

  const response = await transport(ENDPOINT, '{"jsonrpc":"2.0"}', {
    requestTimeoutMs: 1000
  });

  assert.match(response, /"result":"ok"/);
  assert.equal(capture.socketAddress, expectedAddress);
  assert.equal(capture.socketFamily, 6);
  assert.equal(capture.options.hostname, "archive.example");
  assert.equal(capture.options.servername, "archive.example");
  assert.equal(capture.options.rejectUnauthorized, true);
});
