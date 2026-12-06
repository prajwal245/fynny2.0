/**
 * Facts about an incoming file, read without looking at what is in it beyond what the checks need. Pure.
 * Nothing here is stored as a copy of the file; the gate keeps only counts, codes and the pages a statement itself prints.
 */

/** "Page 2 of 5", "Page 2/5", "Page No .: 2" with a total. Returns the pages the text proves exist and the total it claims, if any. */
export function printedPages(text: string): { total: number | null; seen: number[] } {
  const seen = new Set<number>();
  let total: number | null = null;
  for (const m of text.matchAll(/\bpage\s*(?:no\s*\.?\s*[:.]?\s*)?(\d{1,4})\s*(?:of|\/)\s*(\d{1,4})\b/gi)) {
    const n = Number(m[1]), t = Number(m[2]);
    if (n >= 1 && t >= n && t <= 2000) { seen.add(n); total = Math.max(total ?? 0, t); }
  }
  return { total, seen: [...seen].sort((a, b) => a - b) };
}

/** Pixel size from the file header: PNG and JPEG. Null for anything else or a damaged header. */
export function imageSize(bytes: Uint8Array): { w: number; h: number } | null {
  if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { w: dv.getUint32(16), h: dv.getUint32(20) };
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) { i++; continue; }
      const marker = bytes[i + 1]!;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const len = (bytes[i + 2]! << 8) | bytes[i + 3]!;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { h: (bytes[i + 5]! << 8) | bytes[i + 6]!, w: (bytes[i + 7]! << 8) | bytes[i + 8]! };
      i += 2 + len;
    }
  }
  return null;
}

/**
 * How much of a read text is not text: a scan that was too blurry comes back as stray symbols and broken words. The share of characters that are
 * neither letters, digits, spaces nor the punctuation a statement uses; 0 for clean text.
 */
export function garbleRatio(text: string): number {
  const body = text.replace(/\s+/g, "");
  if (body.length < 30) return 0;
  const odd = body.replace(/[A-Za-z0-9.,:;/\-()&'%₹*+#@_]/g, "");
  return odd.length / body.length;
}

/** The share of whitespace-separated words that look like a word or an amount; the rest are fragments. Low for text read from a blurred scan. */
export function wordShare(text: string): number {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 8) return 1;
  const ok = words.filter((w) => /^[A-Za-z]{2,}[.,:;]?$/.test(w) || /^-?[\d,]+(\.\d{1,2})?(Dr|Cr)?$/.test(w) || /^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}$/.test(w) || /^[A-Z0-9/\-]{3,}$/.test(w));
  return ok.length / words.length;
}
