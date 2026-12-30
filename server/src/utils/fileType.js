/*
 * Detects a file's real type from its first bytes ("magic numbers"), instead of trusting
 * the type the browser claims. This stops, for example, a web page renamed or labelled
 * as a PDF from being stored and served back as a page.
 */

const startsWith = (buf, bytes, offset = 0) => bytes.every((b, i) => buf[offset + i] === b);
const ascii = (buf, start, end) => buf.subarray(start, end).toString('latin1');

/** @returns {{ mime: string, ext: string } | null} */
export function detectFileType(buf) {
  if (!buf || buf.length === 0) return null;
  if (buf.length < 12) return isPlainText(buf) ? TEXT : null;
  if (startsWith(buf, [0x25, 0x50, 0x44, 0x46, 0x2d])) return { mime: 'application/pdf', ext: 'pdf' }; // %PDF-
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return { mime: 'image/jpeg', ext: 'jpg' };
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { mime: 'image/png', ext: 'png' };
  if (ascii(buf, 0, 6) === 'GIF87a' || ascii(buf, 0, 6) === 'GIF89a') return { mime: 'image/gif', ext: 'gif' };
  if (ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 12) === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  if (ascii(buf, 4, 8) === 'ftyp') {
    const brand = ascii(buf, 8, 12);
    if (['heic', 'heix', 'hevc', 'heim', 'heis', 'mif1', 'msf1'].includes(brand)) return { mime: 'image/heic', ext: 'heic' };
  }
  // Old Office files (.doc, .ppt): an OLE compound file. An old PowerPoint has a "PowerPoint Document"
  // stream (its name is stored in UTF-16); anything else is treated as an old Word document, as before.
  if (startsWith(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    if (buf.includes(Buffer.from('PowerPoint Document', 'utf16le'))) return { mime: 'application/vnd.ms-powerpoint', ext: 'ppt' };
    return { mime: 'application/msword', ext: 'doc' };
  }
  // .pptx and .docx are ZIP files: a presentation has ppt/presentation.xml, a document word/ entries.
  if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04]) && buf.includes(Buffer.from('ppt/presentation.xml'))) {
    return { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', ext: 'pptx' };
  }
  if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04]) && buf.includes(Buffer.from('word/'))) {
    return { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: 'docx' };
  }
  // Plain text has no magic number: it is accepted when the whole file is readable UTF-8 text.
  // It is always stored as .txt and served as text/plain, so it is never opened as a web page.
  if (isPlainText(buf)) return TEXT;
  return null;
}

const TEXT = { mime: 'text/plain', ext: 'txt' };
const utf8 = new TextDecoder('utf-8', { fatal: true });

/** Valid UTF-8 with no binary control characters (tabs, new lines and form feeds are fine). */
function isPlainText(buf) {
  let text;
  try {
    text = utf8.decode(buf);
  } catch {
    return false;
  }
  return !/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/.test(text);
}
