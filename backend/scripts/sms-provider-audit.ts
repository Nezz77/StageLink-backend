import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { PrismaClient } from '../generated/prisma/client.js';
import { isTextLkDemoSender, readConfig } from '../shared/config.js';
import { createDb } from '../shared/resources.js';
import { TextLk } from '../shared/sms.js';
import { smsSmokeRecipientCount } from './sms-delivery-smoke.js';

const ids = z.object({
  memberId: z.uuid(), verificationId: z.uuid(), reminderId: z.uuid(), campaignId: z.uuid(),
  expectedRecipients: smsSmokeRecipientCount.default(1),
});
const selection = { providerId: true, targetDigest: true, status: true, checkedAt: true } as const;
const providerBatchSize = 5;
type DeliveryRow = { providerId: string | null; targetDigest: string | null; status: string; checkedAt: Date | null };

function deliveredEvidence(row: DeliveryRow | null | undefined) {
  if (row?.status !== 'delivered' || !row.checkedAt || !row.providerId || !row.targetDigest) return null;
  return { providerId: row.providerId, targetDigest: row.targetDigest, checkedAt: row.checkedAt };
}


export async function verifySmsProviderReceipts(
  db: PrismaClient, fixtures: z.output<typeof ids>, transport: Pick<TextLk, 'config' | 'lookupReceipt'>,
) {
  const { TEXTLK_TOKEN, TEXTLK_SENDER } = transport.config;
  const checks = [
    { check: 'sms_credentials_configured', passed: Boolean(TEXTLK_TOKEN && TEXTLK_SENDER) },
    { check: 'non_demo_sms_sender_configured', passed: Boolean(TEXTLK_SENDER) && !isTextLkDemoSender(TEXTLK_SENDER) },
  ];
  if (checks.some(row => !row.passed)) return { passed: false, checks };

  const { memberId, verificationId, reminderId, campaignId, expectedRecipients } = fixtures;
  const readFixtures = () => db.$transaction([
    db.smsVerification.findUnique({
      where: { id: verificationId, userId: memberId }, select: { ...selection, confirmedAt: true },
    }),
    db.bookingSmsReminder.findUnique({
      where: { id: reminderId, recipientId: memberId }, select: selection,
    }),
    db.smsCampaign.findUnique({
      where: { id: campaignId },
      select: { state: true, scheduledFor: true, recipients: {
        orderBy: { userId: 'asc' }, take: expectedRecipients + 1, select: { ...selection, userId: true },
      } },
    }),
  ], { isolationLevel: 'RepeatableRead' });
  const initial = await readFixtures();
  const [verification, reminder, campaign] = initial;
  const verificationEvidence = deliveredEvidence(verification?.confirmedAt ? verification : null);
  const reminderEvidence = deliveredEvidence(reminder);
  const memberDelivery = deliveredEvidence(campaign?.recipients.find(row => row.userId === memberId));
  const scheduledFor = campaign?.state === 'scheduled' ? campaign.scheduledFor : null;
  const campaignEvidence = (campaign?.recipients ?? []).flatMap(row => {
    const evidence = deliveredEvidence(row);
    return evidence && scheduledFor && evidence.checkedAt >= scheduledFor ? [evidence] : [];
  });
  const matchingAudience = campaign?.recipients.length === expectedRecipients;
  const campaignDelivered = matchingAudience && campaignEvidence.length === expectedRecipients;
  const sameRecipient = Boolean(verificationEvidence && reminderEvidence && memberDelivery &&
    verificationEvidence.targetDigest === reminderEvidence.targetDigest && reminderEvidence.targetDigest === memberDelivery.targetDigest);
  const allDeliveries = [verificationEvidence, reminderEvidence, ...campaignEvidence];
  const distinctMessages = allDeliveries.every(Boolean) && new Set(allDeliveries.map(row => row?.providerId)).size === allDeliveries.length;
  checks.push(
    { check: 'verification_local_delivery', passed: Boolean(verificationEvidence) },
    { check: 'reminder_local_delivery', passed: Boolean(reminderEvidence) },
    { check: 'campaign_local_delivery', passed: Boolean(memberDelivery) },
    { check: 'campaign_audience_matches_expected', passed: matchingAudience },
    { check: 'campaign_audience_local_delivery', passed: campaignDelivered },
    { check: 'same_controlled_recipient', passed: sameRecipient },
    { check: 'distinct_provider_messages', passed: distinctMessages },
  );
  if (checks.every(row => row.passed) && verificationEvidence && reminderEvidence) {
    const matchesProvider = async ({ providerId, targetDigest }: { providerId: string; targetDigest: string }) => {
      const result = await transport.lookupReceipt(providerId, targetDigest);
      return result.status === 'delivered' && result.providerId === providerId && result.code === null;
    };
    const [verificationDelivered, reminderDelivered] = await Promise.all([
      matchesProvider(verificationEvidence), matchesProvider(reminderEvidence),
    ]);
    const campaignReceipts: boolean[] = [];
    for (let index = 0; index < campaignEvidence.length; index += providerBatchSize) {
      const batch = campaignEvidence.slice(index, index + providerBatchSize);
      campaignReceipts.push(...await Promise.all(batch.map(matchesProvider)));
    }
    checks.push(
      { check: 'verification_provider_delivered', passed: verificationDelivered },
      { check: 'reminder_provider_delivered', passed: reminderDelivered },
      { check: 'campaign_provider_delivered', passed: campaignReceipts.every(Boolean) },
      { check: 'fixtures_unchanged_during_provider_lookup', passed: isDeepStrictEqual(initial, await readFixtures()) },
    );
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
      expectedRecipients: process.env.STAGELINK_SMOKE_SMS_CAMPAIGN_RECIPIENTS,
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
