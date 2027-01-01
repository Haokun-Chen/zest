# Zest

Zest is a single-owner iPhone web diary with an optional open-source Mac companion. Track protein, saturated fat, energy and soluble fiber. Review day, week and month trends. Nutrient estimates are approximate, and unknown soluble fiber is marked as incomplete.

## Use your diary

1. Open your private website in iPhone Safari, use Share → Add to Home Screen and open the new icon. Enter the private Zest code. Keep it in a password manager. The website uses a 90-day secure cookie.
2. Use the food catalog or add foods manually. For AI estimates, open Zest Connect on your own Mac. Verify the address, enter the same code and choose **Continue with ChatGPT**. Approve **Use your ChatGPT plan** if available. Review your [usage settings](https://chatgpt.com/settings/usage) and disable extra credit use for apps if you want to stay within your plan. Confirm **Enable on this Mac**.
3. Leave the Mac awake and connected for estimates. On iPhone enter a description and/or choose a photo, tap **Estimate**, then check the suggested portions before you save. Estimates stop if the Mac or plan is unavailable. There is no API key fallback.

## Privacy and access

- Each browser stores its own diary. Safari and an installed web app may have separate storage. Export regularly in Settings. Exports contain readable personal information. Clearing website data or changing the app address can lose local history.
- The owner's Railway instance serves the app and relays submitted text, photos and estimates in memory over separate HTTPS connections. The service can see this content during processing. It keeps only bounded, short-lived diagnostic codes, stages, model names and timing. Hosting providers may keep network metadata.
- The Mac runs the local [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source) client and sends the selected meal to OpenAI with store disabled. OpenAI data policies apply. Plan eligibility, models and usage limits are controlled by OpenAI. For everyday estimates, credentials stay in protected files under ~/.zest-plan on the Mac. Disconnect in the companion or the connected diary to revoke. If revocation fails, use the ChatGPT security settings.
- Only operate an instance you control. The host and anyone with its admin access or the Zest code could use your plan while connected. Keep deployments and integrations private, disable preview deployments, and review code changes before deploying. A public source repository contains no personal installation data. Rotate the three server values together and re-pair if the code is exposed.
- The app checks the Zest code for network access. Secure the device itself to protect the offline diary and cached app. The Mac initiates the connection. No inbound Mac port, tunnel, public OAuth callback, or transfer of OpenAI tokens to Railway is needed.

## Optional direct Railway test

This experimental check only tests whether an owner-operated Railway instance can make one plan request. OpenAI describes a [self-hosted VM workflow](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms). Its [open-source guide](https://developers.openai.com/siwc/token-sharing-open-source) directs remotely hosted app providers to an interest form. Railway uses managed containers. Technical success does not establish eligibility for managed hosting, long-term renewal, or photo support.

If you control the deployment, the separate **Zest Railway Test** Mac app checks the exact service and asks you to complete a fresh local login. Approval is optional. If you approve, only the temporary access token and its expiry travel over HTTPS to your pinned service. Anyone who obtains that token could use the plan until it expires, normally within an hour. The Mac keeps the refresh credential in memory for revocation. No plan credentials are stored in Railway variables or on its disk.

Put the Mac to sleep after the ready screen. Open the site’s /direct page on your iPhone and tap **Estimate on Railway** within ten minutes. The server discards the waiting token when it starts the single estimate or the time runs out. It makes no automatic retries. A service restart or sleep may cancel the test. The page retains the fixed breakfast result in memory for up to 15 minutes. It never opens or changes your diary. Reopen the Mac and choose **Finish and revoke**. If cleanup is interrupted or unconfirmed, disconnect Zest under ChatGPT security settings.

The regular diary still uses the Mac relay. For a separate installation, enable this test only on your own service by setting ZEST_DIRECT_HOST_ID to a stable, newly generated opaque UUIDv4 prefixed with `urn:uuid:`. Keep this separate from the Mac installation ID. The Mac build command below uses `build-direct.sh` in place of `build-connect.sh` for the test and requires the exact HTTPS website origin as the third argument. Run the full test suite with `node --test deploy/railway/*.test.mjs plan-check/mac/*.test.mjs`.

## Deploy your own copy

Use one Railway service with one replica and a generated up.railway.app domain routing to port 3000. Use the Dockerfile in this repository. The health route is /healthz. Do not attach tracking, HTTP body logging, or third-party scripts.

With Node 24, run `node deploy/railway/generate.mjs /absolute/private/path/outside/repo` locally in a secure terminal. The command writes a new owner code file and prints the three secret environment variables to set privately for the service. Never commit them. Set ZEST_DOMAIN to the exact hostname with no scheme and PORT to 3000. Recreate the values together for each separate installation.

The web service has no storage volume. It can sleep when the companion is off. While the Mac waits for meals it makes periodic requests. Monitor resource usage and free limits at Railway. A trial may require switching to Free when it ends. Never upgrade unless intended.

## Develop

Use Node 24 and run `node --test deploy/railway/server.test.mjs plan-check/mac/companion.test.mjs`. Tests use mock credentials and local connections. Start the companion on macOS with `node plan-check/mac/start-companion.mjs`. The browser completing sign-in must be on the same Mac. Use the packaged Zest Connect app to avoid installing Node on macOS.

For a universal macOS build on Linux x86-64, use a fresh tools directory and install @oven/bun-linux-x64, @oven/bun-darwin-x64 and @oven/bun-darwin-aarch64 at version 1.5.0 with npm --force --ignore-scripts. Provide [Bun's license](https://github.com/oven-sh/bun/blob/bun-v1.5.0/LICENSE.md) as BUN-LICENSE.md and [apple-codesign 0.29.0](https://github.com/indygreg/apple-platform-rs/releases/tag/apple-codesign%2F0.29.0) as rcodesign in that directory. Run `bash plan-check/mac/build-connect.sh /absolute/tools /absolute/new.zip` with an optional third argument for the HTTPS Railway origin. The result is ad hoc signed and has no Apple notarization. Keep macOS protections enabled.

The app is MIT licensed. See the bundled license notices for icons and fonts, the [food source notes](FOOD_DATA.md), and the [Bun source and build instructions](https://github.com/oven-sh/bun/tree/bun-v1.5.0) for the bundled runtime.
