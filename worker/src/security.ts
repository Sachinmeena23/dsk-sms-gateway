import { HttpError } from "./http";
import type { Env } from "./types";

const encoder = new TextEncoder();

export async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function randomToken(bytes = 32): string {
  const value = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export async function authenticateApiKey(request: Request, env: Env): Promise<{ id: string; daily_limit: number }> {
  const token = request.headers.get("authorization")?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
  if (!token) throw new HttpError(401, "unauthorized", "A valid bearer API key is required");
  const row = await env.DB.prepare(
    "SELECT id, daily_limit FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL",
  ).bind(await sha256(token)).first<{ id: string; daily_limit: number }>();
  if (!row) throw new HttpError(401, "invalid_api_key", "API key is invalid or revoked");
  return row;
}

export async function authenticateDevice(request: Request, env: Env): Promise<{ id: string }> {
  const token = request.headers.get("authorization")?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
  if (!token) throw new HttpError(401, "unauthorized", "A device bearer secret is required");
  const row = await env.DB.prepare(
    "SELECT id FROM devices WHERE secret_hash = ? AND revoked_at IS NULL",
  ).bind(await sha256(token)).first<{ id: string }>();
  if (!row) throw new HttpError(401, "invalid_device", "Device credential is invalid or revoked");
  return row;
}

interface AccessClaims {
  aud?: string[];
  exp?: number;
  iss?: string;
  email?: string;
}

let keyCache: { expiresAt: number; keys: JsonWebKey[] } | undefined;

async function accessKeys(teamDomain: string): Promise<JsonWebKey[]> {
  if (keyCache && keyCache.expiresAt > Date.now()) return keyCache.keys;
  const response = await fetch(`${teamDomain.replace(/\/$/, "")}/cdn-cgi/access/certs`);
  if (!response.ok) throw new HttpError(503, "access_unavailable", "Could not verify owner login");
  const data = await response.json() as { keys?: JsonWebKey[] };
  if (!Array.isArray(data.keys)) throw new HttpError(503, "access_unavailable", "Invalid Access signing keys");
  keyCache = { keys: data.keys, expiresAt: Date.now() + 5 * 60_000 };
  return data.keys;
}

export async function authenticateOwner(request: Request, env: Env): Promise<string> {
  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) throw new HttpError(401, "owner_login_required", "Sign in through the configured Cloudflare Access policy");
  try {
    const [encodedHeader, encodedPayload, encodedSignature] = token.split(".");
    if (!encodedHeader || !encodedPayload || !encodedSignature) throw new Error("malformed token");
    const decode = (part: string) => JSON.parse(atob(part.replaceAll("-", "+").replaceAll("_", "/"))) as Record<string, unknown>;
    const header = decode(encodedHeader) as { kid?: string; alg?: string };
    const claims = decode(encodedPayload) as AccessClaims;
    const teamDomain = env.ACCESS_TEAM_DOMAIN.replace(/\/$/, "");
    if (header.alg !== "RS256" || !header.kid || claims.iss !== teamDomain ||
        !claims.aud?.includes(env.ACCESS_AUD) || !claims.email || (claims.exp ?? 0) <= Date.now() / 1000) {
      throw new Error("invalid claims");
    }
    const jwk = (await accessKeys(teamDomain)).find((key) => (key as JsonWebKey & { kid?: string }).kid === header.kid);
    if (!jwk) throw new Error("unknown signing key");
    const publicKey = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      publicKey,
      Uint8Array.from(atob(encodedSignature.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0)),
      encoder.encode(`${encodedHeader}.${encodedPayload}`),
    );
    if (!valid) throw new Error("invalid signature");
    if (claims.email.toLowerCase() !== env.OWNER_EMAIL.toLowerCase()) {
      throw new HttpError(403, "owner_only", "This account is not authorized to administer the gateway");
    }
    return claims.email.toLowerCase();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(401, "invalid_owner_session", "Owner session is invalid or expired");
  }
}

export async function enforceRateLimit(env: Env, bucket: string, limit: number): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const windowStart = Math.floor(now / 60) * 60;
  const result = await env.DB.prepare(`
    INSERT INTO rate_limits(bucket, window_start, count) VALUES (?, ?, 1)
    ON CONFLICT(bucket) DO UPDATE SET
      count = CASE WHEN rate_limits.window_start = excluded.window_start THEN rate_limits.count + 1 ELSE 1 END,
      window_start = excluded.window_start
    RETURNING count
  `).bind(bucket, windowStart).first<{ count: number }>();
  if ((result?.count ?? limit + 1) > limit) {
    throw new HttpError(429, "rate_limited", "Too many requests; retry after the current minute");
  }
}
