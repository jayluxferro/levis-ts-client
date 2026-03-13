import test from "node:test";
import assert from "node:assert/strict";

import { WebSocket, type RawData } from "ws";

import { createLevisBridge } from "../bridge.js";
import { decodePacket, encodePacket } from "../codec.js";
import { blake2b224 } from "../hash.js";
import { MessageType } from "../types.js";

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
