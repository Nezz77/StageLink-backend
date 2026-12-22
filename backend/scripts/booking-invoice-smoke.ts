import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { invoiceAudit } from '../api/src/bookings/invoice-audit.js';
import { documentNumber } from '../shared/booking-documents.js';
import { isPrivateNoStore, verifiedPdfDownload } from './pdf-smoke-body.js';

const origin = z.url({ protocol: /^https?$/ }).refine(raw => {
  const url = new URL(raw);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  return (raw === url.origin || raw === url.origin + '/') && (url.protocol === 'https:' || local);
}).transform(raw => new URL(raw).origin);
const id = z.uuid().transform(value => value.toLowerCase());
const settings = z.object({
  STAGELINK_SMOKE_ORIGIN: origin,
  STAGELINK_SMOKE_BOOKING_ID: id,
  STAGELINK_SMOKE_INVOICE_DOCUMENT_ID: id,
});
const token = z.string().max(4096).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
const sessions = z.object({ admin: token, provider: token, customer: token, outsider: token }).strict();
const accessDenial = z.object({ statusCode: z.number().int(), code: z.string() });
const denialCodes = { 401: 'UNAUTHORIZED', 403: 'ROLE_FORBIDDEN', 404: 'DOCUMENT_NOT_FOUND' } as const;

class InvoiceSmokeConfigError extends Error {}

export function bookingInvoiceSmokeConfig(env: NodeJS.ProcessEnv, rawSessions: unknown) {
  const parsed = settings.safeParse(env);
  if (!parsed.success) {
    const fields = parsed.error.issues.map(issue => String(issue.path[0])).join(', ');
    throw new InvoiceSmokeConfigError('Check booking invoice smoke settings: ' + fields);
  }
  const credentials = sessions.safeParse(rawSessions);
  if (!credentials.success || new Set(Object.values(credentials.data)).size !== 4) {
    throw new InvoiceSmokeConfigError('Supply distinct administrator, provider, customer and outsider access tokens.');
  }
  return {
    origin: parsed.data.STAGELINK_SMOKE_ORIGIN,
    bookingId: parsed.data.STAGELINK_SMOKE_BOOKING_ID,
    documentId: parsed.data.STAGELINK_SMOKE_INVOICE_DOCUMENT_ID,
    ...credentials.data,
  };
}

type Config = ReturnType<typeof bookingInvoiceSmokeConfig>;

export async function runBookingInvoiceSmoke(config: Config, send = fetch) {
  const auditPath = '/api/v1/admin/documents/' + config.documentId + '/invoice-audit';
  const downloadPath = '/api/v1/documents/' + config.documentId + '/download';
  const filename = documentNumber('invoice', config.documentId) + '.pdf';

  async function request(path: string, accessToken: string | undefined, accept: string) {
    try {
      return await send(new URL(path, config.origin), {
        method: 'GET', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20_000),
        headers: {
          Accept: accept, 'Accept-Encoding': 'identity',
          ...(accessToken ? { Authorization: 'Bearer ' + accessToken } : {}),
        },
      });
    } catch { return null; }
  }

  async function audit() {
    const response = await request(auditPath, config.admin, 'application/json');
    let passed = false;
    if (response?.status === 200 && isPrivateNoStore(response)) {
      try {
        const report = invoiceAudit.parse(await response.json());
        passed = report.passed && report.documentId === config.documentId && report.bookingId === config.bookingId &&
          report.agreementId !== null && report.checks.acceptedAgreement && report.checks.agreementIntegrity &&
          report.checks.invoiceMatchesAgreement && report.checks.issuerRecorded && report.checks.pdfIntegrity === 'verified';
      } catch { /* An invalid response cannot verify the accepted agreement. */ }
    } else {
      await response?.body?.cancel().catch(() => undefined);
    }
    return { check: 'invoice_matches_accepted_agreement', passed, status: response?.status };
  }

  async function download(role: 'customer' | 'provider' | 'admin') {
    const response = await request(downloadPath, config[role], 'application/pdf');
    const digest = await verifiedPdfDownload(response, filename);
    return { digest, check: { check: role + '_invoice_pdf_verified', passed: digest !== null, status: response?.status } };
  }

  async function denial(
    check: string, path: string, role: 'customer' | 'provider' | 'outsider' | 'anonymous',
    expected: keyof typeof denialCodes,
  ) {
    const response = await request(path, role === 'anonymous' ? undefined : config[role],
      path === downloadPath ? 'application/pdf' : 'application/json');
    if (response?.status !== expected || !isPrivateNoStore(response)) {
      await response?.body?.cancel().catch(() => undefined);
      return { check, passed: false, status: response?.status };
    }
    const error = accessDenial.safeParse(await response.json().catch(() => null));
    return { check, passed: error.success && error.data.statusCode === expected &&
      error.data.code === denialCodes[expected], status: response.status };
  }

  const [agreement, customer, provider, admin, ...denials] = await Promise.all([
    audit(), download('customer'), download('provider'), download('admin'),
    denial('outsider_invoice_hidden', downloadPath, 'outsider', 404),
    denial('anonymous_invoice_denied', downloadPath, 'anonymous', 401),
    denial('customer_audit_denied', auditPath, 'customer', 403),
    denial('provider_audit_denied', auditPath, 'provider', 403),
    denial('anonymous_audit_denied', auditPath, 'anonymous', 401),
  ]);
  const checks = [
    agreement, customer.check, provider.check, admin.check,
    { check: 'authorized_invoice_pdfs_match', passed: customer.digest !== null && customer.digest === provider.digest && customer.digest === admin.digest },
    ...denials,
  ];
  return { passed: checks.every(row => row.passed), checks };
}

if (import.meta.main) {
  async function main() {
    if (process.stdin.isTTY) throw new InvoiceSmokeConfigError('Supply the session JSON through a protected stdin pipe.');
    const config = bookingInvoiceSmokeConfig(process.env, JSON.parse(readFileSync(0, 'utf8')));
    const report = await runBookingInvoiceSmoke(config);
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exitCode = 1;
  }
  main().catch(error => {
    console.error(error instanceof InvoiceSmokeConfigError ? error.message : 'Booking invoice smoke check could not run. Check the protected session JSON.');
    process.exitCode = 1;
  });
}
