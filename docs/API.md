# DSK SMS GATEWAY API

All production API traffic must use HTTPS. There is no unauthenticated message-send endpoint. Do not put an app API key or device secret in a browser or mobile client bundle.

## Application authentication

Each authorized DSK application uses a unique owner-created key:

```http
Authorization: Bearer dsk_<secret>
Idempotency-Key: <stable-unique-request-id>
Content-Type: application/json
```

The owner console reveals a key only once. The database stores its SHA-256 hash. Revoke a key from **API Keys** if it is exposed.

### `POST /v1/messages`

```json
{
  "to": "+14155550123",
  "message": "Your DSK verification code is 123456",
  "client_reference": "DSK-001"
}
```

Successful enqueue response (`202`):

```json
{
  "success": true,
  "message_id": "uuid",
  "status": "queued"
}
```

The destination must be E.164 and on the owner-managed allowlist. A repeated key and idempotency value returns the original message rather than enqueuing a second SMS. Use the same idempotency value when retrying an HTTP request whose response was lost. Requests without that header are rejected.

The default guardrails are 480 characters, 20 messages per API key per UTC day, 50 total messages per UTC day, and 5 API requests per minute per key. Limits are configurable in `wrangler.toml`, within the owner's deployment policy.

### `GET /v1/messages/{id}`

Returns the calling key's message status. Keys cannot view another application's records.

### `GET /v1/messages`

Returns the calling key's recent messages. Optional query parameters: `limit` (1–100) and `status` (`queued`, `processing`, `submitted`, `delivered`, `failed`).

## Device endpoints

`POST /device/pair` exchanges a one-use, ten-minute owner-generated pairing code for a device ID and device secret. The secret is returned once and is stored hashed in D1. Android encrypts it with an AES key held by Android Keystore.

`GET /device/next` uses the device's bearer secret to atomically claim one queued message. A claimed message is **not automatically requeued** if the phone disappears: its submission may have reached the carrier, so replaying it could send a duplicate. Resolve abandoned `processing` records manually before any deliberate resend.

`POST /device/result` accepts:

```json
{ "message_id": "uuid", "result": "submitted" }
{ "message_id": "uuid", "result": "delivered" }
{ "message_id": "uuid", "result": "failed", "error_code": "NO_SERVICE", "error_message": "..." }
```

`submitted` means Android's SMS send-result broadcast confirmed submission to telephony. It does **not** mean recipient delivery. Only a later Android/carrier delivery report can set `delivered`; where delivery reports are unsupported, the status remains `submitted`. A failed Android send result or detected delivery failure sets `failed`.

The authenticated device-only `GET /device/summary` supplies the phone's overview, recent records and current allowlist for the app UI.

## Owner endpoints

Every `/admin/*` endpoint requires a valid Cloudflare Access JWT assertion for the configured application **and** a matching `OWNER_EMAIL` Worker secret.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/admin/overview` | Status totals, today count, connected phone, latest activity |
| `GET`, `POST` | `/admin/keys` | List keys; create a key (secret returned once) |
| `POST` | `/admin/keys/{id}/revoke` | Revoke application key |
| `GET` | `/admin/devices` | List paired phones |
| `POST` | `/admin/devices/pairing` | Create one-use ten-minute pairing code |
| `POST` | `/admin/devices/{id}/revoke` | Revoke phone credential |
| `GET`, `POST`, `DELETE` | `/admin/allowlist` | Manage authorized E.164 destinations |
| `GET` | `/admin/messages` | Recent message logs |
| `GET` | `/admin/audit` | Owner and message lifecycle audit events |

`GET /health` checks the Worker and D1 binding and returns no credentials or message content.

Errors use JSON `{ "error": "machine_code", "message": "description" }`. Common statuses are `400` invalid input, `401` invalid credentials, `403` destination or owner policy denial, `404` not found, `409` invalid state transition, `429` rate/usage limit, and `503` backend dependency unavailable.
