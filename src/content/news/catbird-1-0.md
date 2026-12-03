---
title: Introducing Catbird 1.0
date: 2026-12-02
summary: Catbird 1.0 brings native Bluesky timelines, post-quantum encrypted chat, Labyrinth backups, private Circles on AT Protocol Spaces, and sandboxed Web Tiles to iPhone and iPad.
tags: [release, announcement]
version: "1.0"
draft: true
---

Catbird 1.0 is our first full release for iPhone and iPad: a native [Bluesky](https://bsky.app) client built around fast timelines, clear conversations, and private spaces powered by [AT Protocol Spaces](https://atproto.com/blog/the-spaces-public-beta-is-now-live).

Everything in the public social graph works with your existing Bluesky or AT Protocol account, and accounts on servers with Spaces support gain end-to-end encrypted group chat, zero-knowledge message backups, and private Circles.

## Feeds, threads and Web Tiles

Your home timeline, custom feeds, lists, hashtag feeds, bookmarks, and Circles live together in one feeds drawer, shown as a grid or a list.

- **Feeds-first onboarding:** new accounts start with a 3-step setup built around topic feeds you pick from the community catalog, optional starter accounts with inline post previews, and pace/repost controls.

- **Synced and local feed filters:** post visibility rules (replies, reposts, quote posts, replies to people you don’t follow, and minimum reply likes) sync with your Bluesky preferences, alongside local device filters for post types, link posts, repeated parent posts, reading languages, and Originals-Only Accounts that hide reposts from prolific reposters while keeping their own posts.
- **Readable conversations:** switch between indented tree threads and linear threads, translate posts with Apple’s on-device Translation framework, and watch video in picture in picture.
- **Sandboxed Web Tiles:** interactive AT Protocol Web Tiles in feeds, quote posts, and chat render as lightweight static preview cards while you scroll and launch inside an isolated custom-scheme web sandbox only when you tap to load them.

## Writing and synced drafts

The composer handles single posts and multi-post threads in one sheet, with up to 10 photos (including a crop editor), video with subtitle captions, GIF search, content labels, and reply or quote controls.

- **Draft sync and recovery:** saved drafts stay recoverable on your device and can optionally sync text, replies, quotes, and threads with your Bluesky account across devices, while an outbox retries posts that fail to send.
- **Built-in alt text tools:** Select Text from Image pulls text out of photos on every supported iOS version, Generate Alt Text can draft a starting description on iOS 26 with Apple Intelligence, and an optional setting can require alt text before you post.

## Post-quantum encrypted chat

Alongside standard one-to-one Bluesky direct messages, Catbird 1.0 includes end-to-end encrypted one-to-one and group chat built on IETF Messaging Layer Security (MLS).

- **Hybrid post-quantum security:** conversations use cipher suite `0x0010` (`ML-KEM-768` combined with `X25519`, `AES-128-GCM`, `SHA-256`, and `Ed25519`), giving each enrolled iPhone or iPad its own cryptographic leaf key stored in a local encrypted database.
- **Rich group messaging:** send replies, reactions, edits, message deletions, and encrypted photo and audio attachments stored in AT Protocol Spaces.
- **Private group invite links:** shareable links at [`catbird.blue/join`](/join) support open join, admin approval, or invited-accounts-only access, with optional expiration dates, use limits, and instant revocation. The invite decryption key stays after `#` in the URL fragment, so your browser decrypts the group preview locally without sending the secret to `catbird.blue`.
- **Private push alerts:** Direct Message Push Alerts cover standard Bluesky chats, while Encrypted Message Push Alerts use sealed wakes decrypted on your device, with a switch to hide message text on the Lock Screen.

## Labyrinth backups and device recovery

End-to-end encrypted chat shouldn’t mean losing your history every time you upgrade your phone. Labyrinth backs up your encrypted message archive automatically to your personal AT Protocol Space using hybrid post-quantum encryption and PADMÉ size padding, so neither Catbird nor your account server can read your messages.

In `Settings > Chat > Encrypted Chat > Labyrinth Backup & Recovery`, you can:

- Generate a **40-character recovery code** or register a **Passkey PRF** recovery key to restore your history if you lose all of your devices.
- Pair another iPhone or iPad directly with a **6-digit post-quantum code** (`CPace` + ephemeral `ML-KEM-768`).
- Inspect authorized devices and **revoke** a lost device, rotating keys across your groups and backup archive.

## Private Circles on AT Protocol Spaces

Circles let you share posts with a smaller, named group of up to 150 people directly from the Circles tile in your feeds drawer or from the composer’s audience picker.

Circles live in an AT Protocol Space on your own server and are end-to-end encrypted by default when you and your members have encrypted features turned on. Circle owners can choose whether newly added members receive earlier posts, upgrade plaintext Circles to encryption, or rotate a Circle’s key manually.

## Designed for iPhone, iPad and accessibility

Catbird runs natively on iPhone and iPad with iOS 18 or iPadOS 18 and later, adopting Liquid Glass on iOS 26 alongside Light, Dim, and True Black themes, seven accent colors, four font families, Dynamic Type limits, and 11 dedicated [accessibility settings](/accessibility). On iOS 26 devices with Apple Intelligence enabled, **Ask Catbird** can answer questions about posts, threads, profiles, feeds, and trending topics completely on-device—never acting until you confirm.

Browse the full [features list](/features), check [support and FAQs](/support), inspect the source code on [GitHub](https://github.com/joshlacal/Catbird), or follow [@catbird.blue](https://bsky.app/profile/catbird.blue) on Bluesky for updates.
