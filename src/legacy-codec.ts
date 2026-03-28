export const LEGACY_LIMP_V1_HEADER_BYTES = 2;
export const LEGACY_LIMP_V1_VERSION = 1;

export enum LegacyLiMPv1Type {
  Confirmable = 0,
  NonConfirmable = 1,
  Acknowledgement = 2,
  Reset = 3,
}

export enum LegacyLiMPv1Code {
  GET = 0,
  POST = 1,
  BadRequest = 2,
  ServiceUnavailable = 3,
}

export enum LegacyLiMPv1ContentFormat {
  AppXML = 0,
  AppJSON = 1,
}

type LegacyLiMPv1SupportedContentFormat =
  | LegacyLiMPv1ContentFormat.AppXML
  | LegacyLiMPv1ContentFormat.AppJSON;

export interface LegacyLiMPv1Packet {
  version: typeof LEGACY_LIMP_V1_VERSION;
  type: LegacyLiMPv1Type;
  code: LegacyLiMPv1Code;
  contentFormat: LegacyLiMPv1SupportedContentFormat;
  messageId: number;
  payload?: Uint8Array;
}

function assertUintBits(name: string, value: number, bits: number): void {
  const max = (1 << bits) - 1;
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new Error(`${name} must be an integer between 0 and ${max}`);
  }
}

function assertLegacyLiMPv1ContentFormat(value: number): asserts value is LegacyLiMPv1SupportedContentFormat {
  if (value !== LegacyLiMPv1ContentFormat.AppXML && value !== LegacyLiMPv1ContentFormat.AppJSON) {
    throw new Error(`legacy Go LiMP v1 invalid content format: ${value}`);
  }
}

export function encodeLegacyLiMPv1Packet(packet: LegacyLiMPv1Packet): Uint8Array {
  if (packet.version !== LEGACY_LIMP_V1_VERSION) {
    throw new Error(`legacy Go LiMP v1 version must be ${LEGACY_LIMP_V1_VERSION}`);
  }

  assertUintBits("type", packet.type, 2);
  assertUintBits("code", packet.code, 2);
  assertUintBits("contentFormat", packet.contentFormat, 2);
  assertLegacyLiMPv1ContentFormat(packet.contentFormat);
  assertUintBits("messageId", packet.messageId, 8);

  const payload = packet.payload ?? new Uint8Array();
  const out = new Uint8Array(LEGACY_LIMP_V1_HEADER_BYTES + payload.length);
  out[0] = (packet.version << 6) | ((packet.type & 0x03) << 4) | ((packet.code & 0x03) << 2) | (packet.contentFormat & 0x03);
  out[1] = packet.messageId & 0xff;
  out.set(payload, LEGACY_LIMP_V1_HEADER_BYTES);
  return out;
}

export function decodeLegacyLiMPv1Packet(bytes: Uint8Array): LegacyLiMPv1Packet {
  if (bytes.length < LEGACY_LIMP_V1_HEADER_BYTES) {
    throw new Error("legacy Go LiMP v1 packet too short");
  }

  const version = (bytes[0] >> 6) & 0x03;
  if (version !== LEGACY_LIMP_V1_VERSION) {
    throw new Error(`legacy Go LiMP v1 invalid version: ${version}`);
  }

  const contentFormat = bytes[0] & 0x03;
  assertLegacyLiMPv1ContentFormat(contentFormat);

  return {
    version: LEGACY_LIMP_V1_VERSION,
    type: (bytes[0] >> 4) & 0x03,
    code: (bytes[0] >> 2) & 0x03,
    contentFormat,
    messageId: bytes[1],
    payload: bytes.length > LEGACY_LIMP_V1_HEADER_BYTES ? bytes.slice(LEGACY_LIMP_V1_HEADER_BYTES) : undefined,
  };
}

export function createLegacyLiMPv1Ack(packet: LegacyLiMPv1Packet): LegacyLiMPv1Packet {
  return {
    version: LEGACY_LIMP_V1_VERSION,
    type: LegacyLiMPv1Type.Acknowledgement,
    code: LegacyLiMPv1Code.POST,
    contentFormat: packet.contentFormat,
    messageId: packet.messageId,
    payload: packet.payload,
  };
}

export function isLegacyLiMPv1RequestAckEchoSubset(packet: LegacyLiMPv1Packet): boolean {
  return (
    packet.version === LEGACY_LIMP_V1_VERSION
    && packet.type === LegacyLiMPv1Type.Confirmable
    && packet.code === LegacyLiMPv1Code.GET
    && packet.contentFormat === LegacyLiMPv1ContentFormat.AppJSON
  );
}
