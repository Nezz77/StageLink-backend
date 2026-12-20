import { z } from 'zod';
import type { PrismaClient } from '../generated/prisma/client.js';
import { isTextLkDemoSender, readConfig } from '../shared/config.js';
import { createDb } from '../shared/resources.js';
import { TextLk } from '../shared/sms.js';

const ids = z.object({
  memberId: z.uuid(), verificationId: z.uuid(), reminderId: z.uuid(), campaignId: z.uuid(),
});
const selection = { providerId: true, targetDigest: true, status: true, checkedAt: true } as const;

export async function verifySmsProviderReceipts(
  db: PrismaClient, fixtures: z.output<typeof ids>, transport: Pick<TextLk, 'config' | 'lookupReceipt'>,
) {
  const { TEXTLK_TOKEN, TEXTLK_SENDER } = transport.config;
  const checks = [
    { check: 'sms_credentials_configured', passed: Boolean(TEXTLK_TOKEN && TEXTLK_SENDER) },
    { check: 'non_demo_sms_sender_configured', passed: Boolean(TEXTLK_SENDER) && !isTextLkDemoSender(TEXTLK_SENDER) },
  ];
  if (checks.some(row => !row.passed)) return { passed: false, checks };

  const { memberId, verificationId, reminderId, campaignId } = fixtures;
  const [verification, reminder, campaign] = await db.$transaction([
    db.smsVerification.findUnique({
      where: { id: verificationId, userId: memberId }, select: { ...selection, confirmedAt: true },
    }),
    db.bookingSmsReminder.findUnique({
      where: { id: reminderId, recipientId: memberId }, select: selection,
    }),
    db.smsCampaignRecipient.findUnique({
      where: { campaignId_userId: { campaignId, userId: memberId } }, select: selection,
    }),
  ], { isolationLevel: 'RepeatableRead' });
  const fixturesToCheck = [
    ['verification', verification?.confirmedAt ? verification : null],
    ['reminder', reminder],
    ['campaign', campaign],
  ] as const;
  const ready = fixturesToCheck.flatMap(([name, row]) => row?.status === 'delivered' && row.checkedAt && row.providerId && row.targetDigest
    ? [{ name, providerId: row.providerId, targetDigest: row.targetDigest }]
    : []);
  const sameRecipient = ready.length === 3 && new Set(ready.map(row => row.targetDigest)).size === 1;
  const distinctMessages = ready.length === 3 && new Set(ready.map(row => row.providerId)).size === 3;
  checks.push(
    ...fixturesToCheck.map(([name]) => ({ check: name + '_local_delivery', passed: ready.some(row => row.name === name) })),
    { check: 'same_controlled_recipient', passed: sameRecipient },
    { check: 'distinct_provider_messages', passed: distinctMessages },
  );
  if (sameRecipient && distinctMessages) {
    const providerChecks = await Promise.all(ready.map(async ({ name, providerId, targetDigest }) => {
      const result = await transport.lookupReceipt(providerId, targetDigest);
      return {
        check: name + '_provider_delivered',
        passed: result.status === 'delivered' && result.providerId === providerId && result.code === null,
      };
    }));
    checks.push(...providerChecks);
  }
  return { passed: checks.every(row => row.passed), checks };
}

if (import.meta.main) {
  async function main() {
    const fixtures = ids.parse({
      memberId: process.env.STAGELINK_SMOKE_SMS_MEMBER_ID,
      verificationId: process.env.STAGELINK_SMOKE_SMS_VERIFICATION_ID,
      reminderId: process.env.STAGELINK_SMOKE_SMS_REMINDER_ID,
      campaignId: process.env.STAGELINK_SMOKE_SMS_CAMPAIGN_ID,
    });
    const config = readConfig();
    const db = createDb(config);
    try {
      const report = await verifySmsProviderReceipts(db, fixtures, new TextLk(config));
      console.log(JSON.stringify(report, null, 2));
      if (!report.passed) process.exitCode = 1;
    } finally {
      await db.$disconnect();
    }
  }
  main().catch(() => {
    console.error('Load the staging worker settings and supply the controlled SMS member and fixture IDs.');
    process.exitCode = 1;
  });
}
