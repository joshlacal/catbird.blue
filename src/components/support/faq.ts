/**
 * Support FAQ content (plan §3.2 /support). Every answer is checked against the code that
 * ships in the 1.0 build; the evidence for each one is listed in the comments below.
 * Answers are trusted HTML authored here (rendered with set:html); the FAQPage JSON-LD
 * uses the same text with tags stripped.
 *
 * When something changes in the app, change the answer here:
 *   - "delete-account" follows the hosting-provider options in Account settings.
 *   - "dm-notifications" was removed once direct-message and encrypted-chat push alerts shipped.
 *   - "requirements" follows config AVAILABILITY (pre-release / beta / App Store).
 *     No price is stated: pricing is not decided.
 */
import {
  AVAILABILITY,
  APP_STORE_URL,
  BLUESKY_HANDLE,
  BLUESKY_URL,
  GITHUB_URL,
  MIN_IOS,
  SUPPORT_EMAIL,
  TESTFLIGHT_URL,
} from '../../config';

export interface FaqItem {
  /** Stable anchor id (#faq-<id>). */
  id: string;
  question: string;
  /** Trusted HTML. */
  answer: string;
}

export interface FaqGroup {
  id: string;
  title: string;
  items: FaqItem[];
}

const ext = (href: string, label: string) => `<a href="${href}">${label}</a>`;
const blueskyLink = ext(BLUESKY_URL, `@${BLUESKY_HANDLE}`);
const githubIssues = `${GITHUB_URL}/issues`;
const contactLine = SUPPORT_EMAIL
  ? `email <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> or message ${blueskyLink} on Bluesky`
  : `message ${blueskyLink} on Bluesky`;

// Distribution follows config AVAILABILITY. The beta wording is used only once the
// TestFlight link is verified to serve the release build (BETA_VERIFIED).
const getIt =
  AVAILABILITY === 'app-store'
    ? `<p>Download Catbird from the ${ext(APP_STORE_URL, 'App Store')}.</p>`
    : AVAILABILITY === 'beta'
      ? `<p>Catbird is in beta and isn’t on the App Store yet. To try it, install Apple’s TestFlight app on your iPhone or iPad, then open the ${ext(TESTFLIGHT_URL, 'Catbird beta invitation')} and tap Accept.</p>`
      : `<p>Catbird isn’t on the App Store yet. Follow ${blueskyLink} on Bluesky to hear when you can try it.</p>`;

