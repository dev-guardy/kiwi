/**
 * Bytes to text for the formats that are text: plain text, Markdown, CSV, HTML, mail.
 *
 * Korean files come in UTF-8, in UTF-16 (Notepad's "Unicode"), and in CP949 from older
 * Windows programs, usually without saying which. A byte order mark wins. Then valid
 * UTF-8 with any byte beyond ASCII is UTF-8, whatever the file declares: a page saved
 * again by a browser or an editor keeps its old <meta charset> over new UTF-8 bytes,
 * while text in a legacy encoding is almost never valid UTF-8 by chance. Then an
 * encoding the file declares; then UTF-8; then CP949.
 */

/** The WHATWG "euc-kr" decoder is CP949 (Unified Hangul Code), a superset of EUC-KR. */
const LEGACY = 'euc-kr';

export function decodeText(data: Uint8Array, declared?: string): string {
  if (data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf)
    return new TextDecoder('utf-8').decode(data.subarray(3));
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data.subarray(2));
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data.subarray(2));
  const utf8 = strictUtf8(data);
  if (utf8 !== undefined && hasNonAscii(data)) return utf8;
  if (declared && !/^(?:utf-?8|us-ascii|ascii)$/i.test(declared.trim())) {
    try {
      const d = new TextDecoder(declared.trim().toLowerCase());
      // "replacement" is what the standard maps dangerous encodings (ISO-2022-KR and the like) to: it decodes nothing.
      if (d.encoding !== 'replacement') return d.decode(data);
    } catch {
      /* a label this runtime does not know: guess as for an undeclared file */
    }
  }
  return utf8 ?? new TextDecoder(LEGACY).decode(data);
}

function strictUtf8(data: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return undefined;
  }
}

function hasNonAscii(data: Uint8Array): boolean {
  for (let i = 0; i < data.length; i++) if (data[i]! >= 0x80) return true;
  return false;
}

/**
 * Whether the bytes are binary rather than text: a NUL in the first 8 KiB of a file without
 * a UTF-16 byte order mark. Text formats are recognised by their names, which can lie.
 */
export function looksBinary(data: Uint8Array): boolean {
  if ((data[0] === 0xff && data[1] === 0xfe) || (data[0] === 0xfe && data[1] === 0xff)) return false;
  const n = Math.min(data.length, 8192);
  for (let i = 0; i < n; i++) if (data[i] === 0) return true;
  return false;
}

/** Text with Windows, old Mac and Unix line ends, split into lines. */
export const splitLines = (text: string): string[] => text.split(/\r\n|\n|\r/);
