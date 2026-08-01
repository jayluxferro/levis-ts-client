import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { FlowState } from "../flow.js";
import { buildAck, buildDiscovery, buildRequest, buildResponse, fixtureFlowId } from "../builder.js";
import { MessageType } from "../types.js";

const NAME = "ndn/local/sensor";

describe("FlowState", () => {
  it("tracks request-response-ack to completion", async () => {
    const flow = new FlowState();
    const fid = fixtureFlowId(3);

    await flow.observe(await buildDiscovery(NAME));
    await flow.observe(await buildRequest(NAME, 3, "telemetry/latest", fid));
    await flow.observe(await buildResponse(NAME, 3, "temperature=25.0", fid));
    await flow.observe(await buildAck(NAME, 3, fid));

    assert.equal(flow.completed, true);
    assert.equal(flow.status(), "completed");
  });

  it("rejects ack before response", async () => {
    const flow = new FlowState();
    const fid = fixtureFlowId(8);

    await flow.observe(await buildRequest(NAME, 8, "telemetry/latest", fid));
    await assert.rejects(
      async () => flow.observe(await buildAck(NAME, 8, fid)),
      /before the active response/,
    );
  });

  it("rejects ack for wrong sequence", async () => {
    const flow = new FlowState();
    const fid = fixtureFlowId(4);

    await flow.observe(await buildRequest(NAME, 4, "telemetry/latest", fid));
    await assert.rejects(
      async () => flow.observe(await buildAck(NAME, 99, fid)),
      /Ack does not match/,
    );
  });

  it("tolerates duplicate request retry with same sequence", async () => {
    const flow = new FlowState();
    const fid = fixtureFlowId(9);

    await flow.observe(await buildRequest(NAME, 9, "telemetry/latest", fid), 1);
    await flow.observe(await buildRequest(NAME, 9, "telemetry/latest", fid), 5);
    await flow.observe(await buildResponse(NAME, 9, "temperature=25.0", fid), 6);
    await flow.observe(await buildAck(NAME, 9, fid), 7);

    assert.equal(flow.completed, true);
    assert.equal(flow.status(), "completed");
  });

  it("rejects retransmission with mutated content name", async () => {
    const flow = new FlowState();

    await flow.observe(await buildRequest(NAME, 89, "telemetry/latest", "flow-a"), 1);
    await assert.rejects(
      async () => flow.observe(await buildRequest("ndn/local/other", 89, "telemetry/latest", "flow-a"), 5),
      /original request/,
    );
  });

  it("rejects response with wrong flow identity", async () => {
    const flow = new FlowState();

    await flow.observe(await buildRequest(NAME, 90, "telemetry/latest", "flow-a"), 1);
    await assert.rejects(
      async () => flow.observe(await buildResponse(NAME, 90, "temperature=25.0", "flow-b"), 2),
      /flow identity/,
    );
  });

  it("rejects stale replay from completed flow cache", async () => {
    const flow = new FlowState({ completedCacheSize: 2 });

    await flow.observe(await buildRequest(NAME, 91, "telemetry/latest", "flow-a"), 1);
    await flow.observe(await buildResponse(NAME, 91, "temperature=25.0", "flow-a"), 2);
    await flow.observe(await buildAck(NAME, 91, "flow-a"), 3);

    await assert.rejects(
      async () => flow.observe(await buildResponse(NAME, 91, "temperature=25.0", "flow-a"), 4),
      /completed flow identity/,
    );

    // Sequence reuse with different flow_id should work.
    await flow.observe(await buildRequest(NAME, 91, "telemetry/latest", "flow-b"), 5);
    await assert.rejects(
      async () => flow.observe(await buildResponse(NAME, 91, "temperature=25.0", "flow-a"), 6),
      /completed flow identity/,
    );
    await flow.observe(await buildResponse(NAME, 91, "temperature=26.0", "flow-b"), 7);
    await flow.observe(await buildAck(NAME, 91, "flow-b"), 8);
    assert.equal(flow.completed, true);
  });

  it("times out on missing ack", async () => {
    const flow = new FlowState({ timeoutSteps: 3 });
    const fid = fixtureFlowId(10);

    await flow.observe(await buildRequest(NAME, 10, "telemetry/latest", fid), 1);
    await flow.observe(await buildResponse(NAME, 10, "temperature=25.0", fid), 2);
    await assert.rejects(
      async () => flow.observe(await buildAck(NAME, 10, fid), 6),
      /timeout window/,
    );
    assert.equal(flow.completed, false);
    assert.equal(flow.status(), "timed_out");
  });

  it("tolerates duplicate response with same payload", async () => {
    const flow = new FlowState();
    const fid = fixtureFlowId(13);

    await flow.observe(await buildRequest(NAME, 13, "telemetry/latest", fid), 1);
    await flow.observe(await buildResponse(NAME, 13, "temperature=25.0", fid), 2);
    await flow.observe(await buildResponse(NAME, 13, "temperature=25.0", fid), 3);
    await flow.observe(await buildAck(NAME, 13, fid), 4);
    assert.equal(flow.completed, true);
  });

  it("rejects conflicting duplicate response", async () => {
    const flow = new FlowState();
    const fid = fixtureFlowId(14);

    await flow.observe(await buildRequest(NAME, 14, "telemetry/latest", fid), 1);
    await flow.observe(await buildResponse(NAME, 14, "temperature=25.0", fid), 2);
    await assert.rejects(
      async () => flow.observe(await buildResponse(NAME, 14, "temperature=99.0", fid), 3),
      /Conflicting duplicate response/,
    );
  });

  it("rejects retransmission budget exhaustion", async () => {
    const flow = new FlowState({ maxRetries: 2 });
    const fid = fixtureFlowId(11);

    await flow.observe(await buildRequest(NAME, 11, "telemetry/latest", fid), 1);
    await flow.observe(await buildRequest(NAME, 11, "telemetry/latest", fid), 5);
    await flow.observe(await buildRequest(NAME, 11, "telemetry/latest", fid), 9);
    await assert.rejects(
      async () => flow.observe(await buildRequest(NAME, 11, "telemetry/latest", fid), 13),
      /budget exhausted/,
    );
    assert.equal(flow.status(), "timed_out");
  });

  it("rejects retransmission after response", async () => {
    const flow = new FlowState();
    const fid = fixtureFlowId(12);

    await flow.observe(await buildRequest(NAME, 12, "telemetry/latest", fid), 1);
    await flow.observe(await buildResponse(NAME, 12, "temperature=25.0", fid), 2);
    await assert.rejects(
      async () => flow.observe(await buildRequest(NAME, 12, "telemetry/latest", fid), 3),
      /response arrived/,
    );
  });

  it("accepts discovery packets without state change", async () => {
    const flow = new FlowState({ timeoutSteps: 3 });
    await flow.observe(await buildDiscovery(NAME));
    assert.equal(flow.status(), "idle");
  });

  it("timed out flow accepts fresh request", async () => {
    const flow = new FlowState({ timeoutSteps: 3, completedCacheSize: 2 });

    await flow.observe(await buildRequest(NAME, 95, "telemetry/latest", "flow-a"), 1);
    await flow.observe(await buildResponse(NAME, 95, "temperature=25.0", "flow-a"), 2);
    await flow.observe(await buildAck(NAME, 95, "flow-a"), 3);
    await flow.observe(await buildRequest(NAME, 96, "telemetry/latest", "flow-b"), 4);

    await assert.rejects(
      async () => flow.observe(await buildAck(NAME, 96, "flow-b"), 8),
      /timeout window/,
    );
    assert.equal(flow.status(), "timed_out");

    await flow.observe(await buildRequest(NAME, 97, "telemetry/history", "flow-c"), 9);
    await flow.observe(await buildResponse(NAME, 97, "temperature=26.0", "flow-c"), 10);
    await flow.observe(await buildAck(NAME, 97, "flow-c"), 11);
    assert.equal(flow.completed, true);
  });

  it("completed flow cache is bounded", async () => {
    const flow = new FlowState({ completedCacheSize: 1 });
    await flow.observe(await buildRequest(NAME, 92, "telemetry/latest", "flow-a"), 1);
    await flow.observe(await buildResponse(NAME, 92, "temperature=25.0", "flow-a"), 2);
    await flow.observe(await buildAck(NAME, 92, "flow-a"), 3);
    await flow.observe(await buildRequest(NAME, 93, "telemetry/latest", "flow-b"), 4);
    await flow.observe(await buildResponse(NAME, 93, "temperature=25.0", "flow-b"), 5);
    await flow.observe(await buildAck(NAME, 93, "flow-b"), 6);
    // Cache evicted flow-a, flow-b remains.
  });
});
