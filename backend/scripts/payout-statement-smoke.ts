import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { bookingPdfContentDigest, bookingPdfIntegrityStatus, documentNumber, documentSnapshot } from '../shared/booking-documents.js';
import { stripeBankPayoutCheck, stripeBankSettlementAudit } from '../shared/payments/stripe-bank-payouts.js';
import { pdfBodyDigest } from './pdf-smoke-body.js';
import { settledRefundAudit } from './payment-smoke.js';

const httpsOrigin = z.url({ protocol: /^https$/ }).refine(raw => {
  const { origin } = new URL(raw);
  return raw === origin || raw === origin + '/';
}).transform(raw => new URL(raw).origin);
const id = z.uuid().transform(value => value.toLowerCase());
const settings = z.object({
  STAGELINK_SMOKE_ORIGIN: httpsOrigin,
  STAGELINK_SMOKE_BOOKING_ID: id,
  STAGELINK_SMOKE_PAYOUT_SETTLEMENT_DOCUMENT_ID: id,
  STAGELINK_SMOKE_PAYOUT_REVERSAL_DOCUMENT_ID: id.optional(),
  STAGELINK_SMOKE_PAYOUT_ORDER_ID: id.optional(),
  STAGELINK_SMOKE_DAMAGE_CLAIM_ID: id.optional(),
  STAGELINK_SMOKE_ARBITRATION_ID: id.optional(),
});
const token = z.string().max(4096).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
const sessions = z.object({ admin: token, provider: token, customer: token }).strict();
const document = z.object({
  id, bookingId: id, number: z.string(), status: z.literal('ready'),
  currency: z.literal('LKR'), environment: z.literal('sandbox'), snapshot: documentSnapshot,
});
const minor = z.number().int().nonnegative().max(2_147_483_647);
const positive = minor.positive();
const manualRefundState = z.enum(['awaiting_review', 'review_required', 'settled']).nullable();
const gatewayRefundState = z.enum(['processing', 'pending', 'uncertain', 'failed', 'succeeded']).nullable();
const gatewayRefundExecution = z.object({ execution: z.object({
  id, orderId: id, amountMinor: positive, state: z.literal('succeeded'), claimId: id.optional(), arbitrationId: id.optional(),
}).nullable() });
const paymentOrders = z.object({ items: z.array(z.object({
  id, bookingId: id, purpose: z.enum(['advance', 'balance', 'deposit']), amountMinor: positive,
  currency: z.literal('LKR'), status: z.enum(['open', 'pending', 'failed', 'cancelled', 'paid', 'review']),
})).max(3) });
const manualRefundHistory = z.object({ items: z.array(z.object({
  id, orderId: id, claimId: id.nullable(), arbitrationId: id.nullable(), amountMinor: positive, state: manualRefundState,
})).max(30) });
const manualRefundAudit = z.object({
  evidenceId: id, bookingId: id, orderId: id, claimId: id.nullable(), arbitrationId: id.nullable(),
  currency: z.literal('LKR'), mode: z.literal('sandbox'), amountMinor: positive, passed: z.boolean(),
  receiptPdfIntegrity: bookingPdfIntegrityStatus,
  checks: z.object({
    approvedAllocation: z.boolean(), independentReview: z.boolean(), originalReservation: z.boolean(),
    settlementPosted: z.boolean(), receiptLinked: z.boolean(),
  }),
});
const payoutEvidence = z.object({ settlement: z.object({
  id, payoutId: id, journalId: id, revision: positive, amountMinor: positive, destinationRevision: positive,
  currency: z.literal('LKR'), environment: z.literal('sandbox'), state: z.enum(['settled', 'reversed']),
  recordedBy: id, reviewedBy: id, reviewedAt: z.iso.datetime(),
  reversal: z.object({ settlementId: id, journalId: id, actorId: id }).nullable(),
}) });
const payoutLedgerAudit = z.object({
  payoutId: id, bookingId: id, settlementId: id, journalId: id, amountMinor: positive,
  currency: z.literal('LKR'), environment: z.literal('sandbox'), state: z.enum(['settled', 'reversed']), passed: z.boolean(),
  checks: z.object({
    originalReservation: z.literal(true), independentReview: z.literal(true), settlementPosted: z.literal(true),
    settlementStatement: z.literal(true), reversalPosted: z.literal(true).nullable(), reversalStatement: z.literal(true).nullable(),
  }),
});
const claimEvidence = z.object({ claim: z.object({
  id, bookingId: id, status: z.literal('reserved'), currency: z.literal('LKR'),
  depositMinor: positive, deductionMinor: positive, refundMinor: minor,
  stripeRefundState: gatewayRefundState, payHereRefundState: gatewayRefundState, manualPayHereRefundState: manualRefundState,
}) });
const arbitrationEvidence = z.object({
  id, disputeId: id, payoutId: id, currency: z.literal('LKR'), execution: z.enum(['settled', 'review_required']),
  manualSandboxPayoutState: z.enum(['settled', 'reversed']).nullable(), heldMinor: positive,
  payoutMinor: positive, feeMinor: minor, refundMinor: minor,
  refundItems: z.array(z.object({
    orderId: id, capturedMinor: positive, refundMinor: minor,
    stripeRefundState: gatewayRefundState, payHereRefundState: gatewayRefundState, manualPayHereRefundState: manualRefundState,
  })),
});
const disputeEvidence = z.object({ id, bookingId: id, decision: z.object({ id }) });

