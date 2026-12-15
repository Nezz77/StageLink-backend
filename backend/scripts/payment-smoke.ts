import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { providerStatus } from '../shared/payments/reconciliation.js';
import { stripeBankPayoutCheck, stripeBankPayoutId, stripeBankSettlementAudit } from '../shared/payments/stripe-bank-payouts.js';
import { stripeAccountId, stripeCapabilities } from '../shared/payments/stripe-capabilities.js';
import { stripeCurrency } from '../shared/payments/stripe-currencies.js';

const httpsOrigin = z.url({ protocol: /^https$/ }).refine(raw => {
  const { origin } = new URL(raw);
  return raw === origin || raw === origin + '/';
});
const positiveMinor = z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(z.number().int().positive().max(2_147_483_647));
const settings = z.object({
  STAGELINK_SMOKE_ORIGIN: httpsOrigin,
  STAGELINK_SMOKE_GATEWAY: z.enum(['both', 'stripe', 'payhere']).default('both'),
  STAGELINK_SMOKE_STRIPE_ORDER_ID: z.uuid().optional(),
  STAGELINK_SMOKE_PAYHERE_ORDER_ID: z.uuid().optional(),
  STAGELINK_SMOKE_STRIPE_ACCOUNT_ID: stripeAccountId.optional(),
  STAGELINK_SMOKE_RECOVERY_ORDER_ID: z.uuid().optional(),
  STAGELINK_SMOKE_STRIPE_RECOVERY_ORDER_ID: z.uuid().optional(),
  STAGELINK_SMOKE_PAYHERE_RECOVERY_ORDER_ID: z.uuid().optional(),
  STAGELINK_SMOKE_REQUIRE_GATEWAY_RECOVERIES: z.enum(['true', 'false']).default('false'),
  STAGELINK_SMOKE_REQUIRE_CAPTURE_RECEIPTS: z.enum(['true', 'false']).default('false'),
  STAGELINK_SMOKE_PAYHERE_REFUND_EXECUTION_ID: z.uuid().optional(),
  STAGELINK_SMOKE_PAYHERE_REFUND_AMOUNT_MINOR: positiveMinor.optional(),
  STAGELINK_SMOKE_STRIPE_SETTLED_REFUND_ID: z.uuid().optional(),
  STAGELINK_SMOKE_STRIPE_SETTLED_REFUND_AMOUNT_MINOR: positiveMinor.optional(),
  STAGELINK_SMOKE_STRIPE_REVIEW_REFUND_ORDER_ID: z.uuid().optional(),
  STAGELINK_SMOKE_STRIPE_REVIEW_REFUND_AMOUNT_MINOR: positiveMinor.optional(),
  STAGELINK_SMOKE_STRIPE_REVIEW_REFUND_CHARGE_CURRENCY: stripeCurrency.optional(),
  STAGELINK_SMOKE_STRIPE_REVIEW_REFUND_CHARGE_AMOUNT_MINOR: positiveMinor.optional(),
  STAGELINK_SMOKE_PAYHERE_SETTLED_REFUND_ID: z.uuid().optional(),
  STAGELINK_SMOKE_PAYHERE_SETTLED_REFUND_AMOUNT_MINOR: positiveMinor.optional(),
  STAGELINK_SMOKE_STRIPE_PAYOUT_ORDER_ID: z.uuid().optional(),
  STAGELINK_SMOKE_STRIPE_BANK_PAYOUT_ID: stripeBankPayoutId.optional(),
});
const bearer = z.string().max(4096).regex(/^[\w-]+\.[\w-]+\.[\w-]+$/);
const ready = z.object({
  status: z.literal('ready'), dependencies: z.object({ postgres: z.literal('up'), redis: z.literal('up') }),
  schemaVersion: z.string().min(1),
});
const paymentGateway = z.enum(['stripe', 'payhere']);
const reconciliation = z.object({
  orderId: z.uuid(), gateway: paymentGateway.nullable(),
  localStatus: z.enum(['open', 'pending', 'failed', 'cancelled', 'paid', 'review']), localCaptureRecorded: z.boolean(),
  captureEvidence: z.enum(['signed_callback', 'audited_recovery', 'unverified']).nullable(),
  providerStatus, assessment: z.enum(['consistent', 'needs_review', 'inconclusive']), checkedAt: z.iso.datetime(),
  reviewRefund: z.object({ id: z.uuid(), settlementVerified: z.boolean() }).optional(),
});
const recoveries = z.object({ items: z.array(z.object({
  orderId: z.uuid(), gateway: paymentGateway, outcome: z.enum(['captured', 'expired']),
  journalId: z.uuid().nullable(), observedAt: z.iso.datetime(),
})).max(20) });
const receiptAudit = z.object({
  orderId: z.uuid(), receiptId: z.uuid().nullable(), gateway: paymentGateway.nullable(), environment: z.literal('sandbox'),
  captureEvidence: z.enum(['signed_callback', 'audited_recovery', 'unverified']).nullable(), passed: z.boolean(),
  checks: z.object({
    captureVerified: z.boolean(), receiptMatchesCapture: z.boolean(), issuerRecorded: z.boolean(),
    pdfIntegrity: z.enum(['verified', 'not_ready', 'unavailable', 'legacy_unverified', 'mismatch']),
  }),
});
const payHereRefundAudit = z.object({ recovery: z.object({
  executionId: z.uuid(), amountMinor: z.number().int().positive(), journalId: z.uuid(), observedAt: z.iso.datetime(),
}).nullable() });
export const settledRefundAudit = z.object({
  executionId: z.uuid(), gateway: paymentGateway, currency: z.literal('LKR'), environment: z.literal('sandbox'),
  amountMinor: z.number().int().positive(), source: z.enum(['provider', 'audited_recovery']).nullable(),
  providerStatus: z.enum(['confirmed', 'unconfirmed', 'unavailable', 'not_checked', 'changed']), passed: z.boolean(),
  receiptPdfIntegrity: receiptAudit.shape.checks.shape.pdfIntegrity.optional(),
  checks: z.object({ approvedRefund: z.boolean(), originalReservation: z.boolean(), settlementPosted: z.boolean(), receiptLinked: z.boolean() }),
});
const bankSettlements = z.object({ settlements: z.array(z.object({
  id: z.uuid(), transferId: z.uuid(), bankPayoutId: stripeBankPayoutId, balanceTransactionId: z.string().nullable(),
  state: z.enum(['settled', 'review_required']), journalId: z.uuid().nullable(), reversalJournalId: z.uuid().nullable(),
})).max(20) });
const reviewRefundReceipt = z.object({
  orderId: z.uuid(), environment: z.literal('sandbox'), refund: z.object({
    id: z.uuid(), currency: z.literal('LKR'), amountMinor: z.number().int().positive(),
    chargeCurrency: stripeCurrency, chargeAmountMinor: z.number().int().positive(),
    receiptId: z.uuid().nullable(), receiptLinked: z.boolean(), pdfIntegrity: receiptAudit.shape.checks.shape.pdfIntegrity,
  }).nullable(),
});

