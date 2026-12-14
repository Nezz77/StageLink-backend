import { parseArgs } from 'node:util';
import { z } from 'zod';
import { readConfig, type Config } from '../shared/config.js';
import { paymentCapabilities } from '../shared/payments/capabilities.js';

const gateway = z.enum(['stripe', 'payhere', 'both']);

export function paymentPreflight(config: Config, selected: z.infer<typeof gateway>, requireRefund: boolean) {
  const capabilities = paymentCapabilities(config, { customerMembership: true, emailVerified: true, adminViewer: true });
  const execution = capabilities.adminExecution!;
  const checks = [{ check: 'receipt_issuer_configured', passed: Boolean(config.BOOKING_DOCUMENT_ISSUER) }];

  for (const { gateway: provider, configured } of capabilities.checkout.gateways) {
    if (selected !== 'both' && selected !== provider) continue;
    checks.push({ check: `${provider}_checkout_and_callback_configured`, passed: configured });
    if (provider === 'payhere') {
      checks.push({ check: 'payhere_retrieval_configured', passed: Boolean(
        config.PAYHERE_SANDBOX_RETRIEVAL_APP_ID && config.PAYHERE_SANDBOX_RETRIEVAL_APP_SECRET,
      ) });
    }
    if (requireRefund) {
      checks.push({ check: `${provider}_refund_execution_configured`, passed: provider === 'stripe'
        ? execution.stripeTestRefundsEnabled : execution.payhereFullSandboxRefundsEnabled });
    }
  }

  return { environment: 'sandbox' as const, passed: checks.every(check => check.passed), checks };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: {
      gateway: { type: 'string', default: 'both' },
      'require-refund': { type: 'boolean', default: false },
    } });
    const selected = gateway.safeParse(values.gateway);
    if (!selected.success) {
      console.error('Choose --gateway=stripe, --gateway=payhere or --gateway=both.');
      process.exitCode = 1;
    } else {
      const report = paymentPreflight(readConfig(), selected.data, values['require-refund']);
      console.log(JSON.stringify(report, null, 2));
      if (!report.passed) process.exitCode = 1;
    }
  } catch {
    console.error('Check the payment preflight arguments and the loaded backend environment.');
    process.exitCode = 1;
  }
}
