/**
 * Zero-dependency client-side invite link parser, canonical RFC 8949 §4.2.3
 * (length-first) DAG-CBOR codec, and Web Crypto HKDF-SHA256 / AES-256-GCM
 * preview decryptor for `catbird.blue/join`.
 *
 * Wire contract:
 *   docs/superpowers/specs/2026-12-02-frictionless-group-creation-and-invite-links-design.md (§5.1, §5.2, §5.6, §6.2)
 *   docs/mls-v2/CHAT_PROTOCOL.md (§2)
 */

export const INVITE_LINK_VERSION = 1;
export const INVITE_PREVIEW_PROTOCOL = 'blue.catbird.chat.invitePreview';
export const INVITE_PREVIEW_VERSION = 1;

export const HKDF_INFO_SIGNING_KEY = 'CATBIRD-CHAT-INVITE-LINK-SIGNING-KEY-V1';
export const HKDF_INFO_PREVIEW_KEY = 'CATBIRD-CHAT-INVITE-LINK-PREVIEW-KEY-V1';
export const INVITE_PREVIEW_AAD_DOMAIN = 'CATBIRD-CHAT-INVITE-PREVIEW\0';

export const DEFAULT_PREVIEW_PROXY_ORIGIN = 'https://chat.catbird.blue';
export const CATMOS_JOIN_BASE_URL = 'https://catmos.catbird.blue/join';
export const NATIVE_JOIN_BASE_URL = 'blue.catbird://join';

export const MAX_FRAGMENT_LENGTH = 1024;
export const MAX_PREVIEW_CIPHERTEXT_BYTES = 4096;
export const MIN_PREVIEW_CIPHERTEXT_BYTES = 16;
export const PREVIEW_NONCE_BYTES = 12;
export const MAX_PREVIEW_PLAINTEXT_BYTES = 2048;

const MAX_CBOR_DEPTH = 8;
const MAX_CBOR_ENTRIES = 64;

const DISALLOWED_DID_WEB_TLDS = new Set([
  'alt',
  'arpa',
  'example',
  'internal',
  'invalid',
  'local',
  'localhost',
  'onion',
  'test',
]);

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

export type InviteLinkErrorCode =
  | 'EMPTY_FRAGMENT'
  | 'INVALID_FRAGMENT'
  | 'UNSUPPORTED_VERSION'
  | 'INVALID_DID'
  | 'INVALID_UUID'
  | 'INVALID_CBOR'
  | 'INVALID_RESPONSE'
  | 'DECRYPT_FAILED'
  | 'INVALID_PREVIEW'
  | 'UNSUPPORTED_BROWSER'
  | 'NETWORK_ERROR';

export class InviteLinkError extends Error {
  readonly code: InviteLinkErrorCode;

  constructor(code: InviteLinkErrorCode, message: string) {
    super(message);
    this.name = 'InviteLinkError';
    this.code = code;
  }
}

export type CborValue = number | Uint8Array | string | CborMap;
export type CborMap = Map<string, CborValue>;

export interface ParsedInviteLinkFragment {
  version: 1;
  inviteLinkId: string;
  inviteLinkIdBytes: Uint8Array;
  inviteSecret: Uint8Array;
  sequencerDid: string;
  /** Canonical base64url-nopad payload without leading `#`. */
  rawFragment: string;
}

export type InviteLinkMode = 'open' | 'approvalRequired';
export type InviteInactiveReason = 'revoked' | 'expired' | 'exhausted' | 'unavailable';

export interface ActiveInvitePreviewWire {
  active: true;
  inviteLinkId: string;
  mode: InviteLinkMode;
  encryptedPreview: Uint8Array;
  previewNonce: Uint8Array;
  memberCount: number;
  expiresAt?: string;
  restrictedByAllowlist: boolean;
}

export interface InactiveInvitePreviewWire {
  active: false;
  inviteLinkId: string;
  inactiveReason: InviteInactiveReason;
}

export type InvitePreviewWire = ActiveInvitePreviewWire | InactiveInvitePreviewWire;

export interface DecryptedInvitePreview {
  protocol: typeof INVITE_PREVIEW_PROTOCOL;
  version: typeof INVITE_PREVIEW_VERSION;
  conversationId: string;
  conversationIdBytes: Uint8Array;
  title: string;
  description?: string;
  inviterHandle?: string;
}

export type ResolvedInvitePreview =
  | {
      status: 'active';
      fragment: ParsedInviteLinkFragment;
      wire: ActiveInvitePreviewWire;
      preview: DecryptedInvitePreview;
    }
  | {
      status: 'inactive';
      fragment: ParsedInviteLinkFragment;
      inactiveReason: InviteInactiveReason;
    };

export interface NavigatorLike {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
}

function toBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

// ---------------------------------------------------------------------------
// Strict Base64URL (no padding) and Base64 (standard, padded or unpadded)
// ---------------------------------------------------------------------------

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const BASE64URL_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE64URL_ALPHABET.length; i++) {
  BASE64URL_LOOKUP[BASE64URL_ALPHABET.charCodeAt(i)] = i;
}

