import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import * as browserModule from "../browser.js";
import { decodePacket } from "../codec.js";
import * as indexModule from "../index.js";

interface LegacyPacketFixture {
  name: string;
  wireFormat: string;
  headerBytes: number;
  version: number;
  type: keyof typeof legacyTypeByName;
  code: keyof typeof legacyCodeByName;
  contentFormat: keyof typeof legacyContentFormatByName;
  messageId: number;
  payloadUtf8: string;
  packetHex: string;
}

interface LegacyLiMPv1Packet {
  version: number;
  type: number;
  code: number;
  contentFormat: number;
  messageId: number;
  payload?: Uint8Array;
}

type LegacyDecode = (bytes: Uint8Array) => LegacyLiMPv1Packet;
type LegacyEncode = (packet: LegacyLiMPv1Packet) => Uint8Array;

const legacyTypeByName = {
  Confirmable: 0,
  NonConfirmable: 1,
  Acknowledgement: 2,
  Reset: 3,
} as const;

const legacyCodeByName = {
  GET: 0,
  POST: 1,
  BadRequest: 2,
  ServiceUnavailable: 3,
} as const;

const legacyContentFormatByName = {
  AppXML: 0,
  AppJSON: 1,
} as const;

function hexToBytes(hex: string): Uint8Array {
  return Uint8Array.from(Buffer.from(hex, "hex"));
}

function loadFixture<T>(name: string): T {
  const url = new URL(`../../fixtures/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as T;
}

function getLegacyCodec(moduleExports: object): { decodeLegacyLiMPv1Packet: LegacyDecode; encodeLegacyLiMPv1Packet: LegacyEncode } {
  const exports = moduleExports as Record<string, unknown>;

  assert.equal(typeof exports.decodeLegacyLiMPv1Packet, "function");
  assert.equal(typeof exports.encodeLegacyLiMPv1Packet, "function");

  return {
    decodeLegacyLiMPv1Packet: exports.decodeLegacyLiMPv1Packet as LegacyDecode,
    encodeLegacyLiMPv1Packet: exports.encodeLegacyLiMPv1Packet as LegacyEncode,
  };
}

test("legacy codec exports are available from root and browser entrypoints", () => {
  getLegacyCodec(indexModule);
  getLegacyCodec(browserModule);
});

test("legacy codec decodes the pinned Go LiMP confirmable GET fixture", () => {
  const fixture = loadFixture<LegacyPacketFixture>("legacy-go-confirmable-get-v1");
  const { decodeLegacyLiMPv1Packet } = getLegacyCodec(indexModule);

  const decoded = decodeLegacyLiMPv1Packet(hexToBytes(fixture.packetHex));

  assert.equal(decoded.version, fixture.version);
  assert.equal(decoded.type, legacyTypeByName[fixture.type]);
  assert.equal(decoded.code, legacyCodeByName[fixture.code]);
  assert.equal(decoded.contentFormat, legacyContentFormatByName[fixture.contentFormat]);
  assert.equal(decoded.messageId, fixture.messageId);
  assert.equal(new TextDecoder().decode(decoded.payload ?? new Uint8Array()), fixture.payloadUtf8);
});

test("legacy codec encodes the pinned Go LiMP ack fixture byte-for-byte", () => {
  const fixture = loadFixture<LegacyPacketFixture>("legacy-go-ack-v1");
  const { encodeLegacyLiMPv1Packet } = getLegacyCodec(indexModule);

  const encoded = encodeLegacyLiMPv1Packet({
    version: fixture.version,
    type: legacyTypeByName[fixture.type],
    code: legacyCodeByName[fixture.code],
    contentFormat: legacyContentFormatByName[fixture.contentFormat],
    messageId: fixture.messageId,
    payload: new TextEncoder().encode(fixture.payloadUtf8),
  });

  assert.equal(Buffer.from(encoded).toString("hex"), fixture.packetHex);
});

test("legacy codec encode rejects unsupported contentFormat enum values", () => {
  const fixture = loadFixture<LegacyPacketFixture>("legacy-go-confirmable-get-v1");
  const { encodeLegacyLiMPv1Packet } = getLegacyCodec(indexModule);

  for (const contentFormat of [2, 3]) {
    assert.throws(
      () =>
        encodeLegacyLiMPv1Packet({
          version: fixture.version,
          type: legacyTypeByName[fixture.type],
          code: legacyCodeByName[fixture.code],
          contentFormat,
          messageId: fixture.messageId,
          payload: new TextEncoder().encode(fixture.payloadUtf8),
        }),
      /invalid content format/i,
    );
  }
});

test("legacy codec decode rejects unsupported contentFormat enum values", () => {
  const fixture = loadFixture<LegacyPacketFixture>("legacy-go-confirmable-get-v1");
  const { decodeLegacyLiMPv1Packet } = getLegacyCodec(indexModule);
  const bytes = hexToBytes(fixture.packetHex);

  for (const contentFormat of [2, 3]) {
    const mutated = bytes.slice();
    mutated[0] = (mutated[0] & 0xfc) | contentFormat;

    assert.throws(() => decodeLegacyLiMPv1Packet(mutated), /invalid content format/i);
  }
});

test("legacy modern TS codec still rejects pinned Go LiMP fixtures by default", () => {
  for (const fixtureName of ["legacy-go-confirmable-get-v1", "legacy-go-ack-v1"] as const) {
    const fixture = loadFixture<LegacyPacketFixture>(fixtureName);
    assert.throws(() => decodePacket(hexToBytes(fixture.packetHex)), /packet too short/);
  }
});
