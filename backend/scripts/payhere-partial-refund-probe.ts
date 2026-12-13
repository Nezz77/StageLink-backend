import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { makePayHereSandboxClient } from '../shared/payments/reconciliation.js';

const minor = z.string().regex(/^[1-9][0-9]{0,9}$/).transform(Number).pipe(z.number().int().max(2_147_483_647));
const settings = z.object({
  PAYHERE_SANDBOX_RETRIEVAL_APP_ID: z.string().trim().min(1),
  PAYHERE_SANDBOX_RETRIEVAL_APP_SECRET: z.string().trim().min(1),
  STAGELINK_PROBE_PAYHERE_ORDER_ID: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_:-]{0,127}$/),
  STAGELINK_PROBE_PAYHERE_PAYMENT_ID: z.string().regex(/^\d{1,120}$/),
  STAGELINK_PROBE_PAYHERE_CAPTURE_MINOR: minor,
  STAGELINK_PROBE_PAYHERE_REFUND_MINOR: minor,
  STAGELINK_PROBE_STATE_DIR: z.string().trim().min(1).optional(),
});

class ProbeConfigError extends Error {}

export function payHerePartialRefundProbeConfig(env: NodeJS.ProcessEnv) {
  const result = settings.safeParse(env);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map(issue => String(issue.path[0])))];
    throw new ProbeConfigError('Check PayHere sandbox probe settings: ' + fields.join(', '));
  }
  const {
    PAYHERE_SANDBOX_RETRIEVAL_APP_ID: appId, PAYHERE_SANDBOX_RETRIEVAL_APP_SECRET: appSecret,
    STAGELINK_PROBE_PAYHERE_ORDER_ID: orderId, STAGELINK_PROBE_PAYHERE_PAYMENT_ID: paymentId,
    STAGELINK_PROBE_PAYHERE_CAPTURE_MINOR: captureMinor, STAGELINK_PROBE_PAYHERE_REFUND_MINOR: refundMinor,
    STAGELINK_PROBE_STATE_DIR: stateDir = join(homedir(), '.stagelink', 'payhere-sandbox-probes'),
  } = result.data;
  if (refundMinor >= captureMinor) throw new ProbeConfigError('Use a partial amount below the original sandbox capture.');
  return { appId, appSecret, orderId, paymentId, captureMinor, refundMinor, stateDir };
}

type ProbeConfig = ReturnType<typeof payHerePartialRefundProbeConfig>;
const attempt = z.object({
  requestId: z.uuid(), fixture: z.string().regex(/^[a-f0-9]{64}$/),
  requestedRefundMinor: z.number().int().positive().max(2_147_483_647),
});
const submissionResult = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending'), providerRefundId: z.string().regex(/^\d{1,120}$/) }),
  z.object({ status: z.enum(['failed', 'uncertain']), providerRefundId: z.null() }),
]);

function submissionRecord(config: ProbeConfig) {
  const { stateDir, paymentId, orderId, captureMinor, refundMinor } = config;
  const key = createHash('sha256').update(paymentId).digest('hex');
  const fixture = createHash('sha256').update(JSON.stringify([orderId, paymentId, captureMinor, refundMinor])).digest('hex');
  return { path: join(stateDir, key + '.attempt'), fixture };
}

async function readSubmissionRecord(config: ProbeConfig) {
  const { path, fixture } = submissionRecord(config);
  const raw = await readFile(path, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (raw === null) return { evidenceStatus: 'no_attempt', recordedSubmission: null };
  if (z.uuid().safeParse(raw.trim()).success) return { evidenceStatus: 'legacy_attempt', recordedSubmission: null };
  try {
    const [header, outcome, ...extra] = raw.trimEnd().split('\n');
    if (!header || extra.length) throw new Error('Invalid probe record.');
    const saved = attempt.parse(JSON.parse(header));
    if (saved.fixture !== fixture || saved.requestedRefundMinor !== config.refundMinor) {
      return { evidenceStatus: 'fixture_mismatch', recordedSubmission: null };
    }
    if (!outcome) return { evidenceStatus: 'outcome_unrecorded', recordedSubmission: null };
    return {
      evidenceStatus: 'recorded', recordedSubmission: {
        ...submissionResult.parse(JSON.parse(outcome)), requestedRefundMinor: saved.requestedRefundMinor,
      },
    };
  } catch {
    return { evidenceStatus: 'record_invalid', recordedSubmission: null };
  }
}

async function reserveSubmission(config: ProbeConfig) {
  const { stateDir } = config;
  const { path, fixture } = submissionRecord(config);
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const marker = await open(path, 'wx', 0o600).catch(error => {
    if (error.code === 'EEXIST') return null;
    throw error;
  });
  if (!marker) return null;
  const requestId = randomUUID();
  try {
    await marker.writeFile(JSON.stringify({ requestId, fixture, requestedRefundMinor: config.refundMinor }) + '\n');
    await marker.sync();
    return { marker, requestId };
  } catch (error) {
    await marker.close();
    throw error;
  }
}

export async function runPayHerePartialRefundProbe(
  config: ProbeConfig, mode: 'observe' | 'submit', send = fetch,
) {
  const client = makePayHereSandboxClient(config.appId, config.appSecret, send);
  const observation = await client.inspect({ id: config.orderId, amountMinor: config.captureMinor });
  const paymentMatches = observation.paymentReference === config.paymentId;
  const cardConfirmed = observation.payHereCardPayment === true;
  const evidence = {
    environment: 'sandbox', mode, paymentStatus: observation.status, paymentMatches, cardConfirmed,
    captureMinor: config.captureMinor, requestedRefundMinor: config.refundMinor,
    refundFields: paymentMatches ? observation.refundFields ?? [] : [],
    exactPartialSettlementVerified: false as const,
  };
  const saved = mode === 'observe' ? await readSubmissionRecord(config) : { evidenceStatus: 'not_read', recordedSubmission: null };
  if (!paymentMatches || !cardConfirmed || (mode === 'submit' && observation.status !== 'captured')) {
    return { ...evidence, ...saved, passed: false, recordedSubmission: null, submission: null };
  }
  if (mode === 'observe') {
    const passed = saved.evidenceStatus !== 'fixture_mismatch' && saved.evidenceStatus !== 'record_invalid' &&
      observation.status !== 'chargeback';
    return { ...evidence, ...saved, passed, submission: null };
  }
  // A missing response leaves the local marker in place because PayHere may already have accepted the refund.
  const reserved = await reserveSubmission(config);
  if (!reserved) {
    return { ...evidence, ...saved, passed: false, submission: null, submissionBlocked: 'previous_attempt' as const };
  }
  try {
    const submission = await client.refund(config.paymentId, reserved.requestId, config.refundMinor);
    await reserved.marker.writeFile(JSON.stringify(submission) + '\n');
    await reserved.marker.sync();
    return { ...evidence, ...saved, evidenceStatus: 'recorded', passed: submission.status === 'pending', submission };
  } finally {
    await reserved.marker.close();
  }
}

if (import.meta.main) {
  async function main() {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length === 1 && args[0] !== '--submit')) {
      throw new ProbeConfigError('Use the default observation mode or --submit for one sandbox partial refund request.');
    }
    const report = await runPayHerePartialRefundProbe(payHerePartialRefundProbeConfig(process.env), args.length ? 'submit' : 'observe');
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exitCode = 1;
  }
  main().catch(error => {
    console.error(error instanceof ProbeConfigError ? error.message : 'PayHere sandbox partial refund probe failed.');
    process.exitCode = 1;
  });
}
