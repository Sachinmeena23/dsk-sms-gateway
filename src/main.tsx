import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

type Summary = {
  totals: Record<string, number>;
  today: number;
  device: { id: string; name: string; last_seen_at: string; paired_at: string } | null;
  recent: Message[];
};
type Message = {
  id: string;
  to: string;
  status: string;
  error_code?: string | null;
  error_message?: string | null;
  created_at: string;
  app_name?: string;
};
type ApiKey = { id: string; app_name: string; daily_limit: number; created_at: string; revoked_at: string | null };
type Device = { id: string; name: string; paired_at: string; last_seen_at: string | null; revoked_at: string | null };
type Destination = { phone_number: string; label: string; created_at: string };
type Event = { id: string; actor: string; action: string; details: string; created_at: string };
const API_BASE = import.meta.env.VITE_API_BASE_URL?.replace(/\/$/, "") ?? "";

const nav = [
  ["Overview", "⌂"],
  ["API Keys", "◇"],
  ["Devices", "▣"],
  ["SMS Logs", "≡"],
  ["Failed Messages", "!"],
  ["Usage Statistics", "↗"],
  ["Security Settings", "⌑"],
] as const;
type Page = (typeof nav)[number][0];

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    credentials: "include",
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message ?? `Request failed (${response.status})`);
  return data as T;
}

