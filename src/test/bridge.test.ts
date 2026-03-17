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

function hexToBytes(hex: string): Uint8Array {
  return Uint8Array.from(Buffer.from(hex, "hex"));
}

function loadFixture<T>(name: string): T {
  const url = new URL(`../../fixtures/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as T;
}

test("bridge acknowledges valid binary packets", async () => {
  const bridge = await createLevisBridge({ port: 0, ackPayload: "bridge-ok", logger: { log() {}, error() {} } });

  try {
    const responseBytes = await new Promise<Uint8Array>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`);

      ws.on("open", async () => {
        const packet = encodePacket({
          ndnPayloadHash: await blake2b224("bridge-demo"),
          msgType: MessageType.Request,
          seqNum: 11,
          seqLen: 12,
          checksum: 0,
          optionalData: new TextEncoder().encode("hello-bridge"),
        });
        ws.send(packet);
      });

      ws.on("message", (data: RawData, isBinary: boolean) => {
        if (!isBinary) {
          reject(new Error("expected binary bridge response"));
          return;
        }
        resolve(data instanceof Uint8Array ? data : Array.isArray(data) ? Buffer.concat(data) : new Uint8Array(data));
        ws.close();
      });

      ws.on("error", reject);
    });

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
    const responseBytes = await new Promise<Uint8Array>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`);

      ws.on("open", () => {
        ws.send(hexToBytes(request.packetHex));
      });

      ws.on("message", (data: RawData, isBinary: boolean) => {
        if (!isBinary) {
          reject(new Error("expected binary bridge response"));
          return;
        }
        resolve(data instanceof Uint8Array ? data : Array.isArray(data) ? Buffer.concat(data) : new Uint8Array(data));
        ws.close();
      });

      ws.on("error", reject);
    });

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
    const responseBytes = await new Promise<Uint8Array>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}`);

      ws.on("open", () => {
        ws.send(hexToBytes(request.packetHex));
      });

      ws.on("message", (data: RawData, isBinary: boolean) => {
        if (!isBinary) {
          reject(new Error("expected binary bridge response"));
          return;
        }
        resolve(data instanceof Uint8Array ? data : Array.isArray(data) ? Buffer.concat(data) : new Uint8Array(data));
        ws.close();
      });

      ws.on("error", reject);
    });

    assert.equal(Buffer.from(responseBytes).toString("hex"), response.packetHex);
    const decoded = decodePacket(responseBytes);
    assert.equal(decoded.msgType, MessageType.DiscoveryResponse);
    assert.equal(new TextDecoder().decode(decoded.optionalData), response.payloadUtf8);
  } finally {
    await bridge.close();
  }
});
