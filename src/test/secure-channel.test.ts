import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AEAD_OVERHEAD_BYTES,
  BinarySecureChannel,
  buildRequest,
  encodePacket,
} from "../index.js";

describe("BinarySecureChannel (ChaCha20-Poly1305 AEAD)", () => {
  it("encrypts with exact 33-byte overhead and hides plaintext", async () => {
    const salt = new Uint8Array([0x11, 0x22, 0x33, 0x44]);
    const tx = new BinarySecureChannel({ secret: "test-secret", channelId: "lan-a", salt });
    const rx = new BinarySecureChannel({ secret: "test-secret", channelId: "lan-a" });

    const pkt = await buildRequest(
      "ndn/local/sensor/temperature",
      7,
      "ndn/local/sensor/temperature",
      "flow-7"
    );
    const plain = encodePacket(pkt);
    const wire = tx.encode(pkt);

    assert.equal(wire.length, plain.length + AEAD_OVERHEAD_BYTES);
    assert.equal(AEAD_OVERHEAD_BYTES, 33);
    assert.equal(Buffer.from(wire).includes("temperature"), false);

    const decoded = rx.decode(wire);
    assert.deepEqual(encodePacket(decoded), plain);
  });

  it("enforces channel binding, AEAD tag, and 64-bit sliding replay window", async () => {
    const salt = new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd]);
    const tx = new BinarySecureChannel({ secret: "secret-a", channelId: "lan-a", salt });
    const rx = new BinarySecureChannel({ secret: "secret-a", channelId: "lan-a" });
    const otherCh = new BinarySecureChannel({ secret: "secret-a", channelId: "lan-b" });

    const pkt = await buildRequest("ndn/test", 1, "ndn/test", "f1");
    const w1 = tx.encode(pkt, { counter: 1, salt });
    const w2 = tx.encode(pkt, { counter: 2, salt });
    const w5 = tx.encode(pkt, { counter: 5, salt });
    const w70 = tx.encode(pkt, { counter: 70, salt });

    assert.throws(() => otherCh.decode(w1), /channel_id mismatch/);

    const tampered = new Uint8Array(w1);
    tampered[25] ^= 0xff;
    assert.throws(() => rx.decode(tampered), /authentication failed/);

    // Out-of-order within window succeeds
    rx.decode(w5);
    rx.decode(w2);
    rx.decode(w1);

    // Duplicate rejected
    assert.throws(() => rx.decode(w2), /replay detected/);

    // Delayed replay beyond 64 packets permanently rejected
    rx.decode(w70);
    assert.throws(() => rx.decode(w1), /outside 64-packet replay window/);

    // Forged high-counter packet cannot advance window
    const forged = new Uint8Array(tx.encode(pkt, { counter: 999, salt }));
    forged[forged.length - 1] ^= 0x01;
    assert.throws(() => rx.decode(forged), /authentication failed/);

    // Counter 69 remains valid inside window of 70
    rx.decode(tx.encode(pkt, { counter: 69, salt }));
  });
});
