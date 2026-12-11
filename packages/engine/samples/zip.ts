import JSZip from 'jszip';
import { SAMPLE_DATE } from './types.js';

/**
 * Office files are zips that embed "now" (entry times and docProps/core.xml dates).
 * Rewrite both to SAMPLE_DATE so the same content always gives the same bytes.
 */
export async function normaliseOfficeZip(buffer: Buffer): Promise<Buffer> {
  const [y, m, d] = SAMPLE_DATE.split('-').map(Number);
  // JSZip writes DOS times with UTC getters, so build the date in UTC: same bytes in every time zone.
  const entryDate = new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1, d ?? 1, 9, 0, 0));
  const iso = `${SAMPLE_DATE}T09:00:00Z`;
  const src = await JSZip.loadAsync(buffer);
  // The docx library gives hyperlinks random relationship ids ("rIdtqfrqr7vu…"); renumber them in order.
  const rels = src.files['word/_rels/document.xml.rels'];
  const idMap = new Map<string, string>();
  if (rels) {
    for (const m of (await rels.async('string')).matchAll(/Id="(rId[A-Za-z0-9_-]{16,})"/g)) {
      if (m[1] && !idMap.has(m[1])) idMap.set(m[1], `rIdHyperlink${idMap.size + 1}`);
    }
  }
  const out = new JSZip();
  for (const name of Object.keys(src.files)) {
    const file = src.files[name];
    if (!file || file.dir) continue;
    let content = await file.async('nodebuffer');
    if (idMap.size > 0 && (name.endsWith('.xml') || name.endsWith('.rels'))) {
      let xml = content.toString('utf8');
      for (const [from, to] of idMap) xml = xml.split(`"${from}"`).join(`"${to}"`);
      content = Buffer.from(xml, 'utf8');
    }
    if (name === 'docProps/core.xml') {
      content = Buffer.from(
        content
          .toString('utf8')
          .replace(/(<dcterms:(created|modified)[^>]*>)[^<]*(<\/dcterms:\2>)/g, `$1${iso}$3`),
        'utf8',
      );
    }
    out.file(name, content, { date: entryDate, createFolders: false });
  }
  return out.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
}
