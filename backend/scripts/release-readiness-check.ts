import { z } from 'zod';
import { BUILD_FINGERPRINT, MIGRATION } from '../generated/migration-version.js';
import { aiHealth } from '../shared/ai-health.js';

const serviceOrigin = z.url({ protocol: /^https?$/ }).refine(raw => {
  const { origin } = new URL(raw);
  return raw === origin || raw === origin + '/';
}).transform(raw => new URL(raw).origin);
const httpsOrigin = serviceOrigin.refine(origin => origin.startsWith('https://'));
const aiCapability = z.enum(['prompt-preview', 'listing-embeddings']);
type AiCapability = z.infer<typeof aiCapability>;
const settings = z.object({
  STAGELINK_RELEASE_API_ORIGIN: serviceOrigin,
  STAGELINK_RELEASE_WORKER_ORIGIN: serviceOrigin,
  STAGELINK_RELEASE_INGRESS_ORIGIN: httpsOrigin.optional(),
  STAGELINK_RELEASE_FRONTEND_ORIGIN: httpsOrigin.optional(),
  STAGELINK_RELEASE_AI_ORIGIN: serviceOrigin.optional(),
  STAGELINK_RELEASE_AI_CAPABILITIES: z.string()
    .transform(raw => [...new Set(raw.split(',').map(value => value.trim()))])
    .pipe(z.array(aiCapability)).optional(),
}).refine(config => !config.STAGELINK_RELEASE_AI_CAPABILITIES || config.STAGELINK_RELEASE_AI_ORIGIN,
  { path: ['STAGELINK_RELEASE_AI_ORIGIN'] });
const readiness = z.object({
  status: z.literal('ready'),
  dependencies: z.object({ postgres: z.literal('up'), redis: z.literal('up'), storage: z.enum(['up', 'down']).optional() }),
  schemaVersion: z.string().min(1),
  buildFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});
const workerReadiness = readiness.extend({ dispatcher: z.literal('up') });

class ReleaseConfigError extends Error {}

export function releaseReadinessConfig(env: NodeJS.ProcessEnv) {
  const result = settings.safeParse(env);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map(issue => String(issue.path[0])))];
    throw new ReleaseConfigError('Check release readiness origins: ' + fields.join(', '));
  }
  return {
    apiOrigin: result.data.STAGELINK_RELEASE_API_ORIGIN,
    workerOrigin: result.data.STAGELINK_RELEASE_WORKER_ORIGIN,
    ingressOrigin: result.data.STAGELINK_RELEASE_INGRESS_ORIGIN,
    frontendOrigin: result.data.STAGELINK_RELEASE_FRONTEND_ORIGIN,
    aiOrigin: result.data.STAGELINK_RELEASE_AI_ORIGIN,
    requiredAiCapabilities: result.data.STAGELINK_RELEASE_AI_CAPABILITIES ?? [],
  };
}

type PublicService = 'ingress' | 'frontend';
type Service = 'api' | 'worker' | 'ai' | PublicService;
type Check = { service: Service } & (
  { passed: true; httpStatus: 200 } |
  { passed: false; reason: 'request_failed' | 'not_ready' | 'invalid_health_response' | 'schema_mismatch' | 'build_mismatch' | 'storage_not_verified'; httpStatus?: number } |
  { passed: false; reason: 'missing_ai_capabilities'; httpStatus: 200; missingCapabilities: AiCapability[] }
);
const fixtureId = '00000000-0000-4000-8000-000000000000';
const privateRoutes = {
  'admin': { path: '/api/v1/admin/analytics', reason: 'unexpected_admin_response' },
  'document-download': {
    path: `/api/v1/documents/${fixtureId}/download`, reason: 'unexpected_document_response',
  },
  'manual-payout-audit': {
    path: `/api/v1/admin/payouts/${fixtureId}/manual-sandbox-settlement/${fixtureId}/audit`, reason: 'unexpected_payout_audit_response',
  },
  'payment-reconciliation': {
    path: `/api/v1/admin/payment-orders/${fixtureId}/reconciliation`, reason: 'unexpected_payment_reconciliation_response',
  },
  'payment-recovery-history': {
    path: `/api/v1/admin/payment-orders/${fixtureId}/reconciliation/recoveries`, reason: 'unexpected_payment_recovery_history_response',
  },
  'capture-receipt-audit': {
    path: `/api/v1/admin/payment-orders/${fixtureId}/capture-receipt-audit`, reason: 'unexpected_capture_receipt_audit_response',
  },
  'stripe-capabilities': {
    path: '/api/v1/admin/payments/stripe-capabilities', reason: 'unexpected_stripe_capabilities_response',
  },
  'stripe-destination': {
    path: `/api/v1/admin/providers/${fixtureId}/stripe-destination`, reason: 'unexpected_stripe_destination_response',
  },
  'sms-campaign-receipt': {
    path: `/api/v1/me/sms-campaign-deliveries/${fixtureId}`, reason: 'unexpected_campaign_receipt_response',
  },
} as const;
const internalRoutes = {
  'ingress-internal-readiness': '/health/ready',
  'ingress-api-docs': '/api/docs',
  'ingress-openapi': '/api/docs-json',
} as const;
type PrivateRoute = keyof typeof privateRoutes;
type InternalRoute = keyof typeof internalRoutes;
type UnexpectedPrivateResponse = (typeof privateRoutes)[PrivateRoute]['reason'];
type AccessCheck = { service: `${PublicService}-${PrivateRoute}` | InternalRoute } & (
  { passed: true; httpStatus: 401 | 404 } |
  { passed: false; reason: 'request_failed' | UnexpectedPrivateResponse |
    'unsafe_cache_policy' | 'unexpected_internal_response'; httpStatus?: number }
);