const BASE64_STD_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_STD_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE64_STD_ALPHABET.length; i++) {
  BASE64_STD_LOOKUP[BASE64_STD_ALPHABET.charCodeAt(i)] = i;
}

export function encodeBase64UrlNoPad(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const triple = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      BASE64URL_ALPHABET[(triple >>> 18) & 0x3f] +
      BASE64URL_ALPHABET[(triple >>> 12) & 0x3f] +
      BASE64URL_ALPHABET[(triple >>> 6) & 0x3f] +
      BASE64URL_ALPHABET[triple & 0x3f];
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const b0 = bytes[i];
    out += BASE64URL_ALPHABET[b0 >>> 2] + BASE64URL_ALPHABET[(b0 & 0x03) << 4];
  } else if (rem === 2) {
    const pair = (bytes[i] << 8) | bytes[i + 1];
    out +=
      BASE64URL_ALPHABET[(pair >>> 10) & 0x3f] +
      BASE64URL_ALPHABET[(pair >>> 4) & 0x3f] +
      BASE64URL_ALPHABET[(pair & 0x0f) << 2];
  }
  return out;
}

function decodeBase64Core(
  input: string,
  lookup: Int16Array,
  allowPadding: boolean,
  errorCode: InviteLinkErrorCode,
): Uint8Array {
  let body = input;
  if (allowPadding) {
    const eqIdx = input.indexOf('=');
    if (eqIdx !== -1) {
      if (input.length % 4 !== 0) {
        throw new InviteLinkError(errorCode, 'Invalid base64 padding length.');
      }
      const pad = input.slice(eqIdx);
      if (pad !== '=' && pad !== '==') {
        throw new InviteLinkError(errorCode, 'Malformed base64 padding.');
      }
      body = input.slice(0, eqIdx);
    }
  } else if (input.includes('=')) {
    throw new InviteLinkError(errorCode, 'Unpadded base64url must not include padding.');
  }

  const len = body.length;
  const rem = len % 4;
  if (rem === 1) {
    throw new InviteLinkError(errorCode, 'Invalid base64 length.');
  }

  const outLen = Math.floor(len / 4) * 3 + (rem === 2 ? 1 : rem === 3 ? 2 : 0);
  const out = new Uint8Array(outLen);
  let outPos = 0;

  const fullEnd = len - rem;
  for (let i = 0; i < fullEnd; i += 4) {
    const c0 = body.charCodeAt(i);
    const c1 = body.charCodeAt(i + 1);
    const c2 = body.charCodeAt(i + 2);
    const c3 = body.charCodeAt(i + 3);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) {
      throw new InviteLinkError(errorCode, 'Non-ASCII character in base64 input.');
    }
    const v0 = lookup[c0];
    const v1 = lookup[c1];
    const v2 = lookup[c2];
    const v3 = lookup[c3];
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new InviteLinkError(errorCode, 'Invalid character in base64 input.');
    }
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[outPos++] = (triple >>> 16) & 0xff;
    out[outPos++] = (triple >>> 8) & 0xff;
    out[outPos++] = triple & 0xff;
  }

  if (rem === 2) {
    const c0 = body.charCodeAt(fullEnd);
    const c1 = body.charCodeAt(fullEnd + 1);
    if (c0 >= 128 || c1 >= 128) {
      throw new InviteLinkError(errorCode, 'Non-ASCII character in base64 input.');
    }
    const v0 = lookup[c0];
    const v1 = lookup[c1];
    if (v0 < 0 || v1 < 0) {
      throw new InviteLinkError(errorCode, 'Invalid character in base64 input.');
    }
    if ((v1 & 0x0f) !== 0) {
      throw new InviteLinkError(errorCode, 'Non-canonical trailing bits in base64 input.');
    }
    out[outPos++] = (v0 << 2) | (v1 >>> 4);
  } else if (rem === 3) {
    const c0 = body.charCodeAt(fullEnd);
    const c1 = body.charCodeAt(fullEnd + 1);
    const c2 = body.charCodeAt(fullEnd + 2);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128) {
      throw new InviteLinkError(errorCode, 'Non-ASCII character in base64 input.');
    }
    const v0 = lookup[c0];
    const v1 = lookup[c1];
    const v2 = lookup[c2];
    if (v0 < 0 || v1 < 0 || v2 < 0) {
      throw new InviteLinkError(errorCode, 'Invalid character in base64 input.');
    }
    if ((v2 & 0x03) !== 0) {
      throw new InviteLinkError(errorCode, 'Non-canonical trailing bits in base64 input.');
    }
    out[outPos++] = (v0 << 2) | (v1 >>> 4);
    out[outPos++] = ((v1 & 0x0f) << 4) | (v2 >>> 2);
  }

  return out;
}

export function decodeBase64UrlNoPad(input: string): Uint8Array {
  if (input.length === 0) {
    throw new InviteLinkError('INVALID_FRAGMENT', 'Base64url input cannot be empty.');
  }
  return decodeBase64Core(input, BASE64URL_LOOKUP, false, 'INVALID_FRAGMENT');
}

