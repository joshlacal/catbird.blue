import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  INVITE_PREVIEW_PROTOCOL,
  InviteLinkError,
  buildBrowserJoinUrl,
  buildInvitePreviewAad,
  buildNativeJoinUrl,
  buildPreviewEndpointUrl,
  decodeBase64Standard,
  decodeBase64UrlNoPad,
  decodeCanonicalDagCbor,
  decryptInvitePreview,
  deriveInvitePreviewKey,
  deriveInviteSigningSeed,
  encodeBase64UrlNoPad,
  encodeCanonicalDagCbor,
  fetchAndDecryptInvitePreview,
  formatUuidV4Bytes,
  isApplePlatform,
  isCanonicalSequencerDid,
  parseInviteLinkFragment,
  parseInvitePreviewResponse,
  parseUuidV4String,
  type CborMap,
  type CborValue,
} from './invite-link.ts';

function hexToBytes(hex: string): Uint8Array {
  assert.equal(hex.length % 2, 0);
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function makeFragment(params: {
  inviteLinkId: string;
  inviteSecret: Uint8Array;
  sequencerDid: string;
  version?: number;
}): string {
  const payload: CborMap = new Map<string, CborValue>([
    ['i', parseUuidV4String(params.inviteLinkId)],
    ['k', params.inviteSecret],
    ['s', params.sequencerDid],
    ['v', params.version ?? 1],
  ]);
  return encodeBase64UrlNoPad(encodeCanonicalDagCbor(payload));
}

async function encryptPreviewFixture(params: {
  inviteLinkId: string;
  sequencerDid: string;
  inviteSecret: Uint8Array;
  previewNonce: Uint8Array;
  conversationId: string;
  title: string;
  description?: string;
  inviterHandle?: string;
}): Promise<Uint8Array> {
  const keyBytes = await deriveInvitePreviewKey(params.inviteSecret);
  const keyCopy = new Uint8Array(keyBytes);
  const aesKey = await crypto.subtle.importKey(
    'raw',
    keyCopy,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const plaintextMap: CborMap = new Map<string, CborValue>([
    ['protocol', INVITE_PREVIEW_PROTOCOL],
    ['version', 1],
    ['conversationId', parseUuidV4String(params.conversationId)],
    ['title', params.title],
  ]);
  if (params.description !== undefined) plaintextMap.set('description', params.description);
  if (params.inviterHandle !== undefined) plaintextMap.set('inviterHandle', params.inviterHandle);

  const plaintext = encodeCanonicalDagCbor(plaintextMap);
  const aad = buildInvitePreviewAad(parseUuidV4String(params.inviteLinkId), params.sequencerDid);
  const encrypted = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: new Uint8Array(params.previewNonce),
      additionalData: new Uint8Array(aad),
      tagLength: 128,
    },
    aesKey,
    new Uint8Array(plaintext),
  );
  return new Uint8Array(encrypted);
}

describe('base64url and base64 codecs', () => {
  it('round-trips base64url without padding and rejects malformed encodings', () => {
    for (let len = 1; len <= 40; len++) {
      const sample = new Uint8Array(len);
      for (let i = 0; i < len; i++) sample[i] = (i * 37 + 13) & 0xff;
      const encoded = encodeBase64UrlNoPad(sample);
      assert.equal(encoded.includes('='), false);
      assert.deepEqual(decodeBase64UrlNoPad(encoded), sample);
    }

    // Padding rejected for base64url-nopad
    assert.throws(() => decodeBase64UrlNoPad('AQ=='), InviteLinkError);
    // Non-canonical trailing bits rejected ('AR' decodes byte 0x01 with low 4 bits = 1)
    assert.throws(() => decodeBase64UrlNoPad('AR'), InviteLinkError);
    // Standard base64 chars '+' and '/' rejected in base64url
    assert.throws(() => decodeBase64UrlNoPad('ab+c'), InviteLinkError);
    assert.throws(() => decodeBase64UrlNoPad('ab/c'), InviteLinkError);
    // Invalid length % 4 === 1
    assert.throws(() => decodeBase64UrlNoPad('A'), InviteLinkError);
  });

  it('decodes canonical padded and unpadded standard base64 strictly', () => {
    assert.deepEqual(decodeBase64Standard('AQIDBA=='), new Uint8Array([1, 2, 3, 4]));
    assert.deepEqual(decodeBase64Standard('AQIDBA'), new Uint8Array([1, 2, 3, 4]));
    assert.deepEqual(decodeBase64Standard('AQID'), new Uint8Array([1, 2, 3]));
    assert.deepEqual(decodeBase64Standard(''), new Uint8Array([]));

    // Bad padding / non-canonical trailing bits rejected
    assert.throws(() => decodeBase64Standard('AQ='), InviteLinkError);
    assert.throws(() => decodeBase64Standard('AR=='), InviteLinkError);
    assert.throws(() => decodeBase64Standard('A==='), InviteLinkError);
    assert.throws(() => decodeBase64Standard('AQID='), InviteLinkError);
  });
});

