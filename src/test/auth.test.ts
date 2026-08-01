import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AuthenticatedChannel } from "../auth.js";
import { buildAck, fixtureFlowId } from "../builder.js";

const NAME = "ndn/local/sensor";

describe("AuthenticatedChannel", () => {
  it("round-trips encode/decode", async () => {
    const channel = new AuthenticatedChannel({ secret: "shared-demo-secret", channelId: "lan-a" });
    const packet = await buildAck(NAME, 19, fixtureFlowId(19));
    const wire = channel.encode(packet, "nonce-19");
    const decoded = channel.decode(wire);

    const originalPayload = JSON.parse(new TextDecoder().decode(packet.optionalData!));
    const decodedPayload = JSON.parse(new TextDecoder().decode(decoded.optionalData!));
    assert.deepEqual(decodedPayload, originalPayload);
  });

  it("rejects channel_id mismatch", async () => {
    const channel = new AuthenticatedChannel({ secret: "shared", channelId: "lan-a" });
    const packet = await buildAck(NAME, 20, fixtureFlowId(20));
    const wire = channel.encode(packet, "nonce-20");

    const raw = JSON.parse(new TextDecoder().decode(wire));
    raw.channel_id = "lan-b";
    const tampered = new TextEncoder().encode(JSON.stringify(raw, Object.keys(raw).sort()));

    assert.throws(() => channel.decode(tampered), /channel_id mismatch/);
  });

  it("rejects MAC verification failure", async () => {
    const channel = new AuthenticatedChannel({ secret: "shared", channelId: "lan-a" });
    const packet = await buildAck(NAME, 21, fixtureFlowId(21));
    const wire = channel.encode(packet, "nonce-21");

    const raw = JSON.parse(new TextDecoder().decode(wire));
    raw.packet_hex = raw.packet_hex.slice(0, -2) + "00";
    const tampered = new TextEncoder().encode(JSON.stringify(raw, Object.keys(raw).sort()));

    assert.throws(() => channel.decode(tampered), /MAC verification failed/);
  });

  it("rejects nonce replay", async () => {
    const channel = new AuthenticatedChannel({ secret: "shared", replayWindowSize: 2 });
    const packet = await buildAck(NAME, 22, fixtureFlowId(22));

    const first = channel.encode(packet, "nonce-a");
    const second = channel.encode(packet, "nonce-b");

    channel.decode(first);
    channel.decode(second);

    assert.throws(() => channel.decode(first), /replay/);
  });

  it("rejects empty secret", () => {
    assert.throws(() => new AuthenticatedChannel({ secret: "" }), /secret/);
  });
});
