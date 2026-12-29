// Server-rendered HTML pages: the admin log, and the public privacy and data-deletion pages Meta asks for.

import type { Config } from './config.ts';
import type { Db, EmailRow } from './db.ts';

function esc(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function time(ms: number | null | undefined): string {
  return ms ? new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : '';
}

function table(headers: string[], rows: unknown[][]): string {
  if (!rows.length) return '<p class="empty">Nothing yet.</p>';
  return `<table><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`)
    .join('')}</tbody></table>`;
}

const STYLE = `
body{font:14px/1.45 system-ui,-apple-system,sans-serif;margin:24px;color:#1d1d1f;background:#fafafa}
h1{font-size:20px}h2{font-size:15px;margin-top:28px}
table{border-collapse:collapse;width:100%;background:#fff;font-size:13px}
th,td{border:1px solid #e3e3e3;padding:5px 8px;text-align:left;vertical-align:top}
th{background:#f2f2f2}td{max-width:420px;overflow-wrap:anywhere}
.cards{display:flex;gap:12px;flex-wrap:wrap}.card{background:#fff;border:1px solid #e3e3e3;border-radius:8px;padding:10px 14px;min-width:150px}
.card b{display:block;font-size:18px}.warn{color:#b3261e}.empty{color:#777}
main{max-width:760px}`;

export function renderAdmin(db: Db, cfg: Config, now: number): string {
  const q = <T>(sql: string, ...args: (string | number)[]) => db.all<T>(sql, ...args);
  const one = <T>(sql: string, ...args: (string | number)[]) => db.get<T>(sql, ...args)!;

  const sentHour = db.sentInLastHour(now);
  const pending = one<{ n: number }>(`select count(*) n from jobs where status = 'pending'`).n;
  const failed24 = one<{ n: number }>(`select count(*) n from sends where status = 'failed' and created_at > ?`, now - 86_400_000).n;
  const expiresAt = Number(db.getKv('token_expires_at') ?? 0);
  const daysLeft = expiresAt ? Math.floor((expiresAt - now) / 86_400_000) : undefined;

  const needsPerson = q<{ igsid: string; username: string; name: string; paused_until: number }>(
    'select igsid, username, name, paused_until from contacts where paused_until > ? order by paused_until desc',
    now,
  );
  const sends = q<Record<string, unknown>>('select * from sends order by id desc limit 50');
  const jobs = q<Record<string, unknown>>(`select * from jobs where status in ('pending','running') order by run_at asc limit 30`);
  const events = q<Record<string, unknown>>('select id, kind, received_at from events order by received_at desc limit 25');

  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="30"><title>DM bot log</title><style>${STYLE}</style></head><body>
<h1>DM bot ${cfg.dryRun ? '<span class="warn">(dry run: nothing is sent)</span>' : ''}</h1>
<p><a href="/admin/automations"><b>Manage automations →</b></a> &nbsp; <a href="/admin/emails">Emails</a> &nbsp; <a href="/admin/delete-person">Delete a person's data</a></p>
<div class="cards">
  <div class="card">Account<b>@${esc(db.getKv('ig_username') ?? '?')}</b></div>
  <div class="card">Sent last hour<b>${sentHour} / ${cfg.maxSendsPerHour}</b></div>
  <div class="card">Waiting in queue<b>${pending}</b></div>
  <div class="card">Failed, last 24h<b class="${failed24 ? 'warn' : ''}">${failed24}</b></div>
  <div class="card">Token expires<b class="${daysLeft !== undefined && daysLeft < 7 ? 'warn' : ''}">${daysLeft === undefined ? 'unknown' : `in ${daysLeft} days`}</b></div>
</div>
<h2>Asked for a person (automation paused 24h)</h2>
${table(['Username', 'Name', 'IGSID', 'Paused until'], needsPerson.map((c) => [c.username, c.name, c.igsid, time(c.paused_until)]))}
<h2>Recent sends</h2>
${table(['Time', 'Type', 'To', 'Flow / step', 'Status', 'Detail'], sends.map((s) => [time(s.created_at as number), s.kind, s.target, [s.flow_id, s.step_id].filter(Boolean).join(' / '), s.status, s.detail]))}
<h2>Queue</h2>
${table(['Job', 'Type', 'Runs at', 'Tries', 'Last error'], jobs.map((j) => [j.id, j.kind, time(j.run_at as number), j.attempts, j.last_error]))}
<h2>Recent events</h2>
${table(['Time', 'Kind', 'ID'], events.map((e) => [time(e.received_at as number), e.kind, e.id]))}
<p class="empty">Refreshes every 30 seconds.</p>
</body></html>`;
}

export function renderEmails(rows: EmailRow[]): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Emails</title><style>${STYLE}</style></head><body>
<p><a href="/admin">← Back to the log</a></p>
<h1>Emails (${rows.length})</h1>
<p>Email addresses people sent to the bot. <a href="/admin/emails.csv"><b>Download as a spreadsheet (CSV)</b></a></p>
${table(['Email', 'Username', 'Name', 'Automation', 'Date'], rows.map((r) => [r.email, r.username, r.name, r.flow_id, time(r.created_at)]))}
</body></html>`;
}

export function emailsCsv(rows: EmailRow[]): string {
  // A leading ' stops spreadsheet apps from running a name such as "=1+1" as a formula.
  const cell = (v: unknown) => `"${String(v ?? '').replace(/^(?=[=+\-@\t\r])/, "'").replace(/"/g, '""')}"`;
  return '\ufeff' + [['Email', 'Username', 'Name', 'Automation', 'Date'], ...rows.map((r) => [r.email, r.username, r.name, r.flow_id, time(r.created_at)])]
    .map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

export function renderDeletePerson(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Delete a person's data</title><style>${STYLE}</style></head><body><main>
<p><a href="/admin">← Back to the log</a></p>
<h1>Delete a person's data</h1>
<p>Use this when someone asks you to delete their data. It removes their name, messages and history from the bot. It cannot be undone.</p>
<form id="f"><input id="who" placeholder="Instagram username or email" autocomplete="off" required style="font:inherit;padding:8px;width:260px"> <button style="font:inherit;padding:8px 14px">Delete</button></form>
<p id="out" role="status"></p>
<p class="empty">If the username is not found, paste the ID from the "To" column of the log. If they sent STOP, their ID is kept so they are never messaged again. This does not delete the chat in your Instagram inbox.</p>
<script>
document.getElementById('f').onsubmit = async (e) => {
  e.preventDefault();
  const who = document.getElementById('who').value.trim(), out = document.getElementById('out');
  if (!who || !confirm('Delete everything the bot holds about "' + who + '"? This cannot be undone.')) return;
  out.textContent = 'Deleting...';
  try {
    const r = await fetch('/admin/api/delete-person', { method: 'POST', headers: { 'X-Requested-With': 'dashboard' }, body: who });
    if (!r.ok) throw new Error();
    out.textContent = (await r.json()).deleted ? 'Deleted. You can tell them it is done.' : 'Nobody found with that username or ID. Nothing was deleted.';
  } catch { out.textContent = 'It did not work. Nothing was confirmed as deleted, so please try again.'; }
};
</script>
</main></body></html>`;
}

export function renderPrivacy(cfg: Config): string {
  const name = esc(cfg.businessName);
  const contact = cfg.contactEmail ? `<a href="mailto:${esc(cfg.contactEmail)}">${esc(cfg.contactEmail)}</a>` : 'a direct message to our Instagram account';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Privacy policy</title><style>${STYLE}</style></head><body><main>
<h1>Privacy policy for ${name}'s Instagram messaging</h1>
<p>${name} uses an automated system to reply to comments and direct messages on our own Instagram account, through Meta's official Instagram API.</p>
<h2>What we collect</h2>
<p>When you comment on our posts or message us, we receive your Instagram-scoped user ID, username, display name, the text of your comment or message, and when it was sent. If we ask for your email address and you send it, we keep that too.</p>
<h2>How we use it</h2>
<p>To reply to you, to avoid sending you the same message twice, and to keep a log of what was sent. If you gave us your email address, we use it to send you what you asked for and updates about our free and paid content. You can unsubscribe at any time. We do not sell your data or share it with advertisers.</p>
<h2>Automated replies</h2>
<p>Some replies are automated. Send <b>HUMAN</b> to reach a person, or <b>STOP</b> to stop automated messages.</p>
<h2>Keeping and deleting data</h2>
<p>We keep message logs for up to 12 months, and your email address until you ask us to remove it. To have your data deleted, contact ${contact}. See <a href="/data-deletion">data deletion</a>.</p>
<h2>Contact</h2><p>${contact}</p>
</main></body></html>`;
}

export function renderDataDeletion(cfg: Config): string {
  const contact = cfg.contactEmail ? `email <a href="mailto:${esc(cfg.contactEmail)}">${esc(cfg.contactEmail)}</a>` : 'send a direct message to our Instagram account';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Data deletion</title><style>${STYLE}</style></head><body><main>
<h1>Data deletion instructions</h1>
<p>To delete the data ${esc(cfg.businessName)} holds about you from our Instagram messaging, ${contact} with your Instagram username and the words "delete my data". We delete it within 30 days and confirm when it is done.</p>
</main></body></html>`;
}