function request(send: typeof fetch, origin: string, path: string) {
  return send(new URL(path, origin), {
    method: 'GET', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
    headers: { Accept: 'application/json' },
  });
}

async function checkPrivateRoute(surface: PublicService, route: PrivateRoute, origin: string, send: typeof fetch): Promise<AccessCheck> {
  const service = `${surface}-${route}` as const;
  const { path, reason: unexpectedResponse } = privateRoutes[route];
  let response: Response;
  try {
    response = await request(send, origin, path);
  } catch { return { service, passed: false, reason: 'request_failed' }; }
  const httpStatus = response.status;
  if (httpStatus !== 401) {
    await response.body?.cancel().catch(() => undefined);
    return { service, passed: false, reason: unexpectedResponse, httpStatus };
  }
  const cache = (response.headers.get('Cache-Control') ?? '').toLowerCase().split(',').map(value => value.trim());
  if (!cache.includes('private') || !cache.includes('no-store') || cache.includes('public')) {
    await response.body?.cancel().catch(() => undefined);
    return { service, passed: false, reason: 'unsafe_cache_policy', httpStatus };
  }
  const body: unknown = await response.json().catch(() => null);
  const denied = z.object({ statusCode: z.literal(401), code: z.literal('UNAUTHORIZED') }).safeParse(body);
  if (!denied.success) return { service, passed: false, reason: unexpectedResponse, httpStatus };
  return { service, passed: true, httpStatus };
}

async function checkInternalRoute(service: InternalRoute, origin: string, send: typeof fetch): Promise<AccessCheck> {
  let response: Response;
  try {
    response = await request(send, origin, internalRoutes[service]);
  } catch { return { service, passed: false, reason: 'request_failed' }; }
  await response.body?.cancel().catch(() => undefined);
  const httpStatus = response.status;
  return httpStatus === 404
    ? { service, passed: true, httpStatus }
    : { service, passed: false, reason: 'unexpected_internal_response', httpStatus };
}

export async function checkReleaseReadiness(config: ReturnType<typeof releaseReadinessConfig>, send = fetch) {
  async function check(service: Service, path: string, origin: string): Promise<Check> {
    const verifyStorage = service === 'api' || service === 'worker';
    let response: Response;
    try {
      response = await request(send, origin, verifyStorage ? path + '?verifyStorage=true' : path);
    } catch { return { service, passed: false, reason: 'request_failed' }; }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      return { service, passed: false, httpStatus: response.status, reason: 'not_ready' };
    }
    try {
      const body: unknown = await response.json();
      if (service === 'ai') {
        const { capabilities } = aiHealth.parse(body);
        const missingCapabilities = config.requiredAiCapabilities.filter(capability => !capabilities.includes(capability));
        if (missingCapabilities.length) return { service, passed: false, reason: 'missing_ai_capabilities', httpStatus: 200, missingCapabilities };
      } else {
        const health = (service === 'worker' ? workerReadiness : readiness).parse(body);
        if (health.schemaVersion !== MIGRATION) return { service, passed: false, httpStatus: 200, reason: 'schema_mismatch' };
        if (health.buildFingerprint !== BUILD_FINGERPRINT) return { service, passed: false, httpStatus: 200, reason: 'build_mismatch' };
        if (verifyStorage && health.dependencies.storage !== 'up') {
          return { service, passed: false, httpStatus: 200, reason: 'storage_not_verified' };
        }
      }
      return { service, passed: true, httpStatus: 200 };
    } catch { return { service, passed: false, httpStatus: 200, reason: 'invalid_health_response' }; }
  }
  const pending: Promise<Check | AccessCheck>[] = [
    check('api', '/api/v1/health/ready', config.apiOrigin),
    check('worker', '/health/ready', config.workerOrigin),
  ];
  if (config.aiOrigin) pending.push(check('ai', '/health/ready', config.aiOrigin));
  function checkPublicService(surface: PublicService, origin: string) {
    pending.push(check(surface, '/api/v1/health/ready', origin));
    for (const route of Object.keys(privateRoutes) as PrivateRoute[]) {
      pending.push(checkPrivateRoute(surface, route, origin, send));
    }
  }
  if (config.ingressOrigin) {
    const origin = config.ingressOrigin;
    checkPublicService('ingress', origin);
    pending.push(
      checkInternalRoute('ingress-internal-readiness', origin, send),
      checkInternalRoute('ingress-api-docs', origin, send),
      checkInternalRoute('ingress-openapi', origin, send),
    );
  }
  if (config.frontendOrigin) checkPublicService('frontend', config.frontendOrigin);
  const checks = await Promise.all(pending);
  return { passed: checks.every(row => row.passed), expectedSchemaVersion: MIGRATION, expectedBuildFingerprint: BUILD_FINGERPRINT, checks };
}

if (import.meta.main) {
  async function main() {
    const result = await checkReleaseReadiness(releaseReadinessConfig(process.env));
    console.log(JSON.stringify(result, null, 2));
    if (!result.passed) process.exitCode = 1;
  }
  main().catch(error => {
    console.error(error instanceof ReleaseConfigError ? error.message : 'StageLink release readiness check failed.');
    process.exitCode = 1;
  });
}