describe('UUIDv4 and canonical DID validation', () => {
  it('validates RFC 4122 UUIDv4 strictly', () => {
    const valid = '11111111-aaaa-4111-9bbb-111111111111';
    const bytes = parseUuidV4String(valid);
    assert.equal(bytes.length, 16);
    assert.equal(formatUuidV4Bytes(bytes), valid);

    // Uppercase rejected
    assert.throws(() => parseUuidV4String(valid.toUpperCase()), InviteLinkError);
    // Non-v4 version rejected
    assert.throws(() => parseUuidV4String('11111111-1111-3111-9111-111111111111'), InviteLinkError);
    // Non-RFC4122 variant rejected
    assert.throws(() => parseUuidV4String('11111111-1111-4111-7111-111111111111'), InviteLinkError);
  });

  it('enforces CHAT_PROTOCOL §2 canonical bare ATProto DID syntax', () => {
    assert.equal(isCanonicalSequencerDid('did:web:chat.catbird.blue'), true);
    assert.equal(isCanonicalSequencerDid('did:web:a1.example-host.org'), true);
    assert.equal(isCanonicalSequencerDid('did:plc:z72i7hdynmk6r22z27h6tvur'), true);

    // Rejected forms
    assert.equal(isCanonicalSequencerDid('did:web:chat.catbird.blue:443'), false);
    assert.equal(isCanonicalSequencerDid('did:web:chat.catbird.blue/path'), false);
    assert.equal(isCanonicalSequencerDid('did:web:chat.catbird.blue%3A443'), false);
    assert.equal(isCanonicalSequencerDid('did:web:Chat.Catbird.Blue'), false);
    assert.equal(isCanonicalSequencerDid('did:web:localhost'), false);
    assert.equal(isCanonicalSequencerDid('did:web:chat.localhost'), false);
    assert.equal(isCanonicalSequencerDid('did:web:chat.example'), false);
    assert.equal(isCanonicalSequencerDid('did:web:chat.test'), false);
    assert.equal(isCanonicalSequencerDid('did:web:chat.local'), false);
    assert.equal(isCanonicalSequencerDid('did:web:chat.onion'), false);
    assert.equal(isCanonicalSequencerDid('did:web:127.0.0.1'), false);
    assert.equal(isCanonicalSequencerDid('did:web:chat.catbird.blue.'), false);
    assert.equal(isCanonicalSequencerDid('did:plc:INVALIDUPPERCASE12345678'), false);
    assert.equal(isCanonicalSequencerDid('did:plc:short'), false);
    assert.equal(isCanonicalSequencerDid('did:web:chat.catbird.blue#frag'), false);
    assert.equal(isCanonicalSequencerDid('did:web:chat.catbird.blue?q=1'), false);
  });
});

