import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { WebSocket, type RawData } from "ws";

import { createLevisBridge } from "../bridge.js";
import { decodePacket, encodePacket } from "../codec.js";
import { blake2b224 } from "../hash.js";
import { MessageType } from "../types.js";

interface PacketFixture {
  ndnPayloadHashHex: string;
  packetHex: string;
  msgType: number;
  seqNum: number;
  seqLen: number;
  payloadUtf8: string;
}

interface FragmentFixture {
  name: string;
  ndnPayloadHashHex: string;
  msgType: number;
  mtu: number;
  headerBytes: number;
  payloadUtf8: string;
  optionalDataHex: string;
  fragmentCount: number;
  fragmentPacketHex: string[];
  reassembledPacketHex: string;
}

interface LegacyPacketFixture {
  name: string;
  wireFormat: string;
  headerBytes: number;
  version: number;
  type: string;
  code: string;
  contentFormat: string;
  messageId: number;
  payloadUtf8: string;
  packetHex: string;
}

function hexToBytes(hex: string): Uint8Array {
  return Uint8Array.from(Buffer.from(hex, "hex"));
}

function rawDataToBytes(data: RawData): Uint8Array {
  return data instanceof Uint8Array ? data : Array.isArray(data) ? Buffer.concat(data) : new Uint8Array(data);
}

function loadFixture<T>(name: string): T {
  const url = new URL(`../../fixtures/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as T;
}

async function collectBinaryResponses(
  bridgePort: number,
  requestBytes: Uint8Array,
  settleMs = 100,
  timeoutMs = 500,
): Promise<Uint8Array[]> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${bridgePort}`);
    const responses: Uint8Array[] = [];
    let idleTimer: NodeJS.Timeout | undefined;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let finished = false;

    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      if (idleTimer) clearTimeout(idleTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      ws.removeAllListeners();
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }

      if (error) {
        reject(error);
        return;
      }

      resolve(responses);
    };

    const scheduleIdleFinish = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => finish(), settleMs);
    };

    ws.on("open", () => {
      ws.send(requestBytes);
      timeoutTimer = setTimeout(() => finish(), timeoutMs);
    });

    ws.on("message", (data: RawData, isBinary: boolean) => {
      if (!isBinary) {
        finish(new Error("expected binary bridge response"));
        return;
      }

      responses.push(rawDataToBytes(data));
      scheduleIdleFinish();
    });

    ws.on("error", (error) => finish(error));
  });
}

async function collectSingleBinaryResponse(bridgePort: number, requestBytes: Uint8Array): Promise<Uint8Array> {
  const responses = await collectBinaryResponses(bridgePort, requestBytes);
  assert.equal(responses.length, 1);
  return responses[0];
}

test("bridge acknowledges valid binary packets", async () => {
  const bridge = await createLevisBridge({ port: 0, ackPayload: "bridge-ok", logger: { log() {}, error() {} } });

  try {
    const responseBytes = await collectSingleBinaryResponse(
      bridge.port,
      encodePacket({
        ndnPayloadHash: await blake2b224("bridge-demo"),
        msgType: MessageType.Request,
        seqNum: 11,
        seqLen: 12,
        checksum: 0,
        optionalData: new TextEncoder().encode("hello-bridge"),
      }),
    );

    const response = decodePacket(responseBytes);
    assert.equal(response.msgType, MessageType.Acknowledgment);
    assert.equal(response.seqNum, 11);
    assert.equal(response.seqLen, 12);
    assert.equal(new TextDecoder().decode(response.optionalData), "bridge-ok");
  } finally {
    await bridge.close();
  }
});