function App() {
  const [page, setPage] = useState<Page>("Overview");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [destinations, setDestinations] = useState<Destination[]>([]);
  const [audit, setAudit] = useState<Event[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [keyLimit, setKeyLimit] = useState("100");
  const [newKey, setNewKey] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [phone, setPhone] = useState("");
  const [label, setLabel] = useState("");

  async function load() {
    setBusy(true);
    setError("");
    try {
      if (page === "Overview" || page === "Usage Statistics") {
        setSummary(await api<Summary>("/admin/overview"));
      } else if (page === "API Keys") {
        setKeys((await api<{ keys: ApiKey[] }>("/admin/keys")).keys);
      } else if (page === "Devices") {
        setDevices((await api<{ devices: Device[] }>("/admin/devices")).devices);
      } else if (page === "SMS Logs" || page === "Failed Messages") {
        setMessages((await api<{ messages: Message[] }>("/admin/messages?limit=250")).messages);
      } else if (page === "Security Settings") {
        const [allow, events] = await Promise.all([
          api<{ destinations: Destination[] }>("/admin/allowlist"),
          api<{ events: Event[] }>("/admin/audit"),
        ]);
        setDestinations(allow.destinations);
        setAudit(events.events);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load dashboard data");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => { void load(); }, [page]);

  async function action(run: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await run();
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Action failed");
    } finally {
      setBusy(false);
    }
  }

  const visibleMessages = useMemo(
    () => page === "Failed Messages" ? messages.filter((message) => message.status === "failed") : messages,
    [messages, page],
  );
  const totals = summary?.totals ?? {};

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">DSK</div>
          <div><strong>DSK SMS</strong><span>GATEWAY CONTROL</span></div>
        </div>
        <div className="private-badge"><i /> PRIVATE OWNER CONSOLE</div>
        <nav>
          {nav.map(([title, icon]) => (
            <button key={title} className={page === title ? "nav-item active" : "nav-item"} onClick={() => setPage(title)}>
              <span className="nav-icon">{icon}</span>{title}
            </button>
          ))}
        </nav>
        <div className="sidebar-footer">
          <div className="secure-line"><span className="lock">◆</span><span>Protected by Cloudflare Access<br /><b>Owner-only session</b></span></div>
          <a href="/cdn-cgi/access/logout">Sign out <span>↗</span></a>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div><span className="eyebrow">PERSONAL SMS INFRASTRUCTURE</span><h1>{page}</h1></div>
          <div className="top-actions">
            <span className="live-pill"><i /> SECURE GATEWAY</span>
            <button className="icon-button" aria-label="Refresh" onClick={() => void load()}>↻</button>
          </div>
        </header>
        {error && <div className="alert"><strong>Request failed</strong><span>{error}</span>{error.includes("owner") || error.includes("login") ? <a href="/cdn-cgi/access/login">Sign in through Cloudflare Access</a> : null}</div>}
        {busy && <div className="loading-bar" />}

        {page === "Overview" && <Overview summary={summary} />}
        {page === "API Keys" && (
          <section className="stack">
            <div className="panel">
              <div className="panel-heading"><div><h2>Create an application key</h2><p>Each DSK application receives its own revocable key and daily limit.</p></div><span className="tag">OWNER ACTION</span></div>
              <form className="inline-form" onSubmit={(event) => {
                event.preventDefault();
                void action(async () => {
                  const result = await api<{ api_key: string }>("/admin/keys", {
                    method: "POST", body: JSON.stringify({ app_name: keyName, daily_limit: Number(keyLimit) }),
                  });
                  setNewKey(result.api_key);
                  setKeyName("");
                });
              }}>
                <input required maxLength={80} placeholder="Application name (e.g. DSK Music)" value={keyName} onChange={(event) => setKeyName(event.target.value)} />
                <input type="number" min="1" max="1000" aria-label="Daily limit" value={keyLimit} onChange={(event) => setKeyLimit(event.target.value)} />
                <button className="primary" disabled={busy}>Create API key</button>
              </form>
            </div>
            <div className="panel">
              <div className="panel-heading"><div><h2>Application keys</h2><p>Secrets are hashed at rest and shown only once at creation.</p></div></div>
              <div className="table-wrap"><table><thead><tr><th>Application</th><th>Daily limit</th><th>Created</th><th>Status</th><th /></tr></thead><tbody>
                {keys.map((key) => <tr key={key.id}><td><b>{key.app_name}</b><small>{key.id}</small></td><td>{key.daily_limit} / day</td><td>{date(key.created_at)}</td><td><Status value={key.revoked_at ? "revoked" : "active"} /></td><td>{!key.revoked_at && <button className="text-danger" onClick={() => void action(async () => { await api(`/admin/keys/${key.id}/revoke`, { method: "POST" }); })}>Revoke</button>}</td></tr>)}
              </tbody></table></div>
              {!keys.length && <Empty>No application keys yet.</Empty>}
            </div>
          </section>
        )}
        {page === "Devices" && (
          <section className="stack">
            <div className="panel pair-panel">
              <div><span className="eyebrow">ONE-TIME ENROLLMENT</span><h2>Pair an Android gateway</h2><p>Pairing code expires after 10 minutes and can be used once. Keep it private.</p></div>
              <button className="primary" disabled={busy} onClick={() => void action(async () => {
                const result = await api<{ pairing_code: string; expires_at: string }>("/admin/devices/pairing", { method: "POST", body: "{}" });
                setPairingCode(`${result.pairing_code} · expires ${date(result.expires_at)}`);
              })}>Generate pairing code</button>
              {pairingCode && <div className="secret-box"><span>{pairingCode}</span><button onClick={() => void navigator.clipboard.writeText(pairingCode.split(" · ")[0])}>Copy</button></div>}
            </div>
            <div className="panel"><div className="panel-heading"><div><h2>Connected devices</h2><p>Revoke immediately if a phone is lost or no longer trusted.</p></div></div>
              <div className="table-wrap"><table><thead><tr><th>Device</th><th>Last connection</th><th>Paired</th><th>Status</th><th /></tr></thead><tbody>
                {devices.map((device) => <tr key={device.id}><td><b>{device.name}</b><small>{device.id}</small></td><td>{device.last_seen_at ? date(device.last_seen_at) : "Never"}</td><td>{date(device.paired_at)}</td><td><Status value={device.revoked_at ? "revoked" : "active"} /></td><td>{!device.revoked_at && <button className="text-danger" onClick={() => void action(async () => { await api(`/admin/devices/${device.id}/revoke`, { method: "POST" }); })}>Revoke</button>}</td></tr>)}
              </tbody></table></div>
              {!devices.length && <Empty>No devices paired.</Empty>}
            </div>
          </section>
        )}
        {(page === "SMS Logs" || page === "Failed Messages") && (
          <div className="panel"><div className="panel-heading"><div><h2>{page === "Failed Messages" ? "Failed messages" : "Message history"}</h2><p>Submitted means Android reported carrier acceptance; delivered requires an Android delivery report.</p></div><span className="tag">{visibleMessages.length} RECORDS</span></div>
            <MessageTable messages={visibleMessages} />
          </div>
        )}
        {page === "Usage Statistics" && (
          <section className="stack">
            <div className="metric-grid">
              <Metric label="Today's SMS" value={summary?.today ?? 0} note="UTC calendar day" />
              <Metric label="Total queued" value={totals.queued ?? 0} note="Awaiting device pickup" />
              <Metric label="Submitted" value={totals.submitted ?? 0} note="Android confirms submission" />
              <Metric label="Delivered" value={totals.delivered ?? 0} note="Carrier delivery report received" />
              <Metric label="Failed" value={totals.failed ?? 0} note="Submission or delivery failure" />
            </div>
            <div className="panel"><h2>System limits</h2><p className="muted">Global daily limit: configured by deployment. Per-app limits are configured per key. Request rate limits protect each key. Only numbers in the owner-managed E.164 allowlist can receive messages.</p></div>
          </section>
        )}
        {page === "Security Settings" && (
          <section className="stack">
            <div className="panel">
              <div className="panel-heading"><div><h2>Authorized destinations</h2><p>All SMS recipients must be explicitly added here in E.164 format.</p></div><span className="tag">ALLOWLIST</span></div>
              <form className="inline-form" onSubmit={(event) => {
                event.preventDefault();
                void action(async () => {
                  await api("/admin/allowlist", { method: "POST", body: JSON.stringify({ phone_number: phone, label }) });
                  setPhone(""); setLabel("");
                });
              }}>
                <input required placeholder="+14155550123" value={phone} onChange={(event) => setPhone(event.target.value)} />
                <input placeholder="Label (optional)" value={label} onChange={(event) => setLabel(event.target.value)} />
                <button className="primary" disabled={busy}>Add destination</button>
              </form>
              <div className="table-wrap"><table><thead><tr><th>Number</th><th>Label</th><th>Added</th><th /></tr></thead><tbody>
                {destinations.map((destination) => <tr key={destination.phone_number}><td><b>{destination.phone_number}</b></td><td>{destination.label || "—"}</td><td>{date(destination.created_at)}</td><td><button className="text-danger" onClick={() => void action(async () => { await api(`/admin/allowlist?phone_number=${encodeURIComponent(destination.phone_number)}`, { method: "DELETE" }); })}>Remove</button></td></tr>)}
              </tbody></table></div>
            </div>
            <div className="panel"><div className="panel-heading"><div><h2>Owner audit log</h2><p>Administrative events for keys, devices, and allowlist changes.</p></div></div>
              <div className="table-wrap"><table><thead><tr><th>Action</th><th>Owner</th><th>Details</th><th>Time</th></tr></thead><tbody>
                {audit.map((event) => <tr key={event.id}><td><b>{event.action}</b></td><td>{event.actor}</td><td><code>{event.details}</code></td><td>{date(event.created_at)}</td></tr>)}
              </tbody></table></div>
              {!audit.length && <Empty>No audit events recorded.</Empty>}
            </div>
          </section>
        )}
      </main>
      {newKey && <div className="modal-backdrop" role="presentation"><section className="modal" role="dialog" aria-modal="true" aria-labelledby="key-title">
        <div className="modal-icon">✓</div><h2 id="key-title">API key created</h2><p>This key will not be shown again. Copy it now and store it in your application secret manager.</p>
        <div className="secret-box"><code>{newKey}</code><button onClick={() => void navigator.clipboard.writeText(newKey)}>Copy</button></div>
        <button className="primary full" onClick={() => setNewKey("")}>I’ve saved the key</button>
      </section></div>}
    </div>
  );
}

function Overview({ summary }: { summary: Summary | null }) {
  const totals = summary?.totals ?? {};
  return <>
    <section className="hero-panel">
      <div className="hero-copy"><span className="eyebrow">GATEWAY STATUS</span><h2>Your phone. Your SIM. Your control.</h2><p>Messages are dispatched to your paired Android device and sent through its physical SIM. No third-party SMS provider is involved.</p></div>
      <div className="hero-state"><i />{summary?.device ? "DEVICE CONNECTED" : "DEVICE NOT PAIRED"}<small>{summary?.device?.name ?? "Pair an Android device to start"}</small></div>
      <div className="hero-orb" />
    </section>
    <div className="metric-grid">
      <Metric label="Today's messages" value={summary?.today ?? 0} note="UTC calendar day" />
      <Metric label="Queued" value={totals.queued ?? 0} note="Waiting for device pickup" />
      <Metric label="Submitted" value={totals.submitted ?? 0} note="Accepted by Android telephony" />
      <Metric label="Delivered" value={totals.delivered ?? 0} note="Delivery report confirmed" />
      <Metric label="Failed" value={totals.failed ?? 0} note="Review failed messages" />
    </div>
    <div className="panel">
      <div className="panel-heading"><div><h2>Recent SMS activity</h2><p>Status remains distinct between submission and delivery.</p></div><span className="live-pill"><i /> LIVE DATA</span></div>
      <MessageTable messages={summary?.recent ?? []} />
      {summary?.device && <div className="device-foot"><span>Last phone connection</span><b>{summary.device.last_seen_at ? date(summary.device.last_seen_at) : "Never"}</b></div>}
    </div>
  </>;
}

function Metric({ label, value, note }: { label: string; value: number; note: string }) {
  return <article className="metric-card"><div className="metric-top"><span>{label}</span><i /></div><strong>{value.toLocaleString()}</strong><small>{note}</small></article>;
}

function MessageTable({ messages }: { messages: Message[] }) {
  if (!messages.length) return <Empty>No SMS messages to display.</Empty>;
  return <div className="table-wrap"><table><thead><tr><th>Recipient</th><th>Application</th><th>Status</th><th>Created</th><th>Details</th></tr></thead><tbody>
    {messages.map((message) => <tr key={message.id}><td><b>{message.to}</b><small>{message.id}</small></td><td>{message.app_name ?? "—"}</td><td><Status value={message.status} /></td><td>{date(message.created_at)}</td><td className={message.error_message ? "error-text" : "muted"}>{message.error_message || message.error_code || "—"}</td></tr>)}
  </tbody></table></div>;
}

function Status({ value }: { value: string }) {
  return <span className={`status status-${value}`}><i />{value}</span>;
}
function Empty({ children }: { children: React.ReactNode }) { return <div className="empty">{children}</div>; }
function date(value: string) { return new Date(value).toLocaleString(); }

createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
