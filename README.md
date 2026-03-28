# levis-ts-client

Browser-first TypeScript client library for Levis/LiMP-style packet handling.

Status: initial implementation scaffold aligned with the P2P-ICN protocol draft and issue request for a browser JavaScript client.

## Implemented
- Packet codec with fixed fields:
  - `ndnPayloadHash` (224-bit / 28 bytes)
  - `msgType` (3-bit encoded in 1 byte)
  - `seqNum` (uint32)
  - `seqLen` (uint32)
  - `checksum` (uint16)
  - optional payload bytes
- 16-bit Internet checksum helper
- Fragmentation/reassembly utilities for MTU-limited transport
- Browser WebSocket client wrapper (`LevisBrowserClient`)
- Node/WebSocket bridge helper for local protocol integration tests (`createLevisBridge`)

## Install
```bash
cd research/projects/levis-ts-client
npm install
npm run build
```

## Use
```ts
import { LevisBrowserClient } from "@sperix/levis-ts-client/browser";

const client = new LevisBrowserClient({ url: "ws://localhost:8080" });
await client.connect();
await client.sendInterest("sensor/temperature");
client.close();
```

## Browser demo
Terminal 1: start the local WebSocket bridge.

```bash
cd research/projects/levis-ts-client
npm install
npm run demo:bridge
```

Terminal 2: build once, serve the repo root, then open the demo page.

```bash
cd research/projects/levis-ts-client
npm run build
python3 -m http.server 4173
# open http://127.0.0.1:4173/demo/browser-demo.html
```

Notes:
- The browser demo loads `dist/demo/browser-demo.js`, so rebuild after TypeScript changes.
- For browser-only consumers, import `@sperix/levis-ts-client/browser` to avoid the Node-only bridge export path.

## Validation
```bash
cd research/projects/levis-ts-client
npm install
npm run check
npm test
npm run demo:packet
npm run demo:bridge
```

## Notes
- `blake2b224()` now uses a strict Blake2b-224 implementation via `@noble/hashes`.
- Packet encode/decode, checksum validation, fragmentation, hash length checks, bridge acknowledgment flow, bridge multi-packet fragment replay, discovery request/response mapping, and canonical wire fixtures are covered by tests.
- `createLevisBridge()` spins up a small `ws://` bridge that decodes incoming packets, returns an acknowledgment packet by default, serializes same-socket async handling so responses stay in request order, can replay ordered multi-packet responses when `onPacket()` returns an array, and now cleanly rejects the pinned legacy Go LiMP request/ack captures from `research/external/levis` without stack-trace spam.
- Bridge handler semantics are explicit: returning `undefined` from `onPacket()` falls back to the default ACK, while returning `[]` suppresses any response.
- `demo/browser-demo.html` is a minimal browser-facing page for driving the compiled `LevisBrowserClient` against the local bridge.
- `fixtures/request-v1.json`, `fixtures/ack-v1.json`, `fixtures/discovery-request-v1.json`, `fixtures/discovery-response-v1.json`, and `fixtures/response-fragments-v1.json` provide stable packet captures for interoperability checks.
- `fixtures/legacy-go-confirmable-get-v1.json` and `fixtures/legacy-go-ack-v1.json` pin the legacy Go LiMP request/ack wire boundary from `research/external/levis`; they are expected to be rejected by the modern TS codec/bridge until an explicit adapter path exists.

## Next tasks
1. Extend bridge behavior beyond default acknowledgments with richer interest routing and bridge-side fragment generation helpers.
2. Add fixture variants for discovery advertisements or large-response replay captures from a live implementation.
3. Publish under `@jayluxferro` scope when validation passes.