test("bridge response matches canonical acknowledgment fixture", async () => {
  const request = loadFixture<PacketFixture>("request-v1");
  const ack = loadFixture<PacketFixture>("ack-v1");
  const bridge = await createLevisBridge({ port: 0, ackPayload: ack.payloadUtf8, logger: { log() {}, error() {} } });

  try {
    const responseBytes = await collectSingleBinaryResponse(bridge.port, hexToBytes(request.packetHex));

    assert.equal(Buffer.from(responseBytes).toString("hex"), ack.packetHex);
    const decoded = decodePacket(responseBytes);
    assert.equal(decoded.msgType, ack.msgType);
    assert.equal(decoded.seqNum, ack.seqNum);
    assert.equal(decoded.seqLen, ack.seqLen);
    assert.equal(new TextDecoder().decode(decoded.optionalData), ack.payloadUtf8);
  } finally {
    await bridge.close();
  }
});

test("bridge uses the default acknowledgment when onPacket returns undefined", async () => {
  const bridge = await createLevisBridge({
    port: 0,
    ackPayload: "fallback-ack",
    logger: { log() {}, error() {} },
    onPacket() {
      return undefined;
    },
  });

  try {
    const responseBytes = await collectSingleBinaryResponse(
      bridge.port,
      encodePacket({
        ndnPayloadHash: await blake2b224("bridge-undefined-fallback"),
        msgType: MessageType.Request,
        seqNum: 4,
        seqLen: 7,
        checksum: 0,
        optionalData: new TextEncoder().encode("fallback-demo"),
      }),
    );

    const response = decodePacket(responseBytes);
    assert.equal(response.msgType, MessageType.Acknowledgment);
    assert.equal(response.seqNum, 4);
    assert.equal(response.seqLen, 7);
    assert.equal(new TextDecoder().decode(response.optionalData ?? new Uint8Array()), "fallback-ack");
  } finally {
    await bridge.close();
  }
});

test("bridge suppresses output when onPacket returns an empty response list", async () => {
  const bridge = await createLevisBridge({
    port: 0,
    logger: { log() {}, error() {} },
    onPacket() {
      return [];
    },
  });

  try {
    const responseBytes = await collectBinaryResponses(
      bridge.port,
      encodePacket({
        ndnPayloadHash: await blake2b224("bridge-empty-list"),
        msgType: MessageType.Request,
        seqNum: 0,
        seqLen: 1,
        checksum: 0,
        optionalData: new TextEncoder().encode("empty-list-demo"),
      }),
      50,
      200,
    );

    assert.equal(responseBytes.length, 0);
  } finally {
    await bridge.close();
  }
});

test("bridge replays canonical response fragments as separate binary websocket messages", async () => {
  const request = loadFixture<PacketFixture>("request-v1");
  const fragments = loadFixture<FragmentFixture>("response-fragments-v1");
  const fragmentPackets = fragments.fragmentPacketHex.map((packetHex) => decodePacket(hexToBytes(packetHex)));
  const bridge = await createLevisBridge({
    port: 0,
    logger: { log() {}, error() {} },
    onPacket: () => fragmentPackets,
  });

  try {
    const responseBytes = await collectBinaryResponses(bridge.port, hexToBytes(request.packetHex));

    assert.equal(responseBytes.length, fragments.fragmentCount);
    assert.deepEqual(
      responseBytes.map((bytes) => Buffer.from(bytes).toString("hex")),
      fragments.fragmentPacketHex,
    );
  } finally {
    await bridge.close();
  }
});

test("bridge supports canonical discovery request/response mapping", async () => {
  const request = loadFixture<PacketFixture>("discovery-request-v1");
  const response = loadFixture<PacketFixture>("discovery-response-v1");
  const bridge = await createLevisBridge({
    port: 0,
    logger: { log() {}, error() {} },
    onPacket(packet) {
      assert.equal(packet.msgType, MessageType.DiscoveryRequest);
      assert.equal(Buffer.from(packet.ndnPayloadHash).toString("hex"), request.ndnPayloadHashHex);
      assert.equal(new TextDecoder().decode(packet.optionalData), request.payloadUtf8);

      return {
        ndnPayloadHash: hexToBytes(response.ndnPayloadHashHex),
        msgType: response.msgType,
        seqNum: response.seqNum,
        seqLen: response.seqLen,
        checksum: 0,
        optionalData: new TextEncoder().encode(response.payloadUtf8),
      };
    },
  });

  try {
    const responseBytes = await collectSingleBinaryResponse(bridge.port, hexToBytes(request.packetHex));

    assert.equal(Buffer.from(responseBytes).toString("hex"), response.packetHex);
    const decoded = decodePacket(responseBytes);
    assert.equal(decoded.msgType, MessageType.DiscoveryResponse);
    assert.equal(new TextDecoder().decode(decoded.optionalData), response.payloadUtf8);
  } finally {
    await bridge.close();
  }
});

