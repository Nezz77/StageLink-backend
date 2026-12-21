import { createHash } from 'node:crypto';
import { bookingPdfContentDigest, maxBookingDocumentBytes } from '../shared/booking-documents.js';

export function isPrivateNoStore(response: Response) {
  const directives = response.headers.get('Cache-Control')?.toLowerCase().split(',').map(part => part.trim());
  return Boolean(directives?.includes('private') && directives.includes('no-store') && !directives.includes('public'));
}

export async function verifiedPdfDownload(response: Response | null, filename: string) {
  const encoding = response?.headers.get('Content-Encoding');
  if (response?.status !== 200 || response.headers.get('Content-Type') !== 'application/pdf' ||
    response.headers.get('Content-Disposition') !== 'attachment; filename="' + filename + '"' ||
    !isPrivateNoStore(response) || (encoding && encoding.toLowerCase() !== 'identity')) {
    await response?.body?.cancel().catch(() => undefined);
    return null;
  }
  const digest = await pdfBodyDigest(response, maxBookingDocumentBytes);
  return digest && response.headers.get('Content-Digest') === bookingPdfContentDigest(digest) ? digest : null;
}

export async function pdfBodyDigest(response: Response, limit: number) {
  const length = response.headers.get('Content-Length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) return null;
  const hash = createHash('sha256');
  const magic = Buffer.alloc(5);
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (bytes < magic.length) magic.set(value.subarray(0, magic.length - bytes), bytes);
      bytes += value.byteLength;
      if (bytes > limit) return null;
      hash.update(value);
    }
    const encoding = response.headers.get('Content-Encoding');
    if (magic.toString('ascii') !== '%PDF-' || (length !== null && (!encoding || encoding === 'identity') && bytes !== Number(length))) return null;
    return hash.digest('hex');
  } catch { return null; }
  finally { await reader.cancel().catch(() => undefined); }
}
