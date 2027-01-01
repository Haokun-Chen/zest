# Zest

Track protein, saturated fat, soluble fiber and energy on iPhone. Log manually or estimate from text or photos using your ChatGPT plan. Review daily, weekly and monthly trends. Estimates are approximate. Zest flags incomplete soluble fiber totals.

## Link your personal server

**Hosting eligibility is uncertain.** OpenAI documents [self-hosted virtual machines](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms) and directs providers of remotely hosted apps to an [interest form](https://openai.com/form/sign-in-with-chatgpt-interest/). The [open-source guide](https://developers.openai.com/siwc/token-sharing-open-source) leaves managed Railway containers unconfirmed, even if requests succeed. Use only a single-owner installation you control.

1. Open the website in Safari on iPhone. Choose **Share → Add to Home Screen**, open the new icon and enter your private Zest code. Save the code in a password manager.
2. Open **Zest Link.app** on your Mac. Verify the address against your Railway dashboard, enter the same code and choose **Check my service**.
3. Choose **Continue with ChatGPT**. Complete a fresh sign-in on that Mac and approve **Use your ChatGPT plan** if offered. To stay within your allowance, disable extra credits for apps in [ChatGPT usage settings](https://chatgpt.com/settings/usage).
4. Approve **Link my private service** to transfer your renewable session. The server checks your model catalog before saving. After confirmation, quit Zest Link. Your Mac can sleep.
5. On iPhone, check **Settings → ChatGPT plan**. Enter “40 g oats and one banana” and tap **Estimate**. Review portions and nutrients before saving. Test photos separately.

The server renews access on demand. Settings shows the last successful renewal once one occurs. After about 30 days without a refresh you may need to link again. Estimates stop if access fails. Manual logging still works. There is no paid API fallback.

## Privacy and recovery

- The diary stays on your device. Safari and the installed app may store separate histories. Export before moving or clearing website data. Protect your phone and readable backups.
- Submitted meals pass through Railway to OpenAI with `store: false`. Provider policies apply. Zest’s temporary diagnostics contain codes, stages, timing and model names.
- After consent, Zest Link transfers fresh access and refresh tokens over HTTPS. The server encrypts them on disk. Admins could access them. Anyone with your code could use your plan. Disable preview deployments and body logging. Keep Railway private.
- To switch accounts or revoke access, select **Settings → ChatGPT plan → Disconnect ChatGPT**. If revocation is uncertain, the server is lost, or secrets leak, disconnect Zest in **ChatGPT → Settings → Security and login → Sign in with ChatGPT**. Rotate exposed secrets. Preserve the volume, key and host ID across redeploys. If the key is lost, revoke access and start fresh.

## Deploy your own copy

1. Use the Dockerfile and `railway.json` with one service, one replica and one private persistent volume mounted at `/data`. The service needs write access. Route a generated Railway domain to port `3000` and use `/healthz` for health checks.
2. With Node 24, run `node deploy/railway/generate.mjs /absolute/private/path/outside/repo` in a private terminal. It writes the owner code to a new file. Set the three printed values as private Railway variables. Set `PORT` to `3000` and `ZEST_DOMAIN` to the exact hostname without a scheme or path.
3. Set `ZEST_DIRECT_HOST_ID` once to a unique lowercase UUIDv4 prefixed with `urn:uuid:`. Keep any existing server host ID. It must differ from the Mac’s. Set `ZEST_VAULT_KEY` to 32 independently generated random bytes encoded as 64 lowercase hex characters. Keep the key outside the volume. Never commit credentials, private configuration or personalized builds.
4. Monitor [Railway usage and free limits](https://docs.railway.com/pricing/free-plan). The trial ends after 30 days or when its allowance runs out. You may need to select Free and redeploy. Services can sleep when idle and stop when free credits run out.

**Legacy modes** are available only without vault mode. Zest Connect keeps credentials on the Mac and requires it to stay awake for estimates. The separate Zest Railway Test app and `/direct` page run a single temporary breakfast check. Finish and revoke on the Mac. Neither mode supplies a session to Zest Link.

## Develop

Run local tests with Node 24 and simulated credentials.

```sh
node --test deploy/railway/*.test.mjs plan-check/*.test.mjs plan-check/mac/*.test.mjs
```

For a universal Mac build on Linux x86-64, install `@oven/bun-linux-x64`, `@oven/bun-darwin-x64` and `@oven/bun-darwin-aarch64` at version 1.5.0 in a fresh tools directory using npm with `--force --ignore-scripts`. Add [Bun’s license](https://github.com/oven-sh/bun/blob/bun-v1.5.0/LICENSE.md) as `BUN-LICENSE.md` and [apple-codesign 0.29.0](https://github.com/indygreg/apple-platform-rs/releases/tag/apple-codesign%2F0.29.0) as `rcodesign`. The required third argument is your exact HTTPS Railway origin without a trailing slash. Set `ZEST_ORIGIN` locally.

```sh
bash plan-check/mac/build-link.sh /absolute/tools /absolute/new.zip "$ZEST_ORIGIN"
```

The build is ad hoc signed and lacks Apple notarization. Keep macOS protections enabled. See the [MIT license](LICENSE), bundled icon and font notices, [food sources](FOOD_DATA.md) and [Bun runtime sources](https://github.com/oven-sh/bun/tree/bun-v1.5.0).
