import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { encodePacket, decodePacket } from "../codec.js";
import { fragmentPacket, reassembleFragments } from "../fragmentation.js";
import { blake2b224 } from "../hash.js";
import { MessageType } from "../types.js";

interface PacketFixture {
  name: string;
  ndnPayloadHashHex: string;
  msgType: number;
  seqNum: number;
  seqLen: number;
  payloadUtf8: string;
  optionalDataHex: string;
  packetHex: string;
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

function loadFixture<T>(name: string): T {
  const url = new URL(`../../fixtures/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as T;
}

test("blake2b224 returns 28-byte digest deterministically", async () => {
  const a = await blake2b224("sensor/temperature");
  const b = await blake2b224("sensor/temperature");
  const c = await blake2b224("sensor/humidity");

  assert.equal(a.length, 28);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
});

test("encode rejects hashes that are not 28 bytes long", () => {
  assert.throws(
    () =>
      encodePacket({
        ndnPayloadHash: new Uint8Array(27),
        msgType: MessageType.Request,
        seqNum: 0,
        seqLen: 1,
        checksum: 0,
      }),
    /28 bytes/,
  );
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

test("decode rejects tampered header checksum", async () => {
  const encoded = encodePacket({
    ndnPayloadHash: await blake2b224("tamper-check"),
    msgType: MessageType.Request,
    seqNum: 0,
    seqLen: 1,
    checksum: 0,
    optionalData: new TextEncoder().encode("abc")
  });

  encoded[0] ^= 0xff;

  assert.throws(() => decodePacket(encoded), /checksum mismatch/);
});

test("canonical request fixture encodes to exact wire bytes", () => {
  const fixture = loadFixture<PacketFixture>("request-v1");
  const packet = {
    ndnPayloadHash: hexToBytes(fixture.ndnPayloadHashHex),
    msgType: fixture.msgType,
    seqNum: fixture.seqNum,
    seqLen: fixture.seqLen,
    checksum: 0,
    optionalData: new TextEncoder().encode(fixture.payloadUtf8),
  };

  const encoded = encodePacket(packet);
  assert.equal(Buffer.from(encoded).toString("hex"), fixture.packetHex);
});

test("canonical request fixture decodes back to the expected fields", () => {
  const fixture = loadFixture<PacketFixture>("request-v1");
  const decoded = decodePacket(hexToBytes(fixture.packetHex));

  assert.equal(Buffer.from(decoded.ndnPayloadHash).toString("hex"), fixture.ndnPayloadHashHex);
  assert.equal(decoded.msgType, fixture.msgType);
  assert.equal(decoded.seqNum, fixture.seqNum);
  assert.equal(decoded.seqLen, fixture.seqLen);
  assert.equal(Buffer.from(decoded.optionalData ?? new Uint8Array()).toString("hex"), fixture.optionalDataHex);
});

test("canonical fragmentation fixture matches exact wire bytes and reassembles", () => {
  const fixture = loadFixture<FragmentFixture>("response-fragments-v1");
  const packet = {
    ndnPayloadHash: hexToBytes(fixture.ndnPayloadHashHex),
    msgType: fixture.msgType,
    seqNum: 0,
    seqLen: 1,
    checksum: 0,
    optionalData: new TextEncoder().encode(fixture.payloadUtf8),
  };

  const fragments = fragmentPacket(packet, { mtu: fixture.mtu, headerBytes: fixture.headerBytes });
  assert.equal(fragments.length, fixture.fragmentCount);
  assert.deepEqual(
    fragments.map((fragment) => Buffer.from(fragment).toString("hex")),
    fixture.fragmentPacketHex,
  );

  const rebuilt = reassembleFragments(fragments);
  assert.deepEqual(Buffer.from(rebuilt.optionalData ?? new Uint8Array()).toString("hex"), fixture.optionalDataHex);
  assert.equal(Buffer.from(encodePacket(rebuilt)).toString("hex"), fixture.reassembledPacketHex);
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

test("legacy Go LiMP request and ack fixtures are rejected by the modern TS codec boundary", () => {
  for (const fixtureName of ["legacy-go-confirmable-get-v1", "legacy-go-ack-v1"] as const) {
    const fixture = loadFixture<LegacyPacketFixture>(fixtureName);
    assert.throws(() => decodePacket(hexToBytes(fixture.packetHex)), /packet too short/);
  }
});

test("reassemble rejects hash, type, and trailing fragment mismatches", async () => {
  const payload = new TextEncoder().encode("y".repeat(200));
  const packet = {
    ndnPayloadHash: await blake2b224("ndn/local/sensor"),
    msgType: MessageType.Response,
    seqNum: 0,
    seqLen: 1,
    checksum: 0,
    optionalData: payload,
  };
  const fragments = fragmentPacket(packet, { mtu: 100 });
  assert.ok(fragments.length >= 2);

  // Trailing missing fragment
  assert.throws(() => reassembleFragments(fragments.slice(0, -1)), /missing fragments/);

  // Hash mismatch on fragment 1
  const badHashFrag = decodePacket(fragments[1]);
  badHashFrag.ndnPayloadHash = await blake2b224("ndn/local/other");
  assert.throws(
    () => reassembleFragments([fragments[0], encodePacket(badHashFrag), ...fragments.slice(2)]),
    /ndnPayloadHash mismatch/,
  );

  // Message type mismatch on fragment 1
  const badTypeFrag = decodePacket(fragments[1]);
  badTypeFrag.msgType = MessageType.Request;
  assert.throws(
    () => reassembleFragments([fragments[0], encodePacket(badTypeFrag), ...fragments.slice(2)]),
    /msgType mismatch/,
  );
});