export function decodeBase64Standard(input: string): Uint8Array {
  return decodeBase64Core(input, BASE64_STD_LOOKUP, true, 'INVALID_RESPONSE');
}

// ---------------------------------------------------------------------------
// UUIDv4 and Canonical Bare ATProto DID Validation (CHAT_PROTOCOL.md §2)
// ---------------------------------------------------------------------------

const HEX_CHARS = '0123456789abcdef';

export function isValidUuidV4Bytes(bytes: Uint8Array): boolean {
  return bytes.length === 16 && (bytes[6] & 0xf0) === 0x40 && (bytes[8] & 0xc0) === 0x80;
}

export function formatUuidV4Bytes(bytes: Uint8Array): string {
  if (!isValidUuidV4Bytes(bytes)) {
    throw new InviteLinkError('INVALID_UUID', 'UUID bytes must be a valid RFC 4122 UUIDv4.');
  }
  let hex = '';
  for (let i = 0; i < 16; i++) {
    const b = bytes[i];
    hex += HEX_CHARS[b >>> 4] + HEX_CHARS[b & 0x0f];
    if (i === 3 || i === 5 || i === 7 || i === 9) {
      hex += '-';
    }
  }
  return hex;
}

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function parseUuidV4String(uuid: string): Uint8Array {
  if (!UUID_V4_RE.test(uuid)) {
    throw new InviteLinkError('INVALID_UUID', 'UUID string must be canonical lowercase RFC 4122 UUIDv4.');
  }
  const compact = uuid.replace(/-/g, '');
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    out[i] = Number.parseInt(compact.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

const DID_PLC_RE = /^did:plc:[a-z2-7]{24}$/;
const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD_START_ALPHA_RE = /^[a-z]/;

export function isCanonicalSequencerDid(did: string): boolean {
  if (did.length < 12 || did.length > 261) return false;
  if (DID_PLC_RE.test(did)) return true;
  if (!did.startsWith('did:web:')) return false;

  const host = did.slice('did:web:'.length);
  if (host.length < 1 || host.length > 253) return false;

  const labels = host.split('.');
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (!HOST_LABEL_RE.test(label)) return false;
  }

  const tld = labels[labels.length - 1];
  if (!TLD_START_ALPHA_RE.test(tld)) return false;
  if (DISALLOWED_DID_WEB_TLDS.has(tld)) return false;

  return true;
}

// ---------------------------------------------------------------------------
// Canonical RFC 8949 §4.2.3 (Length-First) DAG-CBOR Encoder & Decoder
// ---------------------------------------------------------------------------

function compareUtf8LengthFirst(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length) return a.length - b.length;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function pushCborHead(out: number[], majorType: number, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new InviteLinkError('INVALID_CBOR', 'CBOR integer must be a non-negative safe integer.');
  }
  const mt = majorType << 5;
  if (value < 24) {
    out.push(mt | value);
  } else if (value <= 0xff) {
    out.push(mt | 24, value);
  } else if (value <= 0xffff) {
    out.push(mt | 25, (value >>> 8) & 0xff, value & 0xff);
  } else if (value <= 0xffffffff) {
    out.push(
      mt | 26,
      (value >>> 24) & 0xff,
      (value >>> 16) & 0xff,
      (value >>> 8) & 0xff,
      value & 0xff,
    );
  } else {
    const hi = Math.floor(value / 0x100000000);
    const lo = value >>> 0;
    out.push(
      mt | 27,
      (hi >>> 24) & 0xff,
      (hi >>> 16) & 0xff,
      (hi >>> 8) & 0xff,
      hi & 0xff,
      (lo >>> 24) & 0xff,
      (lo >>> 16) & 0xff,
      (lo >>> 8) & 0xff,
      lo & 0xff,
    );
  }
}

function encodeCborInto(value: CborValue, out: number[], depth: number): void {
  if (depth > MAX_CBOR_DEPTH) {
    throw new InviteLinkError('INVALID_CBOR', 'CBOR nesting depth exceeded.');
  }
  if (typeof value === 'number') {
    pushCborHead(out, 0, value);
    return;
  }
  if (value instanceof Uint8Array) {
    pushCborHead(out, 2, value.length);
    for (let i = 0; i < value.length; i++) out.push(value[i]);
    return;
  }
  if (typeof value === 'string') {
    const bytes = utf8Encoder.encode(value);
    pushCborHead(out, 3, bytes.length);
    for (let i = 0; i < bytes.length; i++) out.push(bytes[i]);
    return;
  }
  if (value instanceof Map) {
    if (value.size > MAX_CBOR_ENTRIES) {
      throw new InviteLinkError('INVALID_CBOR', 'CBOR map entry limit exceeded.');
    }
    const entries: Array<{ keyBytes: Uint8Array; val: CborValue }> = [];
    for (const [k, v] of value.entries()) {
      entries.push({ keyBytes: utf8Encoder.encode(k), val: v });
    }
    entries.sort((a, b) => compareUtf8LengthFirst(a.keyBytes, b.keyBytes));
    pushCborHead(out, 5, entries.length);
    for (const entry of entries) {
      pushCborHead(out, 3, entry.keyBytes.length);
      for (let i = 0; i < entry.keyBytes.length; i++) out.push(entry.keyBytes[i]);
      encodeCborInto(entry.val, out, depth + 1);
    }
    return;
  }
  throw new InviteLinkError('INVALID_CBOR', 'Unsupported CBOR value type.');
}