describe('canonical RFC 8949 §4.2.3 length-first DAG-CBOR', () => {
  it('encodes map keys in length-first order and round-trips cleanly', () => {
    const map: CborMap = new Map<string, CborValue>([
      ['conversationId', new Uint8Array(16).fill(0x42)],
      ['title', 'Weekend Trip'],
      ['protocol', INVITE_PREVIEW_PROTOCOL],
      ['version', 1],
      ['inviterHandle', 'alice.bsky.social'],
      ['description', 'Planning details'],
    ]);
    const encoded = encodeCanonicalDagCbor(map);
    const decoded = decodeCanonicalDagCbor(encoded);
    assert.ok(decoded instanceof Map);
    assert.deepEqual(Array.from(decoded.keys()), [
      'title', // len 5
      'version', // len 7
      'protocol', // len 8
      'description', // len 11
      'inviterHandle', // len 13
      'conversationId', // len 14
    ]);
  });

  it('rejects non-canonical key order, duplicates, non-minimal ints, indefinite lengths, and trailing bytes', () => {
    // Map with keys "bb" then "a" (alphabetical order instead of length-first):
    // a2 62 62 62 01 61 61 02
    const badOrder = hexToBytes('a262626201616102');
    assert.throws(() => decodeCanonicalDagCbor(badOrder), InviteLinkError);

    // Duplicate key "a": a2 61 61 01 61 61 02
    const dupKey = hexToBytes('a2616101616102');
    assert.throws(() => decodeCanonicalDagCbor(dupKey), InviteLinkError);

    // Non-minimal integer 1 encoded as 18 01
    const nonMinimal = hexToBytes('1801');
    assert.throws(() => decodeCanonicalDagCbor(nonMinimal), InviteLinkError);

    // Indefinite length map bf ff
    const indefinite = hexToBytes('bfff');
    assert.throws(() => decodeCanonicalDagCbor(indefinite), InviteLinkError);

    // Trailing byte after valid int 1
    const trailing = hexToBytes('0100');
    assert.throws(() => decodeCanonicalDagCbor(trailing), InviteLinkError);

    // Invalid UTF-8 inside text string (62 c3 28)
    const badUtf8 = hexToBytes('62c328');
    assert.throws(() => decodeCanonicalDagCbor(badUtf8), InviteLinkError);

    // Disallowed major type (null = f6)
    const nullVal = hexToBytes('f6');
    assert.throws(() => decodeCanonicalDagCbor(nullVal), InviteLinkError);
  });
});

