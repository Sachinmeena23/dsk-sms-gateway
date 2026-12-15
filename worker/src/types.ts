export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  OWNER_EMAIL: string;
  MAX_MESSAGE_LENGTH: string;
  PER_APP_DAILY_LIMIT: string;
  GLOBAL_DAILY_LIMIT: string;
  RATE_LIMIT_PER_MINUTE: string;
  ALLOWED_ORIGINS: string;
}

export interface MessageRow {
  id: string;
  api_key_id: string;
  device_id: string | null;
  to_number: string;
  body: string;
  client_reference: string | null;
  status: "queued" | "processing" | "submitted" | "delivered" | "failed";
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  submitted_at: string | null;
  delivered_at: string | null;
}