type Gateway = z.infer<typeof paymentGateway>;
type ReadFailure = { failure: 'http_error'; httpStatus: number } | { failure: 'invalid_response' | 'request_failed' };
type ReadResult<T> = { value: T } | ReadFailure;
type Check = { check: string } & (
  { status: 'pass' | 'review'; evidence?: Record<string, string | boolean | null> } |
  ({ status: 'unavailable' } & ReadFailure)
);

class SmokeConfigError extends Error {}

export function paymentSmokeConfig(env: NodeJS.ProcessEnv, token: string) {
  const result = settings.safeParse(env);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map(issue => String(issue.path[0])))];
    throw new SmokeConfigError('Check payment smoke settings: ' + fields.join(', '));
  }
  const access = bearer.safeParse(token.trim());
  if (!access.success) throw new SmokeConfigError('Supply a StageLink administrator access token through stdin.');
  const {
    STAGELINK_SMOKE_ORIGIN: origin, STAGELINK_SMOKE_GATEWAY: gateway,
    STAGELINK_SMOKE_STRIPE_ORDER_ID: configuredStripeOrder, STAGELINK_SMOKE_PAYHERE_ORDER_ID: configuredPayHereOrder,
    STAGELINK_SMOKE_STRIPE_ACCOUNT_ID: configuredAccount,
    STAGELINK_SMOKE_RECOVERY_ORDER_ID: legacyRecoveryOrder,
    STAGELINK_SMOKE_STRIPE_RECOVERY_ORDER_ID: stripeRecoveryOrder,
    STAGELINK_SMOKE_PAYHERE_RECOVERY_ORDER_ID: payHereRecoveryOrder,
    STAGELINK_SMOKE_REQUIRE_GATEWAY_RECOVERIES: requireGatewayRecoveries,
    STAGELINK_SMOKE_REQUIRE_CAPTURE_RECEIPTS: requireCaptureReceipts,
    STAGELINK_SMOKE_PAYHERE_REFUND_EXECUTION_ID: refundExecutionId, STAGELINK_SMOKE_PAYHERE_REFUND_AMOUNT_MINOR: refundAmount,
    STAGELINK_SMOKE_STRIPE_REVIEW_REFUND_ORDER_ID: configuredReviewOrder,
    STAGELINK_SMOKE_STRIPE_REVIEW_REFUND_AMOUNT_MINOR: reviewRefundAmount,
    STAGELINK_SMOKE_STRIPE_REVIEW_REFUND_CHARGE_CURRENCY: reviewChargeCurrency,
    STAGELINK_SMOKE_STRIPE_REVIEW_REFUND_CHARGE_AMOUNT_MINOR: reviewChargeAmount,
    STAGELINK_SMOKE_STRIPE_PAYOUT_ORDER_ID: payoutOrderId, STAGELINK_SMOKE_STRIPE_BANK_PAYOUT_ID: bankPayoutId,
  } = result.data;
  const stripeOrder = gateway !== 'payhere' ? configuredStripeOrder?.toLowerCase() : undefined;
  const payHereOrder = gateway !== 'stripe' ? configuredPayHereOrder?.toLowerCase() : undefined;
  const connectedAccountId = gateway !== 'payhere' ? configuredAccount : undefined;
  if (legacyRecoveryOrder && (stripeRecoveryOrder || payHereRecoveryOrder)) {
    throw new SmokeConfigError('Use either the general recovery fixture or gateway-specific recovery fixtures.');
  }
  if ((gateway === 'stripe' && payHereRecoveryOrder) || (gateway === 'payhere' && stripeRecoveryOrder)) {
    throw new SmokeConfigError('Use recovery fixtures for the selected gateways only.');
  }
  const missing: string[] = [];
  if (gateway !== 'payhere' && !stripeOrder) missing.push('STAGELINK_SMOKE_STRIPE_ORDER_ID');
  if (gateway !== 'stripe' && !payHereOrder) missing.push('STAGELINK_SMOKE_PAYHERE_ORDER_ID');
  if (gateway === 'both' && !connectedAccountId) missing.push('STAGELINK_SMOKE_STRIPE_ACCOUNT_ID');
  if (requireGatewayRecoveries === 'true') {
    if (gateway !== 'payhere' && !stripeRecoveryOrder) missing.push('STAGELINK_SMOKE_STRIPE_RECOVERY_ORDER_ID');
    if (gateway !== 'stripe' && !payHereRecoveryOrder) missing.push('STAGELINK_SMOKE_PAYHERE_RECOVERY_ORDER_ID');
  }
  if (missing.length) throw new SmokeConfigError('Check payment smoke settings: ' + missing.join(', '));

  const recoveryOrder = legacyRecoveryOrder?.toLowerCase();
  const gatewayRecoveries = ([
    ['stripe', stripeRecoveryOrder],
    ['payhere', payHereRecoveryOrder],
  ] as const).flatMap(([provider, orderId]) => orderId ? [{ provider, orderId: orderId.toLowerCase() }] : []);
  const reviewOrder = configuredReviewOrder?.toLowerCase();
  if ([reviewOrder, reviewRefundAmount, reviewChargeCurrency, reviewChargeAmount].some(value => value !== undefined) &&
    (gateway === 'payhere' || !reviewOrder || !reviewRefundAmount || !reviewChargeCurrency || !reviewChargeAmount)) {
    throw new SmokeConfigError('Select Stripe and supply the review refund order ID, LKR amount, charge currency and charge amount.');
  }
  const orderIds = [stripeOrder, payHereOrder, recoveryOrder, reviewOrder, ...gatewayRecoveries.map(fixture => fixture.orderId)]
    .filter(id => id !== undefined);
  if (new Set(orderIds).size !== orderIds.length) {
    throw new SmokeConfigError('Use distinct sandbox orders for the checkout, recovery and review refund fixtures.');
  }
  if (gateway !== 'stripe' && Boolean(refundExecutionId) !== Boolean(refundAmount)) {
    throw new SmokeConfigError('Supply both the PayHere refund execution ID and the expected refund amount in minor units.');
  }
  if (gateway !== 'payhere' && Boolean(payoutOrderId) !== Boolean(bankPayoutId)) {
    throw new SmokeConfigError('Supply both the StageLink payout order ID and the Stripe bank payout ID.');
  }
  const settledRefunds = ([
    ['stripe', result.data.STAGELINK_SMOKE_STRIPE_SETTLED_REFUND_ID, result.data.STAGELINK_SMOKE_STRIPE_SETTLED_REFUND_AMOUNT_MINOR],
    ['payhere', result.data.STAGELINK_SMOKE_PAYHERE_SETTLED_REFUND_ID, result.data.STAGELINK_SMOKE_PAYHERE_SETTLED_REFUND_AMOUNT_MINOR],
  ] as const).flatMap(([provider, id, amountMinor]) => {
    if (gateway !== 'both' && gateway !== provider) return [];
    if (Boolean(id) !== Boolean(amountMinor)) throw new SmokeConfigError('Supply the settled refund ID and expected minor-unit amount for ' + provider + '.');
    return id && amountMinor ? [{ gateway: provider, executionId: id.toLowerCase(), amountMinor }] : [];
  });
  return {
    origin: new URL(origin).origin, token: access.data, gateway, connectedAccountId,
    settledRefunds,
    stripeOrder, payHereOrder, recoveryOrder, gatewayRecoveries,
    requireCaptureReceipts: requireCaptureReceipts === 'true',
    payHereRefund: gateway !== 'stripe' && refundExecutionId && refundAmount
      ? { executionId: refundExecutionId.toLowerCase(), amountMinor: refundAmount } : undefined,
    stripeReviewRefund: reviewOrder && reviewRefundAmount && reviewChargeCurrency && reviewChargeAmount
      ? { orderId: reviewOrder, amountMinor: reviewRefundAmount, chargeCurrency: reviewChargeCurrency, chargeAmountMinor: reviewChargeAmount }
      : undefined,
    stripeBankPayout: gateway !== 'payhere' && payoutOrderId && bankPayoutId
      ? { payoutOrderId: payoutOrderId.toLowerCase(), bankPayoutId } : undefined,
  };
}

