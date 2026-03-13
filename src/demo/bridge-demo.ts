import { createLevisBridge } from "../bridge.js";

const port = Number(process.env.LEVIS_BRIDGE_PORT ?? 8080);
const host = process.env.LEVIS_BRIDGE_HOST ?? "127.0.0.1";
const ackPayload = process.env.LEVIS_BRIDGE_ACK ?? "ack";

const bridge = await createLevisBridge({ port, host, ackPayload });

console.log(`Bridge ready on ws://${host}:${bridge.port}`);
console.log("Press Ctrl+C to stop.");

const shutdown = async () => {
  await bridge.close();
  process.exit(0);
};

process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});
