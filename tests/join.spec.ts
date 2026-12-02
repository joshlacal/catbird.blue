import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  INVITE_PREVIEW_PROTOCOL,
  buildInvitePreviewAad,
  deriveInvitePreviewKey,
  encodeBase64UrlNoPad,
  encodeCanonicalDagCbor,
  parseUuidV4String,
  type CborMap,
  type CborValue,
} from '../src/lib/invite-link';

const THEMES = ['light', 'dim', 'black', 'hc-light', 'hc-dark', 'cvd-light', 'cvd-dark'] as const;
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function setTheme(page: Page, theme: string) {
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' });
  await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function createSignedPreviewFixture(params: {
  inviteLinkId: string;
  conversationId: string;
  sequencerDid: string;
  title: string;
  description?: string;
  inviterHandle?: string;
}) {
  const inviteSecret = new Uint8Array(32).map((_, idx) => (idx * 7 + 11) & 0xff);
  const previewNonce = new Uint8Array(12).map((_, idx) => (idx * 13 + 3) & 0xff);

  const fragmentMap: CborMap = new Map<string, CborValue>([
    ['i', parseUuidV4String(params.inviteLinkId)],
    ['k', inviteSecret],
    ['s', params.sequencerDid],
    ['v', 1],
  ]);
  const rawFragment = encodeBase64UrlNoPad(encodeCanonicalDagCbor(fragmentMap));

  const previewKey = await deriveInvitePreviewKey(inviteSecret);
  const aesKey = await crypto.subtle.importKey(
    'raw',
    new Uint8Array(previewKey),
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
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: new Uint8Array(previewNonce),
        additionalData: new Uint8Array(aad),
        tagLength: 128,
      },
      aesKey,
      new Uint8Array(plaintext),
    ),
  );

  return {
    rawFragment,
    encryptedPreviewBase64: Buffer.from(encrypted).toString('base64'),
    previewNonceBase64: Buffer.from(previewNonce).toString('base64'),
  };
}

