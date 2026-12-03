// ==============================|| API - DOWNLOAD FILE NAME ||============================== //

/**
 * The file name a Content-Disposition header gives, or null when it gives none.
 * The server names its downloads (app/export.py), so the page does not build
 * those names itself. Reads `filename*=UTF-8''…` first, then `filename="…"`.
 */
export function filenameFromDisposition(header) {
  if (!header) return null;
  const encoded = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header);
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1].trim());
    } catch {
      // a malformed encoding: fall through to the plain name
    }
  }
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(header);
  const name = plain && (plain[1] ?? plain[2]).trim();
  return name || null;
}
