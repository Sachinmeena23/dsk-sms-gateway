# DSK SMS GATEWAY

Private owner-controlled SMS gateway. A Cloudflare Worker queues authorized requests, D1 stores their state, and a paired native Android app sends them with the phone's physical SIM using Android `SmsManager`. The responsive owner console manages application keys, devices, destinations, and logs.

**This is a source implementation, not a claim of production deployment or real-device verification.** No Android phone, SIM, carrier account, Cloudflare account, signing keystore, or Cloudflare Access tenant is available in this repository session. The hardware-dependent SMS test report is explicitly marked **NOT RUN**. Do not treat a successful web build or Android compilation as proof that a carrier sends or delivers a message.

## Components

- `android/` — Kotlin, Jetpack Compose, Android foreground polling service, explicit SIM selection, pairing, notification, send-result and optional delivery-report handling, Keystore-encrypted device credential.
- `worker/` — Cloudflare Worker REST API with owner-only admin routes, API/device authentication, rate limiting, idempotency, quotas, allowlist enforcement and status transitions.
- `migrations/` — D1 schema for application keys, devices, pairing codes, allowlist, messages, audit history and request throttling.
- `src/` — React/TypeScript responsive dark owner console. Protect the entire console hostname using Cloudflare Access; Worker admin API requests independently verify the Access JWT and exact `OWNER_EMAIL`.
- `.github/workflows/android-apk.yml` — Debug APK build on pushes/PRs; optional signed release artifact and Cloudflare Worker deployment when required GitHub Secrets exist.

No Twilio, paid SMS API, Firebase Phone Authentication, SMS provider, inbox/contact scraping, or SMS simulation is used.

## Important delivery semantics

`queued` means accepted by the gateway. `processing` means claimed by a phone. `submitted` is set only after Android's SMS sent-result broadcast confirms submission to telephony; it does not prove recipient delivery. `delivered` is set only after Android receives a positive delivery report. If the carrier/device does not provide one, the message remains `submitted`. Android or the carrier may reject or block sending; such send-result failures are reported as `failed` with the available error.

The phone does not retry a claimed SMS automatically after uncertain outcomes. If the phone disappears after a job is claimed, the record remains `processing`; blindly replaying it could send a duplicate. Android, battery settings, radio/network conditions, SIM/operator policy, permissions, and foreground-service limits can stop polling. Keep the notification visible and use this only for destinations you own or are authorized to contact.

## Local development and deployment

Prerequisites: Node.js 22.19+, npm, Java 17, Android SDK (for local APK builds), a Cloudflare account with Workers/D1/Access, a custom hostname, and an Android phone with a provisioned SIM.

1. Install web/Worker dependencies and configure D1:

   ```sh
   npm ci
   npx wrangler d1 create dsk-sms-gateway
   ```

   Put the returned database ID in `wrangler.toml`. Set `ALLOWED_ORIGINS` to the exact HTTPS console origin and configure a Workers custom domain/route for that hostname. Keep Worker deployments on HTTPS.

2. Configure Cloudflare Access for the console hostname. Create a self-hosted application, allow only the owner's email, and record its team domain and application audience. Set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in `wrangler.toml`. The Worker additionally requires the exact owner identity:

   ```sh
   npx wrangler secret put OWNER_EMAIL
   ```

   Enter the one authorized owner email. Do not expose the hostname before Access is configured. Even if a request bypasses the UI, `/admin/*` independently rejects missing/invalid Access JWTs.

3. Apply the D1 schema and deploy:

   ```sh
   npm run build
   npx wrangler d1 migrations apply dsk-sms-gateway --remote
   npx wrangler deploy
   ```

   Check `https://YOUR_HOST/health`. It should return `{"status":"ok","database":"ok"}`. Use the actual deployment hostname for the Android backend URL.

4. Open the protected console. Create an application key, add each permitted destination in E.164 format, and generate a one-use device pairing code. Install the Android APK, grant only the needed permissions, configure the HTTPS backend URL, and pair the device before turning the gateway on.

5. Add the same destination to the allowlist before using **Send Test SMS**. Android performs the actual local test send and reports its Android result; test messages are not simulated. Manual test sends are locally capped at three attempts per device day and one attempt per minute. The automatic gateway remains off until the owner confirms the enable dialog.

