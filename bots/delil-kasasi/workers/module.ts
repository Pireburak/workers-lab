import {
  defineModule, envOf, isGlobalAdmin, json, log, nowSec, problem, rateLimit, sha256Hex, inlineKeyboard,
  type AppContext, type BotContext, type Env, type Handler, type Message,
} from '@workers-lab/engine';
import {
  ACTIONS_PER_MINUTE, checkIngest, checkLink, cleanName, esc, ID_RE, inScope, LINK_MAX_MINUTES, LINK_MIN_MINUTES,
  linkSig, MAX_BYTES, MAX_D1_BYTES, MOUNT, newId, parseScope, parseTarget, RETENTION_DAYS, rowHash, sha256Bytes,
  TRANSFER_TTL_SEC, verifyChain, type AuditRow, type ScopeEntry,
} from './vault';

/** Bindings on top of the engine's: an optional R2 bucket and the HMAC key for the lab ingest and reviewer links. */
export type VaultEnv = Env & { EVIDENCE?: R2Bucket; VAULT_HMAC_KEY?: string };

const DAY = 86_400;

/** The fields of a Telegram Document that /add reads. */
type TgDocument = { file_id: string; file_name?: string; file_size?: number };

export interface Evidence {
  id: string;
  target: string;
  name: string;
  size: number;
  sha256: string;
  storage: 'r2' | 'd1';
  uploader: number | null;
  custodian: number | null;
  created_at: number;
}

// ---- storage -----------------------------------------------------------------------------------------

export async function loadScope(db: D1Database): Promise<ScopeEntry[]> {
  const { results } = await db.prepare('SELECT entry, kind FROM dk_scope ORDER BY entry').all<ScopeEntry>();
  return results ?? [];
}

export async function getEvidence(db: D1Database, id: string): Promise<Evidence | null> {
  if (!ID_RE.test(id)) return null;
  return db
    .prepare('SELECT id, target, name, size, sha256, storage, uploader, custodian, created_at FROM dk_evidence WHERE id = ? AND deleted_at IS NULL')
    .bind(id)
    .first<Evidence>();
}

async function readBytes(env: VaultEnv, ev: Evidence): Promise<ArrayBuffer | null> {
  if (ev.storage === 'r2') {
    const obj = await env.EVIDENCE?.get(`ev/${ev.id}`);
    return obj ? obj.arrayBuffer() : null;
  }
  const row = await env.DB.prepare('SELECT blob FROM dk_evidence WHERE id = ?').bind(ev.id).first<{ blob: ArrayBuffer | number[] | null }>();
  if (!row?.blob) return null;
  return row.blob instanceof ArrayBuffer ? row.blob : new Uint8Array(row.blob).buffer;
}

/** A stable pseudonym per Telegram user. /forget deletes the mapping, the chain keeps only the pseudonym. */
export async function actorRef(db: D1Database, userId: number): Promise<string> {
  const ref = `A${(await sha256Hex(`dk:actor:${userId}:${crypto.randomUUID()}`)).slice(0, 8)}`;
  await db.prepare('INSERT INTO dk_actors (user_id, ref) VALUES (?, ?) ON CONFLICT (user_id) DO NOTHING').bind(userId, ref).run();
  const row = await db.prepare('SELECT ref FROM dk_actors WHERE user_id = ?').bind(userId).first<{ ref: string }>();
  return row?.ref ?? ref;
}

export async function auditRows(db: D1Database, id: string): Promise<AuditRow[]> {
  const { results } = await db
    .prepare('SELECT seq, ts, actor, action, detail, prev_hash, row_hash FROM dk_audit WHERE evidence_id = ? ORDER BY seq')
    .bind(id)
    .all<AuditRow>();
  return results ?? [];
}