export async function runPaymentSmoke(config: ReturnType<typeof paymentSmokeConfig>, send = fetch) {
  async function read<T>(path: string, schema: z.ZodType<T>, authenticated = true): Promise<ReadResult<T>> {
    let response: Response;
    try {
      response = await send(new URL('/api/v1/' + path, config.origin), {
        method: 'GET', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(20_000),
        headers: { Accept: 'application/json', ...(authenticated ? { Authorization: 'Bearer ' + config.token } : {}) },
      });
    } catch { return { failure: 'request_failed' }; }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { failure: 'http_error', httpStatus: response.status };
    }
    try {
      const parsed = schema.safeParse(await response.json());
      if (parsed.success) return { value: parsed.data };
    } catch { /* JSON and transport errors are reported without response content. */ }
    return { failure: 'invalid_response' };
  }

  const unavailable = (check: string, failure: ReadFailure): Check => ({ check, status: 'unavailable', ...failure });
  async function checkOrder(gateway: Gateway, orderId: string): Promise<Check> {
    const check = `${gateway}_capture_reconciliation`;
    const result = await read(`admin/payment-orders/${orderId}/reconciliation`, reconciliation);
    if ('failure' in result) return unavailable(check, result);
    const row = result.value;
    const matchesFixture = row.orderId === orderId && row.gateway === gateway;
    const passed = matchesFixture && row.localStatus === 'paid' && row.localCaptureRecorded && row.captureEvidence === 'signed_callback' &&
      row.providerStatus === 'captured' && row.assessment === 'consistent';
    return { check, status: passed ? 'pass' : 'review', evidence: {
      matchesFixture, localStatus: row.localStatus, localCaptureRecorded: row.localCaptureRecorded,
      captureEvidence: row.captureEvidence,
      providerStatus: row.providerStatus, assessment: row.assessment,
    } };
  }

  async function checkCaptureReceipt(orderId: string, evidence: 'signed_callback' | 'audited_recovery', provider?: Gateway): Promise<Check> {
    const check = (provider ? provider + '_' : '') + (evidence === 'signed_callback' ? 'capture_receipt' : 'recovery_receipt');
    const result = await read(`admin/payment-orders/${orderId}/capture-receipt-audit`, receiptAudit);
    if ('failure' in result) return unavailable(check, result);
    const row = result.value;
    const matchesFixture = row.orderId === orderId && row.gateway !== null && (!provider || row.gateway === provider) &&
      row.captureEvidence === evidence;
    const { captureVerified, receiptMatchesCapture, issuerRecorded, pdfIntegrity } = row.checks;
    const passed = matchesFixture && row.receiptId !== null && row.passed && captureVerified &&
      receiptMatchesCapture && issuerRecorded && pdfIntegrity === 'verified';
    return { check, status: passed ? 'pass' : 'review', evidence: {
      matchesFixture, captureVerified, receiptMatchesCapture, issuerRecorded, pdfIntegrity,
    } };
  }

  async function checkStripe(accountId: string): Promise<Check> {
    const check = 'stripe_lkr_and_connect_evidence';
    const query = new URLSearchParams({ connectedAccountId: accountId });
    const result = await read('admin/payments/stripe-capabilities?' + query, stripeCapabilities.extend({ checkedAt: z.iso.datetime() }));
    if ('failure' in result) return unavailable(check, result);
    const { status, platform, connectedAccount } = result.value;
    const matchesAccount = connectedAccount?.id === accountId;
    const evidence = {
      providerStatus: status,
      matchesAccount,
      chargesEnabled: platform?.chargesEnabled ?? null,
      lkrChargeCurrencyListed: platform?.lkrChargeCurrencyListed ?? null,
      hasAvailableLkr: platform?.availableLkrMinor == null ? null : BigInt(platform.availableLkrMinor) > 0n,
      hasAvailableLkrCardBalance: platform?.availableLkrCardMinor == null ? null : BigInt(platform.availableLkrCardMinor) > 0n,
      platformControlsAccount: connectedAccount?.platformControlsAccount ?? null,
      transfersActive: connectedAccount?.transfersCapability == null ? null : connectedAccount.transfersCapability === 'active',
      payoutsEnabled: connectedAccount?.payoutsEnabled ?? null,
      lkrBankCurrencyListed: connectedAccount?.lkrBankCurrencyListed ?? null,
      destinationCountryListed: connectedAccount?.destinationCountryListed ?? null,
      automaticLkrBankPayoutReady: connectedAccount?.automaticLkrBankPayoutReady ?? null,
    };
    // The bank payout check verifies the historical route and may succeed after the balance or bank details change.
    const routeReady = config.stripeBankPayout !== undefined ||
      (evidence.hasAvailableLkrCardBalance === true && evidence.automaticLkrBankPayoutReady === true);
    const passed = status === 'checked' && matchesAccount && routeReady && evidence.chargesEnabled === true &&
      evidence.lkrChargeCurrencyListed === true && evidence.platformControlsAccount === true &&
      evidence.transfersActive === true && evidence.payoutsEnabled === true &&
      evidence.lkrBankCurrencyListed === true && evidence.destinationCountryListed === true;
    return { check, status: passed ? 'pass' : 'review', evidence };
  }

  async function checkRecovery(orderId: string, provider?: Gateway): Promise<Check> {
    const check = provider ? `${provider}_checkout_capture_recovery_audit` : 'checkout_capture_recovery_audit';
    const expectedGateway = provider ?? config.gateway;
    const path = `admin/payment-orders/${orderId}/reconciliation`;
    const result = await read(path + '/recoveries', recoveries);
    if ('failure' in result) return unavailable(check, result);
    const recorded = result.value.items.find(row => row.orderId === orderId && row.outcome === 'captured' && row.journalId !== null &&
      (expectedGateway === 'both' || row.gateway === expectedGateway));
    if (!recorded) return { check, status: 'review', evidence: { recorded: false } };

    const current = await read(path, reconciliation.extend({ recoveryCaptureVerified: z.boolean() }));
    if ('failure' in current) return unavailable(check, current);
    const row = current.value;
    const matchesFixture = row.orderId === orderId && row.gateway === recorded.gateway;
    const passed = matchesFixture && row.recoveryCaptureVerified && row.localStatus === 'review' && row.localCaptureRecorded &&
      row.captureEvidence === 'audited_recovery' && row.providerStatus === 'captured';
    return { check, status: passed ? 'pass' : 'review', evidence: {
      recorded: true, matchesFixture, recoveryCaptureVerified: row.recoveryCaptureVerified, providerStatus: row.providerStatus,
    } };
  }

  async function checkPayHereRefund(executionId: string, amountMinor: number): Promise<Check> {
    const check = 'payhere_refund_recovery_audit';
    const result = await read(`admin/payhere-refund-executions/${executionId}/recovery`, payHereRefundAudit);
    if ('failure' in result) return unavailable(check, result);
    const { recovery } = result.value;
    const matchesExecution = recovery?.executionId === executionId;
    const matchesAmount = recovery?.amountMinor === amountMinor;
    return {
      check, status: matchesExecution && matchesAmount ? 'pass' : 'review',
      evidence: { recoveryRecorded: recovery !== null, matchesExecution, matchesAmount },
    };
  }

  async function checkBankPayout(payoutOrderId: string, bankPayoutId: string): Promise<Check> {
    const check = 'stripe_bank_payout_settlement';
    const path = `admin/payouts/${payoutOrderId}/stripe-transfer`;
    const query = new URLSearchParams({ bankPayoutId });
    const current = await read(path + '/bank-payout?' + query, stripeBankPayoutCheck);
    if ('failure' in current) return unavailable(check, current);
    const stored = await read(path + '/bank-settlements', bankSettlements);
    if ('failure' in stored) return unavailable(check, stored);
    const provider = current.value;
    const payoutMatches = provider.bankPayoutId === bankPayoutId;
    const matchesConnectedAccount = config.connectedAccountId ? provider.stripeAccountId === config.connectedAccountId : null;
    const included = payoutMatches && provider.status === 'included' && provider.stripePayoutStatus === 'paid' &&
      provider.balanceTransactionId !== null;
    const settlement = stored.value.settlements.find(row => row.transferId === provider.transferId && row.bankPayoutId === bankPayoutId);
    const journalRecorded = settlement?.state === 'settled' && settlement.journalId !== null && settlement.reversalJournalId === null;
    const matchesBalanceTransaction = included && settlement?.balanceTransactionId === provider.balanceTransactionId;
    let ledgerMatches = false;
    if (settlement && journalRecorded && matchesBalanceTransaction && matchesConnectedAccount !== false) {
      const evidence = await read(path + '/bank-settlements/' + settlement.id + '/audit', stripeBankSettlementAudit);
      if ('failure' in evidence) return unavailable(check, evidence);
      const audit = evidence.value;
      ledgerMatches = audit.passed && audit.state === 'settled' && audit.settlementId === settlement.id &&
        audit.payoutId === payoutOrderId && audit.transferId === provider.transferId && audit.stripeAccountId === provider.stripeAccountId &&
        audit.bankPayoutId === bankPayoutId && audit.balanceTransactionId === provider.balanceTransactionId &&
        audit.journalId === settlement.journalId && audit.settlementDocumentId !== null && audit.reversalDocumentId === null &&
        audit.checks.originalReservation && audit.checks.transferPosted &&
        audit.checks.settlementPosted && audit.checks.settlementStatement &&
        audit.checks.reversalPosted === null && audit.checks.reversalStatement === null;
    }
    return {
      check, status: ledgerMatches ? 'pass' : 'review',
      evidence: {
        payoutMatches, matchesConnectedAccount, providerStatus: provider.status, stripePayoutStatus: provider.stripePayoutStatus,
        settlementRecorded: settlement !== undefined, journalRecorded, matchesBalanceTransaction, ledgerMatches,
      },
    };
  }

  async function checkSettledRefund(fixture: { gateway: Gateway; executionId: string; amountMinor: number }): Promise<Check> {
    const check = `${fixture.gateway}_refund_provider_and_journal`;
    const result = await read(`admin/refund-executions/${fixture.gateway}/${fixture.executionId}/audit`, settledRefundAudit);
    if ('failure' in result) return unavailable(check, result);
    const row = result.value;
    const matchesFixture = row.executionId === fixture.executionId && row.gateway === fixture.gateway && row.amountMinor === fixture.amountMinor;
    const receiptPdfIntegrity = row.receiptPdfIntegrity ?? null;
    const passed = matchesFixture && row.passed && row.providerStatus === 'confirmed' && row.source !== null &&
      Object.values(row.checks).every(Boolean) && (!config.requireCaptureReceipts || receiptPdfIntegrity === 'verified');
    return { check, status: passed ? 'pass' : 'review', evidence: {
      matchesFixture, providerStatus: row.providerStatus, source: row.source, receiptPdfIntegrity, ...row.checks,
    } };
  }

  async function checkStripeReviewRefund(fixture: NonNullable<typeof config.stripeReviewRefund>): Promise<Check> {
    const check = 'stripe_review_refund_provider_journal_and_receipt';
    const path = `admin/payment-orders/${fixture.orderId}/reconciliation`;
    const [current, receipt] = await Promise.all([
      read(path, reconciliation), read(path + '/stripe-review-refund/receipt-audit', reviewRefundReceipt),
    ]);
    if ('failure' in current) return unavailable(check, current);
    if ('failure' in receipt) return unavailable(check, receipt);
    const row = current.value;
    const refund = receipt.value.refund;
    const settlementVerified = row.reviewRefund?.settlementVerified === true && row.gateway === 'stripe' && row.localStatus === 'review' &&
      row.localCaptureRecorded && (row.captureEvidence === 'signed_callback' || row.captureEvidence === 'audited_recovery') &&
      row.providerStatus === 'refunded' && row.assessment === 'consistent';
    const matchesFixture = row.orderId === fixture.orderId && receipt.value.orderId === fixture.orderId && refund !== null &&
      refund.id === row.reviewRefund?.id && refund.amountMinor === fixture.amountMinor &&
      refund.chargeCurrency === fixture.chargeCurrency && refund.chargeAmountMinor === fixture.chargeAmountMinor;
    const receiptLinked = refund?.receiptLinked === true && refund.receiptId !== null;
    const pdfIntegrity = refund?.pdfIntegrity ?? null;
    return { check, status: settlementVerified && matchesFixture && receiptLinked && pdfIntegrity === 'verified' ? 'pass' : 'review',
      evidence: { matchesFixture, settlementVerified, providerStatus: row.providerStatus, receiptLinked, pdfIntegrity } };
  }

  const readiness = await read('health/ready', ready, false);
  if ('failure' in readiness) return { passed: false, checks: [unavailable('api_readiness', readiness)] };
  const { stripeOrder, payHereOrder, connectedAccountId, payHereRefund, stripeBankPayout } = config;
  const checks: Check[] = [{ check: 'api_readiness', status: 'pass' }, ...await Promise.all([
    ...(stripeOrder ? [checkOrder('stripe', stripeOrder)] : []),
    ...(payHereOrder ? [checkOrder('payhere', payHereOrder)] : []),
    ...(connectedAccountId ? [checkStripe(connectedAccountId)] : []),
    ...(config.recoveryOrder ? [checkRecovery(config.recoveryOrder)] : []),
    ...config.gatewayRecoveries.map(fixture => checkRecovery(fixture.orderId, fixture.provider)),
    ...(config.requireCaptureReceipts ? [
      ...(stripeOrder ? [checkCaptureReceipt(stripeOrder, 'signed_callback', 'stripe')] : []),
      ...(payHereOrder ? [checkCaptureReceipt(payHereOrder, 'signed_callback', 'payhere')] : []),
      ...(config.recoveryOrder ? [checkCaptureReceipt(config.recoveryOrder, 'audited_recovery', config.gateway === 'both' ? undefined : config.gateway)] : []),
      ...config.gatewayRecoveries.map(fixture => checkCaptureReceipt(fixture.orderId, 'audited_recovery', fixture.provider)),
    ] : []),
    ...(payHereRefund ? [checkPayHereRefund(payHereRefund.executionId, payHereRefund.amountMinor)] : []),
    ...config.settledRefunds.map(checkSettledRefund),
    ...(config.stripeReviewRefund ? [checkStripeReviewRefund(config.stripeReviewRefund)] : []),
    ...(stripeBankPayout ? [checkBankPayout(stripeBankPayout.payoutOrderId, stripeBankPayout.bankPayoutId)] : []),
  ])];
  return { passed: checks.every(check => check.status === 'pass'), checks };
}

async function main() {
  if (process.stdin.isTTY) throw new SmokeConfigError('Provide the administrator access token through a protected stdin pipe.');
  const config = paymentSmokeConfig(process.env, readFileSync(0, 'utf8'));
  const report = await runPaymentSmoke(config);
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exitCode = 1;
}

if (import.meta.main) {
  main().catch(error => {
    console.error(error instanceof SmokeConfigError ? error.message : 'Payment smoke check could not run.');
    process.exitCode = 1;
  });
}
