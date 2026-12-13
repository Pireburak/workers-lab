import type { Dictionary } from '@workers-lab/engine';

export const tr: Dictionary = {
  status_title: '<b>Gökhan: son 24 saat</b>',
  status_body:
    'Tuzak isabeti: <b>{hits}</b>\nFarklı ziyaretçi: <b>{visitors}</b>\nSahte anahtar kullanımı: <b>{tokens}</b>\nEn çok istenen: {top}',
  status_none: 'yok',
  rules_title: '<b>WAF kuralları</b> (yukarıdan aşağıya, ilk eşleşen kazanır)',
  test_usage: 'Kullanım: /test GET /.env [user-agent]',
  test_bad: 'Bu istek okunamadı. Yöntem ve / ile başlayan bir yol ver. (Kapalı varsayılan: reddedildi.)',
  test_result: '<code>{method} {path}</code> → <b>{action}</b> (kural: <code>{rule}</code>)',
  test_logged: 'Ayrıca etiketlendi: {rules}',
  sub_ok: 'Bu sohbet uyarılara ve günlük özete eklendi.',
  unsub_ok: 'Bu sohbet uyarılardan çıkarıldı.',
  token_usage: 'Kullanım: /token etiket (1-30 karakter: harf, rakam, tire, alt çizgi)',
  token_ok:
    'Yeni sahte anahtar (bir kez gösterilir, yalnızca özeti saklanır):\n<code>{token}</code>\nEtiket: <b>{label}</b>\nBunu bir depoya, panoya ya da belgeye bırak. Biri kullanırsa uyarı gelir.',
  alert_spike: '<b>Tuzak yoğunluğu</b>: bu saatte {hits} isabet oldu (eşik {threshold}).',
  alert_token: '<b>Sahte anahtar kullanıldı</b>\nEtiket: <b>{label}</b>\nÜlke: {country}\nBir saldırgan çaldığı anahtarı denedi.',
  digest_title: '<b>Gökhan günlük özet</b>',
};

export const en: Dictionary = {
  status_title: '<b>Gökhan: last 24 hours</b>',
  status_body:
    'Decoy hits: <b>{hits}</b>\nDistinct visitors: <b>{visitors}</b>\nHoneytoken uses: <b>{tokens}</b>\nMost requested: {top}',
  status_none: 'none',
  rules_title: '<b>WAF rules</b> (top to bottom, the first match wins)',
  test_usage: 'Usage: /test GET /.env [user-agent]',
  test_bad: 'That request could not be read. Give a method and a path that starts with /. (Fail closed: refused.)',
  test_result: '<code>{method} {path}</code> → <b>{action}</b> (rule: <code>{rule}</code>)',
  test_logged: 'Also tagged: {rules}',
  sub_ok: 'This chat now gets alerts and the daily digest.',
  unsub_ok: 'This chat no longer gets alerts.',
  token_usage: 'Usage: /token label (1-30 characters: letters, digits, hyphen, underscore)',
  token_ok:
    'New honeytoken (shown once, only its hash is stored):\n<code>{token}</code>\nLabel: <b>{label}</b>\nLeave it in a repo, a board or a document. If anyone uses it, you get an alert.',
  alert_spike: '<b>Decoy spike</b>: {hits} hits this hour (threshold {threshold}).',
  alert_token: '<b>Honeytoken used</b>\nLabel: <b>{label}</b>\nCountry: {country}\nAn attacker tried a credential they stole.',
  digest_title: '<b>Gökhan daily digest</b>',
};
