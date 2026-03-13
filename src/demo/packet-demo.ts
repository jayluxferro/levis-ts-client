import { blake2b224, encodePacket, decodePacket, MessageType } from "../index.js";

const payloadText = "demo-payload";
const payload = new TextEncoder().encode(payloadText);
const hash = await blake2b224("sensor/temperature");

const packet = {
  ndnPayloadHash: hash,
  msgType: MessageType.Request,
  seqNum: 0,
  seqLen: 1,
  checksum: 0,
  optionalData: payload
};

const encoded = encodePacket(packet);
const decoded = decodePacket(encoded);

console.log(JSON.stringify({
  digestHex: Buffer.from(hash).toString("hex"),
  encodedLength: encoded.length,
  decoded: {
    msgType: decoded.msgType,
    seqNum: decoded.seqNum,
    seqLen: decoded.seqLen,
    payloadText: new TextDecoder().decode(decoded.optionalData ?? new Uint8Array())
  }
}, null, 2));
