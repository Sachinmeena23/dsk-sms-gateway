import { HttpError, json, readJson } from "./http";
import {
  authenticateApiKey,
  authenticateDevice,
  authenticateOwner,
  enforceRateLimit,
  randomToken,
  sha256,
} from "./security";
import type { Env } from "./types";

const nowIso = () => new Date().toISOString();
const messageStatuses = ["queued", "processing", "submitted", "delivered", "failed"] as const;

function requiredString(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength) {
    throw new HttpError(400, "invalid_field", `${name} must be a non-empty string of at most ${maxLength} characters`);
  }
  return value.trim();
}

async function audit(env: Env, actor: string, action: string, details: object): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO audit_logs(id, actor, action, details, created_at) VALUES (?, ?, ?, ?, ?)",
  ).bind(crypto.randomUUID(), actor, action, JSON.stringify(details), nowIso()).run();
}

async function handlePublicApi(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (url.pathname === "/v1/messages" && request.method === "POST") {
    const apiKey = await authenticateApiKey(request, env);
    await enforceRateLimit(env, `api:${apiKey.id}`, Number(env.RATE_LIMIT_PER_MINUTE || 20));
    const idempotencyKey = request.headers.get("idempotency-key");
    if (!idempotencyKey || idempotencyKey.length > 128 || !/^[\x21-\x7e]+$/.test(idempotencyKey)) {
      throw new HttpError(400, "idempotency_key_required", "Provide a printable Idempotency-Key header (max 128 characters)");
    }
    const body = await readJson(request);
    const to = requiredString(body.to, "to", 20);
    const text = requiredString(body.message, "message", Number(env.MAX_MESSAGE_LENGTH || 480));
    if (!/^\+[1-9]\d{7,14}$/.test(to)) throw new HttpError(400, "invalid_destination", "Destination must be an E.164 number");
    if (text.trim().length === 0) throw new HttpError(400, "invalid_message", "Message cannot be blank");
    const clientReference = body.client_reference === undefined
      ? null
      : requiredString(body.client_reference, "client_reference", 128);

    const existing = await env.DB.prepare(
      "SELECT id, status FROM messages WHERE api_key_id = ? AND idempotency_key = ?",
    ).bind(apiKey.id, idempotencyKey).first<{ id: string; status: string }>();
    if (existing) return json({ success: true, message_id: existing.id, status: existing.status }, 200);

    const destination = await env.DB.prepare(
      "SELECT phone_number FROM allowed_destinations WHERE phone_number = ?",
    ).bind(to).first();
    if (!destination) throw new HttpError(403, "destination_not_allowed", "Destination is not on the owner-managed allowlist");

    const day = new Date().toISOString().slice(0, 10);
    const id = crypto.randomUUID();
    const timestamp = nowIso();
    try {
      await env.DB.prepare(`
        INSERT INTO messages(id, api_key_id, to_number, body, client_reference, idempotency_key, status, created_at, updated_at)
        SELECT ?, ?, ?, ?, ?, ?, 'queued', ?, ?
        WHERE (SELECT COUNT(*) FROM messages WHERE api_key_id = ? AND substr(created_at, 1, 10) = ?) < ?
          AND (SELECT COUNT(*) FROM messages WHERE substr(created_at, 1, 10) = ?) < ?
      `).bind(id, apiKey.id, to, text, clientReference, idempotencyKey, timestamp, timestamp,
        apiKey.id, day, apiKey.daily_limit, day, Number(env.GLOBAL_DAILY_LIMIT || 50)).run();
    } catch (error) {
      const duplicate = await env.DB.prepare(
        "SELECT id, status FROM messages WHERE api_key_id = ? AND idempotency_key = ?",
      ).bind(apiKey.id, idempotencyKey).first<{ id: string; status: string }>();
      if (duplicate) return json({ success: true, message_id: duplicate.id, status: duplicate.status }, 200);
      throw error;
    }
    const inserted = await env.DB.prepare("SELECT id FROM messages WHERE id = ?").bind(id).first();
    if (!inserted) {
      const appCount = await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM messages WHERE api_key_id = ? AND substr(created_at, 1, 10) = ?",
      ).bind(apiKey.id, day).first<{ count: number }>();
      if ((appCount?.count ?? 0) >= apiKey.daily_limit) {
        throw new HttpError(429, "app_daily_limit", "This API key has reached its daily SMS limit");
      }
      throw new HttpError(429, "global_daily_limit", "The gateway has reached its daily SMS limit");
    }
    await audit(env, `api:${apiKey.id}`, "message.queued", { message_id: id });
    return json({ success: true, message_id: id, status: "queued" }, 202);
  }

  if (url.pathname === "/v1/messages" && request.method === "GET") {
    const apiKey = await authenticateApiKey(request, env);
    await enforceRateLimit(env, `api:${apiKey.id}`, Number(env.RATE_LIMIT_PER_MINUTE || 5));
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 50), 1), 100);
    const status = url.searchParams.get("status");
    if (status && !messageStatuses.includes(status as typeof messageStatuses[number])) {
      throw new HttpError(400, "invalid_status", "Unknown message status");
    }
    const query = status
      ? 'SELECT id, to_number AS "to", client_reference, status, error_code, error_message, created_at, updated_at, submitted_at, delivered_at FROM messages WHERE api_key_id = ? AND status = ? ORDER BY created_at DESC LIMIT ?'
      : 'SELECT id, to_number AS "to", client_reference, status, error_code, error_message, created_at, updated_at, submitted_at, delivered_at FROM messages WHERE api_key_id = ? ORDER BY created_at DESC LIMIT ?';
    const result = status
      ? await env.DB.prepare(query).bind(apiKey.id, status, limit).all()
      : await env.DB.prepare(query).bind(apiKey.id, limit).all();
    return json({ messages: result.results });
  }

  const messageMatch = url.pathname.match(/^\/v1\/messages\/([0-9a-f-]{36})$/i);
  if (messageMatch && request.method === "GET") {
    const apiKey = await authenticateApiKey(request, env);
    await enforceRateLimit(env, `api:${apiKey.id}`, Number(env.RATE_LIMIT_PER_MINUTE || 5));
    const message = await env.DB.prepare(`
      SELECT id, to_number AS "to", client_reference, status, error_code, error_message,
        created_at, updated_at, submitted_at, delivered_at
      FROM messages WHERE id = ? AND api_key_id = ?
    `).bind(messageMatch[1], apiKey.id).first();
    if (!message) throw new HttpError(404, "not_found", "Message not found");
    return json({ message });
  }
  return null;
}

