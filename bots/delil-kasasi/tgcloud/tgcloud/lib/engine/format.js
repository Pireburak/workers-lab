/**
 * Escape HTML special characters for Telegram HTML parse_mode.
 * External or user-supplied text is always treated as data.
 */
export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Join lines into messages of at most `maxLen` characters, never cutting a line (so never a tag). */
export function chunkLines(lines, maxLen = 4000) {
  const out = [];
  let chunk = '';
  for (const line of lines) {
    if (chunk && chunk.length + line.length + 1 > maxLen) {
      out.push(chunk);
      chunk = line;
    } else {
      chunk = chunk ? `${chunk}\n${line}` : line;
    }
  }
  if (chunk) out.push(chunk);
  return out;
}
