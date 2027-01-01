# Zest

Track protein, saturated fat, soluble fiber and energy on iPhone. Log food from text or photos in the main chat using your ChatGPT plan. Review daily, weekly and monthly trends. Estimates are approximate. Zest flags incomplete soluble fiber totals.

## Link your personal server

**Hosting eligibility is uncertain.** OpenAI documents [self-hosted virtual machines](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms) and directs providers of remotely hosted apps to an [interest form](https://openai.com/form/sign-in-with-chatgpt-interest/). The [open-source guide](https://developers.openai.com/siwc/token-sharing-open-source) leaves managed Railway containers unconfirmed, even if requests succeed. Use only a single-owner installation you control.

1. Open the website in Safari on iPhone. Choose **Share → Add to Home Screen**, open the new icon and enter your private Zest code. Save the code in a password manager.
2. Open **Zest Link.app** on your Mac. Verify the address against your Railway dashboard, enter the same code and choose **Check my service**.
3. Choose **Continue with ChatGPT**. Complete a fresh sign-in on that Mac and approve **Use your ChatGPT plan** if offered. To stay within your allowance, disable extra credits for apps in [ChatGPT usage settings](https://chatgpt.com/settings/usage).
4. Approve **Link my private service** to transfer your renewable session. The server checks your model catalog before saving. After confirmation, quit Zest Link. Your Mac can sleep.
5. On iPhone, check **Settings → ChatGPT plan**. Try “How much protein is in 40 g oats and one banana?” and tap the up arrow. Questions give answers. Meal descriptions save automatically.

The server renews access on demand. Settings shows the last successful renewal once one occurs. After about 30 days without a refresh you may need to link again. Chat needs an active connection to add or change foods. Saved meals remain available to view offline. There is no paid API fallback.

## Diary chat

Select a date, then send a message or a meal photo. The personal Railway deployment streams Markdown replies. Examples include “Log yogurt and blueberries for breakfast”, “Actually it was 100 g of yogurt”, “Set its protein to 12 g, remove the berries and add a banana to lunch” and “How much more protein would meet my goal?” Informational questions should leave your log unchanged. For a photo you only want to ask about, include your question. A photo of a meal sent alone means to log it.

Clear requests apply automatically in a single batch of up to 30 changes to the selected date. A day can contain up to 100 entries for chat. Edits can change portions, meal types or individual nutrients. Check your log because AI can misinterpret a request. **Undo** reverses the latest batch while this chat is open and the day still matches. A deleted photo may be held in memory for Undo. A new chat, a different date or a reload clears the conversation and Undo. The meal log is read-only. Tap a food to see its nutrients. To change a meal, send a message in the main chat.

Send corrections or extra details while Zest is thinking or replying. Zest cancels the unfinished attempt and sends the pending messages together, with the latest correction taking precedence. Each attempt may count toward plan usage. You can send up to 12 messages of 700 characters each and one photo before the reply finishes. Only the latest completed reply can change your diary.

Activity icons respond to reasoning and web search events from OpenAI. When OpenAI provides a public reasoning summary, it streams above the reply. Tap the excerpt to expand it after the answer starts. No summary appears when the stream omits one. Stopping a reply or losing the connection before completion leaves the diary unchanged. A single message returns to the empty input box. For multiple messages or if you already have a draft, tap **Retry** to resend the pending messages together.

Zest uses the selected day's foods, your goals and up to six recent exchanges in the same tab. Linking your plan does not give Zest access to ChatGPT memory or past ChatGPT conversations. Include any relevant details from other chats when you send your message.

Each chat request uses GPT-6.3 Astra with max reasoning, web search and your ChatGPT plan. Search must complete before a result can be saved. Links come from search results when available. Zest reports an error if a required capability is unavailable. The older single-meal connection test uses a separate request.

Use the same text and photo you would give ChatGPT. Mention portion size and preparation. The model prioritizes nutrition labels and food composition tables, and can estimate soluble fiber from a closely matched food. For adzuki, the reference rows are 04002, 04004 and 04006 in the [MEXT table](https://www.mext.go.jp/en/policy/science_technology/policy/title01/detail01/sdetail01/1385122.htm). Unsupported soluble fiber remains unknown. Keep the app open while it works. The wait limit is 4 minutes 45 seconds. An interrupted request may still count toward plan usage.

## Private backup

Open **Settings → Private backup** on each device and wait for **Up to date**. Existing local entries sync when you open the updated app. Check this status before moving devices. Use **Sync now** to retry. Adding and editing foods requires a connection. The app merges independent changes by entry ID. If conflicting changes need a decision, export the local diary first and choose which copy to keep.

Logged foods, portions, dates, meal types, nutrition and goals sync to an encrypted SQLite snapshot on the private volume. When a message with a photo adds foods, the phone compresses the photo and the server encrypts it and stores it once in the private object bucket. Tap the logged food to view its saved photo. To unlink a photo, tell chat which food or meal it belongs to, for example “Remove the photo from my lunch and keep the food.” Removing the last reference schedules deletion.

## Privacy and recovery

- The phone keeps an offline diary, a sync baseline and pending photo uploads. Safari and the installed app can have separate offline data. Export before clearing any website data. A JSON export has entries, goals and image IDs. Photo bytes live separately. Sync mirrors deletions, so keep independent exports.
- The service decrypts diary data for authenticated devices. Anyone with your code or a signed-in browser can access it. Server administrators can access the encryption keys. Protect all three. Railway storage contains encrypted data and opaque IDs. Keep the volume, private bucket and keys together when moving the service.
- Each message sends the text, attached image, up to six recent exchanges, selected day's foods and portions, photo presence, nutrition values, goals and dates through Railway to OpenAI with `store: false`. Existing photo files and diary IDs stay out of the model context. Web searches may send food-related terms to search providers. Provider policies apply. The chat transcript, search links and images from answer-only turns stay out of the diary. Temporary diagnostics contain codes, stages, timing and model settings.
- After consent, Zest Link transfers fresh access and refresh tokens over HTTPS. The server encrypts them on disk. Admins could access them. Anyone with your code could use your plan. Disable preview deployments and body logging. Keep Railway private.
- To switch accounts or revoke access, select **Settings → ChatGPT plan → Disconnect ChatGPT**. If revocation is uncertain, the server is lost, or secrets leak, disconnect Zest in **ChatGPT → Settings → Security and login → Sign in with ChatGPT**. Rotate exposed secrets. Preserve the volume, key and host ID across redeploys. If the key is lost, revoke access and start fresh.

## Deploy your own copy

1. Use the Dockerfile and `railway.json` with one service, one replica and one private persistent volume mounted at `/data`. The service needs write access. Route a generated Railway domain to port `3000` and use `/healthz` for health checks.
2. With Node 24, run `node deploy/railway/generate.mjs /absolute/private/path/outside/repo` in a private terminal. It writes the owner code to a new file. Set the three printed values as private Railway variables. Set `PORT` to `3000` and `ZEST_DOMAIN` to the exact hostname without a scheme or path.
3. Set `ZEST_DIRECT_HOST_ID` once to a unique lowercase UUIDv4 prefixed with `urn:uuid:`. Keep any existing server host ID. It must differ from the Mac’s. Set `ZEST_VAULT_KEY` to 32 independently generated random bytes encoded as 64 lowercase hex characters. Keep the key outside the volume. Never commit credentials, private configuration or personalized builds.
4. For private sync create one Railway storage bucket in your environment. Set a separate random 32-byte key in lowercase hexadecimal as `ZEST_DIARY_KEY`. Use the bucket connection details to set `ZEST_PHOTO_BUCKET` to the actual S3 bucket name, `ZEST_PHOTO_ENDPOINT` to `https://t3.storageapi.dev` and `ZEST_PHOTO_REGION` to `auto`. Reference the bucket’s `ACCESS_KEY_ID` and `SECRET_ACCESS_KEY` variables from the service as `ZEST_PHOTO_ACCESS_KEY_ID` and `ZEST_PHOTO_SECRET_ACCESS_KEY`. Never expose the credentials in the web client. The server checks read access at startup using the virtual-host endpoint.
5. Monitor [Railway usage and free limits](https://docs.railway.com/pricing/free-plan). The trial ends after 30 days or when its allowance runs out. You may need to select Free and redeploy. Services can sleep when idle and stop when free credits run out.

**Legacy modes** are available only without vault mode. The current web interface requires the renewable Railway connection. The legacy Zest Connect relay supports older clients. The separate Zest Railway Test app and `/direct` page run a single temporary breakfast check. Finish and revoke on the Mac. Neither mode supplies a session to Zest Link.

## Develop

Run local tests with Node 24 and simulated credentials.

```sh
npm ci --prefix deploy/railway --ignore-scripts --omit=dev
node --test deploy/railway/*.test.mjs plan-check/*.test.mjs plan-check/mac/*.test.mjs
```

For a universal Mac build on Linux x86-64, install `@oven/bun-linux-x64`, `@oven/bun-darwin-x64` and `@oven/bun-darwin-aarch64` at version 1.5.0 in a fresh tools directory using npm with `--force --ignore-scripts`. Add [Bun’s license](https://github.com/oven-sh/bun/blob/bun-v1.5.0/LICENSE.md) as `BUN-LICENSE.md` and [apple-codesign 0.29.0](https://github.com/indygreg/apple-platform-rs/releases/tag/apple-codesign%2F0.29.0) as `rcodesign`. The required third argument is your exact HTTPS Railway origin without a trailing slash. Set `ZEST_ORIGIN` locally.

```sh
bash plan-check/mac/build-link.sh /absolute/tools /absolute/new.zip "$ZEST_ORIGIN"
```

The build is ad hoc signed and lacks Apple notarization. Keep macOS protections enabled. See the [MIT license](LICENSE), bundled icon and font notices, [food sources](FOOD_DATA.md) and [Bun runtime sources](https://github.com/oven-sh/bun/tree/bun-v1.5.0).
