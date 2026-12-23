import { createPrivateKey } from 'node:crypto';
import { z } from 'zod';
import { bookingDocumentIssuer } from './booking-document-issuer.js';

export const geminiEmbeddingModel = 'gemini-embedding-2';
export const embeddingModels = ['text-embedding-3-small', 'text-embedding-3-large', geminiEmbeddingModel] as const;
export const embeddingProvider = (model: typeof embeddingModels[number]) => model === geminiEmbeddingModel ? 'gemini' : 'openai';

const networkUrl = (protocols: string[]) => z.string().url().refine(value =>
  { try { return protocols.includes(new URL(value).protocol); } catch { return false; } }, 'Unsupported protocol');
const optionalSetting = <T extends z.ZodType>(type: T) => z.preprocess(value => value === '' ? undefined : value, type.optional());
const dkimSelector = z.string().max(253).refine(value => value.split('.').every(label =>
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)));
const dkimPrivateKey = z.base64().max(8192).refine(value => {
  try {
    const key = createPrivateKey({ key: Buffer.from(value, 'base64'), format: 'pem', passphrase: '' });
    return key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 1024;
  } catch {
    return false;
  }
});
const smsDeliveryFlags = ['SMS_VERIFICATION_ENABLED', 'BOOKING_SMS_REMINDERS', 'PROMOTIONAL_SMS_DELIVERY'] as const;
export const isTextLkDemoSender = (sender?: string) => sender?.trim().toLowerCase() === 'textlkdemo';
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  AUTH_JWT_SECRET: z.string().regex(/^[0-9a-f]{64}$/),
  AUTH_MAIL_KEY: z.string().regex(/^[0-9a-f]{64}$/),
  PAYOUT_DATA_KEY: z.string().regex(/^[0-9a-f]{64}$/),
  AUTH_RATE_PREFIX: z.string().regex(/^[a-zA-Z0-9:_-]{1,96}$/).default('stagelink-auth-v1'),
  PROMOTIONAL_EMAIL_DELIVERY: z.enum(['true', 'false']).default('false'),
  PROMOTIONAL_EMAIL_HOURLY_LIMIT: z.coerce.number().int().min(1).max(1000).default(100),
  PROMOTIONAL_UNSUBSCRIBE_ORIGIN: optionalSetting(z.url({ protocol: /^https$/ }).refine(value => {
    try { return new URL(value).origin === value; } catch { return false; }
  }, 'Must be an HTTPS origin without a trailing slash or path')),
  BOOKING_EMAIL_REMINDERS: z.enum(['true','false']).default('false'),
  SMS_VERIFICATION_ENABLED: z.enum(['true','false']).default('false'),
  PROMOTIONAL_SMS_DELIVERY: z.enum(['true','false']).default('false'),
  BOOKING_SMS_REMINDERS: z.enum(['true','false']).default('false'),
  SMS_HOURLY_LIMIT: z.coerce.number().int().min(1).max(1000).default(20),
  TEXTLK_TOKEN: optionalSetting(z.string().min(10).max(500).regex(/^[A-Za-z0-9._|-]+$/)),
  TEXTLK_SENDER: optionalSetting(z.string().regex(/^[A-Za-z][A-Za-z0-9 ]{0,10}$/)),
  SMTP_HOST: z.string().min(1).max(253).default('127.0.0.1'),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
  SMTP_SECURE: z.enum(['true','false']).default('false'),
  SMTP_REQUIRE_TLS: z.enum(['true','false']).default('false'),
  SMTP_FROM: z.string().email().default('noreply@stagelink.local'),
  SMTP_USER: z.string().optional(), SMTP_PASSWORD: z.string().optional(),
  SMTP_DKIM_SELECTOR: optionalSetting(dkimSelector),
  SMTP_DKIM_PRIVATE_KEY_BASE64: optionalSetting(dkimPrivateKey),

  MEDIA_DRIVER: z.enum(['local-s3','aws','r2']).default('local-s3'),
  S3_REGION: z.string().regex(/^[a-z0-9-]{3,40}$/).default('us-east-1'),
  S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9-]{2,62}$/).default('stagelink-media'),
  S3_ENDPOINT: networkUrl(['http:', 'https:']).default('http://127.0.0.1:59090'),
  BOOKING_DOCUMENT_ISSUER: optionalSetting(z.string().transform((value, ctx): unknown => {
    try { return JSON.parse(value); }
    catch {
      ctx.addIssue({ code: 'custom', message: 'Use JSON for the booking document issuer.' });
      return z.NEVER;
    }
  }).pipe(bookingDocumentIssuer)),

  DATABASE_URL: networkUrl(['postgresql:', 'postgres:']),
  REDIS_URL: networkUrl(['redis:', 'rediss:']),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  TRUSTED_PROXY_IPS: z.string().default('')
    .transform(value => value.trim() ? value.split(',').map(address => address.trim()) : [])
    .pipe(z.array(z.union([z.ipv4(), z.ipv6()]))),
  AI_SERVICE_ORIGIN: optionalSetting(z.url().refine(value => {
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) && url.origin === value;
    } catch { return false; }
  })),
  AI_INTERNAL_TOKEN: optionalSetting(z.string().regex(/^[a-f0-9]{64}$/)),
  AI_GENERATION_DAILY_LIMIT: z.coerce.number().int().min(1).max(500).default(20),
  AI_EMBEDDING_MODEL: optionalSetting(z.enum(embeddingModels)),
  AI_EMBEDDING_DAILY_LIMIT: z.coerce.number().int().min(1).max(500).default(20),
  AI_SEMANTIC_RECOMMENDATIONS: z.enum(['true', 'false']).default('false'),
  AI_SEMANTIC_DAILY_LIMIT: z.coerce.number().int().min(1).max(500).default(20),
  AI_PREVIEW_DAILY_LIMIT: z.coerce.number().int().min(1).max(200).default(20),
  WORKER_HEALTH_PORT: z.coerce.number().int().min(1).max(65535).default(4001),
  STRIPE_TEST_PAYOUT_TRANSFERS: z.enum(['true', 'false']).default('false'),
  STRIPE_TEST_FOREIGN_CURRENCIES: z.enum(['true', 'false']).default('false'),
  MANUAL_SANDBOX_PAYOUT_RECONCILIATION: z.enum(['true', 'false']).default('false'),
  STRIPE_TEST_REFUND_EXECUTION: z.enum(['true', 'false']).default('false'),
  STRIPE_TEST_SECRET_KEY: optionalSetting(z.string().regex(/^sk_test_[A-Za-z0-9_]{1,250}$/)),
  STRIPE_TEST_WEBHOOK_SECRET: optionalSetting(z.string().regex(/^whsec_[A-Za-z0-9_]{1,250}$/)),
  PAYHERE_SANDBOX_CHECKOUT_ENABLED: z.enum(['true', 'false']).default('false'),
  PAYHERE_SANDBOX_MERCHANT_ID: optionalSetting(z.string().regex(/^\d{1,30}$/)),
  PAYHERE_SANDBOX_MERCHANT_SECRET: optionalSetting(z.string().min(1).max(256)),
  PAYHERE_SANDBOX_REFUND_EXECUTION: z.enum(['true', 'false']).default('false'),
 PAYHERE_SANDBOX_MANUAL_REFUND_RECONCILIATION: z.enum(['true', 'false']).default('false'),
  PAYHERE_SANDBOX_RETRIEVAL_APP_ID: optionalSetting(z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)),
  PAYHERE_SANDBOX_RETRIEVAL_APP_SECRET: optionalSetting(z.string().regex(/^[A-Za-z0-9_-]{1,256}$/)),
  PAYHERE_SANDBOX_NOTIFY_URL: optionalSetting(z.url({ protocol: /^https$/ }).refine(value => {
    const url = new URL(value);
    return !url.username && !url.password && !url.search && !url.hash &&
      url.pathname === '/api/v1/payments/webhooks/payhere';
  })),
  WEB_ORIGIN: z.string().url().default('http://localhost:3000').refine(value => {
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) && url.origin === value;
    } catch { return false; }
  }, 'Must be an HTTP origin without a trailing slash or path'),
  WEB_ADDITIONAL_ORIGIN: optionalSetting(z.url().refine(value => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.origin === value && !url.hostname.includes('*');
    } catch { return false; }
  }, 'Must be an HTTPS origin without a trailing slash or path')),
}).superRefine((config, ctx) => {
  for (const flag of smsDeliveryFlags) {
    if (config[flag] === 'true' && (!config.TEXTLK_TOKEN || !config.TEXTLK_SENDER)) {
      ctx.addIssue({ code: 'custom', path: [flag], message: 'Configure text.lk credentials and approved sender.' });
    }
  }
  const demoSender = isTextLkDemoSender(config.TEXTLK_SENDER);
  const productionSmsEnabled = config.NODE_ENV === 'production' && smsDeliveryFlags.some(flag => config[flag] === 'true');
  if (demoSender && (config.SMS_VERIFICATION_ENABLED === 'true' || productionSmsEnabled)) {
    ctx.addIssue({ code: 'custom', path: ['TEXTLK_SENDER'], message: 'Use an approved sender for verification or production SMS.' });
  }
  if (Boolean(config.STRIPE_TEST_SECRET_KEY) !== Boolean(config.STRIPE_TEST_WEBHOOK_SECRET)) {
    ctx.addIssue({ code: 'custom', path: ['STRIPE_TEST_SECRET_KEY'], message: 'Configure both Stripe test settings together.' });
  }
  if (config.STRIPE_TEST_FOREIGN_CURRENCIES === 'true' && !config.STRIPE_TEST_SECRET_KEY) {
    ctx.addIssue({ code: 'custom', path: ['STRIPE_TEST_FOREIGN_CURRENCIES'], message: 'Configure Stripe test credentials for foreign-currency checkout.' });
  }
  if (Boolean(config.PAYHERE_SANDBOX_RETRIEVAL_APP_ID) !== Boolean(config.PAYHERE_SANDBOX_RETRIEVAL_APP_SECRET)) {
    ctx.addIssue({ code: 'custom', path: ['PAYHERE_SANDBOX_RETRIEVAL_APP_ID'], message: 'Configure both PayHere retrieval settings together.' });
  }
  if (config.STRIPE_TEST_PAYOUT_TRANSFERS === 'true' && !config.STRIPE_TEST_SECRET_KEY) {
    ctx.addIssue({ code: 'custom', path: ['STRIPE_TEST_PAYOUT_TRANSFERS'], message: 'Configure Stripe test credentials for payout transfers.' });
  }
  if (config.STRIPE_TEST_REFUND_EXECUTION === 'true' && !config.STRIPE_TEST_SECRET_KEY) {
    ctx.addIssue({ code: 'custom', path: ['STRIPE_TEST_REFUND_EXECUTION'], message: 'Configure Stripe test credentials for refund execution.' });
  }
  if (config.PAYHERE_SANDBOX_REFUND_EXECUTION === 'true' && !config.PAYHERE_SANDBOX_RETRIEVAL_APP_ID) {
    ctx.addIssue({ code: 'custom', path: ['PAYHERE_SANDBOX_REFUND_EXECUTION'], message: 'Configure the PayHere sandbox Merchant API settings.' });
  }
  if (config.PAYHERE_SANDBOX_MANUAL_REFUND_RECONCILIATION === 'true' && !config.PAYHERE_SANDBOX_RETRIEVAL_APP_ID) {
    ctx.addIssue({ code: 'custom', path: ['PAYHERE_SANDBOX_MANUAL_REFUND_RECONCILIATION'], message: 'Configure the PayHere sandbox Merchant API settings.' });
  }
  const payHereSettings = [config.PAYHERE_SANDBOX_MERCHANT_ID, config.PAYHERE_SANDBOX_MERCHANT_SECRET, config.PAYHERE_SANDBOX_NOTIFY_URL];
  if ((config.PAYHERE_SANDBOX_CHECKOUT_ENABLED === 'true' || payHereSettings.some(Boolean)) && !payHereSettings.every(Boolean)) {
    ctx.addIssue({ code: 'custom', path: ['PAYHERE_SANDBOX_MERCHANT_ID'], message: 'Configure all PayHere sandbox settings together.' });
  }
  if (new Set([config.AUTH_JWT_SECRET, config.AUTH_MAIL_KEY, config.PAYOUT_DATA_KEY]).size !== 3) ctx.addIssue({ code: 'custom', path: ['AUTH_MAIL_KEY'], message: 'Keys must differ' });
  if (Boolean(config.SMTP_USER) !== Boolean(config.SMTP_PASSWORD)) ctx.addIssue({ code: 'custom', path: ['SMTP_USER'], message: 'SMTP credentials must be paired' });
  if (Boolean(config.SMTP_DKIM_SELECTOR) !== Boolean(config.SMTP_DKIM_PRIVATE_KEY_BASE64)) {
    ctx.addIssue({ code: 'custom', path: ['SMTP_DKIM_SELECTOR'], message: 'Configure both DKIM settings together.' });
  }
  if (config.NODE_ENV === 'production' && config.MEDIA_DRIVER === 'local-s3') {
    ctx.addIssue({ code: 'custom', path: ['MEDIA_DRIVER'], message: 'Use a production object store' });
  }
  if (config.MEDIA_DRIVER === 'r2' && !/^https:\/\/[a-f0-9]{32}(?:\.(?:eu|fedramp))?\.r2\.cloudflarestorage\.com\/?$/.test(config.S3_ENDPOINT)) {
    ctx.addIssue({ code: 'custom', path: ['S3_ENDPOINT'], message: 'Use the HTTPS R2 account endpoint' });
  }
  if (config.NODE_ENV === 'production' && !config.WEB_ORIGIN.startsWith('https://')) ctx.addIssue({ code: 'custom', path: ['WEB_ORIGIN'], message: 'HTTPS required' });
});
export type Config = z.infer<typeof schema>;
export function isWebOrigin(config: Config, origin: string | undefined): origin is string {
  return origin !== undefined && (origin === config.WEB_ORIGIN || origin === config.WEB_ADDITIONAL_ORIGIN);
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  // Never include values, passwords or URLs in configuration errors.
  if (!result.success) throw new Error('Invalid configuration: ' +
    [...new Set(result.error.issues.map(issue => issue.path.join('.')))].join(', '));
  return result.data;
}
