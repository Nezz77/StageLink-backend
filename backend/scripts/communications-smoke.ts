import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { communicationState, smtpCheckResult } from '../shared/communications.js';
const httpsOrigin = z.url({ protocol: /^https$/ }).refine(raw => raw === new URL(raw).origin || raw === new URL(raw).origin + '/').transform(raw => new URL(raw).origin);
const token = z.string().max(4096).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
const session = z.object({ accessToken: token, csrfToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();
const uuid = z.uuid().transform(value => value.toLowerCase());
const domain = z.string().max(253).regex(/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/).transform(value => value.toLowerCase());
const messageId = z.string().trim().max(400)
    .regex(/^(?:<[A-Za-z0-9-]+@[A-Za-z0-9.-]+>|[A-Za-z0-9-]+@[A-Za-z0-9.-]+)$/)
    .transform(value => value.replace(/^<|>$/g, '').replace(/@.*/, suffix => suffix.toLowerCase()));
const emailReceipts = z.object({
    reminderId: uuid, campaignId: uuid, recipientId: uuid, senderDomain: domain.optional(),
    reminderMessageId: messageId, campaignMessageId: messageId,
}).strict();
const cliInput = session.extend({ emailReceipts: emailReceipts.optional() });
export const communicationsSmokeSettings = z.object({
    origin: httpsOrigin, webOrigin: httpsOrigin, session, emailReceipts: emailReceipts.optional(),
});
const ready = z.object({ status: z.literal('ready'), dependencies: z.object({ postgres: z.literal('up'), redis: z.literal('up') }) });
const n = z.number().int().nonnegative();
const commonEmailCounts = { queued: n, sending: n, accepted: n, failed: n, unknown: n };
const emailQueue = z.object({ enabled: z.boolean(), counts: z.object({ ...commonEmailCounts, cancelled: n }) });
const smsQueue = z.object({ enabled: z.boolean(), counts: z.object({ queued: n, sending: n, accepted: n, delivered: n, failed: n, unknown: n, cancelled: n }) });
const emailReminder = z.object({
    id: uuid, recipientId: uuid, status: z.string(), attempts: n, acceptedAt: z.iso.datetime().nullable(),
    smtpMessageId: messageId.nullable(),
});
const emailCampaign = z.object({
    id: uuid, state: z.string(), scheduledFor: z.iso.datetime().nullable(), recipientCount: n,
    deliveryCounts: z.object({ ...commonEmailCounts, skipped: n }),
});
const campaignDelivery = z.object({
    campaignId: uuid, recipientId: uuid, status: z.string(), resolvedAt: z.iso.datetime().nullable(),
    smtpMessageId: messageId.nullable(),
});
type Check = {
    check: string;
    passed: boolean;
    status?: number;
};
export async function runCommunicationsSmoke(raw: z.input<typeof communicationsSmokeSettings>, send = fetch) {
    const config = communicationsSmokeSettings.parse(raw), checks: Check[] = [];
    const report = { passed: false, checks, messageSent: false as const, smsDeliveryVerified: false as const, channels: null as {
            emailRemindersEnabled: boolean;
            smsRemindersEnabled: boolean;
            smsProviderConfigured: boolean;
        } | null };
    async function request<T>(path: string, shape: z.ZodType<T>, post = false) {
        let status: number | undefined;
        try {
            const response = await send(new URL(path, config.origin), { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000), headers: { Authorization: 'Bearer ' + config.session.accessToken, ...(post ? { Origin: config.webOrigin, 'Content-Type': 'application/json', 'X-CSRF-Token': config.session.csrfToken } : {}) }, ...(post ? { method: 'POST', body: '{}' } : {}) });
            status = response.status;
            if (status !== 200) {
                await response.body?.cancel();
                return { status, data: null };
            }
            return { status, data: shape.parse(await response.json()) };
        }
        catch {
            return { status, data: null };
        }
    }
    const health = await request('/api/v1/health/ready', ready);
    checks.push({ check: 'backend_ready', passed: health.data !== null, status: health.status });
    if (!health.data)
        return report;
    const state = await request('/api/v1/admin/communications', communicationState);
    checks.push({ check: 'communication_settings', passed: state.data !== null, status: state.status });
    if (!state.data)
        return report;
    report.channels = { emailRemindersEnabled: state.data.email.bookingRemindersEnabled, smsRemindersEnabled: state.data.sms.bookingRemindersEnabled, smsProviderConfigured: state.data.sms.providerConfigured };
    const smtp = await request('/api/v1/admin/communications/smtp-check', smtpCheckResult, true);
    checks.push({ check: 'smtp_connection', passed: smtp.data?.connection === 'ready', status: smtp.status });
    checks.push({ check: 'smtp_transport_security', passed: !!smtp.data && smtp.data.security !== 'development' && smtp.data.security === state.data.email.security, status: smtp.status });
    const email = await request('/api/v1/admin/reminders', emailQueue);
    checks.push({ check: 'email_queue_read', passed: !!email.data && email.data.enabled === state.data.email.bookingRemindersEnabled, status: email.status });
    const sms = await request('/api/v1/admin/sms-reminders', smsQueue);
    checks.push({ check: 'sms_queue_read', passed: !!sms.data && sms.data.enabled === state.data.sms.bookingRemindersEnabled, status: sms.status });
    if (config.emailReceipts) {
        const fixture = config.emailReceipts;
        const [reminder, campaign, delivery] = await Promise.all([
            request('/api/v1/admin/reminders/' + fixture.reminderId, emailReminder),
            request('/api/v1/admin/campaigns/' + fixture.campaignId, emailCampaign),
            request('/api/v1/admin/campaigns/' + fixture.campaignId + '/deliveries/' + fixture.recipientId, campaignDelivery),
        ]);
        const acceptedReminder = reminder.data?.id === fixture.reminderId && reminder.data.recipientId === fixture.recipientId &&
            reminder.data.status === 'accepted' && reminder.data.attempts > 0 && reminder.data.acceptedAt !== null;
        const acceptedCampaign = campaign.data?.id === fixture.campaignId && campaign.data.state === 'scheduled' &&
            campaign.data.scheduledFor !== null && campaign.data.recipientCount === 1 &&
            Object.entries(campaign.data.deliveryCounts).every(([state, count]) => count === (state === 'accepted' ? 1 : 0));
        checks.push(
            { check: 'email_reminder_matches_inbox_message_id', status: reminder.status,
                passed: acceptedReminder && fixture.reminderMessageId === reminder.data?.smtpMessageId },
            { check: 'email_campaign_matches_inbox_message_id', status: delivery.status,
                passed: acceptedCampaign && delivery.data?.campaignId === fixture.campaignId &&
                    delivery.data.recipientId === fixture.recipientId && delivery.data.status === 'accepted' &&
                    delivery.data.resolvedAt !== null && fixture.campaignMessageId === delivery.data.smtpMessageId },
        );
    }
    report.passed = checks.every(row => row.passed);
    return report;
}
if (import.meta.main) {
    async function main() {
        const { emailReceipts, ...session } = cliInput.parse(process.stdin.isTTY ? null : JSON.parse(readFileSync(0, 'utf8')));
        const report = await runCommunicationsSmoke({
            origin: process.env.STAGELINK_SMOKE_ORIGIN ?? '', webOrigin: process.env.STAGELINK_SMOKE_WEB_ORIGIN ?? '', session, emailReceipts,
        });
        console.log(JSON.stringify(report, null, 2));
        if (!report.passed)
            process.exitCode = 1;
    }
    main().catch(() => { console.error('Set the staging API and web HTTPS origins, then pipe a recently signed-in administrator access/CSRF session through protected stdin.'); process.exitCode = 1; });
}
