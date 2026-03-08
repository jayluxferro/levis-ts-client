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

## Install
```bash
cd research/projects/levis-ts-client
npm install
npm run build
```

## Use
```ts
import { LevisBrowserClient } from "@sperix/levis-ts-client";

const client = new LevisBrowserClient({ url: "ws://localhost:8080" });
await client.connect();
await client.sendInterest("sensor/temperature");
client.close();
```

## Notes
- Current `blake2b224()` function uses a temporary SHA-256 truncation fallback for browser portability.
- Before release, replace with strict Blake2b-224 implementation to match protocol exactly.
- Add interoperability tests against canonical levis wire captures.

## Next tasks
1. Add proper Blake2b-224 implementation package.
2. Build a small Node/WebSocket bridge for local protocol integration testing.
3. Add unit + wire-format tests for cross-language compatibility.
4. Publish under `@jayluxferro` scope when validation passes.
