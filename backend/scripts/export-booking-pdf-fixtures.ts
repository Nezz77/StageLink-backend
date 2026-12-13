import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { BUILD_FINGERPRINT } from '../generated/migration-version.js';
import { renderBookingDocument } from '../shared/booking-documents.js';
import { bookingPdfFixtures } from '../tests/fixtures/booking-documents.js';

async function main() {
  const [target, ...extra] = process.argv.slice(2);
  if (!target || extra.length) throw new Error('Pass one new output directory for the synthetic booking PDFs.');
  const output = resolve(target);
  await mkdir(output, { mode: 0o700 });
  for (const { name, record } of bookingPdfFixtures) {
    await writeFile(join(output, name + '.pdf'), await renderBookingDocument(record), { flag: 'wx', mode: 0o600 });
  }
  console.log(JSON.stringify({ output, buildFingerprint: BUILD_FINGERPRINT, samples: bookingPdfFixtures.length }));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Could not export the synthetic booking PDFs.');
  process.exitCode = 1;
});
