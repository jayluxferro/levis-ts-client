import test from "node:test";
import assert from "node:assert/strict";

import { encodePacket, decodePacket } from "../codec.js";
import { fragmentPacket, reassembleFragments } from "../fragmentation.js";
import { blake2b224 } from "../hash.js";
import { MessageType } from "../types.js";

test("blake2b224 returns 28-byte digest deterministically", async () => {
  const a = await blake2b224("sensor/temperature");
  const b = await blake2b224("sensor/temperature");
  const c = await blake2b224("sensor/humidity");

  assert.equal(a.length, 28);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
});

test("encode/decode round-trip preserves packet fields", async () => {
  const packet = {
    ndnPayloadHash: await blake2b224("interest/demo"),
    msgType: MessageType.Request,
    seqNum: 7,
    seqLen: 9,
    checksum: 0,
    optionalData: new TextEncoder().encode("payload-demo")
  };

  const encoded = encodePacket(packet);
  const decoded = decodePacket(encoded);

  assert.deepEqual(Array.from(decoded.ndnPayloadHash), Array.from(packet.ndnPayloadHash));
  assert.equal(decoded.msgType, packet.msgType);
  assert.equal(decoded.seqNum, packet.seqNum);
  assert.equal(decoded.seqLen, packet.seqLen);
  assert.deepEqual(Array.from(decoded.optionalData ?? new Uint8Array()), Array.from(packet.optionalData ?? new Uint8Array()));
});

test("decode rejects tampered packet checksum", async () => {
  const encoded = encodePacket({
    ndnPayloadHash: await blake2b224("tamper-check"),
    msgType: MessageType.Request,
    seqNum: 0,
    seqLen: 1,
    checksum: 0,
    optionalData: new TextEncoder().encode("abc")
  });

  encoded[encoded.length - 1] ^= 0xff;

  assert.throws(() => decodePacket(encoded), /checksum mismatch/);
});

test("fragmentation and reassembly recover original payload", async () => {
  const payload = new TextEncoder().encode("x".repeat(5000));
  const packet = {
    ndnPayloadHash: await blake2b224(payload),
    msgType: MessageType.Response,
    seqNum: 0,
    seqLen: 1,
    checksum: 0,
    optionalData: payload
  };

  const fragments = fragmentPacket(packet, { mtu: 512 });
  assert.ok(fragments.length > 1);

  const rebuilt = reassembleFragments(fragments);
  assert.deepEqual(Array.from(rebuilt.optionalData ?? new Uint8Array()), Array.from(payload));
  assert.equal(rebuilt.seqNum, 0);
  assert.equal(rebuilt.seqLen, fragments.length);
});
