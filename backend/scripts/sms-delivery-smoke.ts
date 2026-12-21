import { readFileSync } from 'node:fs';
import { z } from 'zod';

const httpsOrigin = z.url({ protocol: /^https$/ }).refine(raw => {
  const { origin } = new URL(raw);
  return raw === origin || raw === origin + '/';
}).transform(raw => new URL(raw).origin);
const uuid = z.uuid().transform(value => value.toLowerCase());
const token = z.string().max(2048).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
const count = z.number().int().nonnegative();
export const smsSmokeRecipientCount = z.string().regex(/^\d{1,3}$/).transform(Number).pipe(count.min(1).max(100));
const settings = z.object({
  origin: httpsOrigin,
  verificationId: uuid,
  reminderId: uuid,
  campaignId: uuid,
  expectedRecipients: smsSmokeRecipientCount,
  sessions: z.object({ member: token, admin: token }).strict().refine(({ member, admin }) => member !== admin),
});
const verificationHistory = z.object({ items: z.array(z.object({
  id: uuid, status: z.string(), confirmedAt: z.iso.datetime().nullable(),
})).max(20) });
const reminder = z.object({
  id: uuid, bookingId: uuid, offsetHours: z.union([z.literal(2), z.literal(24)]),
  status: z.string(), checkedAt: z.iso.datetime().nullable(),
});
const reminderHistory = z.object({ items: z.array(reminder).max(20) });
const campaign = z.object({
  id: uuid,
  state: z.enum(['draft', 'scheduled', 'cancelled']),
  scheduledFor: z.iso.datetime().nullable(),
  recipientCount: count,
  deliveryCounts: z.object({
    queued: count, sending: count, accepted: count, delivered: count, failed: count, unknown: count, skipped: count,
  }),
});
const campaignDelivery = z.object({
  campaignId: uuid, scheduledFor: z.iso.datetime(), status: z.string(), checkedAt: z.iso.datetime().nullable(),
});
type Config = z.output<typeof settings>;
type Check = { check: string; passed: boolean; status?: number };

export async function runSmsDeliverySmoke(config: Config, send = fetch) {
  async function read<T>(path: string, actor: string, schema: z.ZodType<T>): Promise<{ status?: number; data?: T }> {
    let status: number | undefined;
    try {
      const response = await send(new URL('/api/v1/' + path, config.origin), {
        method: 'GET', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15_000),
        headers: { Authorization: 'Bearer ' + actor },
      });
      status = response.status;
      if (status !== 200) {
        await response.body?.cancel();
        return { status };
      }
      return { status, data: schema.parse(await response.json()) };
    } catch {
      return { status };
    }
  }

  const [verification, history, campaignDetail, adminReminder, memberCampaign] = await Promise.all([
    read('me/sms-verifications', config.sessions.member, verificationHistory),
    read('me/booking-sms-reminders', config.sessions.member, reminderHistory),
    read('admin/sms-campaigns/' + config.campaignId, config.sessions.admin, campaign),
    read('admin/sms-reminders/' + config.reminderId, config.sessions.admin, reminder),
    read('me/sms-campaign-deliveries/' + config.campaignId, config.sessions.member, campaignDelivery),
  ]);
  const memberReminder = history.data?.items.find(row => row.id === config.reminderId);
  const deliveredReminder = !!memberReminder && memberReminder.status === 'delivered' && memberReminder.checkedAt !== null;
  const adminRecord = adminReminder.data;
  const matchingReminder = deliveredReminder && !!adminRecord && adminRecord.status === 'delivered' &&
    adminRecord.id === memberReminder.id && adminRecord.bookingId === memberReminder.bookingId &&
    adminRecord.offsetHours === memberReminder.offsetHours && adminRecord.checkedAt === memberReminder.checkedAt;
  const completedCampaign = campaignDetail.data;
  const deliveredCampaign = !!completedCampaign && completedCampaign.id === config.campaignId &&
    completedCampaign.state === 'scheduled' && completedCampaign.scheduledFor !== null &&
    completedCampaign.recipientCount === config.expectedRecipients &&
    Object.entries(completedCampaign.deliveryCounts).every(([state, total]) =>
      total === (state === 'delivered' ? completedCampaign.recipientCount : 0));
  const memberDelivery = memberCampaign.data;
  const campaignMatchesMember = !!memberDelivery && !!completedCampaign && completedCampaign.id === config.campaignId &&
    memberDelivery.campaignId === config.campaignId && memberDelivery.status === 'delivered' &&
    memberDelivery.scheduledFor === completedCampaign.scheduledFor && memberDelivery.checkedAt !== null &&
    Date.parse(memberDelivery.checkedAt) >= Date.parse(memberDelivery.scheduledFor);
  const checks: Check[] = [
    { check: 'verification_delivered_and_confirmed', status: verification.status,
      passed: verification.data?.items.some(row => row.id === config.verificationId && row.status === 'delivered' && row.confirmedAt !== null) ?? false },
    { check: 'booking_reminder_delivered', status: history.status, passed: deliveredReminder },
    { check: 'campaign_audience_delivered', status: campaignDetail.status, passed: deliveredCampaign },
    { check: 'admin_reminder_matches_member', status: adminReminder.status, passed: matchingReminder },
    { check: 'campaign_member_delivery_matches', status: memberCampaign.status, passed: campaignMatchesMember },
  ];
  return { passed: checks.every(row => row.passed), checks };
}

if (import.meta.main) {
  async function main() {
    const sessions: unknown = process.stdin.isTTY ? null : JSON.parse(readFileSync(0, 'utf8'));
    const config = settings.parse({
      origin: process.env.STAGELINK_SMOKE_ORIGIN,
      verificationId: process.env.STAGELINK_SMOKE_SMS_VERIFICATION_ID,
      reminderId: process.env.STAGELINK_SMOKE_SMS_REMINDER_ID,
      campaignId: process.env.STAGELINK_SMOKE_SMS_CAMPAIGN_ID,
      expectedRecipients: process.env.STAGELINK_SMOKE_SMS_CAMPAIGN_RECIPIENTS,
      sessions,
    });
    const report = await runSmsDeliverySmoke(config);
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exitCode = 1;
  }
  main().catch(() => {
    console.error('Set the staging HTTPS origin and SMS fixture settings, then pipe the member and administrator access tokens through protected stdin.');
    process.exitCode = 1;
  });
}
