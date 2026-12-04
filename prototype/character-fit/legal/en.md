<!-- doc: privacy -->
# Posa Privacy Policy

Version: 2026-11-22. Applies to Posa 2.84 (Android and desktop). Status: draft, pending legal review.

This policy explains what Posa collects, where it is stored, who it is shared with, how long it is kept, and how you control and delete it.
**Posa uses a bring-your-own-key model: the AI comes from the provider you choose. Posa never receives your key and does not keep your conversations on its own servers.**

## 1. What we collect

| Information | Where it is stored | When |
|---|---|---|
| Your posing text and the AI replies | **Device memory only**; gone when you close the page | Every conversation |
| The last few turns of context | Device memory; sent to the model as part of the request | Every conversation |
| Poses you save (skeleton snapshot and thumbnail) | Device localStorage (key posa.fit.static-poses.v1), up to 300 | When you tap Save |
| AI memory and identity | Device localStorage (posa.memory.v1, up to 200 items / posa.identity.v1) | When the AI records a preference |
| Interface preferences (language, permission level, web-search level, model, idle style, character) | Device localStorage | When you change settings |
| View zoom | Device sessionStorage (posa.zoom.stage-scale) | When you zoom |
| 3D character models you import | Device IndexedDB (posa.local-characters) | When you import a GLB |
| Files the AI writes itself | Device IndexedDB (posa-agent-fs) | When the AI uses a file tool |
| Test records (**only after you turn on "record test data"**) | Device localStorage (posa.test-records.v1, size-capped) and IndexedDB (posa-feedback-v3) | Once enabled |
| API key | Desktop: ~/.posa/agent-keys.json (AES-256-GCM ciphertext, master key protected by Windows DPAPI). Android: app-private storage (key in the system Keystore) | When you save a key |

> **Important:** the API key never enters the browser, never enters localStorage, never ships inside the app, and is never distributed with the build.

## 2. What leaves your device, and who receives it

Your browser **only talks to the local proxy on 127.0.0.1**; every external transfer is relayed by that local service. The browser never connects to an external domain directly.

| Recipient | What is sent | Purpose | When |
|---|---|---|---|
| The AI provider you select in Settings (DeepSeek, OpenAI, Anthropic, Gemini, xAI, Qwen, Kimi, minimax, Zhipu GLM, Mistral, Groq, OpenRouter and others) | Your posing text, recent context, current joint angles, pose candidates, your saved poses and AI memory entries | Understand your intent and produce an executable plan | After you agree in the prompt, on every AI turn |
| The same provider (visual check) | **Character screenshots** (renders of the avatar) | Let the AI look before judging | When "allow character screenshots for visual checks" is on |
| The same provider (when you attach a photo) | **The photo you uploaded** | Extract usable pose information from a reference photo | When you upload a photo in chat |
| DeepSeek (web search / page fetch) | The search phrase (up to 128 characters) and the URL to fetch | Search public pages, read a given page | When web search is set to automatic or you confirm each time |
| Provider model-list endpoints | Only the API key | Discover the available models | When you open Settings or switch provider |
| Providers (key validity probe) | The fixed string "ok" | Check whether the key is valid or out of credit | When you save a key or open Settings |

**Before the first send, Posa tells you the recipient, the content and the purpose separately, and lets you agree or refuse. If you refuse, no such request is sent, and the local pose library, your saved poses and pose editing keep working.**
You can withdraw consent at any time under Settings → Privacy. After withdrawal, no such request is sent.

## 3. Retention

- **On-device data**: kept until you delete it. Saved poses cap at 300, AI memory at 200 items, and test records have size caps; **test-record events in IndexedDB currently have no automatic expiry** (to be verified: whether to add one-click clearing and a retention period).
- **Data sent to providers**: how long it is kept and whether it is used for training follows **each provider own policy**. Posa makes no commitment and has not obtained written confirmation (to be verified: confirm with each provider and list the answers here).
- **Web search**: the phrase and URL are sent to DeepSeek search and fetch services, with the same caveat (to be verified).

## 4. Your choices

| What you want | Where |
|---|---|
| Stop sending character screenshots | Settings → Models & services → turn off "allow character screenshots for visual checks" |
| Turn web search off completely | Settings → Models & services → Web search → Off |
| Withdraw consent | Settings → Privacy → Withdraw consent |
| Clear AI memory | Settings → Privacy → Clear AI memory |
| Clear all local data | Settings → Privacy → Clear all local data |
| Delete one saved pose | Delete it from the saved-pose panel (undo is available) |
| Delete the API key | Settings → Models & services → Clear key |
| Use the app without AI | Simply do not agree; the photo library, saved poses, pose editing and PNG export all work offline |

## 5. Minors

The product is intended for adult users, and we do not knowingly collect personal information from minors.
(To be verified: the age threshold in applicable regions, the guardian-consent flow, and how age is confirmed.)

## 6. Changes and contact

If this policy changes, the effective date is shown in the app under Settings → Privacy.
(To be verified: the legal entity name, a contact address, region-specific contacts, and whether a data protection officer is appointed.)

<!-- doc: terms -->
# Posa Terms of Use

Version: 2026-11-22. Applies to Posa 2.84. Status: draft, pending legal review.

## 1. Important notice

**Generated poses are for photographic reference only; adjust them to your own physical condition and shooting environment.**

Posa produces **body pose parameters and suggestions**, not medical, rehabilitation or exercise guidance.
Always judge and adjust every pose against your own health, fatigue, the space you are in and the light around you;
stop immediately if you feel discomfort, pain or loss of balance, and follow the advice of a doctor, coach or on-site staff first.
You bear the consequences of copying a suggested pose exactly.

## 2. The service

Posa is an AI posing tool with a digital body: you describe the pose you want in plain language, the AI produces executable joint parameters, and the app renders a preview of the character on your device.
The current release includes a photography pose library (500 common poses in 10 categories), saving and restoring poses, pose editing, PNG export, plus optional web lookup and reference-photo analysis.

## 3. Your account and device

Posa currently uses the AI through **your own API key**: you enter a provider key, which the local service encrypts and stores; it never enters the browser and never ships inside the app.
Fees and responsibilities arising from your use of that provider are governed by your agreement with that provider.
(To be verified: whether an account system is required, whether there are paid plans, and any rules for minors accounts.)

## 4. Your content and licence

- The text you type, the photos you attach and the poses you save are **your content**.
- You grant Posa only what is **necessary to provide the feature you asked for** (for example, sending your text and joint parameters to the model provider you selected so it can produce a suggestion).
- Posa does not use your content for advertising, profiling, or sale to third parties, and does not transfer it beyond the destinations listed in the privacy policy.
- You can delete saved poses, clear memory and withdraw consent at any time.

## 5. Availability and changes

Posa is provided on an as-is, best-effort basis; we do not promise uninterrupted service or that a result suits a particular shoot.
AI-generated pose parameters can be inaccurate and need your own verification.
We may update features, model support or defaults; when the way data is handled changes, the privacy policy is updated and the effective date is shown in the app.

## 6. Disclaimer

To the extent permitted by law, Posa and its contributors are not liable for any direct or indirect loss arising from use of the service.
Nothing here excludes rights that local consumer law grants you.

## 7. Governing law and contact

(To be verified: the legal entity name, place of registration, governing law and jurisdiction, dispute resolution, contact address, and how policy changes are notified.)