describe('fragment parsing, endpoint URLs, and AES-256-GCM preview decryption', () => {
  const inviteLinkId = '22222222-2222-4222-a222-222222222222';
  const conversationId = '33333333-3333-4333-b333-333333333333';
  const sequencerDid = 'did:web:chat.catbird.blue';
  const inviteSecret = new Uint8Array(32).map((_, idx) => (idx + 1) & 0xff);
  const previewNonce = new Uint8Array(12).map((_, idx) => (idx + 0xa0) & 0xff);

  it('parses canonical v1 fragment and builds direct vs proxied preview URLs', () => {
    const raw = makeFragment({ inviteLinkId, inviteSecret, sequencerDid });
    const parsed = parseInviteLinkFragment(`#${raw}`);
    assert.equal(parsed.version, 1);
    assert.equal(parsed.inviteLinkId, inviteLinkId);
    assert.equal(parsed.sequencerDid, sequencerDid);
    assert.deepEqual(parsed.inviteSecret, inviteSecret);
    assert.equal(parsed.rawFragment, raw);

    assert.equal(
      buildPreviewEndpointUrl(parsed),
      `https://chat.catbird.blue/xrpc/blue.catbird.chat.getInviteLinkPreview?inviteLinkId=${inviteLinkId}`,
    );
    assert.equal(buildBrowserJoinUrl(parsed.rawFragment), `https://catmos.catbird.blue/join#${raw}`);
    assert.equal(buildNativeJoinUrl(parsed.rawFragment), `blue.catbird://join#${raw}`);

    // Federated did:web calls host directly
    const fedRaw = makeFragment({
      inviteLinkId,
      inviteSecret,
      sequencerDid: 'did:web:mls.federated-host.org',
    });
    const fedParsed = parseInviteLinkFragment(fedRaw);
    assert.equal(
      buildPreviewEndpointUrl(fedParsed),
      `https://mls.federated-host.org/xrpc/blue.catbird.chat.getInviteLinkPreview?inviteLinkId=${inviteLinkId}`,
    );

    // did:plc proxies through chat.catbird.blue with sequencerDid param
    const plcDid = 'did:plc:z72i7hdynmk6r22z27h6tvur';
    const plcRaw = makeFragment({ inviteLinkId, inviteSecret, sequencerDid: plcDid });
    const plcParsed = parseInviteLinkFragment(plcRaw);
    assert.equal(
      buildPreviewEndpointUrl(plcParsed),
      `https://chat.catbird.blue/xrpc/blue.catbird.chat.getInviteLinkPreview?inviteLinkId=${inviteLinkId}&sequencerDid=${encodeURIComponent(plcDid)}`,
    );
  });

  it('rejects unsupported version, extra keys, and malformed fragments', () => {
    const v2 = makeFragment({ inviteLinkId, inviteSecret, sequencerDid, version: 2 });
    assert.throws(
      () => parseInviteLinkFragment(v2),
      (err: unknown) => err instanceof InviteLinkError && err.code === 'UNSUPPORTED_VERSION',
    );

    const extraKeyMap: CborMap = new Map<string, CborValue>([
      ['i', parseUuidV4String(inviteLinkId)],
      ['k', inviteSecret],
      ['s', sequencerDid],
      ['v', 1],
      ['x', 'extra'],
    ]);
    const extraRaw = encodeBase64UrlNoPad(encodeCanonicalDagCbor(extraKeyMap));
    assert.throws(() => parseInviteLinkFragment(extraRaw), InviteLinkError);

    assert.throws(
      () => parseInviteLinkFragment(''),
      (err: unknown) => err instanceof InviteLinkError && err.code === 'EMPTY_FRAGMENT',
    );
  });

  it('derives distinct domain-separated HKDF keys and decrypts AES-256-GCM preview', async () => {
    const signingSeed = await deriveInviteSigningSeed(inviteSecret);
    const previewKey = await deriveInvitePreviewKey(inviteSecret);
    assert.equal(signingSeed.length, 32);
    assert.equal(previewKey.length, 32);
    assert.notEqual(bytesToHex(signingSeed), bytesToHex(previewKey));

    const ciphertext = await encryptPreviewFixture({
      inviteLinkId,
      sequencerDid,
      inviteSecret,
      previewNonce,
      conversationId,
      title: 'Weekend Trip 🏔️',
      description: 'Flights, cabins, and trail plans.',
      inviterHandle: 'alice.bsky.social',
    });

    const decrypted = await decryptInvitePreview({
      inviteLinkIdBytes: parseUuidV4String(inviteLinkId),
      sequencerDid,
      inviteSecret,
      encryptedPreview: ciphertext,
      previewNonce,
    });

    assert.equal(decrypted.protocol, INVITE_PREVIEW_PROTOCOL);
    assert.equal(decrypted.version, 1);
    assert.equal(decrypted.conversationId, conversationId);
    assert.equal(decrypted.title, 'Weekend Trip 🏔️');
    assert.equal(decrypted.description, 'Flights, cabins, and trail plans.');
    assert.equal(decrypted.inviterHandle, 'alice.bsky.social');

    // Tampered ciphertext fails closed
    const tampered = new Uint8Array(ciphertext);
    tampered[0] ^= 0x01;
    await assert.rejects(
      () =>
        decryptInvitePreview({
          inviteLinkIdBytes: parseUuidV4String(inviteLinkId),
          sequencerDid,
          inviteSecret,
          encryptedPreview: tampered,
          previewNonce,
        }),
      (err: unknown) => err instanceof InviteLinkError && err.code === 'DECRYPT_FAILED',
    );

    // Wrong sequencerDid (AAD mismatch) fails closed
    await assert.rejects(
      () =>
        decryptInvitePreview({
          inviteLinkIdBytes: parseUuidV4String(inviteLinkId),
          sequencerDid: 'did:web:other.catbird.blue',
          inviteSecret,
          encryptedPreview: ciphertext,
          previewNonce,
        }),
      (err: unknown) => err instanceof InviteLinkError && err.code === 'DECRYPT_FAILED',
    );
  });

  it('parses active and inactive XRPC preview responses and runs end-to-end fetchAndDecrypt', async () => {
    const raw = makeFragment({ inviteLinkId, inviteSecret, sequencerDid });
    const ciphertext = await encryptPreviewFixture({
      inviteLinkId,
      sequencerDid,
      inviteSecret,
      previewNonce,
      conversationId,
      title: 'Book Club',
    });

    const responseJson = {
      inviteLinkId,
      active: true,
      mode: 'approvalRequired',
      encryptedPreview: { $bytes: Buffer.from(ciphertext).toString('base64') },
      previewNonce: { $bytes: Buffer.from(previewNonce).toString('base64') },
      memberCount: 7,
      expiresAt: '2026-12-30T12:00:00.000Z',
      restrictedByAllowlist: true,
    };

    const parsedWire = parseInvitePreviewResponse(responseJson, inviteLinkId);
    assert.equal(parsedWire.active, true);
    assert.equal(parsedWire.mode, 'approvalRequired');
    assert.equal(parsedWire.memberCount, 7);
    assert.equal(parsedWire.restrictedByAllowlist, true);

    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;
    const fakeFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(JSON.stringify(responseJson), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const resolved = await fetchAndDecryptInvitePreview(`#${raw}`, { fetchImpl: fakeFetch });
    assert.equal(
      capturedUrl,
      `https://chat.catbird.blue/xrpc/blue.catbird.chat.getInviteLinkPreview?inviteLinkId=${inviteLinkId}`,
    );
    assert.equal(capturedInit?.credentials, 'omit');
    assert.equal(capturedInit?.referrerPolicy, 'no-referrer');
    assert.equal(resolved.status, 'active');
    if (resolved.status === 'active') {
      assert.equal(resolved.preview.title, 'Book Club');
      assert.equal(resolved.preview.description, undefined);
      assert.equal(resolved.wire.mode, 'approvalRequired');
    }

    // Inactive response
    const inactiveWire = parseInvitePreviewResponse(
      { inviteLinkId, active: false, inactiveReason: 'revoked' },
      inviteLinkId,
    );
    assert.deepEqual(inactiveWire, {
      active: false,
      inviteLinkId,
      inactiveReason: 'revoked',
    });

    // Rejects mismatched inviteLinkId
    assert.throws(
      () =>
        parseInvitePreviewResponse(
          { inviteLinkId: conversationId, active: false, inactiveReason: 'revoked' },
          inviteLinkId,
        ),
      InviteLinkError,
    );
  });

  it('detects Apple platforms accurately for Open in Catbird CTA', () => {
    assert.equal(isApplePlatform({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X)' }), true);
    assert.equal(isApplePlatform({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' }), true);
    assert.equal(isApplePlatform({ userAgent: '', platform: 'MacIntel', maxTouchPoints: 5 }), true);
    assert.equal(isApplePlatform({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0', platform: 'Linux x86_64' }), false);
    assert.equal(isApplePlatform({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9)', platform: 'Linux armv8l' }), false);
    assert.equal(isApplePlatform({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'Win32' }), false);
  });
});

describe('passkey-host apple-app-site-association', () => {
  it('declares applinks for 44U2ZPNQPK.blue.catbird on /join and /join/*', () => {
    const rawJson = JSON.parse(
      readFileSync(resolve(process.cwd(), 'passkey-host/well-known/apple-app-site-association.json'), 'utf8'),
    );
    assert.deepEqual(rawJson.webcredentials, { apps: ['44U2ZPNQPK.blue.catbird'] });
    assert.deepEqual(rawJson.applinks, {
      details: [
        {
          appIDs: ['44U2ZPNQPK.blue.catbird'],
          components: [{ '/': '/join' }, { '/': '/join/*' }],
        },
      ],
    });

    const workerSrc = readFileSync(resolve(process.cwd(), 'passkey-host/src/index.js'), 'utf8');
    assert.ok(workerSrc.includes('"/.well-known/apple-app-site-association"'));
    assert.ok(workerSrc.includes('../well-known/apple-app-site-association.json'));
  });
});

describe('golden cross-language vectors (docs/generated-artifacts/chat-invite-link-v1/manifest.json)', () => {
  const manifestPath = resolve(process.cwd(), '../docs/generated-artifacts/chat-invite-link-v1/manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

  it('matches all HKDF-SHA256 signing seed and preview key vectors byte-for-byte', async () => {
    for (const vec of manifest.hkdfVectors) {
      const secret = hexToBytes(vec.inviteSecretHex);
      const signingSeed = await deriveInviteSigningSeed(secret);
      const previewKey = await deriveInvitePreviewKey(secret);
      assert.equal(bytesToHex(signingSeed), vec.inviteSigningSeedHex, `${vec.id}: inviteSigningSeed`);
      assert.equal(bytesToHex(previewKey), vec.invitePreviewKeyHex, `${vec.id}: invitePreviewKey`);
    }
  });

  it('matches all positive fragment canonical DAG-CBOR and base64url vectors byte-for-byte', () => {
    for (const vec of manifest.fragmentVectors) {
      const parsed = parseInviteLinkFragment(`#${vec.fragmentBase64Url}`);
      assert.equal(parsed.version, vec.v, vec.id);
      assert.equal(parsed.inviteLinkId, vec.inviteLinkId, vec.id);
      assert.equal(bytesToHex(parsed.inviteLinkIdBytes), vec.inviteLinkIdHex, vec.id);
      assert.equal(bytesToHex(parsed.inviteSecret), vec.inviteSecretHex, vec.id);
      assert.equal(parsed.sequencerDid, vec.sequencerDid, vec.id);
      assert.equal(parsed.rawFragment, vec.fragmentBase64Url, vec.id);

      const reencodedCbor = encodeCanonicalDagCbor(
        new Map<string, CborValue>([
          ['i', parsed.inviteLinkIdBytes],
          ['k', parsed.inviteSecret],
          ['s', parsed.sequencerDid],
          ['v', parsed.version],
        ]),
      );
      assert.equal(bytesToHex(reencodedCbor), vec.canonicalDagCborHex, `${vec.id}: canonicalDagCborHex`);
      assert.equal(encodeBase64UrlNoPad(reencodedCbor), vec.fragmentBase64Url, `${vec.id}: fragmentBase64Url`);
      assert.equal(buildBrowserJoinUrl(parsed.rawFragment), vec.acceptedAliases[1], `${vec.id}: catmos URL`);
      assert.equal(buildNativeJoinUrl(parsed.rawFragment), vec.acceptedAliases[2], `${vec.id}: native URL`);
    }
  });

  it('rejects every negative fragment rejection vector fail-closed', () => {
    assert.ok(manifest.fragmentRejectionVectors.length >= 9);
    for (const vec of manifest.fragmentRejectionVectors) {
      assert.throws(
        () => parseInviteLinkFragment(vec.fragmentBase64Url),
        InviteLinkError,
        `expected rejection for ${vec.id}: ${vec.reason}`,
      );
    }
  });

  it('matches all encryptedPreview AAD, AES-256-GCM decryption, and canonical plaintext CBOR vectors', async () => {
    for (const vec of manifest.previewVectors) {
      const inviteSecret = hexToBytes(vec.inviteSecretHex);
      const inviteLinkIdBytes = hexToBytes(vec.inviteLinkIdHex);
      const previewKey = await deriveInvitePreviewKey(inviteSecret);
      assert.equal(bytesToHex(previewKey), vec.invitePreviewKeyHex, `${vec.id}: invitePreviewKeyHex`);

      const aad = buildInvitePreviewAad(inviteLinkIdBytes, vec.sequencerDid);
      assert.equal(bytesToHex(aad), vec.aadBytesHex, `${vec.id}: aadBytesHex`);

      // Verify wire $bytes decoding matches raw hex bytes
      const wire = parseInvitePreviewResponse(
        {
          inviteLinkId: vec.inviteLinkId,
          active: true,
          mode: 'open',
          encryptedPreview: { $bytes: vec.encryptedPreviewBase64 },
          previewNonce: { $bytes: vec.previewNonceBase64 },
          memberCount: 3,
          restrictedByAllowlist: false,
        },
        vec.inviteLinkId,
      );
      assert.equal(wire.active, true);
      if (wire.active) {
        assert.equal(bytesToHex(wire.encryptedPreview), vec.encryptedPreviewHex, `${vec.id}: encryptedPreviewHex`);
        assert.equal(bytesToHex(wire.previewNonce), vec.previewNonceHex, `${vec.id}: previewNonceHex`);
      }

      const decrypted = await decryptInvitePreview({
        inviteLinkIdBytes,
        sequencerDid: vec.sequencerDid,
        inviteSecret,
        encryptedPreview: hexToBytes(vec.encryptedPreviewHex),
        previewNonce: hexToBytes(vec.previewNonceHex),
      });
      assert.equal(decrypted.protocol, vec.plaintextFields.protocol, vec.id);
      assert.equal(decrypted.version, vec.plaintextFields.version, vec.id);
      assert.equal(decrypted.conversationId, vec.plaintextFields.conversationId, vec.id);
      assert.equal(decrypted.title, vec.plaintextFields.title, vec.id);
      assert.equal(decrypted.description, vec.plaintextFields.description, vec.id);
      assert.equal(decrypted.inviterHandle, vec.plaintextFields.inviterHandle, vec.id);

      // Re-encode plaintext map and verify exact byte-for-byte DAG-CBOR match
      const plaintextMap: CborMap = new Map<string, CborValue>([
        ['protocol', decrypted.protocol],
        ['version', decrypted.version],
        ['conversationId', decrypted.conversationIdBytes],
        ['title', decrypted.title],
      ]);
      if (decrypted.description !== undefined) plaintextMap.set('description', decrypted.description);
      if (decrypted.inviterHandle !== undefined) plaintextMap.set('inviterHandle', decrypted.inviterHandle);
      assert.equal(
        bytesToHex(encodeCanonicalDagCbor(plaintextMap)),
        vec.plaintextDagCborHex,
        `${vec.id}: plaintextDagCborHex`,
      );
    }
  });

  it('round-trips canonical DAG-CBOR maps from linkProof and redeemCommitment vectors byte-for-byte', () => {
    for (const vec of manifest.linkProofVectors) {
      const decoded = decodeCanonicalDagCbor(hexToBytes(vec.canonicalMapDagCborHex));
      assert.equal(bytesToHex(encodeCanonicalDagCbor(decoded)), vec.canonicalMapDagCborHex, vec.id);
    }
    for (const vec of manifest.redeemCommitmentVectors) {
      const decodedBody = decodeCanonicalDagCbor(hexToBytes(vec.redemptionProjectionDagCborHex));
      assert.equal(
        bytesToHex(encodeCanonicalDagCbor(decodedBody)),
        vec.redemptionProjectionDagCborHex,
        `${vec.id}: redemptionProjectionDagCborHex`,
      );
      const decodedNext = decodeCanonicalDagCbor(hexToBytes(vec.serverFieldsNextDagCborHex));
      assert.equal(
        bytesToHex(encodeCanonicalDagCbor(decodedNext)),
        vec.serverFieldsNextDagCborHex,
        `${vec.id}: serverFieldsNextDagCborHex`,
      );
    }
  });
});