export function encodeCanonicalDagCbor(value: CborValue): Uint8Array {
  const out: number[] = [];
  encodeCborInto(value, out, 0);
  return new Uint8Array(out);
}

interface CborReader {
  buf: Uint8Array;
  offset: number;
}

function readCborHead(reader: CborReader): { majorType: number; argument: number } {
  if (reader.offset >= reader.buf.length) {
    throw new InviteLinkError('INVALID_CBOR', 'Unexpected end of CBOR input.');
  }
  const initial = reader.buf[reader.offset++];
  const majorType = initial >>> 5;
  const ai = initial & 0x1f;

  if (ai < 24) {
    return { majorType, argument: ai };
  }
  if (ai === 24) {
    if (reader.offset + 1 > reader.buf.length) {
      throw new InviteLinkError('INVALID_CBOR', 'Truncated 1-byte CBOR integer.');
    }
    const val = reader.buf[reader.offset++];
    if (val < 24) {
      throw new InviteLinkError('INVALID_CBOR', 'Non-minimal CBOR integer encoding.');
    }
    return { majorType, argument: val };
  }
  if (ai === 25) {
    if (reader.offset + 2 > reader.buf.length) {
      throw new InviteLinkError('INVALID_CBOR', 'Truncated 2-byte CBOR integer.');
    }
    const val = (reader.buf[reader.offset] << 8) | reader.buf[reader.offset + 1];
    reader.offset += 2;
    if (val <= 0xff) {
      throw new InviteLinkError('INVALID_CBOR', 'Non-minimal CBOR integer encoding.');
    }
    return { majorType, argument: val };
  }
  if (ai === 26) {
    if (reader.offset + 4 > reader.buf.length) {
      throw new InviteLinkError('INVALID_CBOR', 'Truncated 4-byte CBOR integer.');
    }
    const val =
      ((reader.buf[reader.offset] << 24) |
        (reader.buf[reader.offset + 1] << 16) |
        (reader.buf[reader.offset + 2] << 8) |
        reader.buf[reader.offset + 3]) >>>
      0;
    reader.offset += 4;
    if (val <= 0xffff) {
      throw new InviteLinkError('INVALID_CBOR', 'Non-minimal CBOR integer encoding.');
    }
    return { majorType, argument: val };
  }
  if (ai === 27) {
    if (reader.offset + 8 > reader.buf.length) {
      throw new InviteLinkError('INVALID_CBOR', 'Truncated 8-byte CBOR integer.');
    }
    const hi =
      ((reader.buf[reader.offset] << 24) |
        (reader.buf[reader.offset + 1] << 16) |
        (reader.buf[reader.offset + 2] << 8) |
        reader.buf[reader.offset + 3]) >>>
      0;
    const lo =
      ((reader.buf[reader.offset + 4] << 24) |
        (reader.buf[reader.offset + 5] << 16) |
        (reader.buf[reader.offset + 6] << 8) |
        reader.buf[reader.offset + 7]) >>>
      0;
    reader.offset += 8;
    if (hi > 0x001fffff) {
      throw new InviteLinkError('INVALID_CBOR', 'CBOR integer exceeds MAX_SAFE_INTEGER.');
    }
    const val = hi * 0x100000000 + lo;
    if (val <= 0xffffffff) {
      throw new InviteLinkError('INVALID_CBOR', 'Non-minimal CBOR integer encoding.');
    }
    return { majorType, argument: val };
  }
  throw new InviteLinkError('INVALID_CBOR', 'Indefinite-length or reserved CBOR additional info.');
}

function readExactSlice(reader: CborReader, length: number): Uint8Array {
  if (length > reader.buf.length - reader.offset) {
    throw new InviteLinkError('INVALID_CBOR', 'CBOR payload truncated.');
  }
  const slice = reader.buf.slice(reader.offset, reader.offset + length);
  reader.offset += length;
  return slice;
}

function decodeUtf8Strict(bytes: Uint8Array): string {
  try {
    return utf8Decoder.decode(bytes);
  } catch {
    throw new InviteLinkError('INVALID_CBOR', 'Invalid UTF-8 in CBOR text string.');
  }
}

