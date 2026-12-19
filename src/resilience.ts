import { pathToFileURL } from "node:url";
import { buildAck, buildDiscovery, buildRequest, buildResponse, fixtureFlowId } from "./builder.js";
import { encodePacket } from "./codec.js";
import { FlowState } from "./flow.js";
import type { LevisPacket } from "./types.js";
import { MessageType } from "./types.js";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function canonicalJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalJsonValue);
  }
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalJsonValue((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

function canonicalJsonString(value: unknown): string {
  return JSON.stringify(canonicalJsonValue(value));
}

function canonicalKind(msgType: MessageType): string {
  switch (msgType) {
    case MessageType.DiscoveryRequest:
    case MessageType.DiscoveryResponse:
      return "discovery";
    case MessageType.Request:
      return "request";
    case MessageType.Response:
      return "response";
    case MessageType.Acknowledgment:
      return "ack";
    default:
      return "unknown";
  }
}

// ---------------------------------------------------------------------------
interface TimedPacket {
  packet: LevisPacket;
  tick: number;
}

interface Scenario {
  name: string;
  description: string;
  packets: TimedPacket[];
  timeoutSteps?: number;
  maxRetries?: number;
}

function roundHalfToEven(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const scaled = value * factor;
  const floored = Math.floor(scaled);
  const diff = scaled - floored;
  const eps = 1e-12;
  if (Math.abs(diff - 0.5) < eps) {
    return (floored % 2 === 0 ? floored : floored + 1) / factor;
  }
  return Math.round(scaled) / factor;
}

// ---------------------------------------------------------------------------
function packetWireMetrics(packet: LevisPacket): Record<string, unknown> {
  const levisBytes = encodePacket(packet).length;
  const kind = canonicalKind(packet.msgType);
  // Reference JSON size for comparison (canonical JSON of core fields).
  const jsonRef = textEncoder.encode(
    canonicalJsonString({
      kind,
      name: Array.from(packet.ndnPayloadHash).map(b => b.toString(16).padStart(2, "0")).join(""),
      seq: packet.seqNum,
      payload: packet.optionalData ? JSON.parse(textDecoder.decode(packet.optionalData)) : {},
    }),
  );
  const jsonBytes = jsonRef.length;
  const bytesSaved = jsonBytes - levisBytes;
  const reductionRatio = jsonBytes ? Math.round((bytesSaved / jsonBytes) * 10000) / 10000 : 0;
  return {
    kind,
    json_bytes: jsonBytes,
    binary_bytes: levisBytes,
    bytes_saved: bytesSaved,
    reduction_ratio: reductionRatio,
  };
}

function scenarioWireMetrics(scenario: Scenario): Record<string, unknown> {
  let jsonTotal = 0;
  let binaryTotal = 0;
  for (const tp of scenario.packets) {
    const m = packetWireMetrics(tp.packet);
    jsonTotal += m.json_bytes as number;
    binaryTotal += m.binary_bytes as number;
  }
  const bytesSaved = jsonTotal - binaryTotal;
  const reductionRatio = jsonTotal ? Math.round((bytesSaved / jsonTotal) * 10000) / 10000 : 0;
  return {
    scenario: scenario.name,
    json_wire_bytes: jsonTotal,
    binary_wire_bytes: binaryTotal,
    bytes_saved: bytesSaved,
    reduction_ratio: reductionRatio,
  };
}

function scenarioMetrics(scenario: Scenario, outcome: string, status: string) {
  const ticks = scenario.packets.map(p => p.tick);
  const requestTicks = scenario.packets.filter(p => p.packet.msgType === MessageType.Request).map(p => p.tick);
  const responseTicks = scenario.packets.filter(p => p.packet.msgType === MessageType.Response).map(p => p.tick);
  const ackTicks = scenario.packets.filter(p => p.packet.msgType === MessageType.Acknowledgment).map(p => p.tick);
  const firstTick = ticks.length ? Math.min(...ticks) : null;
  const lastTick = ticks.length ? Math.max(...ticks) : null;
  const firstRequestTick = requestTicks.length ? requestTicks[0] : null;
  const firstResponseTick = responseTicks.length ? responseTicks[0] : null;
  const ackTick = ackTicks.length ? ackTicks[0] : null;
  const elapsedTicks = (firstRequestTick !== null && lastTick !== null) ? lastTick - firstRequestTick
    : (firstTick !== null && lastTick !== null) ? lastTick - firstTick : null;
  let completionLatencyTicks: number | null = null;
  if (outcome === "completed" && firstRequestTick !== null && ackTick !== null) {
    completionLatencyTicks = ackTick - firstRequestTick;
  }
  let responseLatencyTicks: number | null = null;
  if (firstRequestTick !== null && firstResponseTick !== null) {
    responseLatencyTicks = firstResponseTick - firstRequestTick;
  }
  return {
    packet_count: scenario.packets.length,
    first_tick: firstTick,
    last_tick: lastTick,
    elapsed_ticks: elapsedTicks,
    first_request_tick: firstRequestTick,
    first_response_tick: firstResponseTick,
    ack_tick: ackTick,
    response_latency_ticks: responseLatencyTicks,
    completion_latency_ticks: completionLatencyTicks,
    terminal_status: status,
  };
}

async function runScenario(scenario: Scenario) {
  const flow = new FlowState({
    timeoutSteps: scenario.timeoutSteps ?? 3,
    maxRetries: scenario.maxRetries ?? 2,
  });
  let error: string | null = null;
  for (const tp of scenario.packets) {
    try {
      await flow.observe(tp.packet, tp.tick);
    } catch (e: unknown) {
      error = e instanceof Error ? e.message : String(e);
      break;
    }
  }
  const outcome = error ? "rejected" : flow.completed ? "completed" : "incomplete";
  return {
    scenario: scenario.name,
    description: scenario.description,
    outcome,
    status: flow.status(),
    error,
    metrics: scenarioMetrics(scenario, outcome, flow.status()),
  };
}

// ---------------------------------------------------------------------------
export async function defaultScenarios(name = "ndn/local/sensor"): Promise<Scenario[]> {
  return [
    {
      name: "in_order",
      description: "Nominal request-response-ack exchange completes.",
      packets: [
        { packet: await buildDiscovery(name), tick: 0 },
        { packet: await buildRequest(name, 3, "telemetry/latest", fixtureFlowId(3)), tick: 1 },
        { packet: await buildResponse(name, 3, "temperature=25.0", fixtureFlowId(3)), tick: 2 },
        { packet: await buildAck(name, 3, fixtureFlowId(3)), tick: 3 },
      ],
    },
    {
      name: "timeout_retry_then_success",
      description: "A timed retransmission inside the retry budget recovers the flow.",
      packets: [
        { packet: await buildRequest(name, 4, "telemetry/latest", fixtureFlowId(4)), tick: 1 },
        { packet: await buildRequest(name, 4, "telemetry/latest", fixtureFlowId(4)), tick: 5 },
        { packet: await buildResponse(name, 4, "temperature=25.0", fixtureFlowId(4)), tick: 6 },
        { packet: await buildAck(name, 4, fixtureFlowId(4)), tick: 7 },
      ],
    },
    {
      name: "ack_before_response",
      description: "Out-of-order ACK is rejected before completion.",
      packets: [
        { packet: await buildRequest(name, 5, "telemetry/latest", fixtureFlowId(5)), tick: 1 },
        { packet: await buildAck(name, 5, fixtureFlowId(5)), tick: 2 },
        { packet: await buildResponse(name, 5, "temperature=25.0", fixtureFlowId(5)), tick: 3 },
      ],
    },
    {
      name: "wrong_sequence_response",
      description: "Injected response on the wrong sequence is rejected.",
      packets: [
        { packet: await buildRequest(name, 6, "telemetry/latest", fixtureFlowId(6)), tick: 1 },
        { packet: await buildResponse(name, 99, "temperature=25.0", fixtureFlowId(6)), tick: 2 },
        { packet: await buildAck(name, 6, fixtureFlowId(6)), tick: 3 },
      ],
    },
    {
      name: "missing_ack_timeout",
      description: "Loss of the terminal ACK eventually times out the flow.",
      packets: [
        { packet: await buildRequest(name, 7, "telemetry/latest", fixtureFlowId(7)), tick: 1 },
        { packet: await buildResponse(name, 7, "temperature=25.0", fixtureFlowId(7)), tick: 2 },
        { packet: await buildAck(name, 7, fixtureFlowId(7)), tick: 6 },
      ],
    },
    {
      name: "duplicate_response_same_payload",
      description: "A duplicate response with the same payload is tolerated.",
      packets: [
        { packet: await buildRequest(name, 8, "telemetry/latest", fixtureFlowId(8)), tick: 1 },
        { packet: await buildResponse(name, 8, "temperature=25.0", fixtureFlowId(8)), tick: 2 },
        { packet: await buildResponse(name, 8, "temperature=25.0", fixtureFlowId(8)), tick: 3 },
        { packet: await buildAck(name, 8, fixtureFlowId(8)), tick: 4 },
      ],
    },
    {
      name: "duplicate_response_conflict",
      description: "A conflicting duplicate response is rejected as possible poisoning.",
      packets: [
        { packet: await buildRequest(name, 9, "telemetry/latest", fixtureFlowId(9)), tick: 1 },
        { packet: await buildResponse(name, 9, "temperature=25.0", fixtureFlowId(9)), tick: 2 },
        { packet: await buildResponse(name, 9, "temperature=99.0", fixtureFlowId(9)), tick: 3 },
        { packet: await buildAck(name, 9, fixtureFlowId(9)), tick: 4 },
      ],
    },
    {
      name: "retry_budget_exhausted",
      description: "Repeated retransmissions beyond the retry budget are rejected.",
      packets: [
        { packet: await buildRequest(name, 10, "telemetry/latest", fixtureFlowId(10)), tick: 1 },
        { packet: await buildRequest(name, 10, "telemetry/latest", fixtureFlowId(10)), tick: 5 },
        { packet: await buildRequest(name, 10, "telemetry/latest", fixtureFlowId(10)), tick: 9 },
        { packet: await buildRequest(name, 10, "telemetry/latest", fixtureFlowId(10)), tick: 13 },
      ],
    },
  ];
}

export async function runMatrix() {
  const scenarios = await defaultScenarios();
  const results = await Promise.all(scenarios.map(runScenario));
  const summary: Record<string, number> = { completed: 0, rejected: 0, incomplete: 0 };
  for (const r of results) summary[r.outcome as string]++;
  return {
    generated_at: new Date().toISOString(),
    scenario_count: results.length,
    scenarios: results,
    summary,
  };
}

// ---------------------------------------------------------------------------
export async function runStressMatrix() {
  const name = "ndn/local/sensor";
  const scenarios: Scenario[] = [];

  // Loss budget scenarios.
  for (let lossBudget = 0; lossBudget < 4; lossBudget++) {
    const flowId = fixtureFlowId(20 + lossBudget);
    const packets: TimedPacket[] = [
      { packet: await buildRequest(name, 20 + lossBudget, "telemetry/latest", flowId), tick: 1 },
    ];
    let currentTick = 1;
    for (let i = 0; i < lossBudget; i++) {
      currentTick += 4;
      packets.push({ packet: await buildRequest(name, 20 + lossBudget, "telemetry/latest", flowId), tick: currentTick });
    }
    if (lossBudget <= 2) {
      packets.push({ packet: await buildResponse(name, 20 + lossBudget, "temperature=25.0", flowId), tick: currentTick + 1 });
      packets.push({ packet: await buildAck(name, 20 + lossBudget, flowId), tick: currentTick + 2 });
    }
    scenarios.push({
      name: `loss_budget_${lossBudget}`,
      description: `Deterministic stress case with ${lossBudget} consecutive response losses before recovery or timeout.`,
      packets,
    });
  }

  // Adversarial scenarios.
  scenarios.push(
    {
      name: "reordered_ack_after_retry",
      description: "After one retry, an ACK arriving before the response is rejected.",
      packets: [
        { packet: await buildRequest(name, 30, "telemetry/latest", fixtureFlowId(30)), tick: 1 },
        { packet: await buildRequest(name, 30, "telemetry/latest", fixtureFlowId(30)), tick: 5 },
        { packet: await buildAck(name, 30, fixtureFlowId(30)), tick: 6 },
      ],
    },
    {
      name: "conflicting_duplicate_after_retry",
      description: "After a retry succeeds, a conflicting duplicate response is rejected as poisoning.",
      packets: [
        { packet: await buildRequest(name, 31, "telemetry/latest", fixtureFlowId(31)), tick: 1 },
        { packet: await buildRequest(name, 31, "telemetry/latest", fixtureFlowId(31)), tick: 5 },
        { packet: await buildResponse(name, 31, "temperature=25.0", fixtureFlowId(31)), tick: 6 },
        { packet: await buildResponse(name, 31, "temperature=99.0", fixtureFlowId(31)), tick: 7 },
      ],
    },
    {
      name: "stale_replayed_response_after_completion",
      description: "A response replayed after the flow completed is rejected from the bounded completed-flow cache.",
      packets: [
        { packet: await buildRequest(name, 32, "telemetry/latest", fixtureFlowId(32, "a")), tick: 1 },
        { packet: await buildResponse(name, 32, "temperature=25.0", fixtureFlowId(32, "a")), tick: 2 },
        { packet: await buildAck(name, 32, fixtureFlowId(32, "a")), tick: 3 },
        { packet: await buildResponse(name, 32, "temperature=25.0", fixtureFlowId(32, "a")), tick: 4 },
      ],
    },
    {
      name: "stale_response_old_flow_against_seq_reuse",
      description: "A stale response from an older completed flow is rejected even when a new flow reuses the same sequence with a distinct identity.",
      packets: [
        { packet: await buildRequest(name, 33, "telemetry/latest", fixtureFlowId(33, "a")), tick: 1 },
        { packet: await buildResponse(name, 33, "temperature=25.0", fixtureFlowId(33, "a")), tick: 2 },
        { packet: await buildAck(name, 33, fixtureFlowId(33, "a")), tick: 3 },
        { packet: await buildRequest(name, 33, "telemetry/latest", fixtureFlowId(33, "b")), tick: 4 },
        { packet: await buildResponse(name, 33, "temperature=25.0", fixtureFlowId(33, "a")), tick: 5 },
      ],
    },
  );

  const results: Record<string, unknown>[] = [];
  const summary: Record<string, number> = { completed: 0, rejected: 0, timed_out: 0 };
  let maxConsecutiveLossesTolerated = 0;
  const latencyTrace: Record<string, unknown>[] = [];
  const manuscriptTable: Record<string, unknown>[] = [];
  const wireTrace: Record<string, unknown>[] = [];
  const completedLatencies: number[] = [];
  const completedPacketCounts: number[] = [];

  for (const scenario of scenarios) {
    const result = await runScenario(scenario);
    const retryCount = scenario.packets.filter(
      (p, i) => p.packet.msgType === MessageType.Request &&
        scenario.packets.slice(0, i).some(
          prev => prev.packet.msgType === MessageType.Request &&
            prev.packet.optionalData && p.packet.optionalData &&
            JSON.parse(textDecoder.decode(prev.packet.optionalData)).flow_id ===
            JSON.parse(textDecoder.decode(p.packet.optionalData)).flow_id
        )
    ).length;
    (result as Record<string, unknown>)["retry_count"] = retryCount;
    if (result["status"] === "timed_out") result["outcome"] = "timed_out";
    const outcome = result["outcome"] as string;
    if (outcome in summary) summary[outcome]++;

    const metrics = result["metrics"] as Record<string, unknown>;
    if (outcome === "completed") {
      if (typeof metrics["completion_latency_ticks"] === "number") {
        completedLatencies.push(metrics["completion_latency_ticks"] as number);
      }
      if (typeof metrics["packet_count"] === "number") {
        completedPacketCounts.push(metrics["packet_count"] as number);
      }
    }

    if (scenario.name.startsWith("loss_budget_") && outcome === "completed") {
      maxConsecutiveLossesTolerated = Math.max(maxConsecutiveLossesTolerated, retryCount);
    }
    if (scenario.name.startsWith("loss_budget_")) {
      latencyTrace.push({
        scenario: scenario.name,
        loss_budget: retryCount,
        retry_count: retryCount,
        outcome,
        completion_latency_ticks: metrics["completion_latency_ticks"],
        response_latency_ticks: metrics["response_latency_ticks"],
        packet_count: metrics["packet_count"],
      });
      manuscriptTable.push({
        loss_budget: retryCount,
        outcome,
        completion_latency_ticks: metrics["completion_latency_ticks"],
        response_latency_ticks: metrics["response_latency_ticks"],
        packet_count: metrics["packet_count"],
      });
      const wireMetrics = scenarioWireMetrics(scenario);
      wireTrace.push({
        scenario: scenario.name,
        loss_budget: retryCount,
        outcome,
        json_wire_bytes: wireMetrics["json_wire_bytes"],
        binary_wire_bytes: wireMetrics["binary_wire_bytes"],
        bytes_saved: wireMetrics["bytes_saved"],
        reduction_ratio: wireMetrics["reduction_ratio"],
      });
    }
    results.push(result);
  }

  const representativePackets = [
    await buildDiscovery(name),
    await buildRequest(name, 41, "telemetry/latest", fixtureFlowId(41)),
    await buildResponse(name, 41, "temperature=25.0", fixtureFlowId(41)),
    await buildAck(name, 41, fixtureFlowId(41)),
  ];
  const packetWireProfile = representativePackets.map(packetWireMetrics);

  const avgCompletedLatency = completedLatencies.length
    ? Math.round((completedLatencies.reduce((a, b) => a + b, 0) / completedLatencies.length) * 1000) / 1000
    : null;
  const maxCompletedLatency = completedLatencies.length ? Math.max(...completedLatencies) : null;
  const avgCompletedPackets = completedPacketCounts.length
    ? Math.round((completedPacketCounts.reduce((a, b) => a + b, 0) / completedPacketCounts.length) * 1000) / 1000
    : null;

  return {
    generated_at: new Date().toISOString(),
    scenario_count: results.length,
    scenarios: results,
    summary,
    loss_sweep: {
      max_consecutive_losses_tolerated: maxConsecutiveLossesTolerated,
      timeout_steps: 3,
      max_retries: 2,
      latency_trace: latencyTrace,
      manuscript_table: manuscriptTable,
    },
    transport_profile: {
      packet_encodings: packetWireProfile,
      loss_budget_wire_trace: wireTrace,
      average_json_packet_bytes: roundHalfToEven(packetWireProfile.reduce((s, p) => s + (p.json_bytes as number), 0) / packetWireProfile.length, 3),
      average_binary_packet_bytes: roundHalfToEven(packetWireProfile.reduce((s, p) => s + (p.binary_bytes as number), 0) / packetWireProfile.length, 3),
      average_binary_reduction_ratio: roundHalfToEven(packetWireProfile.reduce((s, p) => s + (p.reduction_ratio as number), 0) / packetWireProfile.length, 4),
    },
    manuscript_summary: {
      completed_scenarios: summary.completed,
      timed_out_scenarios: summary.timed_out,
      rejected_scenarios: summary.rejected,
      average_completed_latency_ticks: avgCompletedLatency,
      max_completed_latency_ticks: maxCompletedLatency,
      average_completed_packet_count: avgCompletedPackets,
    },
  };
}

// CLI entry point.
export async function main(args: string[]) {
  const mode = args.includes("--mode") ? args[args.indexOf("--mode") + 1] : "baseline";
  const payload = mode === "stress" ? await runStressMatrix() : await runMatrix();
  process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
}

// Run the stress matrix when invoked directly as a CLI:
//   node dist/resilience.js [--mode baseline|stress]
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