/** Appends one row to an item's chain. The (evidence_id, seq) key makes two racing writers fail rather than fork. */
export async function appendAudit(db: D1Database, ev: { id: string; sha256: string }, actor: string, action: string, detail = '', now = nowSec()) {
  const last = await db
    .prepare('SELECT seq, row_hash FROM dk_audit WHERE evidence_id = ? ORDER BY seq DESC LIMIT 1')
    .bind(ev.id)
    .first<{ seq: number; row_hash: string }>();
  const row = { seq: (last?.seq ?? 0) + 1, ts: now, actor, action, detail: detail.slice(0, 200) };
  const prev = last?.row_hash ?? ev.sha256;
  await db
    .prepare('INSERT INTO dk_audit (evidence_id, seq, ts, actor, action, detail, prev_hash, row_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(ev.id, row.seq, row.ts, row.actor, row.action, row.detail, prev, await rowHash(prev, row))
    .run();
}

export class VaultError extends Error {}

/**
 * The one way in. Scope first (fail closed), then size, then the bytes go to R2 (or D1 without a bucket)
 * and the chain starts with an `intake` row. The same file for the same target is not stored twice.
 */
export async function store(
  env: VaultEnv, input: { target: string; name: string; bytes: ArrayBuffer; uploader: number | null; actor: string; via: string },
  now = nowSec(),
): Promise<{ ev: Evidence; duplicate: boolean }> {
  const target = parseTarget(input.target);
  if (!target) throw new VaultError('Hedef bir alan adı ya da IP adresi olmalı.');
  const scope = await loadScope(env.DB);
  if (!scope.length) throw new VaultError('Kapsam boş: önce /scope add ile yetkili hedefleri ekleyin. (Kapalı varsayılan)');
  if (!inScope(target, scope)) throw new VaultError(`${target} kapsam dışında. Reddedildi.`);
  const size = input.bytes.byteLength;
  if (size === 0) throw new VaultError('Boş dosya.');
  const limit = env.EVIDENCE ? MAX_BYTES : MAX_D1_BYTES;
  if (size > limit) throw new VaultError(`Dosya çok büyük (sınır ${Math.floor(limit / 1024)} KB).`);

  const sha = await sha256Bytes(input.bytes);
  const dup = await env.DB
    .prepare('SELECT id, target, name, size, sha256, storage, uploader, custodian, created_at FROM dk_evidence WHERE sha256 = ? AND target = ? AND deleted_at IS NULL')
    .bind(sha, target)
    .first<Evidence>();
  if (dup) return { ev: dup, duplicate: true };

  const ev: Evidence = {
    id: newId('E'), target, name: cleanName(input.name), size, sha256: sha, storage: env.EVIDENCE ? 'r2' : 'd1',
    uploader: input.uploader, custodian: input.uploader, created_at: now,
  };
  if (env.EVIDENCE) {
    await env.EVIDENCE.put(`ev/${ev.id}`, input.bytes, { sha256: sha, customMetadata: { target } });
  }
  await env.DB
    .prepare('INSERT INTO dk_evidence (id, target, name, size, sha256, storage, blob, uploader, custodian, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(ev.id, ev.target, ev.name, ev.size, ev.sha256, ev.storage, env.EVIDENCE ? null : input.bytes, ev.uploader, ev.custodian, now)
    .run();
  await appendAudit(env.DB, ev, input.actor, 'intake', `via=${input.via};name=${ev.name};size=${size};target=${target}`, now);
  return { ev, duplicate: false };
}

/** Re-reads the bytes and re-hashes them, and walks the custody chain. */
export async function verify(env: VaultEnv, ev: Evidence): Promise<{ bytes: boolean; chain: boolean; brokenAt?: number }> {
  const data = await readBytes(env, ev);
  const bytes = data !== null && (await sha256Bytes(data)) === ev.sha256;
  const chain = await verifyChain(await auditRows(env.DB, ev.id), ev.sha256);
  return { bytes, chain: chain.ok, brokenAt: chain.brokenAt };
}

// ---- bot helpers -------------------------------------------------------------------------------------

/** Evidence is readable only by ADMIN_CHAT_IDS (rule 4); every action is rate limited per user (rule 5). */
async function gate(c: AppContext): Promise<number | null> {
  if (c.userId === null || !isGlobalAdmin(c)) {
    await c.reply('Bu kasa yalnızca yetkili adminler içindir.');
    return null;
  }
  if (!(await rateLimit(c.env.DB, `dk:${c.userId}`, ACTIONS_PER_MINUTE, 60))) {
    await c.reply('Çok hızlı: bir dakika bekleyin.');
    return null;
  }
  return c.userId;
}

const short = (sha: string) => `${sha.slice(0, 12)}…${sha.slice(-6)}`;
const when = (ts: number) => new Date(ts * 1000).toISOString().replace('T', ' ').slice(0, 16);

function evidenceLine(ev: Evidence) {
  return `<code>${ev.id}</code> ${esc(ev.target)} · ${esc(ev.name)} · ${Math.ceil(ev.size / 1024)} KB · <code>${short(ev.sha256)}</code>`;
}

// ---- HTTP: signed lab ingest and time-limited reviewer links -------------------------------------------

/**
 * POST /m/delil-kasasi/ingest from a lab VM (rule 2: active work stays in the lab, the bot only receives
 * results). The body is the file. Headers: x-dk-ts, x-dk-target, x-dk-name, x-dk-sig =
 * hex(HMAC-SHA256(VAULT_HMAC_KEY, "ingest\n" + ts + "\n" + target + "\n" + name + "\n" + sha256(body))).
 */
export const ingest: Handler<VaultEnv> = async (req, env) => {
  if (!env.VAULT_HMAC_KEY) return problem(503, 'Ingest is not configured');
  const ipHash = (await sha256Hex(`dk:ip:${req.headers.get('cf-connecting-ip') ?? ''}`)).slice(0, 16);
  if (!(await rateLimit(env.DB, `dk:ingest:${ipHash}`, ACTIONS_PER_MINUTE, 60))) {
    return problem(429, 'Too many requests', undefined, { 'retry-after': '60' });
  }
  const len = Number(req.headers.get('content-length') ?? '0');
  if (len > MAX_BYTES) return problem(413, 'Too large');
  const bytes = await req.arrayBuffer();
  const h = {
    ts: req.headers.get('x-dk-ts') ?? '',
    target: req.headers.get('x-dk-target') ?? '',
    name: req.headers.get('x-dk-name') ?? '',
    sig: (req.headers.get('x-dk-sig') ?? '').toLowerCase(),
  };
  if (!(await checkIngest(env.VAULT_HMAC_KEY, h, await sha256Bytes(bytes), nowSec()))) return problem(401, 'Bad signature');
  try {
    const { ev, duplicate } = await store(env, { target: h.target, name: h.name, bytes, uploader: null, actor: 'lab-hmac', via: 'ingest' });
    return json({ id: ev.id, sha256: ev.sha256, duplicate }, { status: duplicate ? 200 : 201 });
  } catch (e) {
    if (e instanceof VaultError) return problem(422, e.message);
    throw e;
  }
};

/** GET /m/delil-kasasi/r/:id/:exp/:sig — serves the file only while the link is valid and the hash still matches. */
export const review: Handler<VaultEnv> = async (req, env, _ctx, params) => {
  const ipHash = (await sha256Hex(`dk:ip:${req.headers.get('cf-connecting-ip') ?? ''}`)).slice(0, 16);
  if (!(await rateLimit(env.DB, `dk:review:${ipHash}`, ACTIONS_PER_MINUTE, 60))) {
    return problem(429, 'Too many requests', undefined, { 'retry-after': '60' });
  }
  const { id = '', exp = '', sig = '' } = params;
  const state = await checkLink(env.VAULT_HMAC_KEY, id, exp, sig, nowSec());
  if (state === 'bad') return problem(404, 'Not found');
  const ev = await getEvidence(env.DB, id);
  if (!ev) return problem(404, 'Not found');
  if (state === 'expired') {
    await appendAudit(env.DB, ev, `reviewer:${ipHash}`, 'link-refused', 'expired');
    return problem(410, 'Link expired');
  }
  const data = await readBytes(env, ev);
  if (!data || (await sha256Bytes(data)) !== ev.sha256) {
    await appendAudit(env.DB, ev, `reviewer:${ipHash}`, 'integrity-failed', 'hash mismatch on review');
    return problem(409, 'Integrity check failed');
  }
  await appendAudit(env.DB, ev, `reviewer:${ipHash}`, 'review-access', `exp=${exp}`);
  return new Response(data, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-disposition': `attachment; filename="${ev.name}"`,
      'x-content-sha256': ev.sha256,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    },
  });
};