function decodeCborValue(reader: CborReader, depth: number): CborValue {
  if (depth > MAX_CBOR_DEPTH) {
    throw new InviteLinkError('INVALID_CBOR', 'CBOR nesting depth exceeded.');
  }
  const { majorType, argument } = readCborHead(reader);

  switch (majorType) {
    case 0:
      return argument;
    case 2:
      return readExactSlice(reader, argument);
    case 3:
      return decodeUtf8Strict(readExactSlice(reader, argument));
    case 5: {
      if (argument > MAX_CBOR_ENTRIES) {
        throw new InviteLinkError('INVALID_CBOR', 'CBOR map exceeds entry cap.');
      }
      const map: CborMap = new Map();
      let prevKeyBytes: Uint8Array | null = null;
      for (let i = 0; i < argument; i++) {
        const keyHead = readCborHead(reader);
        if (keyHead.majorType !== 3) {
          throw new InviteLinkError('INVALID_CBOR', 'DAG-CBOR map keys must be text strings.');
        }
        const keyBytes = readExactSlice(reader, keyHead.argument);
        if (prevKeyBytes !== null && compareUtf8LengthFirst(prevKeyBytes, keyBytes) >= 0) {
          throw new InviteLinkError('INVALID_CBOR', 'DAG-CBOR map keys must be strictly sorted length-first without duplicates.');
        }
        prevKeyBytes = keyBytes;
        const key = decodeUtf8Strict(keyBytes);
        const val = decodeCborValue(reader, depth + 1);
        map.set(key, val);
      }
      return map;
    }
    default:
      throw new InviteLinkError('INVALID_CBOR', `Disallowed CBOR major type ${majorType}.`);
  }
}

export function decodeCanonicalDagCbor(bytes: Uint8Array): CborValue {
  if (bytes.length === 0) {
    throw new InviteLinkError('INVALID_CBOR', 'Empty CBOR input.');
  }
  const reader: CborReader = { buf: bytes, offset: 0 };
  const value = decodeCborValue(reader, 0);
  if (reader.offset !== bytes.length) {
    throw new InviteLinkError('INVALID_CBOR', 'Trailing bytes after CBOR value.');
  }
  return value;
}

// ---------------------------------------------------------------------------
// Invite Link URL `#fragment` Parser (§5.1)
// ---------------------------------------------------------------------------

export function parseInviteLinkFragment(hashOrFragment: string): ParsedInviteLinkFragment {
  const rawFragment = hashOrFragment.startsWith('#') ? hashOrFragment.slice(1) : hashOrFragment;
  if (rawFragment.length === 0) {
    throw new InviteLinkError('EMPTY_FRAGMENT', 'Missing invite link fragment.');
  }
  if (rawFragment.length > MAX_FRAGMENT_LENGTH) {
    throw new InviteLinkError('INVALID_FRAGMENT', 'Invite link fragment is too long.');
  }

  const cborBytes = decodeBase64UrlNoPad(rawFragment);
  const decoded = decodeCanonicalDagCbor(cborBytes);
  if (!(decoded instanceof Map)) {
    throw new InviteLinkError('INVALID_FRAGMENT', 'Invite link payload must be a CBOR map.');
  }

  // Closed 4-key map: { "i": bytes16, "k": bytes32, "s": text, "v": 1 }
  if (decoded.size !== 4) {
    throw new InviteLinkError('INVALID_FRAGMENT', 'Invite link payload must contain exactly 4 keys.');
  }

  const version = decoded.get('v');
  const inviteLinkIdBytes = decoded.get('i');
  const inviteSecret = decoded.get('k');
  const sequencerDid = decoded.get('s');

  if (typeof version !== 'number') {
    throw new InviteLinkError('INVALID_FRAGMENT', 'Invite link version must be an integer.');
  }
  if (version !== INVITE_LINK_VERSION) {
    throw new InviteLinkError('UNSUPPORTED_VERSION', `Unsupported invite link version ${version}.`);
  }
  if (!(inviteLinkIdBytes instanceof Uint8Array) || !isValidUuidV4Bytes(inviteLinkIdBytes)) {
    throw new InviteLinkError('INVALID_UUID', 'Invite link ID must be 16 valid RFC 4122 UUIDv4 bytes.');
  }
  if (!(inviteSecret instanceof Uint8Array) || inviteSecret.length !== 32) {
    throw new InviteLinkError('INVALID_FRAGMENT', 'Invite link secret must be exactly 32 bytes.');
  }
  if (typeof sequencerDid !== 'string' || !isCanonicalSequencerDid(sequencerDid)) {
    throw new InviteLinkError('INVALID_DID', 'Invite link sequencerDid is not a canonical production DID.');
  }

  return {
    version: 1,
    inviteLinkId: formatUuidV4Bytes(inviteLinkIdBytes),
    inviteLinkIdBytes,
    inviteSecret,
    sequencerDid,
    rawFragment,
  };
}

// ---------------------------------------------------------------------------
// Web Crypto HKDF-SHA256 & AES-256-GCM Preview Decryption (§5.1, §5.2)
// ---------------------------------------------------------------------------

async function hkdfSha256(ikm: Uint8Array, info: string, lengthBytes = 32): Promise<Uint8Array> {
  if (ikm.length !== 32) {
    throw new InviteLinkError('INVALID_FRAGMENT', 'inviteSecret must be 32 bytes.');
  }
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new InviteLinkError('UNSUPPORTED_BROWSER', 'Web Crypto API is unavailable.');
  }
  const baseKey = await subtle.importKey('raw', toBufferSource(ikm), 'HKDF', false, ['deriveBits']);
  const derived = await subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0),
      info: utf8Encoder.encode(info),
    },
    baseKey,
    lengthBytes * 8,
  );
  return new Uint8Array(derived);
}