class SmokeConfigError extends Error {}

export function payoutStatementSmokeConfig(env: NodeJS.ProcessEnv, rawSessions: unknown) {
  const parsed = settings.safeParse(env);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map(issue => String(issue.path[0])))];
    throw new SmokeConfigError('Check payout statement smoke settings: ' + fields.join(', '));
  }
  const credentials = sessions.safeParse(rawSessions);
  if (!credentials.success || new Set(Object.values(credentials.data)).size !== 3) {
    throw new SmokeConfigError('Supply distinct administrator, provider and customer access tokens.');
  }
  const {
    STAGELINK_SMOKE_ORIGIN: origin, STAGELINK_SMOKE_BOOKING_ID: bookingId,
    STAGELINK_SMOKE_PAYOUT_SETTLEMENT_DOCUMENT_ID: settlementId,
    STAGELINK_SMOKE_PAYOUT_REVERSAL_DOCUMENT_ID: reversalId,
    STAGELINK_SMOKE_PAYOUT_ORDER_ID: payoutId,
    STAGELINK_SMOKE_DAMAGE_CLAIM_ID: damageClaimId,
    STAGELINK_SMOKE_ARBITRATION_ID: arbitrationId,
  } = parsed.data;
  if (settlementId === reversalId) throw new SmokeConfigError('Use distinct settlement and reversal documents.');
  if (damageClaimId && arbitrationId) throw new SmokeConfigError('Select one payout allocation to check.');
  if ((damageClaimId || arbitrationId) && !payoutId) throw new SmokeConfigError('Supply the matching payout order ID.');
  return { origin, bookingId, settlementId, reversalId, payoutId, damageClaimId, arbitrationId, ...credentials.data };
}

type Config = ReturnType<typeof payoutStatementSmokeConfig>;
type Check = { check: string; passed: boolean; status?: number };
const downloadLimit = 1024 * 1024;
const statementPath = (documentId: string) => '/api/v1/documents/' + documentId;

