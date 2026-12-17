import { db } from 'sdk';
import { eq } from 'sdk/db';
import { evidence, grants, scope, transfers } from '../schema.js';
import { isAdmin, requireAdmin } from './engine/admin.js';
import { createBot, send } from './engine/bot.js';
import { escapeHtml } from './engine/format.js';
import { inlineKeyboard } from './engine/keyboard.js';
import { UserError } from './engine/validate.js';
import {
  actorRef, addEvidence, appendAudit, canView, chainOf, forgetUser, getEvidence, loadScope, now, sendFile, setCustodian,
  setTransfer,
} from './store.js';
import { GRANT_MAX, GRANT_MIN, inScope, newId, parseScope, parseTarget, SHA_RE, TRANSFER_TTL_SEC, verifyChain } from './vault.js';

const MAX_BYTES = 20 * 1024 * 1024; // what Telegram lets a bot fetch again later
const short = (sha) => `${sha.slice(0, 12)}…${sha.slice(-6)}`;
const line = (ev) => `<code>${ev.id}</code> ${escapeHtml(ev.target)} · ${escapeHtml(ev.name)} · <code>${short(ev.sha256)}</code>`;

async function mustGet(id) {
  const ev = await getEvidence(id);
  if (!ev) throw new UserError('Böyle bir delil yok.');
  return ev;
}

export const commands = {
  scope: {
    description: 'Kapsam: /scope add|remove|list (admin)',
    run: async ({ userId, args, reply }) => {
      await requireAdmin(userId);
      const [sub = 'list', raw = ''] = args.split(/\s+/).filter(Boolean);
      if (sub === 'list') {
        const rows = await loadScope();
        return reply(rows.length
          ? `<b>Kapsam</b>\n${rows.map((r) => `• <code>${escapeHtml(r.entry)}</code> (${r.kind})`).join('\n')}`
          : 'Kapsam boş: hiçbir delil kabul edilmez.');
      }
      const e = parseScope(raw);
      if (!e) throw new UserError('Geçersiz giriş. Alan adı ya da en fazla /16 genişliğinde IPv4 CIDR verin.');
      if (sub === 'add') {
        await db.insert(scope).values({ ...e, createdAt: now() }).onConflictDoUpdate({ target: scope.entry, set: { kind: e.kind } }).run();
        return reply(`Kapsama eklendi: <code>${escapeHtml(e.entry)}</code>`);
      }
      if (sub === 'remove') {
        await db.delete(scope).where(eq(scope.entry, e.entry)).run();
        return reply(`Kapsamdan çıkarıldı: <code>${escapeHtml(e.entry)}</code>`);
      }
      throw new UserError('Kullanım: /scope add|remove|list');
    },
  },
  add: {
    description: 'Bir belgeye yanıt: /add hedef sha256 (admin)',
    run: async ({ message, userId, args, reply }) => {
      await requireAdmin(userId);
      const doc = message.reply_to_message?.document;
      const [targetRaw = '', shaRaw = ''] = args.split(/\s+/).filter(Boolean);
      const sha = shaRaw.toLowerCase();
      if (!doc || !targetRaw || !SHA_RE.test(sha)) {
        throw new UserError('Kullanım: belgeye yanıt olarak /add hedef sha256 (sha256sum dosya ile hesaplayın)');
      }
      const target = parseTarget(targetRaw);
      const entries = await loadScope();
      if (!entries.length) throw new UserError('Kapsam boş: önce /scope add. (Kapalı varsayılan)');
      if (!target || !inScope(target, entries)) throw new UserError(`${targetRaw} kapsam dışında. Reddedildi.`);
      if ((doc.file_size ?? 0) > MAX_BYTES) throw new UserError('Dosya çok büyük.');
      const ev = await addEvidence({ target, doc, sha256: sha, userId });
      await reply(`Kasaya alındı:\n${line(ev)}`);
    },
  },
  list: {
    description: 'Son deliller (admin)',
    run: async ({ userId, reply }) => {
      await requireAdmin(userId);
      const rows = (await db.select().from(evidence).limit(200).all()).filter((e) => !e.deletedAt)
        .sort((a, b) => b.createdAt - a.createdAt).slice(0, 10);
      await reply(rows.length ? `<b>Deliller</b>\n${rows.map(line).join('\n')}` : 'Kasa boş.');
    },
  },
  verify: {
    description: 'Kendi kopyanızın SHA-256 değerini ve zinciri doğrula: /verify id sha256 (admin)',
    run: async ({ userId, args, reply }) => {
      await requireAdmin(userId);
      const [id = '', sha = ''] = args.split(/\s+/).filter(Boolean);
      const ev = await mustGet(id);
      const same = SHA_RE.test(sha.toLowerCase()) && sha.toLowerCase() === ev.sha256;
      const chain = verifyChain(await chainOf(ev.id), ev.sha256);
      await appendAudit(ev, await actorRef(userId), 'verify', `bytes=${same};chain=${chain.ok}`);
      await reply([
        `<b>${ev.id}</b> doğrulama`,
        `İçerik SHA-256: ${same ? '✅ aynı' : '❌ FARKLI'}`,
        `Gözetim zinciri: ${chain.ok ? '✅ sağlam' : `❌ ${chain.brokenAt}. satırda kırık`}`,
      ].join('\n'));
    },
  },
  audit: {
    description: 'Gözetim kaydı: /audit id (admin)',
    run: async ({ userId, args, reply }) => {
      await requireAdmin(userId);
      const ev = await mustGet(args.trim());
      const rows = await chainOf(ev.id);
      const chain = verifyChain(rows, ev.sha256);
      const out = rows.slice(-12).map((r) => `${r.seq}. <code>${escapeHtml(r.actor)}</code> ${escapeHtml(r.action)} ${escapeHtml(r.detail)}`);
      await reply(`<b>${ev.id}</b> (${chain.ok ? 'zincir sağlam' : `zincir ${chain.brokenAt}. satırda kırık`})\n${out.join('\n')}`);
    },
  },
  transfer: {
    description: 'Gözetimi devret: /transfer id kullanıcı (admin)',
    run: async ({ userId, args, reply }) => {
      await requireAdmin(userId);
      const [id = '', toText = ''] = args.split(/\s+/).filter(Boolean);
      const ev = await mustGet(id);
      const to = /^\d{1,15}$/.test(toText) ? Number(toText) : 0;
      if (ev.custodian !== userId) throw new UserError('Yalnızca şu anki gözetimci devredebilir.');
      if (!to || to === userId || !(await isAdmin(to))) throw new UserError('Alıcı başka bir yetkili admin olmalı.');
      const t = { id: newId('T'), evidenceId: ev.id, fromUser: userId, toUser: to, status: 'pending', expiresAt: now() + TRANSFER_TTL_SEC };
      await db.insert(transfers).values(t).run();
      await appendAudit(ev, await actorRef(userId), 'transfer-requested', `to=${await actorRef(to)};tid=${t.id}`);
      await send(to, `Size bir delilin gözetimi devrediliyor:\n${line(ev)}\n(24 saat geçerli)`, {
        reply_markup: inlineKeyboard([[{ text: '✅ Kabul', data: `dk:acc:${t.id}` }, { text: '❌ Reddet', data: `dk:rej:${t.id}` }]]),
      });
      await reply(`Devir isteği gönderildi (<code>${t.id}</code>).`);
    },
  },
  grant: {
    description: 'Süreli inceleme izni: /grant id kullanıcı dakika (admin)',
    run: async ({ userId, args, reply }) => {
      await requireAdmin(userId);
      const [id = '', whoText = '', minText = '15'] = args.split(/\s+/).filter(Boolean);
      const ev = await mustGet(id);
      const who = /^\d{1,15}$/.test(whoText) ? Number(whoText) : 0;
      if (ev.custodian !== userId) throw new UserError('İzni yalnızca gözetimci verir.');
      if (!who || !(await isAdmin(who))) throw new UserError('İnceleyen yetkili bir admin olmalı.');
      const minutes = Math.min(GRANT_MAX, Math.max(GRANT_MIN, Number(minText) || 15));
      const g = { id: `${ev.id}:${who}`, evidenceId: ev.id, userId: who, expiresAt: now() + minutes * 60 };
      await db.insert(grants).values(g).onConflictDoUpdate({ target: grants.id, set: { expiresAt: g.expiresAt } }).run();
      await appendAudit(ev, await actorRef(userId), 'grant-issued', `to=${await actorRef(who)};minutes=${minutes}`);
      await reply(`${minutes} dakikalık inceleme izni verildi.`);
    },
  },
  view: {
    description: 'Delili gör (gözetimci ya da süreli izni olan): /view id',
    run: async ({ userId, chatId, args, reply }) => {
      await requireAdmin(userId);
      const ev = await mustGet(args.trim());
      if (!(await canView(ev, userId))) {
        await appendAudit(ev, await actorRef(userId), 'view-refused', 'no custody or grant');
        throw new UserError('Bu delili görme izniniz yok ya da süresi doldu.');
      }
      if (chatId !== userId) throw new UserError('Deliller yalnızca özel sohbette gönderilir.');
      await appendAudit(ev, await actorRef(userId), 'view', '');
      await sendFile(chatId, ev);
      await reply('Gönderildi (iletilemez olarak).');
    },
  },
};