export async function deriveInviteSigningSeed(inviteSecret: Uint8Array): Promise<Uint8Array> {
  return hkdfSha256(inviteSecret, HKDF_INFO_SIGNING_KEY, 32);
}

export async function deriveInvitePreviewKey(inviteSecret: Uint8Array): Promise<Uint8Array> {
  return hkdfSha256(inviteSecret, HKDF_INFO_PREVIEW_KEY, 32);
}

export function buildInvitePreviewAad(inviteLinkIdBytes: Uint8Array, sequencerDid: string): Uint8Array {
  if (!isValidUuidV4Bytes(inviteLinkIdBytes)) {
    throw new InviteLinkError('INVALID_UUID', 'inviteLinkId must be 16 valid RFC 4122 UUIDv4 bytes.');
  }
  if (!isCanonicalSequencerDid(sequencerDid)) {
    throw new InviteLinkError('INVALID_DID', 'sequencerDid is not a canonical production DID.');
  }
  const domainBytes = utf8Encoder.encode(INVITE_PREVIEW_AAD_DOMAIN);
  const aadMap: CborMap = new Map<string, CborValue>([
    ['inviteLinkId', inviteLinkIdBytes],
    ['sequencerDid', sequencerDid],
  ]);
  const cborBytes = encodeCanonicalDagCbor(aadMap);
  const aad = new Uint8Array(domainBytes.length + cborBytes.length);
  aad.set(domainBytes, 0);
  aad.set(cborBytes, domainBytes.length);
  return aad;
}

function countUnicodeChars(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}

const ASCII_HANDLE_CHARS_RE = /^[\x21-\x7e]{1,253}$/;

export function decodeInvitePreviewPlaintext(plaintext: Uint8Array): DecryptedInvitePreview {
  if (plaintext.length === 0 || plaintext.length > MAX_PREVIEW_PLAINTEXT_BYTES) {
    throw new InviteLinkError('INVALID_PREVIEW', 'Decrypted preview exceeds allowed size bounds.');
  }
  const decoded = decodeCanonicalDagCbor(plaintext);
  if (!(decoded instanceof Map)) {
    throw new InviteLinkError('INVALID_PREVIEW', 'Decrypted preview must be a CBOR map.');
  }

  const allowedKeys = new Set([
    'protocol',
    'version',
    'conversationId',
    'title',
    'description',
    'inviterHandle',
  ]);
  for (const key of decoded.keys()) {
    if (!allowedKeys.has(key)) {
      throw new InviteLinkError('INVALID_PREVIEW', `Unknown field "${key}" in decrypted preview.`);
    }
  }

  const protocol = decoded.get('protocol');
  const version = decoded.get('version');
  const conversationIdBytes = decoded.get('conversationId');
  const title = decoded.get('title');
  const description = decoded.get('description');
  const inviterHandle = decoded.get('inviterHandle');

  if (protocol !== INVITE_PREVIEW_PROTOCOL) {
    throw new InviteLinkError('INVALID_PREVIEW', 'Invalid preview protocol identifier.');
  }
  if (version !== INVITE_PREVIEW_VERSION) {
    throw new InviteLinkError('INVALID_PREVIEW', 'Unsupported preview version.');
  }
  if (!(conversationIdBytes instanceof Uint8Array) || !isValidUuidV4Bytes(conversationIdBytes)) {
    throw new InviteLinkError('INVALID_PREVIEW', 'Preview conversationId must be 16 valid UUIDv4 bytes.');
  }
  if (typeof title !== 'string') {
    throw new InviteLinkError('INVALID_PREVIEW', 'Preview title must be text.');
  }
  const titleLen = countUnicodeChars(title);
  if (titleLen < 1 || titleLen > 100) {
    throw new InviteLinkError('INVALID_PREVIEW', 'Preview title length must be 1..=100 Unicode characters.');
  }

  if (description !== undefined) {
    if (typeof description !== 'string') {
      throw new InviteLinkError('INVALID_PREVIEW', 'Preview description must be text.');
    }
    const descLen = countUnicodeChars(description);
    if (descLen < 1 || descLen > 240) {
      throw new InviteLinkError('INVALID_PREVIEW', 'Preview description length must be 1..=240 Unicode characters.');
    }
  }

  if (inviterHandle !== undefined) {
    if (typeof inviterHandle !== 'string' || !ASCII_HANDLE_CHARS_RE.test(inviterHandle)) {
      throw new InviteLinkError('INVALID_PREVIEW', 'Preview inviterHandle must be 1..=253 printable ASCII characters.');
    }
  }

  const result: DecryptedInvitePreview = {
    protocol: INVITE_PREVIEW_PROTOCOL,
    version: INVITE_PREVIEW_VERSION,
    conversationId: formatUuidV4Bytes(conversationIdBytes),
    conversationIdBytes,
    title,
  };
  if (description !== undefined) result.description = description;
  if (inviterHandle !== undefined) result.inviterHandle = inviterHandle;
  return result;
}