test("bridge legacy compat echoes the pinned legacy Go LiMP request as the exact ack fixture", async () => {
  const request = loadFixture<LegacyPacketFixture>("legacy-go-confirmable-get-v1");
  const ack = loadFixture<LegacyPacketFixture>("legacy-go-ack-v1");
  const errors: unknown[][] = [];
  const bridge = await createLevisBridge({
    port: 0,
    compat: {
      legacyGoLiMPv1RequestAckEcho: true,
    },
    logger: {
      log() {},
      error(...args: unknown[]) {
        errors.push(args);
      },
    },
  });

  try {
    const responseBytes = await collectSingleBinaryResponse(bridge.port, hexToBytes(request.packetHex));

    assert.equal(Buffer.from(responseBytes).toString("hex"), ack.packetHex);
    assert.deepEqual(errors, []);
  } finally {
    await bridge.close();
  }
});

test("bridge cleanly rejects pinned legacy Go LiMP request and ack frames", async () => {
  const fixtures = [
    loadFixture<LegacyPacketFixture>("legacy-go-confirmable-get-v1"),
    loadFixture<LegacyPacketFixture>("legacy-go-ack-v1"),
  ];
  const errors: unknown[][] = [];
  const bridge = await createLevisBridge({
    port: 0,
    logger: {
      log() {},
      error(...args: unknown[]) {
        errors.push(args);
      },
    },
  });

  try {
    for (const fixture of fixtures) {
      const responseBytes = await collectBinaryResponses(bridge.port, hexToBytes(fixture.packetHex), 50, 200);
      assert.equal(responseBytes.length, 0);
    }

    assert.deepEqual(
      errors,
      fixtures.map((fixture) => [
        `levis-bridge rejected pinned legacy Go LiMP frame (${fixture.headerBytes}-byte header, ${hexToBytes(fixture.packetHex).length} total bytes)`,
      ]),
    );
  } finally {
    await bridge.close();
  }
});

test("bridge keeps generic short-frame errors noisy for risky-prefix non-pinned data", async () => {
  const errors: unknown[][] = [];
  const bridge = await createLevisBridge({
    port: 0,
    logger: {
      log() {},
      error(...args: unknown[]) {
        errors.push(args);
      },
    },
  });

  try {
    const responseBytes = await collectBinaryResponses(bridge.port, hexToBytes("41007b2764617461273a2027277d"), 50, 200);
    assert.equal(responseBytes.length, 0);
    assert.equal(errors.length, 1);
    assert.equal(errors[0][0], "levis-bridge packet handling failed");
    assert.ok(errors[0][1] instanceof Error);
  } finally {
    await bridge.close();
  }
});