export const bot = createBot({
  title: 'Delil Kasası',
  commands,
  callbacks: {
    'dk:': async ({ userId, rest, reply }) => {
      const [verb, tid = ''] = rest.split(':');
      if (!(await isAdmin(userId)) || !/^T[0-9a-f]{10}$/.test(tid)) return;
      const t = await db.select().from(transfers).where(eq(transfers.id, tid)).get();
      // only the named recipient, once, before it expires
      if (!t || t.toUser !== userId || t.status !== 'pending' || t.expiresAt < now()) return reply('Bu devir size ait değil ya da artık geçerli değil.');
      const ev = await getEvidence(t.evidenceId);
      if (!ev) return reply('Delil artık yok.');
      if (verb === 'acc' && ev.custodian !== t.fromUser) return reply('Gözetim bu arada değişmiş; devir iptal.');
      const me = await actorRef(userId);
      if (verb === 'acc') {
        await setCustodian(ev, userId);
        await setTransfer(t, 'accepted');
        await appendAudit(ev, me, 'transfer-accepted', `tid=${tid}`);
      } else {
        await setTransfer(t, 'rejected');
        await appendAudit(ev, me, 'transfer-rejected', `tid=${tid}`);
      }
      await reply(verb === 'acc' ? 'Gözetim sizde.' : 'Devir reddedildi.');
      try {
        await send(t.fromUser, `<code>${ev.id}</code> devri ${verb === 'acc' ? 'kabul edildi' : 'reddedildi'}.`);
      } catch { /* the chain already has it */ }
    },
  },
  privacyLines: [
    'Adminlerin yüklediği delillerin Telegram dosya kimliği, adı, boyutu, hedefi ve SHA-256 değeri.',
    'Gözetim kaydı: Telegram kimliğiniz yerine bir takma ad.',
    'Devir istekleri ve süreli inceleme izinleri.',
    'Deliller 90 gün sonra silinir. /forget yüklediklerinizi, izinlerinizi ve takma adınızı siler.',
  ],
  forgetHooks: [forgetUser],
});