// ---- the module --------------------------------------------------------------------------------------

export default defineModule({
  name: 'delil-kasasi',
  commands: [
    { command: 'scope', description: { tr: 'Kapsam: /scope add|remove|list', en: 'Scope: /scope add|remove|list' }, admin: true },
    { command: 'add', description: { tr: 'Bir belgeye yanıt: /add hedef', en: 'Reply to a document: /add target' }, admin: true },
    { command: 'list', description: { tr: 'Son deliller', en: 'Latest evidence' }, admin: true },
    { command: 'verify', description: { tr: 'SHA-256 ve zinciri doğrula', en: 'Re-check SHA-256 and chain' }, admin: true },
    { command: 'audit', description: { tr: 'Gözetim zinciri kaydı', en: 'Custody log' }, admin: true },
    { command: 'transfer', description: { tr: 'Gözetimi devret: /transfer id kullanıcı', en: 'Hand over custody' }, admin: true },
    { command: 'share', description: { tr: 'Süreli inceleme linki', en: 'Time-limited reviewer link' }, admin: true },
  ],
  register(r) {
    r.onCommand('scope', async (c, cmd) => {
      if ((await gate(c)) === null) return;
      const [sub = 'list', raw = '', ...label] = cmd.args.split(/\s+/).filter(Boolean);
      if (sub === 'list') {
        const scope = await loadScope(c.env.DB);
        return c.reply(scope.length
          ? `<b>Kapsam</b>\n${scope.map((s) => `• <code>${esc(s.entry)}</code> (${s.kind})`).join('\n')}`
          : 'Kapsam boş: hiçbir delil kabul edilmez. /scope add example.com ya da /scope add 10.10.0.0/24 lab');
      }
      const entry = parseScope(raw);
      if (!entry) return c.reply('Geçersiz giriş. Alan adı ya da en fazla /16 (IPv6 /48) genişliğinde CIDR verin.');
      if (sub === 'add') {
        await c.env.DB.prepare('INSERT INTO dk_scope (entry, kind, label, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (entry) DO NOTHING')
          .bind(entry.entry, entry.kind, label.join(' ').slice(0, 40), nowSec()).run();
        return c.reply(`Kapsama eklendi: <code>${esc(entry.entry)}</code>`);
      }
      if (sub === 'remove') {
        await c.env.DB.prepare('DELETE FROM dk_scope WHERE entry = ?').bind(entry.entry).run();
        return c.reply(`Kapsamdan çıkarıldı: <code>${esc(entry.entry)}</code>`);
      }
      return c.reply('Kullanım: /scope add|remove|list');
    });

    r.onCommand('add', async (c, cmd) => {
      const userId = await gate(c);
      if (userId === null) return;
      const doc = (c.message as (Message & { reply_to_message?: Message & { document?: TgDocument } }) | null)?.reply_to_message?.document;
      const [targetRaw = ''] = cmd.args.split(/\s+/).filter(Boolean);
      if (!doc || !targetRaw) return c.reply('Kullanım: bir belgeye yanıt olarak /add hedef (ör. /add app.example.com)');
      if ((doc.file_size ?? 0) > MAX_BYTES) return c.reply('Dosya çok büyük (sınır 5 MB).');
      const env = c.env as VaultEnv;
      const target = parseTarget(targetRaw);
      // scope is checked before the file is downloaded at all
      if (!target || !inScope(target, await loadScope(env.DB))) {
        return c.reply(`${esc(targetRaw)} kapsamda değil ya da kapsam boş. Reddedildi.`);
      }
      const file = await c.api.getFile(doc.file_id);
      if (!file.file_path) return c.reply('Telegram dosyayı vermedi.');
      const bytes = await c.api.downloadFile(file.file_path);
      try {
        const { ev, duplicate } = await store(env, {
          target, name: doc.file_name ?? 'evidence.bin', bytes, uploader: userId, actor: await actorRef(env.DB, userId), via: 'telegram',
        });
        return c.reply(`${duplicate ? 'Bu dosya zaten kasada' : 'Kasaya alındı'}:\n${evidenceLine(ev)}\nSHA-256: <code>${ev.sha256}</code>`);
      } catch (e) {
        if (e instanceof VaultError) return c.reply(esc(e.message));
        throw e;
      }
    });

    r.onCommand('list', async (c, cmd) => {
      if ((await gate(c)) === null) return;
      const target = parseTarget(cmd.args);
      const stmt = target
        ? c.env.DB.prepare('SELECT id, target, name, size, sha256, storage, uploader, custodian, created_at FROM dk_evidence WHERE deleted_at IS NULL AND target = ? ORDER BY created_at DESC LIMIT 10').bind(target)
        : c.env.DB.prepare('SELECT id, target, name, size, sha256, storage, uploader, custodian, created_at FROM dk_evidence WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT 10');
      const { results } = await stmt.all<Evidence>();
      return c.reply(results.length ? `<b>Deliller</b>\n${results.map(evidenceLine).join('\n')}` : 'Kasa boş.');
    });

    r.onCommand('verify', async (c, cmd) => {
      const userId = await gate(c);
      if (userId === null) return;
      const ev = await getEvidence(c.env.DB, cmd.args.trim());
      if (!ev) return c.reply('Böyle bir delil yok.');
      const res = await verify(c.env as VaultEnv, ev);
      await appendAudit(c.env.DB, ev, await actorRef(c.env.DB, userId), 'verify', `bytes=${res.bytes};chain=${res.chain}`);
      return c.reply([
        `<b>${ev.id}</b> doğrulama`,
        `İçerik SHA-256: ${res.bytes ? '✅ aynı' : '❌ DEĞİŞMİŞ ya da kayıp'}`,
        `Gözetim zinciri: ${res.chain ? '✅ sağlam' : `❌ ${res.brokenAt}. satırda kırık`}`,
      ].join('\n'));
    });

    r.onCommand('audit', async (c, cmd) => {
      if ((await gate(c)) === null) return;
      const ev = await getEvidence(c.env.DB, cmd.args.trim());
      if (!ev) return c.reply('Böyle bir delil yok.');
      const rows = await auditRows(c.env.DB, ev.id);
      const chain = await verifyChain(rows, ev.sha256);
      const lines = rows.slice(-12).map((r) => `${r.seq}. ${when(r.ts)} <code>${esc(r.actor)}</code> ${esc(r.action)} ${esc(r.detail)}`);
      return c.reply(`<b>${ev.id} gözetim kaydı</b> (${chain.ok ? 'zincir sağlam' : `zincir ${chain.brokenAt}. satırda kırık`})\n${lines.join('\n')}`);
    });

    r.onCommand('transfer', async (c, cmd) => {
      const userId = await gate(c);
      if (userId === null) return;
      const [id = '', toText = ''] = cmd.args.split(/\s+/).filter(Boolean);
      const ev = await getEvidence(c.env.DB, id);
      const to = /^\d{1,15}$/.test(toText) ? Number(toText) : NaN;
      if (!ev || !Number.isSafeInteger(to)) return c.reply('Kullanım: /transfer delil_id kullanıcı_id');
      if (ev.custodian !== userId) return c.reply('Yalnızca şu anki gözetimci devredebilir.');
      if (to === userId || !isGlobalAdmin(c, to)) return c.reply('Alıcı başka bir yetkili admin olmalı.');
      const now = nowSec();
      const tid = newId('T');
      await c.env.DB.prepare('INSERT INTO dk_transfers (id, evidence_id, from_user, to_user, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(tid, ev.id, userId, to, 'pending', now, now + TRANSFER_TTL_SEC).run();
      await appendAudit(c.env.DB, ev, await actorRef(c.env.DB, userId), 'transfer-requested', `to=${await actorRef(c.env.DB, to)};tid=${tid}`);
      try {
        await c.api.sendMessage({
          chat_id: to, parse_mode: 'HTML',
          text: `Size bir delilin gözetimi devrediliyor:\n${evidenceLine(ev)}\nKabul ederseniz sorumluluk size geçer. (24 saat geçerli)`,
          reply_markup: inlineKeyboard([[{ text: '✅ Kabul', data: `dk:acc:${tid}` }, { text: '❌ Reddet', data: `dk:rej:${tid}` }]]),
        });
      } catch (e) {
        log('warn', 'transfer notice failed', { error: String(e) });
        return c.reply('Devir kaydedildi ama alıcıya ulaşılamadı: botu başlatmış olmalı.');
      }
      return c.reply(`Devir isteği gönderildi (<code>${tid}</code>). Alıcı onaylayınca gözetim geçer.`);
    });

    r.onCallbackPrefix('dk:', async (c, { rest }) => {
      const [verb, tid = ''] = rest.split(':');
      const userId = c.userId;
      if (userId === null || !isGlobalAdmin(c) || !/^T[0-9a-f]{10}$/.test(tid)) return c.answer('Yetkiniz yok.', { show_alert: true });
      const t = await c.env.DB.prepare('SELECT id, evidence_id, from_user, to_user, status, expires_at FROM dk_transfers WHERE id = ?')
        .bind(tid).first<{ id: string; evidence_id: string; from_user: number; to_user: number; status: string; expires_at: number }>();
      // only the named recipient may answer, once, before it expires
      if (!t || t.to_user !== userId) return c.answer('Bu devir size ait değil.', { show_alert: true });
      if (t.status !== 'pending' || t.expires_at < nowSec()) return c.answer('Bu devir artık geçerli değil.', { show_alert: true });
      const ev = await getEvidence(c.env.DB, t.evidence_id);
      if (!ev) return c.answer('Delil artık yok.', { show_alert: true });
      const me = await actorRef(c.env.DB, userId);
      if (verb === 'acc') {
        const moved = await c.env.DB.prepare('UPDATE dk_evidence SET custodian = ? WHERE id = ? AND custodian = ?')
          .bind(userId, ev.id, t.from_user).run();
        if (!moved.meta.changes) return c.answer('Gözetim bu arada değişmiş; devir iptal.', { show_alert: true });
        await c.env.DB.prepare("UPDATE dk_transfers SET status = 'accepted' WHERE id = ?").bind(tid).run();
        await appendAudit(c.env.DB, ev, me, 'transfer-accepted', `tid=${tid}`);
      } else {
        await c.env.DB.prepare("UPDATE dk_transfers SET status = 'rejected' WHERE id = ?").bind(tid).run();
        await appendAudit(c.env.DB, ev, me, 'transfer-rejected', `tid=${tid}`);
      }
      const accepted = verb === 'acc';
      await c.answer(accepted ? 'Gözetim sizde.' : 'Reddedildi.');
      try {
        await c.api.sendMessage({ chat_id: t.from_user, parse_mode: 'HTML', text: `<code>${ev.id}</code> devri ${accepted ? 'kabul edildi' : 'reddedildi'}.` });
      } catch { /* the sender may have blocked the bot; the chain already has it */ }
    });

    r.onCommand('share', async (c, cmd) => {
      const userId = await gate(c);
      if (userId === null) return;
      const env = envOf<{ VAULT_HMAC_KEY?: string }>(c);
      const [id = '', minText = '15'] = cmd.args.split(/\s+/).filter(Boolean);
      const ev = await getEvidence(c.env.DB, id);
      if (!ev) return c.reply('Böyle bir delil yok.');
      if (ev.custodian !== userId) return c.reply('Link yalnızca gözetimci tarafından verilir.');
      if (!env.VAULT_HMAC_KEY) return c.reply('VAULT_HMAC_KEY ayarlı değil: linkler kapalı.');
      const minutes = Math.min(LINK_MAX_MINUTES, Math.max(LINK_MIN_MINUTES, Number(minText) || 15));
      const exp = nowSec() + minutes * 60;
      const url = `${c.env.PUBLIC_URL}${MOUNT}/r/${ev.id}/${exp}/${await linkSig(env.VAULT_HMAC_KEY, ev.id, exp)}`;
      await appendAudit(c.env.DB, ev, await actorRef(c.env.DB, userId), 'link-issued', `minutes=${minutes}`);
      return c.reply(`${minutes} dakika geçerli inceleme linki (her açılış kayda geçer):\n${esc(url)}`);
    });
  },
  routes: [
    { method: 'POST', path: '/ingest', handler: ingest as Handler<Env> },
    { method: 'GET', path: '/r/:id/:exp/:sig', handler: review as Handler<Env> },
  ],
  privacy: {
    tr: 'Delil Kasası yalnızca adminlerin yüklediği delilleri (dosya, SHA-256, hedef), gözetim kaydını ve devir isteklerini saklar. Kayıtta Telegram kimliğiniz yerine takma ad tutulur. İnceleme linki açanların IP adresi saklanmaz, yalnızca kısa bir özeti tutulur. Deliller 90 gün sonra silinir. /forget yüklediğiniz delilleri ve takma ad eşlemenizi siler.',
    en: 'Delil Kasası stores only evidence uploaded by admins (file, SHA-256, target), its custody log and transfer requests. The log keeps a pseudonym instead of your Telegram id. Reviewer IPs are not stored, only a short hash. Evidence is deleted after 90 days. /forget removes the evidence you uploaded and your pseudonym mapping.',
  },
  async forget(db, userId) {
    // bytes in R2 go in the nightly cleanup, which has the bucket binding
    await db.prepare('UPDATE dk_evidence SET deleted_at = ? WHERE uploader = ? AND deleted_at IS NULL').bind(nowSec(), userId).run();
    await db.prepare("UPDATE dk_transfers SET status = 'expired' WHERE (from_user = ? OR to_user = ?) AND status = 'pending'").bind(userId, userId).run();
    await db.prepare('DELETE FROM dk_actors WHERE user_id = ?').bind(userId).run();
  },
  async cleanup(c: BotContext) {
    const env = c.env as VaultEnv;
    const now = nowSec();
    const { results } = await env.DB
      .prepare('SELECT id, storage FROM dk_evidence WHERE deleted_at IS NOT NULL OR created_at < ? LIMIT 50')
      .bind(now - RETENTION_DAYS * DAY)
      .all<{ id: string; storage: string }>();
    let purged = 0;
    for (const row of results) {
      try {
        if (row.storage === 'r2') await env.EVIDENCE?.delete(`ev/${row.id}`);
        await env.DB.batch([
          env.DB.prepare('DELETE FROM dk_audit WHERE evidence_id = ?').bind(row.id),
          env.DB.prepare('DELETE FROM dk_transfers WHERE evidence_id = ?').bind(row.id),
          env.DB.prepare('DELETE FROM dk_evidence WHERE id = ?').bind(row.id),
        ]);
        purged += 1;
      } catch (e) {
        log('warn', 'evidence purge failed', { id: row.id, error: String(e) });
      }
    }
    const expired = await env.DB.prepare("UPDATE dk_transfers SET status = 'expired' WHERE status = 'pending' AND expires_at < ?").bind(now).run();
    return { purged, expiredTransfers: expired.meta.changes };
  },
});