export const FAQ: FaqGroup[] = [
  {
    id: 'about',
    title: 'About Catbird',
    items: [
      {
        // Non-affiliation line: plan §3.2 /terms.
        id: 'official',
        question: 'Is Catbird an official Bluesky app?',
        answer: `<p>No. Catbird is an independent app for Bluesky. It isn’t affiliated with, endorsed by, or officially connected to Bluesky Social, PBC. You use the same Bluesky account in Catbird as you do anywhere else.</p>`,
      },
      {
        // pbxproj IPHONEOS_DEPLOYMENT_TARGET = 18, TARGETED_DEVICE_FAMILY = "1,2";
        // LoginView.swift (Create Account); English UI; Spaces requirement for E2EE/Circles.
        id: 'requirements',
        question:
          AVAILABILITY === 'beta'
            ? 'What do I need, and how do I join the beta?'
            : AVAILABILITY === 'app-store'
              ? 'What do I need, and where do I get Catbird?'
              : 'What do I need, and when can I try Catbird?',
        answer: `<p>You need an iPhone or iPad running iOS ${MIN_IOS} or iPadOS ${MIN_IOS}, or later, and a Bluesky account or an account on another AT Protocol server. Encrypted Chat, Labyrinth backups, and Circles require a server that supports AT Protocol Spaces (including bsky.social). If you don’t have an account yet, you can create one from Catbird’s sign-in screen. The app is in English.</p>${getIt}`,
      },
    ],
  },
  {
    id: 'account',
    title: 'Your account',
    items: [
      {
        // LoginView.swift (webAuthenticationSession, preferredBrowserSession: .ephemeral);
        // AuthManager.swift (OAuth client, catbird.blue callback).
        id: 'sign-in',
        question: 'How does signing in work, and why does it open a browser?',
        answer: `<p>Catbird uses OAuth, the standard sign-in method for Bluesky and the AT Protocol. When you enter your handle, Catbird opens your account server’s own sign-in page in a secure browser window. You sign in there and approve access for Catbird, then the window closes and you’re back in the app.</p><p>The browser step is what keeps your password out of Catbird: you type it on your server’s page, not in the app. The window is a private browsing session, so it doesn’t use or keep your Safari sign-ins.</p>`,
      },
      {
        // Normal sign-in uses ASWebAuthenticationSession; only Settings > Account > Delete Account
        // uses a direct-to-PDS ephemeral password check because PDS delete endpoints reject OAuth.
        id: 'password',
        question: 'Does Catbird see my password?',
        answer: `<p>When you sign in, you enter your password on your account server’s own page in a secure browser window—Catbird’s server never receives it.</p><p>The only place Catbird asks for your password in the app is if you choose to permanently delete your hosted account in Settings, then Account, then Delete Account (because AT Protocol servers require a password rather than OAuth for permanent deletion). That check goes directly from your device to your account server in memory and is never sent to Catbird’s server or saved.</p>`,
      },
      {
        // nest/catbird/src/config/mod.rs (30 days); services/redis_auth_store.rs (AES-256-GCM, sliding TTL).
        id: 'session',
        question: 'Does Catbird keep me signed in?',
        answer: `<p>Yes. When you sign in, your account server issues sign-in tokens to Catbird’s server, not to your device. Catbird’s server stores them encrypted and uses them to pass most of the app’s requests on to your account. Your device keeps a session ID that points to that session, not the tokens themselves.</p><p>The session expires after 30 days without use, and every time you use the app the 30 days start again. Signing out ends it immediately. The <a href="/privacy">privacy policy</a> explains what Catbird’s server handles.</p>`,
      },
      {
        // UnifiedProfileView.swift (current-user menu: Switch Account, Sign Out);
        // ContentView.swift (Profile tab on iPad, Profile in feeds menu on iPhone);
        // nest handlers/atproto.rs (logout deletes session, then revokes tokens).
        id: 'sign-out',
        question: 'How do I sign out?',
        answer: `<p>Open your profile, tap the More button (the circle with three dots) at the top, and choose Sign Out. On iPad, your profile is the Profile tab. On iPhone, open the feeds menu from Home and tap Profile.</p><p>Signing out deletes your session from Catbird’s server and asks your account server to revoke Catbird’s access.</p>`,
      },
      {
        // AccountSettingsView.swift -> Delete Account -> AccountDeletionSheet.swift
        // (native 2-step direct-to-PDS deletion + provider website fallback + Erase Catbird Cloud & Local Data).
        id: 'delete-account',
        question: 'How do I delete my account?',
        answer: `<p>In Catbird, go to Settings, then Account, and tap Delete Account. You can confirm your password directly with your account server and enter the email confirmation code it sends to permanently delete your hosted account and Catbird encrypted chat data in the app. If your server uses passwordless sign-in only, the same screen can open your provider’s website instead.</p><p>Deleting your hosted account also deletes Circles you own for everyone in them. Deleting the Catbird app from your device does not delete your account.</p>`,
      },
      {
        // AccountDeletionSheet.swift ("Erase Catbird Cloud & Local Data") + residual push/log records via hi@catbird.blue.
        id: 'server-data',
        question: 'How do I erase or request deletion of data Catbird’s servers hold?',
        answer: `<p>Your public posts, follows, likes, Circles, and Labyrinth encrypted backups live on your account server, and your Bluesky direct messages live with Bluesky’s chat service.</p><p>To erase your Catbird encrypted chat cloud state, revoke your Catbird sign-in session, and wipe local databases and drafts without deleting your hosted Bluesky account, go to Settings, then Account, tap Delete Account, and choose Erase Catbird Cloud &amp; Local Data. Because notification registration rows, Circle AppView metadata, logs, and server snapshots have separate retention rules, you can also email <a href="mailto:hi@catbird.blue">hi@catbird.blue</a> or ${contactLine} from the account involved to request removal of remaining Catbird-held server records. See the <a href="/privacy">privacy policy</a> for details.</p>`,
      },
    ],
  },
  {
    id: 'chat-and-spaces',
    title: 'Encrypted chat, backups and Circles',
    items: [
      {
        // catbird-mls (OpenMLS 0.10, 0x0010 ML-KEM-768 + X25519); MLSChatSettingsView.swift.
        id: 'encrypted-vs-dm',
        question: 'What’s the difference between Bluesky direct messages and Encrypted Chat?',
        answer: `<p>Bluesky direct messages use Bluesky’s standard one-to-one chat service, so you can message anyone on Bluesky across apps. Encrypted Chat uses IETF Messaging Layer Security (MLS) with hybrid post-quantum encryption (ML-KEM-768 and X25519) for one-to-one and group conversations, encrypted photo and audio attachments, and group invite links—so neither Catbird nor your account server can read your messages.</p><p>You can choose who can send you encrypted chat requests or turn Encrypted Chat off per account in Settings, then Chat, then Encrypted Chat.</p>`,
      },
      {
        // website/src/pages/join.astro; invite-link.ts (hash fragment secret never sent to server).
        id: 'invite-links',
        question: 'How do encrypted group invite links work?',
        answer: `<p>Encrypted group invite links open at <a href="/join">catbird.blue/join</a> and keep the decryption key after the <code>#</code> in the link. Browsers never send that fragment to <code>catbird.blue</code>, so group previews are decrypted locally on your device.</p><p>Group admins can set an invite link to open join, require admin approval, or restrict it to specific invited accounts, set an expiration date or maximum number of uses, and revoke a link at any time.</p>`,
      },
      {
        // Features/MLSChat/LabyrinthSettingsAndRestoreView.swift (40-char code, Passkey PRF, 6-digit OTC, Revoke).
        id: 'labyrinth-backups',
        question: 'How do Labyrinth encrypted chat backups and device recovery work?',
        answer: `<p>When Encrypted Chat is enabled, Labyrinth automatically backs up your encrypted message history to your personal AT Protocol Space so no server can read it. In Settings, then Chat, then Encrypted Chat, tap Labyrinth Backup &amp; Recovery to generate a 40-character recovery code, link a Passkey PRF recovery key, pair another device directly with a 6-digit post-quantum code, or revoke a device you no longer control.</p><p>Because backups are end-to-end encrypted, Catbird cannot unlock them for you. Save a recovery code or passkey if you want to restore your history after losing all of your enrolled devices.</p>`,
      },
      {
        // Features/Circles/Views/CirclesFeedView.swift, CreateCircleView.swift, CircleManagementViewModel.swift.
        id: 'circles-and-spaces',
        question: 'What are Circles, and what if my server doesn’t support AT Protocol Spaces?',
        answer: `<p>Circles let you share private posts with up to 150 chosen people from the Circles tile in your feeds drawer. Posts live in an AT Protocol Space on your own server and are end-to-end encrypted by default when you and your Circle’s members have encrypted features turned on.</p><p>Encrypted Chat, Labyrinth backups, and Circles require an account server that supports AT Protocol Spaces, including <a href="https://bsky.app">bsky.app</a> (<code>bsky.social</code>). If your account is hosted on a server that hasn’t added Spaces yet, those features stay unavailable for that account while your timelines, posting, and standard Bluesky direct messages work normally.</p>`,
      },
    ],
  },
  {
    id: 'safety',
    title: 'Safety and content',
    items: [
      {
        // PostView.swift, UnifiedProfileView.swift, ReportFormView.swift, ModerationSettingsView.swift,
        // CircleReportView.swift, CommunityStandardsAgreementView.swift (24h ID-only review for E2EE/Circles).
        id: 'report-block-mute',
        question: 'How do I report, block or mute someone?',
        answer: `<p>Open a post’s menu to choose Report Post, Mute User, Block User or Mute Thread. On someone’s profile, the More button has Report User, Mute User and Block User. You can also report feeds and labelers, and choose whether Bluesky’s moderation service or another subscribed labeler receives the report.</p><p>Reports inside Encrypted Chat and Circles go to Catbird with account, conversation or Circle identifiers and timestamps—never message or post content—and are reviewed within 24 hours. To review your muted words and tags, muted accounts and blocked accounts, go to Settings, then Moderation.</p>`,
      },
      {
        // Features/Tiles/Views/TileCardView.swift, TileWebView.swift, Services/TileSecurityPolicy.swift.
        id: 'web-tiles',
        question: 'How do Web Tiles work, and are they sandboxed?',
        answer: `<p>Web Tiles are interactive mini-apps embedded in AT Protocol posts and messages. Catbird shows each tile as a static preview card first, so nothing runs while you scroll.</p><p>When you tap to load a tile, it runs inside an isolated web sandbox without access to your sign-in session, cookies, or device location.</p>`,
      },
      {
        // ModerationSettingsView.swift (toggle can only be turned off in Catbird).
        id: 'adult-content',
        question: 'Why can’t I turn on adult content in Catbird?',
        answer: `<p>Catbird can’t turn adult content on. You can turn it on in Bluesky’s web app: sign in at <a href="https://bsky.app">bsky.app</a> in a web browser and turn it on in its moderation settings. The setting belongs to your account, so Catbird follows it.</p><p>You can turn adult content off in Catbird at any time, in Settings, then Moderation.</p>`,
      },
    ],
  },
  {
    id: 'ask-catbird',
    title: 'Ask Catbird',
    items: [
      {
        // BlueskyIntelligenceAgent.swift (FoundationModels, iOS 26); CopilotContracts.swift.
        id: 'ask-catbird-requirements',
        question: 'What does Ask Catbird need?',
        answer: `<p>Ask Catbird uses Apple Intelligence and runs on your device. It needs iOS 26 or iPadOS 26 or later, a device that supports Apple Intelligence, and Apple Intelligence turned on in the Settings app. On other devices you may still see Ask Catbird in menus, but it can’t answer.</p><p>Ask Catbird can suggest actions, like following someone or drafting a reply. Nothing happens until you confirm.</p>`,
      },
    ],
  },
  {
    id: 'problems',
    title: 'Problems and feedback',
    items: [
      {
        // TestFlight's built-in feedback; github.com/joshlacal/Catbird has issues enabled.
        id: 'report-bug',
        question: 'How do I report a bug?',
        answer: `<p>If you’re testing Catbird through TestFlight, the quickest way is TestFlight’s feedback. Take a screenshot in Catbird and choose Share Beta Feedback, or open the TestFlight app, choose Catbird and tap Send Beta Feedback.</p><p>You can also <a href="${githubIssues}">open an issue on GitHub</a>, where Catbird’s source code is published. Issues there are public, so leave out anything private. Or ${contactLine}.</p>`,
      },
    ],
  },
];

/** Plain text for JSON-LD: strips tags, decodes the few entities used above. */
export function plainText(html: string): string {
  return html
    .replace(/<\/p>\s*<p>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

export function faqJsonLd(groups: FaqGroup[] = FAQ) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: groups.flatMap((g) =>
      g.items.map((item) => ({
        '@type': 'Question',
        name: item.question,
        acceptedAnswer: { '@type': 'Answer', text: plainText(item.answer) },
      })),
    ),
  };
}