export async function runPayoutStatementSmoke(config: Config, send = fetch) {
  async function request(path: string, accessToken: string | undefined, accept: string) {
    try {
      return await send(new URL(path, config.origin), {
        method: 'GET', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20_000),
        headers: {
          Accept: accept, ...(accept === 'application/pdf' ? { 'Accept-Encoding': 'identity' } : {}),
          ...(accessToken ? { Authorization: 'Bearer ' + accessToken } : {}),
        },
      });
    } catch { return null; }
  }

  async function readJson<T>(path: string, accessToken: string, schema: z.ZodType<T>) {
    const response = await request(path, accessToken, 'application/json');
    if (response?.status !== 200) {
      await response?.body?.cancel().catch(() => undefined);
      return null;
    }
    try {
      return schema.parse(await response.json());
    } catch { return null; }
  }

  async function readStatement(documentId: string) {
    const row = await readJson(statementPath(documentId), config.admin, document);
    if (!row || row.id !== documentId || row.bookingId !== config.bookingId || row.number !== documentNumber('settlement', documentId)) return null;
    const { snapshot } = row;
    if (snapshot.kind !== 'settlement' || snapshot.version === 1 || snapshot.damageClaimId !== config.damageClaimId ||
      snapshot.arbitrationId !== config.arbitrationId || snapshot.netMinor <= 0 ||
      snapshot.grossMinor !== snapshot.platformFeeMinor + snapshot.netMinor) return null;
    return snapshot;
  }

  async function verifyStripeSettlement(payoutId: string, reference: { settlementId: string; journalId: string }): Promise<Check[]> {
    const path = `/api/v1/admin/payouts/${payoutId}/stripe-transfer`;
    const historical = config.reversalId !== undefined;
    const auditPath = path + '/bank-settlements/' + reference.settlementId + '/audit';
    const audit = await readJson(auditPath + (historical ? '?verifyProvider=true' : ''), config.admin, stripeBankSettlementAudit);
    const reversalCheck = historical ? true : null;
    const matches = audit?.passed && audit.payoutId === payoutId && audit.settlementId === reference.settlementId &&
      audit.journalId === reference.journalId && audit.balanceTransactionId !== null &&
      audit.settlementDocumentId === config.settlementId && audit.reversalDocumentId === (config.reversalId ?? null) &&
      audit.state === (historical ? 'review_required' : 'settled') && audit.checks.originalReservation &&
      audit.checks.transferPosted && audit.checks.settlementPosted && audit.checks.settlementStatement &&
      audit.checks.reversalPosted === reversalCheck && audit.checks.reversalStatement === reversalCheck;
    const checks = [{ check: 'stripe_payout_ledger_matches_documents', passed: Boolean(matches) }];
    if (historical) {
      checks.push({ check: 'stripe_provider_matches_payout_reversal', passed: Boolean(matches && audit.providerReversalStatus === 'confirmed') });
    } else if (matches) {
      const query = new URLSearchParams({ bankPayoutId: audit.bankPayoutId });
      const provider = await readJson(path + '/bank-payout?' + query, config.admin, stripeBankPayoutCheck);
      checks.push({ check: 'stripe_provider_matches_bank_settlement', passed: Boolean(
        provider?.status === 'included' && provider.stripePayoutStatus === 'paid' && provider.bankPayoutId === audit.bankPayoutId &&
        provider.stripeAccountId === audit.stripeAccountId && provider.transferId === audit.transferId &&
        provider.balanceTransactionId === audit.balanceTransactionId,
      ) });
    }
    return checks;
  }

  async function verifyManualRefund(orderId: string, amountMinor: number) {
    const path = `/api/v1/admin/payment-orders/${orderId}/manual-payhere-refunds`;
    const history = await readJson(path, config.admin, manualRefundHistory);
    const latest = history?.items[0];
    const claimId = config.damageClaimId ?? null;
    const arbitrationId = config.arbitrationId ?? null;
    if (!latest || latest.state !== 'settled' || latest.orderId !== orderId || latest.amountMinor !== amountMinor ||
      latest.claimId !== claimId || latest.arbitrationId !== arbitrationId) return false;
    const audit = await readJson(path + '/' + latest.id + '/audit', config.admin, manualRefundAudit);
    return Boolean(audit?.passed && audit.evidenceId === latest.id && audit.orderId === orderId && audit.bookingId === config.bookingId &&
      audit.amountMinor === amountMinor && audit.claimId === claimId && audit.arbitrationId === arbitrationId &&
      audit.receiptPdfIntegrity === 'verified' && Object.values(audit.checks).every(Boolean));
  }

  async function verifyGatewayRefund(gateway: 'stripe' | 'payhere', orderId: string, amountMinor: number) {
    const allocation = config.damageClaimId ? `damage-claims/${config.damageClaimId}`
      : `arbitrations/${config.arbitrationId}/items/${orderId}`;
    const result = await readJson(`/api/v1/admin/${allocation}/${gateway}-refund`, config.admin, gatewayRefundExecution);
    const execution = result?.execution;
    if (!execution || execution.orderId !== orderId || execution.amountMinor !== amountMinor ||
      execution.claimId !== config.damageClaimId || execution.arbitrationId !== config.arbitrationId) return false;
    const audit = await readJson(`/api/v1/admin/refund-executions/${gateway}/${execution.id}/audit`, config.admin, settledRefundAudit);
    return Boolean(audit?.passed && audit.executionId === execution.id && audit.gateway === gateway &&
      audit.amountMinor === amountMinor && audit.providerStatus === 'confirmed' && audit.source !== null &&
      audit.receiptPdfIntegrity === 'verified' && Object.values(audit.checks).every(Boolean));
  }

  async function download(check: string, documentId: string, accessToken: string) {
    const response = await request(statementPath(documentId) + '/download', accessToken, 'application/pdf');
    const cache = response?.headers.get('Cache-Control')?.toLowerCase().split(',').map(part => part.trim());
    if (response?.status !== 200 || response.headers.get('Content-Type') !== 'application/pdf' ||
      response.headers.get('Content-Disposition') !== 'attachment; filename="' + documentNumber('settlement', documentId) + '.pdf"' ||
      !cache?.includes('private') || !cache.includes('no-store') || cache.includes('public')) {
      await response?.body?.cancel().catch(() => undefined);
      return { check: { check, passed: false, status: response?.status } };
    }
    const encoding = response.headers.get('Content-Encoding');
    const digest = await pdfBodyDigest(response, downloadLimit);
    const verified = digest !== null && (encoding === null || encoding.toLowerCase() === 'identity') &&
      response.headers.get('Content-Digest') === bookingPdfContentDigest(digest);
    return { check: { check, passed: verified, status: 200 }, digest: verified ? digest : null };
  }

  async function denial(check: string, documentId: string, accessToken: string | undefined, expected: number): Promise<Check> {
    const response = await request(statementPath(documentId) + '/download', accessToken, 'application/pdf');
    await response?.body?.cancel().catch(() => undefined);
    return { check, passed: response?.status === expected, status: response?.status };
  }

  const [settled, reversed] = await Promise.all([
    readStatement(config.settlementId), config.reversalId ? readStatement(config.reversalId) : null,
  ]);
  const stripe = settled?.version === 2;
  const fixtureCheck = stripe ? 'linked_stripe_statement_fixtures' : 'linked_manual_statement_fixtures';
  const original = settled?.version === 2 ? settled.bankSettlement : settled?.manualSettlement;
  const reversal = reversed?.version === 2 ? reversed.bankSettlement : reversed?.manualSettlement;
  if (!settled || original?.state !== 'settled' || (stripe && !config.payoutId) ||
    (config.reversalId && (!reversed || settled.version !== reversed.version || reversal?.state !== 'reversed' ||
      original.settlementId !== reversal.settlementId || original.journalId !== reversal.originalJournalId ||
      original.journalId === reversal.journalId ||
      (settled.version === 3 && reversed.version === 3 && settled.manualSettlement.revision !== reversed.manualSettlement.revision) ||
      settled.destinationRevision !== reversed.destinationRevision || settled.grossMinor !== reversed.grossMinor ||
      settled.netMinor !== reversed.netMinor))) {
    return { passed: false, checks: [{ check: fixtureCheck, passed: false }] };
  }

  const checks: Check[] = [{ check: fixtureCheck, passed: true }];
  const state = reversal ? 'reversed' : 'settled';
  if (config.payoutId && settled.version === 2) {
    checks.push(...await verifyStripeSettlement(config.payoutId, settled.bankSettlement));
  } else if (config.payoutId && settled.version === 3) {
    const manual = settled.manualSettlement;
    const path = `/api/v1/admin/payouts/${config.payoutId}/manual-sandbox-settlement`;
    const result = await readJson(path, config.admin, payoutEvidence);
    const evidence = result?.settlement;
    const reviewMatches = Boolean(evidence &&
      evidence.id === manual.settlementId && evidence.payoutId === config.payoutId && evidence.journalId === manual.journalId &&
      evidence.revision === manual.revision && evidence.state === state && evidence.amountMinor === settled.netMinor &&
      evidence.destinationRevision === settled.destinationRevision && evidence.recordedBy !== evidence.reviewedBy &&
      (reversal ? evidence.reversal !== null && evidence.reversal.settlementId === evidence.id &&
        evidence.reversal.journalId === reversal.journalId && evidence.reversal.actorId !== evidence.reviewedBy : evidence.reversal === null));
    checks.push({ check: 'reviewed_payout_matches_document', passed: reviewMatches });
    if (reviewMatches) {
      const audit = await readJson(path + '/' + original.settlementId + '/audit', config.admin, payoutLedgerAudit);
      const reversalCheck = reversal ? true : null;
      checks.push({ check: 'payout_ledger_matches_document', passed: Boolean(audit?.passed &&
        audit.payoutId === config.payoutId && audit.bookingId === config.bookingId &&
        audit.settlementId === original.settlementId && audit.journalId === original.journalId &&
        audit.amountMinor === settled.netMinor && audit.state === state &&
        audit.checks.reversalPosted === reversalCheck && audit.checks.reversalStatement === reversalCheck) });
    }
  }
  if (config.damageClaimId) {
    const result = await readJson(`/api/v1/bookings/${config.bookingId}/damage-claim`, config.customer, claimEvidence);
    const claim = result?.claim;
    checks.push({ check: stripe ? 'rental_claim_matches_stripe_payout' : 'rental_claim_matches_reviewed_payout',
      passed: Boolean(claim && claim.id === config.damageClaimId &&
      claim.bookingId === config.bookingId && claim.deductionMinor === settled.netMinor && settled.platformFeeMinor === 0 &&
      claim.depositMinor === claim.refundMinor + claim.deductionMinor &&
      (claim.refundMinor === 0 || claim.stripeRefundState === 'succeeded' ||
        (!stripe && (claim.manualPayHereRefundState === 'settled' || claim.payHereRefundState === 'succeeded')))),
    });
    if (claim) {
      const depositRefundStates = [claim.manualPayHereRefundState, claim.payHereRefundState, claim.stripeRefundState];
      const requiresRefund = claim.refundMinor > 0 || depositRefundStates.some(refundState => refundState !== null);
      if (requiresRefund) {
        const orders = await readJson(`/api/v1/bookings/${config.bookingId}/payment-orders`, config.customer, paymentOrders);
        const deposits = orders?.items.filter(order => order.purpose === 'deposit');
        const deposit = deposits?.length === 1 ? deposits[0] : undefined;
        const manual = claim.manualPayHereRefundState !== null;
        const gateway = claim.stripeRefundState !== null ? 'stripe' : 'payhere';
        const matches = depositRefundStates.filter(refundState => refundState !== null).length === 1 &&
          claim.refundMinor > 0 && (!stripe || (!manual && gateway === 'stripe')) &&
          deposit?.bookingId === config.bookingId && deposit.status === 'paid' &&
          deposit.amountMinor === claim.depositMinor;
        const passed = matches && (manual
          ? claim.manualPayHereRefundState === 'settled' && await verifyManualRefund(deposit.id, claim.refundMinor)
          : await verifyGatewayRefund(gateway, deposit.id, claim.refundMinor));
        checks.push({ check: manual ? 'manual_payhere_refunds_match_allocation' : 'gateway_refunds_match_allocation', passed });
      }
    }
  }
  if (config.arbitrationId) {
    const decision = await readJson(`/api/v1/arbitrations/${config.arbitrationId}`, config.customer, arbitrationEvidence);
    const dispute = decision && await readJson(`/api/v1/admin/disputes/${decision.disputeId}`, config.admin, disputeEvidence);
    checks.push({ check: stripe ? 'arbitration_matches_stripe_payout' : 'arbitration_matches_reviewed_payout',
      passed: Boolean(decision && dispute &&
      decision.id === config.arbitrationId && decision.payoutId === config.payoutId && dispute.id === decision.disputeId &&
      dispute.bookingId === config.bookingId && dispute.decision.id === decision.id &&
      decision.manualSandboxPayoutState === (stripe ? null : state) &&
      decision.execution === (reversal ? 'review_required' : 'settled') && decision.payoutMinor === settled.netMinor &&
      decision.feeMinor === settled.platformFeeMinor && decision.heldMinor === decision.refundMinor + settled.grossMinor &&
      decision.refundItems.reduce((sum, item) => sum + item.refundMinor, 0) === decision.refundMinor &&
      new Set(decision.refundItems.map(item => item.orderId)).size === decision.refundItems.length &&
      decision.refundItems.every(item => {
        const states = [item.stripeRefundState, item.payHereRefundState, item.manualPayHereRefundState].filter(value => value !== null);
        return item.refundMinor <= item.capturedMinor && (item.refundMinor === 0 ? states.length === 0
          : states.length === 1 && (stripe ? item.stripeRefundState === 'succeeded' : states[0] === 'succeeded' || states[0] === 'settled'));
      })),
    });
    const manual = decision?.refundItems.filter(item => item.manualPayHereRefundState !== null) ?? [];
    if (manual.length) {
      const audits = await Promise.all(manual.map(async item => item.manualPayHereRefundState === 'settled' &&
        item.payHereRefundState === null && item.stripeRefundState === null && item.refundMinor > 0 &&
        await verifyManualRefund(item.orderId, item.refundMinor)));
      checks.push({ check: 'manual_payhere_refunds_match_allocation', passed: audits.every(Boolean) });
    }
    const gatewayRefunds = decision?.refundItems.filter(item => item.stripeRefundState !== null || item.payHereRefundState !== null) ?? [];
    if (gatewayRefunds.length) {
      const audits = await Promise.all(gatewayRefunds.map(item => verifyGatewayRefund(
        item.stripeRefundState !== null ? 'stripe' : 'payhere', item.orderId, item.refundMinor,
      )));
      checks.push({ check: 'gateway_refunds_match_allocation', passed: audits.every(Boolean) });
    }
  }
  const providerDigests = new Map<string, string>();
  const documents = [['settlement', config.settlementId], ...(config.reversalId ? [['reversal', config.reversalId] as const] : [])] as const;
  for (const [kind, documentId] of documents) {
    const [provider, admin, customer, anonymous] = await Promise.all([
      download('provider_' + kind, documentId, config.provider),
      download('admin_' + kind, documentId, config.admin),
      denial('customer_' + kind + '_denied', documentId, config.customer, 404),
      denial('anonymous_' + kind + '_denied', documentId, undefined, 401),
    ]);
    checks.push(provider.check, admin.check, {
      check: kind + '_pdf_matches', passed: provider.digest != null && provider.digest === admin.digest,
    }, customer, anonymous);
    if (provider.digest) providerDigests.set(kind, provider.digest);
  }
  if (config.reversalId) checks.push({
    check: 'settlement_and_reversal_pdfs_differ',
    passed: providerDigests.size === 2 && providerDigests.get('settlement') !== providerDigests.get('reversal'),
  });
  return { passed: checks.every(row => row.passed), checks };
}

if (import.meta.main) {
  async function main() {
    if (process.stdin.isTTY) throw new SmokeConfigError('Supply the staging session JSON through a protected stdin pipe.');
    const config = payoutStatementSmokeConfig(process.env, JSON.parse(readFileSync(0, 'utf8')));
    const report = await runPayoutStatementSmoke(config);
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exitCode = 1;
  }
  main().catch(error => {
    console.error(error instanceof SmokeConfigError ? error.message : 'Payout statement smoke check could not run. Check the protected session JSON.');
    process.exitCode = 1;
  });
}