test.describe('/join invite landing page', () => {
  test('emits noindex, generic OG metadata, and is excluded from sitemap', async ({ request }) => {
    const htmlRes = await request.get('/join');
    expect(htmlRes.status()).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).toContain('Join Encrypted Group — Catbird');
    expect(html).toContain('You’ve been invited to an end-to-end encrypted group chat on Catbird.');
    expect(html).not.toContain('TestFlight');
    expect(html).not.toContain('catbird.app');
    expect(html).not.toContain('BlueSky');

    const sitemapRes = await request.get('/sitemap-0.xml');
    expect(sitemapRes.status()).toBe(200);
    const sitemap = await sitemapRes.text();
    expect(sitemap).not.toContain('/join');
  });

  test('renders accessible <noscript> fallback when JavaScript is disabled', async ({ browser }) => {
    const ctx = await browser.newContext({ javaScriptEnabled: false });
    const page = await ctx.newPage();
    await page.goto('/join');
    await expect(page.getByRole('heading', { level: 1, name: 'Join an encrypted group' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Join in Browser' })).toHaveAttribute(
      'href',
      'https://catmos.catbird.blue',
    );
    await expect(page.locator('#main').getByRole('link', { name: 'Follow for Updates' })).toBeVisible();
    await ctx.close();
  });

  test('decrypts active open invite locally, renders preview safely, and preserves fragment on CTAs', async ({
    page,
    browserName,
  }) => {
    const inviteLinkId = '44444444-4444-4444-8444-444444444444';
    const conversationId = '55555555-5555-4555-9555-555555555555';
    const fixture = await createSignedPreviewFixture({
      inviteLinkId,
      conversationId,
      sequencerDid: 'did:web:chat.catbird.blue',
      title: 'Weekend Trip <img src=x onerror=alert(1)>',
      description: 'Packing list & carpool coordination.',
      inviterHandle: 'alice.bsky.social',
    });

    const seenRequests: string[] = [];
    await page.route('https://chat.catbird.blue/xrpc/blue.catbird.chat.getInviteLinkPreview*', async (route) => {
      seenRequests.push(route.request().url());
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({
          inviteLinkId,
          active: true,
          mode: 'open',
          encryptedPreview: { $bytes: fixture.encryptedPreviewBase64 },
          previewNonce: { $bytes: fixture.previewNonceBase64 },
          memberCount: 5,
          restrictedByAllowlist: false,
        }),
      });
    });

    await page.goto(`/join#${fixture.rawFragment}`);
    await expect(page.locator('#join-root')).toHaveAttribute('data-state', 'active');

    // Only the direct did:web preview endpoint was fetched, with no secret in URL.
    expect(seenRequests).toEqual([
      `https://chat.catbird.blue/xrpc/blue.catbird.chat.getInviteLinkPreview?inviteLinkId=${inviteLinkId}`,
    ]);

    // Decrypted preview renders safely via textContent (no XSS DOM injection).
    await expect(page.locator('#join-title')).toHaveText('Weekend Trip <img src=x onerror=alert(1)>');
    await expect(page.locator('#join-title img')).toHaveCount(0);
    await expect(page.locator('#join-description')).toHaveText('Packing list & carpool coordination.');
    await expect(page.locator('#join-member-count')).toHaveText('5 members');
    await expect(page.locator('#join-inviter')).toHaveText('Invited by @alice.bsky.social');
    await expect(page.locator('#join-badge-open')).toBeVisible();
    await expect(page.locator('#join-badge-approval')).toBeHidden();

    // Primary CTA preserves exact `#fragment` to catmos.catbird.blue/join.
    await expect(page.locator('#join-browser-btn')).toHaveAttribute(
      'href',
      `https://catmos.catbird.blue/join#${fixture.rawFragment}`,
    );

    // Apple devices see "Open in Catbird" with `blue.catbird://join#<fragment>`.
    const isApple = await page.evaluate(
      () =>
        /iPhone|iPad|iPod|Macintosh|Mac OS X/i.test(navigator.userAgent) ||
        /Mac|iPhone|iPad|iPod/i.test(navigator.platform ?? ''),
    );
    if (isApple) {
      await expect(page.locator('#join-native-btn')).toBeVisible();
      await expect(page.locator('#join-native-btn')).toHaveAttribute(
        'href',
        `blue.catbird://join#${fixture.rawFragment}`,
      );
    } else {
      await expect(page.locator('#join-native-btn')).toBeHidden();
    }

    // Axe WCAG 2.2 AA check across all 7 themes on the live decrypted state (Chromium).
    if (browserName === 'chromium') {
      for (const theme of THEMES) {
        await setTheme(page, theme);
        const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
        expect(results.violations, `axe violations on active /join [${theme}]`).toEqual([]);
      }
    }
  });

  test('routes did:plc sequencer via chat.catbird.blue proxy and renders approval-required badge', async ({
    page,
  }) => {
    const inviteLinkId = '66666666-6666-4666-a666-666666666666';
    const conversationId = '77777777-7777-4777-b777-777777777777';
    const plcDid = 'did:plc:z72i7hdynmk6r22z27h6tvur';
    const fixture = await createSignedPreviewFixture({
      inviteLinkId,
      conversationId,
      sequencerDid: plcDid,
      title: 'Core Maintainers',
    });

    const seenRequests: string[] = [];
    await page.route('https://chat.catbird.blue/xrpc/blue.catbird.chat.getInviteLinkPreview*', async (route) => {
      seenRequests.push(route.request().url());
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({
          inviteLinkId,
          active: true,
          mode: 'approvalRequired',
          encryptedPreview: { $bytes: fixture.encryptedPreviewBase64 },
          previewNonce: { $bytes: fixture.previewNonceBase64 },
          memberCount: 1,
          restrictedByAllowlist: true,
        }),
      });
    });

    await page.goto(`/join#${fixture.rawFragment}`);
    await expect(page.locator('#join-root')).toHaveAttribute('data-state', 'active');
    expect(seenRequests).toEqual([
      `https://chat.catbird.blue/xrpc/blue.catbird.chat.getInviteLinkPreview?inviteLinkId=${inviteLinkId}&sequencerDid=${encodeURIComponent(plcDid)}`,
    ]);
    await expect(page.locator('#join-title')).toHaveText('Core Maintainers');
    await expect(page.locator('#join-member-count')).toHaveText('1 member');
    await expect(page.locator('#join-badge-approval')).toBeVisible();
    await expect(page.locator('#join-badge-allowlist')).toBeVisible();
    await expect(page.locator('#join-badge-open')).toBeHidden();
  });

  test('shows inactive state when link is revoked and hides join CTAs', async ({ page }) => {
    const inviteLinkId = '88888888-8888-4888-8888-888888888888';
    const conversationId = '99999999-9999-4999-9999-999999999999';
    const fixture = await createSignedPreviewFixture({
      inviteLinkId,
      conversationId,
      sequencerDid: 'did:web:chat.catbird.blue',
      title: 'Expired Room',
    });

    await page.route('https://chat.catbird.blue/xrpc/blue.catbird.chat.getInviteLinkPreview*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({
          inviteLinkId,
          active: false,
          inactiveReason: 'revoked',
        }),
      });
    });

    await page.goto(`/join#${fixture.rawFragment}`);
    await expect(page.locator('#join-root')).toHaveAttribute('data-state', 'inactive');
    await expect(page.locator('#join-title')).toHaveText('This invite link is no longer active.');
    await expect(page.locator('#join-browser-btn')).toBeHidden();
    await expect(page.locator('#join-native-btn')).toBeHidden();
    await expect(page.locator('#join-platform-btn')).toBeVisible();
  });

  test('fails closed on malformed fragment with zero network requests', async ({ page, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    const offsite: string[] = [];
    page.on('request', (req) => {
      const url = req.url();
      if (url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('about:')) return;
      if (new URL(url).origin !== origin) offsite.push(url);
    });

    await page.goto('/join#not-valid-cbor!!!');
    await expect(page.locator('#join-root')).toHaveAttribute('data-state', 'invalid');
    await expect(page.locator('#join-title')).toHaveText('Invalid invite link');
    expect(offsite).toEqual([]);
  });

  test('hides Open in Catbird on non-Apple user agents', async ({ browser }) => {
    const ctx = await browser.newContext({
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    });
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'platform', { value: 'Linux x86_64' });
      Object.defineProperty(navigator, 'maxTouchPoints', { value: 0 });
    });

    const inviteLinkId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
    const conversationId = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
    const fixture = await createSignedPreviewFixture({
      inviteLinkId,
      conversationId,
      sequencerDid: 'did:web:chat.catbird.blue',
      title: 'Linux Friends',
    });

    await page.route('https://chat.catbird.blue/xrpc/blue.catbird.chat.getInviteLinkPreview*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({
          inviteLinkId,
          active: true,
          mode: 'open',
          encryptedPreview: { $bytes: fixture.encryptedPreviewBase64 },
          previewNonce: { $bytes: fixture.previewNonceBase64 },
          memberCount: 3,
          restrictedByAllowlist: false,
        }),
      });
    });

    await page.goto(`/join#${fixture.rawFragment}`);
    await expect(page.locator('#join-root')).toHaveAttribute('data-state', 'active');
    await expect(page.locator('#join-browser-btn')).toBeVisible();
    await expect(page.locator('#join-native-btn')).toBeHidden();
    await ctx.close();
  });

  test('decrypts golden manifest.json preview-full vector live in browser Web Crypto', async ({ page }) => {
    const manifest = JSON.parse(
      readFileSync(resolve(process.cwd(), '../docs/generated-artifacts/chat-invite-link-v1/manifest.json'), 'utf8'),
    );
    const fragVec = manifest.fragmentVectors.find((v: { id: string }) => v.id === 'fragment-did-web');
    const prevVec = manifest.previewVectors.find((v: { id: string }) => v.id === 'preview-full');
    expect(fragVec).toBeTruthy();
    expect(prevVec).toBeTruthy();

    await page.route('https://chat.catbird.blue/xrpc/blue.catbird.chat.getInviteLinkPreview*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({
          inviteLinkId: prevVec.inviteLinkId,
          active: true,
          mode: 'open',
          encryptedPreview: { $bytes: prevVec.encryptedPreviewBase64 },
          previewNonce: { $bytes: prevVec.previewNonceBase64 },
          memberCount: 4,
          restrictedByAllowlist: false,
        }),
      });
    });

    await page.goto(`/join#${fragVec.fragmentBase64Url}`);
    await expect(page.locator('#join-root')).toHaveAttribute('data-state', 'active');
    await expect(page.locator('#join-title')).toHaveText(prevVec.plaintextFields.title);
    await expect(page.locator('#join-description')).toHaveText(prevVec.plaintextFields.description);
    await expect(page.locator('#join-inviter')).toHaveText(`Invited by @${prevVec.plaintextFields.inviterHandle}`);
    await expect(page.locator('#join-browser-btn')).toHaveAttribute('href', fragVec.acceptedAliases[1]);
  });

  test('preserves browser handoff on transient network error and recovers on retry', async ({ page }) => {
    const inviteLinkId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const conversationId = 'dddddddd-dddd-4ddd-9ddd-dddddddddddd';
    const fixture = await createSignedPreviewFixture({
      inviteLinkId,
      conversationId,
      sequencerDid: 'did:web:chat.catbird.blue',
      title: 'Recovered Group',
    });

    let attempts = 0;
    await page.route('https://chat.catbird.blue/xrpc/blue.catbird.chat.getInviteLinkPreview*', async (route) => {
      attempts++;
      if (attempts === 1) {
        await route.fulfill({ status: 503, body: 'Service Unavailable' });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({
          inviteLinkId,
          active: true,
          mode: 'open',
          encryptedPreview: { $bytes: fixture.encryptedPreviewBase64 },
          previewNonce: { $bytes: fixture.previewNonceBase64 },
          memberCount: 2,
          restrictedByAllowlist: false,
        }),
      });
    });

    await page.goto(`/join#${fixture.rawFragment}`);
    await expect(page.locator('#join-root')).toHaveAttribute('data-state', 'network-error');
    await expect(page.locator('#join-browser-btn')).toHaveAttribute(
      'href',
      `https://catmos.catbird.blue/join#${fixture.rawFragment}`,
    );
    await expect(page.locator('#join-retry-btn')).toBeVisible();

    await page.locator('#join-retry-btn').click();
    await expect(page.locator('#join-root')).toHaveAttribute('data-state', 'active');
    await expect(page.locator('#join-title')).toHaveText('Recovered Group');
  });
});