### GitHub Actions secrets

Add these only in GitHub **Settings → Secrets and variables → Actions**; never place them in source:

- `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` — optional release signing. The workflow always builds and uploads a debug APK; a signed release artifact is produced only when all four secrets exist.
- `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` — optional Worker deployment on pushes to `main`. The token should have the minimum Workers/D1 permissions required.
- `OWNER_EMAIL` — optional GitHub secret that the deployment workflow installs as a Worker secret. If omitted, set it manually with `npx wrangler secret put OWNER_EMAIL`.

Configure D1 ID, custom route, Access vars, and Cloudflare Access policy before enabling automatic deployment.

The Android workflow's debug artifact is for owner testing, not Play Store distribution. Google Play and some Android installers restrict `SEND_SMS`; the app requests permission transparently and reports Android's actual denial. Do not bypass OS, installer, operator, or carrier restrictions. If blocked, use the phone's manual SMS app.

## Android build and operation

```sh
gradle -p android assembleDebug
```

APK: `android/app/build/outputs/apk/debug/app-debug.apk`.

The app prompts for `SEND_SMS`, `READ_PHONE_STATE`, and (where applicable) notifications. Dual-SIM selection uses Android's exposed active subscription information; otherwise Android's default SMS SIM is selected. Long text is split using `SmsManager.divideMessage` and multipart send APIs. A foreground-service notification remains visible while the gateway runs. Reboot recovery is attempted only if the owner previously enabled the gateway and the device remains paired; Android may still prohibit automatic restart. Android Keystore encrypts the stored device ID/secret. API keys are never placed in the Android app.

## Integrating an authorized DSK application

Call the gateway from a trusted server component of the DSK application, not from a distributed browser/mobile bundle where its bearer key can be extracted. Use a unique owner-issued key per application:

```sh
curl -X POST "https://YOUR_HOST/v1/messages" \
  -H "Authorization: Bearer $DSK_SMS_API_KEY" \
  -H "Idempotency-Key: DSK-ORDER-018204" \
  -H "Content-Type: application/json" \
  -d '{"to":"+14155550123","message":"Your DSK verification code is 123456","client_reference":"DSK-001"}'
```

A `202` response means only that the request was queued. Poll `GET /v1/messages/{message_id}` for state; do not interpret `submitted` as delivered. Reuse an idempotency key only for retries of the same logical send. Full request/response and owner route details: [`docs/API.md`](docs/API.md).

## Validation and release checklist

- Automated source checks: `npm test`, `npm run build`, `npm run typecheck:worker`.
- Local D1 migration: `npm run db:local`.
- After Cloudflare setup: verify `/health`, invalid API key returns `401`, no idempotency header is rejected, unallowlisted number returns `403`, allowed request is `queued`, repeated key is not duplicated, phone polls one job, and reporting `submitted` does not set `delivered`.
- Verify configured app/global quotas and rate limiting using a staging D1 database and test destinations you control. Do not use a production number for load tests.
- Build the APK locally or download the GitHub Actions artifact. Install on the owner's phone and follow [`docs/DEVICE-TEST-REPORT.md`](docs/DEVICE-TEST-REPORT.md) before calling SMS support verified.
- Configure and verify Cloudflare Access before opening any owner console. Rotate/revoke exposed application keys and revoke lost device credentials.

## Security and privacy

No public registration or admin account system exists. Cloudflare Access is the login layer, and Worker admin routes verify signature, issuer, audience, expiry and exact owner email. API keys and device secrets are stored as SHA-256 hashes in D1; the plaintext key is revealed once. Android protects its device credential with Android Keystore. Outbound destinations must be explicitly allowlisted, app/global daily caps and per-key throttles are enforced, duplicate submissions are protected with idempotency keys, and administrative/message lifecycle events are audited. No inbox/contact content is collected.

Keep the D1 backup and Cloudflare account owner-controlled. The open-source repository itself contains no provisioned credentials. HTTPS, Cloudflare Access policy, secrets, database ID, hostname, GitHub Actions secrets, device, carrier permissions and destination authorization are deployment responsibilities.