export async function decryptInvitePreview(params: {
  inviteLinkIdBytes: Uint8Array;
  sequencerDid: string;
  inviteSecret: Uint8Array;
  encryptedPreview: Uint8Array;
  previewNonce: Uint8Array;
}): Promise<DecryptedInvitePreview> {
  const { inviteLinkIdBytes, sequencerDid, inviteSecret, encryptedPreview, previewNonce } = params;

  if (previewNonce.length !== PREVIEW_NONCE_BYTES) {
    throw new InviteLinkError('INVALID_RESPONSE', 'previewNonce must be exactly 12 bytes.');
  }
  if (
    encryptedPreview.length < MIN_PREVIEW_CIPHERTEXT_BYTES ||
    encryptedPreview.length > MAX_PREVIEW_CIPHERTEXT_BYTES
  ) {
    throw new InviteLinkError('INVALID_RESPONSE', 'encryptedPreview length out of bounds.');
  }

  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new InviteLinkError('UNSUPPORTED_BROWSER', 'Web Crypto API is unavailable.');
  }

  const previewKeyBytes = await deriveInvitePreviewKey(inviteSecret);
  const aad = buildInvitePreviewAad(inviteLinkIdBytes, sequencerDid);

  const aesKey = await subtle.importKey(
    'raw',
    toBufferSource(previewKeyBytes),
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );

  let plaintextBuf: ArrayBuffer;
  try {
    plaintextBuf = await subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toBufferSource(previewNonce),
        additionalData: toBufferSource(aad),
        tagLength: 128,
      },
      aesKey,
      toBufferSource(encryptedPreview),
    );
  } catch {
    throw new InviteLinkError('DECRYPT_FAILED', 'Failed to decrypt group preview.');
  }

  return decodeInvitePreviewPlaintext(new Uint8Array(plaintextBuf));
}

// ---------------------------------------------------------------------------
// Endpoint Resolution, Wire Response Validation & Handoff URLs (§5.6, §6.2)
// ---------------------------------------------------------------------------

export function buildPreviewEndpointUrl(
  fragment: Pick<ParsedInviteLinkFragment, 'inviteLinkId' | 'sequencerDid'>,
  proxyOrigin = DEFAULT_PREVIEW_PROXY_ORIGIN,
): string {
  if (!UUID_V4_RE.test(fragment.inviteLinkId)) {
    throw new InviteLinkError('INVALID_UUID', 'Invalid inviteLinkId.');
  }
  if (!isCanonicalSequencerDid(fragment.sequencerDid)) {
    throw new InviteLinkError('INVALID_DID', 'Invalid sequencerDid.');
  }

  if (fragment.sequencerDid.startsWith('did:web:')) {
    const host = fragment.sequencerDid.slice('did:web:'.length);
    const url = new URL(`https://${host}/xrpc/blue.catbird.chat.getInviteLinkPreview`);
    url.searchParams.set('inviteLinkId', fragment.inviteLinkId);
    return url.toString();
  }

  const url = new URL('/xrpc/blue.catbird.chat.getInviteLinkPreview', proxyOrigin);
  url.searchParams.set('inviteLinkId', fragment.inviteLinkId);
  url.searchParams.set('sequencerDid', fragment.sequencerDid);
  return url.toString();
}

export function buildBrowserJoinUrl(rawFragment: string): string {
  return `${CATMOS_JOIN_BASE_URL}#${rawFragment}`;
}

export function buildNativeJoinUrl(rawFragment: string): string {
  return `${NATIVE_JOIN_BASE_URL}#${rawFragment}`;
}

export function isApplePlatform(nav: NavigatorLike | undefined = globalThis.navigator): boolean {
  if (!nav) return false;
  const ua = nav.userAgent ?? '';
  const platform = nav.platform ?? '';
  const maxTouchPoints = nav.maxTouchPoints ?? 0;

  if (/iPhone|iPad|iPod|Macintosh|Mac OS X/i.test(ua)) return true;
  if (/Mac|iPhone|iPad|iPod/i.test(platform)) return true;
  if (platform === 'MacIntel' && maxTouchPoints > 1) return true;
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decodeLexiconBytesField(value: unknown, fieldName: string): Uint8Array {
  if (!isRecord(value)) {
    throw new InviteLinkError('INVALID_RESPONSE', `${fieldName} must be an ATProto $bytes object.`);
  }
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== '$bytes' || typeof value.$bytes !== 'string') {
    throw new InviteLinkError('INVALID_RESPONSE', `${fieldName} must contain only a string $bytes field.`);
  }
  return decodeBase64Standard(value.$bytes);
}

const VALID_INACTIVE_REASONS = new Set<InviteInactiveReason>([
  'revoked',
  'expired',
  'exhausted',
  'unavailable',
]);