async function handleDevice(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (url.pathname === "/device/pair" && request.method === "POST") {
    const body = await readJson(request);
    const code = requiredString(body.pairing_code, "pairing_code", 80);
    const name = requiredString(body.device_name, "device_name", 80);
    const codeHash = await sha256(code);
    const pairing = await env.DB.prepare(
      "SELECT code_hash FROM pairing_codes WHERE code_hash = ? AND consumed_at IS NULL AND expires_at > ?",
    ).bind(codeHash, nowIso()).first();
    if (!pairing) throw new HttpError(401, "invalid_pairing_code", "Pairing code is invalid, expired, or already used");
    const consumed = await env.DB.prepare(
      "UPDATE pairing_codes SET consumed_at = ? WHERE code_hash = ? AND consumed_at IS NULL AND expires_at > ?",
    ).bind(nowIso(), codeHash, nowIso()).run();
    if (consumed.meta.changes !== 1) throw new HttpError(409, "pairing_code_used", "Pairing code was already consumed");
    const id = crypto.randomUUID();
    const secret = randomToken(32);
    await env.DB.prepare(
      "INSERT INTO devices(id, name, secret_hash, paired_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(id, name, await sha256(secret), nowIso(), nowIso()).run();
    await audit(env, `device:${id}`, "device.paired", { id, name });
    return json({ device_id: id, device_secret: secret, warning: "Store this secret securely; it is shown only once." }, 201);
  }

  if (url.pathname === "/device/next" && request.method === "GET") {
    const device = await authenticateDevice(request, env);
    await enforceRateLimit(env, `device:${device.id}`, 60);
    await env.DB.prepare("UPDATE devices SET last_seen_at = ? WHERE id = ?").bind(nowIso(), device.id).run();
    const pending = await env.DB.prepare(
      "SELECT id FROM messages WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1",
    ).first<{ id: string }>();
    if (!pending) return json({ message: null });
    const claimed = await env.DB.prepare(`
      UPDATE messages SET status = 'processing', device_id = ?, updated_at = ?
      WHERE id = ? AND status = 'queued'
      RETURNING id, to_number AS "to", body AS message, client_reference
    `).bind(device.id, nowIso(), pending.id).first();
    if (!claimed) return json({ message: null });
    await audit(env, `device:${device.id}`, "message.claimed", { message_id: pending.id });
    return json({ message: claimed });
  }

  if (url.pathname === "/device/summary" && request.method === "GET") {
    const device = await authenticateDevice(request, env);
    await env.DB.prepare("UPDATE devices SET last_seen_at = ? WHERE id = ?").bind(nowIso(), device.id).run();
    const [counts, allowlist, today, recent, info] = await Promise.all([
      env.DB.prepare("SELECT status, COUNT(*) AS count FROM messages WHERE device_id = ? OR status = 'queued' GROUP BY status").bind(device.id).all<{ status: string; count: number }>(),
      env.DB.prepare("SELECT phone_number FROM allowed_destinations ORDER BY phone_number").all<{ phone_number: string }>(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM messages WHERE substr(created_at, 1, 10) = ?")
        .bind(new Date().toISOString().slice(0, 10)).first<{ count: number }>(),
      env.DB.prepare("SELECT id, to_number AS 'to', status, error_code, error_message, created_at FROM messages WHERE device_id = ? ORDER BY created_at DESC LIMIT 50")
        .bind(device.id).all(),
      env.DB.prepare("SELECT name, last_seen_at FROM devices WHERE id = ?").bind(device.id).first(),
    ]);
    const totals = Object.fromEntries(messageStatuses.map((status) => [status, 0]));
    for (const row of counts.results ?? []) totals[row.status] = row.count;
    return json({ totals, today: today?.count ?? 0, device: info, allowlist: allowlist.results.map((row) => row.phone_number), messages: recent.results });
  }

  if (url.pathname === "/device/result" && request.method === "POST") {
    const device = await authenticateDevice(request, env);
    const body = await readJson(request);
    const messageId = requiredString(body.message_id, "message_id", 36);
    const result = requiredString(body.result, "result", 16);
    const row = await env.DB.prepare(
      "SELECT status FROM messages WHERE id = ? AND device_id = ?",
    ).bind(messageId, device.id).first<{ status: string }>();
    if (!row) throw new HttpError(404, "not_found", "Message is not assigned to this device");
    const errorCode = typeof body.error_code === "string" ? body.error_code.slice(0, 80) : null;
    const errorMessage = typeof body.error_message === "string" ? body.error_message.slice(0, 500) : null;
    const timestamp = nowIso();

    if (result === "submitted") {
      if (row.status === "submitted") return json({ success: true, status: "submitted" });
      if (row.status !== "processing") throw new HttpError(409, "invalid_transition", "Only a processing message can be marked submitted");
      const updated = await env.DB.prepare(
        "UPDATE messages SET status = 'submitted', submitted_at = ?, updated_at = ? WHERE id = ? AND device_id = ? AND status = 'processing'",
      ).bind(timestamp, timestamp, messageId, device.id).run();
      if (!updated.meta.changes) {
        const current = await env.DB.prepare("SELECT status FROM messages WHERE id = ? AND device_id = ?")
          .bind(messageId, device.id).first<{ status: string }>();
        if (current?.status !== "submitted") throw new HttpError(409, "invalid_transition", "Message status changed before submission was recorded");
        return json({ success: true, status: current.status });
      }
      await audit(env, `device:${device.id}`, "message.submitted", { message_id: messageId });
      return json({ success: true, status: "submitted" });
    }
    if (result === "delivered") {
      if (row.status === "delivered") return json({ success: true, status: "delivered" });
      if (row.status !== "submitted") throw new HttpError(409, "invalid_transition", "Delivery can only be reported after SMS submission");
      const updated = await env.DB.prepare(
        "UPDATE messages SET status = 'delivered', delivered_at = ?, updated_at = ? WHERE id = ? AND device_id = ? AND status = 'submitted'",
      ).bind(timestamp, timestamp, messageId, device.id).run();
      if (!updated.meta.changes) {
        const current = await env.DB.prepare("SELECT status FROM messages WHERE id = ? AND device_id = ?")
          .bind(messageId, device.id).first<{ status: string }>();
        if (!current) throw new HttpError(404, "not_found", "Message no longer exists");
        return json({ success: true, status: current.status });
      }
      await audit(env, `device:${device.id}`, "message.delivered", { message_id: messageId });
      return json({ success: true, status: "delivered" });
    }
    if (result === "failed") {
      if (row.status === "failed") return json({ success: true, status: "failed" });
      if (row.status !== "processing" && row.status !== "submitted") {
        throw new HttpError(409, "invalid_transition", "Message is already in a terminal state");
      }
      const updated = await env.DB.prepare(
        "UPDATE messages SET status = 'failed', error_code = ?, error_message = ?, updated_at = ? WHERE id = ? AND device_id = ? AND status IN ('processing','submitted')",
      ).bind(errorCode, errorMessage, timestamp, messageId, device.id).run();
      if (!updated.meta.changes) {
        const current = await env.DB.prepare("SELECT status FROM messages WHERE id = ? AND device_id = ?")
          .bind(messageId, device.id).first<{ status: string }>();
        if (!current) throw new HttpError(404, "not_found", "Message no longer exists");
        return json({ success: true, status: current.status });
      }
      await audit(env, `device:${device.id}`, "message.failed", { message_id: messageId, error_code: errorCode });
      return json({ success: true, status: "failed" });
    }
    throw new HttpError(400, "invalid_result", "result must be submitted, delivered, or failed");
  }
  return null;
}

async function handleAdmin(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (!url.pathname.startsWith("/admin/")) return null;
  const owner = await authenticateOwner(request, env);
  if (url.pathname === "/admin/overview" && request.method === "GET") {
    const day = new Date().toISOString().slice(0, 10);
    const [counts, today, device, recent] = await Promise.all([
      env.DB.prepare("SELECT status, COUNT(*) AS count FROM messages GROUP BY status").all<{ status: string; count: number }>(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM messages WHERE substr(created_at, 1, 10) = ?").bind(day).first<{ count: number }>(),
      env.DB.prepare("SELECT id, name, last_seen_at, paired_at FROM devices WHERE revoked_at IS NULL ORDER BY paired_at DESC LIMIT 1").first(),
      env.DB.prepare("SELECT id, to_number AS 'to', status, error_message, created_at FROM messages ORDER BY created_at DESC LIMIT 10").all(),
    ]);
    const totals = Object.fromEntries(messageStatuses.map((status) => [status, 0]));
    for (const row of counts.results ?? []) totals[row.status] = row.count;
    return json({ totals, today: today?.count ?? 0, device, recent: recent.results });
  }
  if (url.pathname === "/admin/messages" && request.method === "GET") {
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 100), 1), 250);
    const result = await env.DB.prepare(`
      SELECT m.id, m.to_number AS "to", m.status, m.error_code, m.error_message, m.created_at,
        m.submitted_at, m.delivered_at, k.app_name
      FROM messages m JOIN api_keys k ON k.id = m.api_key_id
      ORDER BY m.created_at DESC LIMIT ?
    `).bind(limit).all();
    return json({ messages: result.results });
  }
  if (url.pathname === "/admin/keys" && request.method === "GET") {
    const keys = await env.DB.prepare(
      "SELECT id, app_name, daily_limit, created_at, revoked_at FROM api_keys ORDER BY created_at DESC",
    ).all();
    return json({ keys: keys.results });
  }
  if (url.pathname === "/admin/keys" && request.method === "POST") {
    const body = await readJson(request);
    const appName = requiredString(body.app_name, "app_name", 80);
    const dailyLimit = Number(body.daily_limit ?? env.PER_APP_DAILY_LIMIT ?? 20);
    if (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 1000) {
      throw new HttpError(400, "invalid_daily_limit", "daily_limit must be an integer from 1 to 1000");
    }
    const id = crypto.randomUUID();
    const secret = `dsk_${randomToken(32)}`;
    await env.DB.prepare(
      "INSERT INTO api_keys(id, app_name, key_hash, daily_limit, created_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(id, appName, await sha256(secret), dailyLimit, nowIso()).run();
    await audit(env, owner, "api_key.created", { id, app_name: appName });
    return json({ id, app_name: appName, daily_limit: dailyLimit, api_key: secret }, 201);
  }
  const revokeKey = url.pathname.match(/^\/admin\/keys\/([0-9a-f-]{36})\/revoke$/i);
  if (revokeKey && request.method === "POST") {
    const result = await env.DB.prepare(
      "UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
    ).bind(nowIso(), revokeKey[1]).run();
    if (!result.meta.changes) throw new HttpError(404, "not_found", "Active API key not found");
    await audit(env, owner, "api_key.revoked", { id: revokeKey[1] });
    return json({ success: true });
  }
  if (url.pathname === "/admin/devices" && request.method === "GET") {
    const devices = await env.DB.prepare(
      "SELECT id, name, paired_at, last_seen_at, revoked_at FROM devices ORDER BY paired_at DESC",
    ).all();
    return json({ devices: devices.results });
  }
  if (url.pathname === "/admin/devices/pairing" && request.method === "POST") {
    const code = randomToken(18);
    const expires = new Date(Date.now() + 10 * 60_000).toISOString();
    await env.DB.prepare(
      "INSERT INTO pairing_codes(code_hash, expires_at) VALUES (?, ?)",
    ).bind(await sha256(code), expires).run();
    await audit(env, owner, "device.pairing_code.created", {});
    return json({ pairing_code: code, expires_at: expires, warning: "Share only with your Android device; code is one-use and expires in 10 minutes." }, 201);
  }
  const revokeDevice = url.pathname.match(/^\/admin\/devices\/([0-9a-f-]{36})\/revoke$/i);
  if (revokeDevice && request.method === "POST") {
    const result = await env.DB.prepare(
      "UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
    ).bind(nowIso(), revokeDevice[1]).run();
    if (!result.meta.changes) throw new HttpError(404, "not_found", "Active device not found");
    await audit(env, owner, "device.revoked", { id: revokeDevice[1] });
    return json({ success: true });
  }
  if (url.pathname === "/admin/allowlist" && request.method === "GET") {
    const rows = await env.DB.prepare("SELECT phone_number, label, created_at FROM allowed_destinations ORDER BY phone_number").all();
    return json({ destinations: rows.results });
  }
  if (url.pathname === "/admin/allowlist" && request.method === "POST") {
    const body = await readJson(request);
    const phone = requiredString(body.phone_number, "phone_number", 20);
    if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new HttpError(400, "invalid_destination", "Phone number must be E.164");
    const label = typeof body.label === "string" ? body.label.slice(0, 80) : "";
    await env.DB.prepare(
      "INSERT INTO allowed_destinations(phone_number, label, created_at) VALUES (?, ?, ?) ON CONFLICT(phone_number) DO UPDATE SET label = excluded.label",
    ).bind(phone, label, nowIso()).run();
    await audit(env, owner, "allowlist.added", { phone_number: phone });
    return json({ success: true }, 201);
  }
  if (url.pathname === "/admin/allowlist" && request.method === "DELETE") {
    const phone = url.searchParams.get("phone_number") ?? "";
    const result = await env.DB.prepare("DELETE FROM allowed_destinations WHERE phone_number = ?").bind(phone).run();
    if (!result.meta.changes) throw new HttpError(404, "not_found", "Allowlist number not found");
    await audit(env, owner, "allowlist.removed", { phone_number: phone });
    return json({ success: true });
  }
  if (url.pathname === "/admin/audit" && request.method === "GET") {
    const rows = await env.DB.prepare(
      "SELECT id, actor, action, details, created_at FROM audit_logs ORDER BY created_at DESC LIMIT 200",
    ).all();
    return json({ events: rows.results });
  }
  throw new HttpError(404, "not_found", "Admin endpoint not found");
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
    throw new HttpError(400, "https_required", "HTTPS is required");
  }
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (url.pathname === "/health" && request.method === "GET") {
    const check = await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
    if (check?.ok !== 1) throw new HttpError(503, "database_unavailable", "Database health check failed");
    return json({ status: "ok", database: "ok" });
  }

  const response = await handlePublicApi(request, env, url)
    ?? await handleDevice(request, env, url)
    ?? await handleAdmin(request, env, url);
  if (response) return response;
  if (url.pathname.startsWith("/v1/") || url.pathname.startsWith("/device/") || url.pathname.startsWith("/admin/")) {
    throw new HttpError(404, "not_found", "Endpoint not found");
  }
  return env.ASSETS.fetch(request);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get("origin");
    const allowedOrigins = env.ALLOWED_ORIGINS.split(",").map((value) => value.trim()).filter(Boolean);
    const corsOrigin = origin && allowedOrigins.includes(origin) ? origin : null;
    if (origin && !corsOrigin) return json({ error: "origin_not_allowed", message: "Origin is not allowed" }, 403);
    try {
      const response = await route(request, env);
      const headers = new Headers(response.headers);
      headers.set("x-content-type-options", "nosniff");
      headers.set("referrer-policy", "no-referrer");
      headers.set("cache-control", "no-store");
      headers.set("x-frame-options", "DENY");
      headers.set("content-security-policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
      headers.set("strict-transport-security", "max-age=31536000; includeSubDomains");
      if (corsOrigin) {
        headers.set("access-control-allow-origin", corsOrigin);
        headers.set("access-control-allow-methods", "GET, POST, DELETE, OPTIONS");
        headers.set("access-control-allow-headers", "Authorization, Content-Type, Idempotency-Key");
        headers.set("vary", "Origin");
      }
      return new Response(response.body, { status: response.status, headers });
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.code, message: error.message }, error.status);
      console.error("Unhandled gateway error", error);
      return json({ error: "internal_error", message: "Request could not be completed" }, 500);
    }
  },
};
