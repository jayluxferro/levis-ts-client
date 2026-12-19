# levis-ts-client

TypeScript browser & Node.js library for the Levis content-centric P2P protocol. Part of the three-language Levis convergence (Python → Go → TypeScript), sharing a single canonical wire format, flow management, auth layer, and test scenarios.

## Wire Format

**39-byte fixed binary header**: 28 (Blake2b-224 hash) + 1 (msgType) + 4 (seqNum) + 4 (seqLen) + 2 (checksum) + optional UTF-8 JSON payload. Content names are never sent on the wire — only their 28-byte Blake2b-224 hashes.

## Implemented

- **Wire format** — `encodePacket()` / `decodePacket()` with RFC 1071 internet checksum
- **FlowState** — 18-rule state machine (timeout tracking, retry budget, completed-flow replay cache)
- **AuthenticatedChannel & BinarySecureChannel** — Reference HMAC-SHA256 JSON envelope + production +33 B ChaCha20-Poly1305 AEAD envelope (`BinarySecureChannel`) with 64-bit RFC 6479 sliding-window replay protection
- **Packet builders** — `contentHash()`, `buildDiscovery()`, `buildRequest()`, `buildResponse()`, `buildAck()`
- **Fragmentation** — MTU-aware split/reassemble (`fragmentPacket` / `reassembleFragments`)
- **UDP multicast transport** — `UdpTransport` for discovery and broadcast (Node `dgram`)
- **TCP unicast transport** — `TcpTransport` / `TcpServer` with 4-byte length-prefixed framing
- **WebSocket bridge** — `createLevisBridge()` for browser↔Node protocol integration
- **Browser client** — `LevisBrowserClient` for in-browser Levis over WebSocket
- **Legacy LiMP v1 adapter** — Pinned 2-byte-header compat codec (read-only boundary)
- **Stress matrix** — Deterministic 8-scenario runner matching cross-language JSON schema
- **51 tests** — FlowState (15), Auth (5), BinarySecureChannel AEAD (2), Bridge (13), Codec/Frag (10), Legacy (6)

## Install

```bash
cd levis-ts-client
npm install
npm run build
```

## Quick Start

```ts
import { buildRequest, buildResponse, buildAck, FlowState } from "@jayluxferro/levis-ts-client";

const flow = new FlowState();
const req = await buildRequest("sensor/temperature", 7, "telemetry/latest");
const flowId = req.payload.flow_id;

await flow.observe(req, 1);
await flow.observe(await buildResponse("sensor/temperature", 7, "25.0", flowId), 2);
await flow.observe(await buildAck("sensor/temperature", 7, flowId), 3);

console.log(flow.completed); // true
```

### Browser client

```ts
import { LevisBrowserClient } from "@jayluxferro/levis-ts-client/browser";

const client = new LevisBrowserClient({ url: "ws://localhost:8080" });
await client.connect();
await client.sendInterest("sensor/temperature");
client.close();
```

### TCP transport (Node)

```ts
import { TcpServer, TcpTransport } from "@jayluxferro/levis-ts-client";
import { buildRequest, buildResponse } from "@jayluxferro/levis-ts-client";

const server = new TcpServer();
server.onPacket((pkt) => buildResponse("sensor/temperature", pkt.seqNum, "echo", pkt.payload.flow_id));
await server.listen(5681);

const client = new TcpTransport();
await client.connect("127.0.0.1", 5681);
const resp = await client.send(await buildRequest("sensor/temperature", 1, "ping"));
console.log(resp.payload.data); // "echo"
client.close();
server.close();
```

## AuthenticatedChannel & BinarySecureChannel (AEAD)

```ts
import { AuthenticatedChannel, BinarySecureChannel } from "@jayluxferro/levis-ts-client";

// Reference HMAC-SHA256 JSON envelope
const channel = new AuthenticatedChannel({ secret: "shared-key", channelId: "lan-a" });
const envelope = channel.encode(packet, "nonce-1");
const decoded = channel.decode(envelope);   // verifies MAC, checks replay

// Production +33 B ChaCha20-Poly1305 AEAD envelope with 64-bit replay window
const secure = new BinarySecureChannel({ secret: "shared-key", channelId: "lan-a" });
const sealed = secure.seal(packet, 1n);     // exact +33 B overhead
const opened = secure.open(sealed);         // verifies AEAD tag + sliding window
```

## Validation

```bash
npm run check          # TypeScript strict type-check
npm run build          # Compile
npm test               # 51 tests (FlowState, Auth, BinarySecureChannel, Bridge, Codec, Legacy)
npm run demo:packet    # Encode/decode round-trip demo
npm run demo:bridge    # WebSocket bridge server
```

## Layout

```
src/
├── types.ts            # LevisPacket, MessageType enum, FragmentOptions
├── codec.ts            # encodePacket / decodePacket (39-byte header)
├── hash.ts             # Blake2b-224 via @noble/hashes
├── checksum.ts         # RFC 1071 internet checksum
├── fragmentation.ts    # Fragment / reassemble
├── flow.ts             # FlowState (18-rule state machine)
├── auth.ts             # AuthenticatedChannel (HMAC-SHA256 envelope)
├── secure-channel.ts   # BinarySecureChannel (+33 B ChaCha20-Poly1305 AEAD + 64-bit replay window)
├── builder.ts          # Packet factories (buildDiscovery, buildRequest, ...)
├── resilience.ts       # Stress matrix runner + CLI
├── client.ts           # LevisBrowserClient (WebSocket)
├── bridge.ts           # createLevisBridge (Node WebSocket server)
├── legacy-codec.ts     # LiMP v1 2-byte compat adapter
├── transport/
│   ├── udp.ts          # UdpTransport (multicast)
│   └── tcp.ts          # TcpTransport / TcpServer
├── test/
│   ├── flow.test.ts    # 15 FlowState scenarios
│   ├── auth.test.ts    # 5 auth tests
│   ├── secure-channel.test.ts # BinarySecureChannel AEAD & replay tests
│   ├── codec.test.ts   # Wire format round-trips
│   ├── bridge.test.ts  # WebSocket bridge integration
│   └── legacy.test.ts  # LiMP v1 compat boundary
└── index.ts            # Public API barrel export
fixtures/               # JSON/Binary packet captures
demo/
└── browser-demo.html   # In-browser client demo page
```

## Cross-Language Interop

This library is part of the converged Levis protocol family. All three implementations (Python `p2p-icn-protocol`, Go `levis/v2`, TypeScript `levis-ts-client`) share:

- Identical 39-byte binary header
- Same Blake2b-224 content hashing
- Same FlowState semantics (18 rules)
- Same `AuthenticatedChannel` and +33 B `BinarySecureChannel` AEAD wire formats (8 golden `.bin` fixtures verified bit-for-bit)
- Structurally identical 8-scenario stress matrix JSON output

A packet encoded in TypeScript is byte-for-byte decodable in Python and Go.
