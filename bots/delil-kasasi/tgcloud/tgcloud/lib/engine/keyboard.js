/** UTF-8 length. Telegram Serverless documents no TextEncoder, so count the bytes here. */
export function utf8Length(s) {
  let n = 0;
  for (const ch of String(s)) {
    const c = ch.codePointAt(0);
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

/** Build an inline_keyboard markup while enforcing Telegram's 64-byte callback_data limit. */
export function inlineKeyboard(rows) {
  return {
    inline_keyboard: rows.map((row) =>
      row.map((btn) => {
        if (btn.data !== undefined) {
          const bytes = utf8Length(btn.data);
          if (bytes > 64) throw new Error(`callback_data exceeds 64 bytes (${bytes}): ${btn.data}`);
          return { text: btn.text, callback_data: btn.data };
        }
        if (btn.url !== undefined) return { text: btn.text, url: btn.url };
        throw new Error('Button must define either data or url');
      }),
    ),
  };
}