test("bridge preserves response ordering per websocket when async handlers resolve out of order", async () => {
  const bridge = await createLevisBridge({
    port: 0,
    logger: { log() {}, error() {} },
    async onPacket(packet) {
      const payloadText = new TextDecoder().decode(packet.optionalData ?? new Uint8Array());
      if (payloadText === "first") {
        await new Promise((resolve) => setTimeout(resolve, 75));
      }

      return {
        ndnPayloadHash: packet.ndnPayloadHash,
        msgType: MessageType.Response,
        seqNum: packet.seqNum,
        seqLen: packet.seqLen,
        checksum: 0,
        optionalData: new TextEncoder().encode(`${payloadText}-response`),
      };
    },
  });

  try {
    const responses = await new Promise<Uint8Array[]>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`);
      const received: Uint8Array[] = [];
      const timeout = setTimeout(() => {
        ws.close();
        reject(new Error("timed out waiting for ordered bridge responses"));
      }, 750);

      ws.on("open", async () => {
        const packets = ["first", "second"];
        for (const payloadText of packets) {
          ws.send(
            encodePacket({
              ndnPayloadHash: await blake2b224(`bridge-order:${payloadText}`),
              msgType: MessageType.Request,
              seqNum: 0,
              seqLen: 1,
              checksum: 0,
              optionalData: new TextEncoder().encode(payloadText),
            }),
          );
        }
      });

      ws.on("message", (data: RawData, isBinary: boolean) => {
        if (!isBinary) {
          clearTimeout(timeout);
          ws.close();
          reject(new Error("expected binary bridge response"));
          return;
        }

        received.push(rawDataToBytes(data));
        if (received.length === 2) {
          clearTimeout(timeout);
          ws.close();
          resolve(received);
        }
      });

      ws.on("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
    });

    assert.deepEqual(
      responses.map((bytes) => new TextDecoder().decode(decodePacket(bytes).optionalData ?? new Uint8Array())),
      ["first-response", "second-response"],
    );
  } finally {
    await bridge.close();
  }
});

test("bridge close resolves even when a websocket client is still connected", async () => {
  const bridge = await createLevisBridge({ port: 0, logger: { log() {}, error() {} } });
  const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`);

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("timed out waiting for bridge test websocket connection")), 500);
    ws.on("open", () => {
      clearTimeout(timeout);
      resolve();
    });
    ws.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });

  const closePromise = bridge.close();
  try {
    await Promise.race([
      closePromise,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("bridge close timed out with a connected client")), 500)),
    ]);
  } finally {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }
    await closePromise;
  }
});

test("bridge close is idempotent", async () => {
  const bridge = await createLevisBridge({ port: 0, logger: { log() {}, error() {} } });
  await Promise.all([bridge.close(), bridge.close()]);
});

test("bridge close waits for in-flight handler work without logging late send failures", async () => {
  const errors: unknown[][] = [];
  let releaseHandler!: () => void;
  let handlerStarted!: () => void;
  const handlerReady = new Promise<void>((resolve) => {
    handlerStarted = resolve;
  });
  const handlerReleased = new Promise<void>((resolve) => {
    releaseHandler = resolve;
  });
  const bridge = await createLevisBridge({
    port: 0,
    logger: {
      log() {},
      error(...args: unknown[]) {
        errors.push(args);
      },
    },
    async onPacket(packet) {
      handlerStarted();
      await handlerReleased;
      return {
        ndnPayloadHash: packet.ndnPayloadHash,
        msgType: MessageType.Response,
        seqNum: packet.seqNum,
        seqLen: packet.seqLen,
        checksum: 0,
        optionalData: new TextEncoder().encode("late-response"),
      };
    },
  });
  const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`);

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("timed out waiting for bridge close-barrier websocket connection")), 500);
    ws.on("open", () => {
      clearTimeout(timeout);
      resolve();
    });
    ws.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });

  ws.send(
    encodePacket({
      ndnPayloadHash: await blake2b224("bridge-close-barrier"),
      msgType: MessageType.Request,
      seqNum: 0,
      seqLen: 1,
      checksum: 0,
      optionalData: new TextEncoder().encode("close-barrier"),
    }),
  );
  await handlerReady;

  let closeResolved = false;
  const closePromise = bridge.close().then(() => {
    closeResolved = true;
  });

  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(closeResolved, false);

  releaseHandler();
  await Promise.race([
    closePromise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("bridge close did not wait for in-flight handler completion")), 500)),
  ]);
  await new Promise((resolve) => setTimeout(resolve, 25));

  assert.equal(errors.length, 0);
  if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
    ws.close();
  }
});