export function parseInvitePreviewResponse(
  data: unknown,
  expectedInviteLinkId: string,
): InvitePreviewWire {
  if (!isRecord(data)) {
    throw new InviteLinkError('INVALID_RESPONSE', 'Preview response must be a JSON object.');
  }

  if (data.inviteLinkId !== expectedInviteLinkId) {
    throw new InviteLinkError('INVALID_RESPONSE', 'Preview response inviteLinkId mismatch.');
  }

  if (typeof data.active !== 'boolean') {
    throw new InviteLinkError('INVALID_RESPONSE', 'Preview response active flag must be boolean.');
  }

  if (!data.active) {
    const rawReason = data.inactiveReason;
    const inactiveReason: InviteInactiveReason =
      typeof rawReason === 'string' && VALID_INACTIVE_REASONS.has(rawReason as InviteInactiveReason)
        ? (rawReason as InviteInactiveReason)
        : 'unavailable';
    return {
      active: false,
      inviteLinkId: expectedInviteLinkId,
      inactiveReason,
    };
  }

  if (data.mode !== 'open' && data.mode !== 'approvalRequired') {
    throw new InviteLinkError('INVALID_RESPONSE', 'Preview response mode is invalid.');
  }

  const encryptedPreview = decodeLexiconBytesField(data.encryptedPreview, 'encryptedPreview');
  const previewNonce = decodeLexiconBytesField(data.previewNonce, 'previewNonce');

  if (previewNonce.length !== PREVIEW_NONCE_BYTES) {
    throw new InviteLinkError('INVALID_RESPONSE', 'previewNonce must be 12 bytes.');
  }
  if (
    encryptedPreview.length < MIN_PREVIEW_CIPHERTEXT_BYTES ||
    encryptedPreview.length > MAX_PREVIEW_CIPHERTEXT_BYTES
  ) {
    throw new InviteLinkError('INVALID_RESPONSE', 'encryptedPreview size out of bounds.');
  }

  if (
    typeof data.memberCount !== 'number' ||
    !Number.isSafeInteger(data.memberCount) ||
    data.memberCount < 1 ||
    data.memberCount > 100
  ) {
    throw new InviteLinkError('INVALID_RESPONSE', 'Preview response memberCount must be an integer between 1 and 100.');
  }

  if (typeof data.restrictedByAllowlist !== 'boolean') {
    throw new InviteLinkError('INVALID_RESPONSE', 'Preview response restrictedByAllowlist must be boolean.');
  }

  if (data.expiresAt !== undefined && (typeof data.expiresAt !== 'string' || data.expiresAt.length === 0)) {
    throw new InviteLinkError('INVALID_RESPONSE', 'Preview response expiresAt must be a non-empty string.');
  }

  const wire: ActiveInvitePreviewWire = {
    active: true,
    inviteLinkId: expectedInviteLinkId,
    mode: data.mode,
    encryptedPreview,
    previewNonce,
    memberCount: data.memberCount,
    restrictedByAllowlist: data.restrictedByAllowlist,
  };
  if (typeof data.expiresAt === 'string') {
    wire.expiresAt = data.expiresAt;
  }
  return wire;
}

export async function fetchAndDecryptInvitePreview(
  hashOrFragment: string,
  options?: {
    fetchImpl?: typeof fetch;
    proxyOrigin?: string;
    timeoutMs?: number;
  },
): Promise<ResolvedInvitePreview> {
  const fragment = parseInviteLinkFragment(hashOrFragment);
  const endpointUrl = buildPreviewEndpointUrl(fragment, options?.proxyOrigin);
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new InviteLinkError('UNSUPPORTED_BROWSER', 'Fetch API is unavailable.');
  }

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timeoutMs = options?.timeoutMs ?? 12_000;
  const timer =
    controller !== null ? setTimeout(() => controller.abort(), timeoutMs) : null;

  let response: Response;
  try {
    response = await fetchFn(endpointUrl, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json' },
      signal: controller?.signal,
    });
  } catch {
    throw new InviteLinkError('NETWORK_ERROR', 'Unable to reach the invite preview server.');
  } finally {
    if (timer !== null) clearTimeout(timer);
  }

  if (!response.ok) {
    if (response.status === 404 || response.status === 410) {
      return {
        status: 'inactive',
        fragment,
        inactiveReason: 'unavailable',
      };
    }
    throw new InviteLinkError('NETWORK_ERROR', `Preview server returned HTTP ${response.status}.`);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new InviteLinkError('INVALID_RESPONSE', 'Preview server returned malformed JSON.');
  }

  const wire = parseInvitePreviewResponse(body, fragment.inviteLinkId);
  if (!wire.active) {
    return {
      status: 'inactive',
      fragment,
      inactiveReason: wire.inactiveReason,
    };
  }

  const preview = await decryptInvitePreview({
    inviteLinkIdBytes: fragment.inviteLinkIdBytes,
    sequencerDid: fragment.sequencerDid,
    inviteSecret: fragment.inviteSecret,
    encryptedPreview: wire.encryptedPreview,
    previewNonce: wire.previewNonce,
  });

  return {
    status: 'active',
    fragment,
    wire,
    preview,
  };
}
