import { closeSync, constants, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { z } from 'zod';
import { communicationState, smtpCheckResult } from '../shared/communications.js';
import { emailDkimIdentity, maxSignedEmailBytes, verifyCampaignDkim, verifyReminderDkim } from './email-dkim.js';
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
}).strict().refine(receipts => receipts.reminderMessageId !== receipts.campaignMessageId, 'Use distinct reminder and campaign messages.');
const signedEmailFiles = emailDkimIdentity.extend({
    emlPath: z.string().min(1).max(1024), publicKeyPath: z.string().min(1).max(1024),
});
const cliInput = session.extend({
    emailReceipts: emailReceipts.optional(),
    reminderSignature: signedEmailFiles.optional(), campaignSignature: signedEmailFiles.optional(),
    requireSignedEmailEvidence: z.boolean().default(false),
});
const signedEmail = emailDkimIdentity.extend({
    message: z.instanceof(Buffer), publicKeyPem: z.string().max(8192),
});
export const communicationsSmokeSettings = z.object({
    origin: httpsOrigin, webOrigin: httpsOrigin, session, emailReceipts: emailReceipts.optional(),
    reminderSignature: signedEmail.optional(), campaignSignature: signedEmail.optional(),
    requireSignedEmailEvidence: z.boolean().default(false),
})
    .refine(config => !(config.reminderSignature || config.campaignSignature) || !!config.emailReceipts, 'Email signature evidence requires email receipts.')
    .refine(config => !config.requireSignedEmailEvidence || !!(config.reminderSignature && config.campaignSignature),
        'Release verification requires both original signed messages.')
    .refine(({ reminderSignature, campaignSignature }) => !(reminderSignature && campaignSignature) ||
        (reminderSignature.recipient === campaignSignature.recipient && reminderSignature.domain === campaignSignature.domain),
        'The signed emails must use the same sender domain and controlled recipient.')
    .refine(({ requireSignedEmailEvidence, emailReceipts, reminderSignature }) =>
        !requireSignedEmailEvidence || !emailReceipts?.senderDomain || emailReceipts.senderDomain === reminderSignature?.domain,
        'The expected sender domain must match the verified signing domain.');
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
    for (const [purpose, signature, verify, expectedId] of [
        ['reminder', config.reminderSignature, verifyReminderDkim, config.emailReceipts?.reminderMessageId],
        ['campaign', config.campaignSignature, verifyCampaignDkim, config.emailReceipts?.campaignMessageId],
    ] as const) {
        if (!signature) continue;
        const { message, publicKeyPem, ...identity } = signature;
        const verifiedId = messageId.safeParse(verify(message, publicKeyPem, identity));
        const authenticated = verifiedId.success && verifiedId.data === expectedId;
        checks.push({ check: 'email_' + purpose + '_signature_matches_message_id', passed: authenticated });
        if (!authenticated) return report;
    }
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
        const senderDomain = fixture.senderDomain ?? (config.requireSignedEmailEvidence ? config.reminderSignature?.domain : undefined);
        const expectedDomain = (id: string) => !senderDomain || id.endsWith('@' + senderDomain);
        checks.push(
            { check: 'email_reminder_matches_inbox_message_id', status: reminder.status,
                passed: acceptedReminder && expectedDomain(fixture.reminderMessageId) && fixture.reminderMessageId === reminder.data?.smtpMessageId },
            { check: 'email_campaign_matches_inbox_message_id', status: delivery.status,
                passed: acceptedCampaign && delivery.data?.campaignId === fixture.campaignId &&
                    delivery.data.recipientId === fixture.recipientId && delivery.data.status === 'accepted' &&
                    delivery.data.resolvedAt !== null && expectedDomain(fixture.campaignMessageId) &&
                    fixture.campaignMessageId === delivery.data.smtpMessageId },
        );
    }
    report.passed = checks.every(row => row.passed);
    return report;
}

function readEvidenceFile(path: string, limit: number) {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
        const info = fstatSync(fd);
        if (!info.isFile() || info.size > limit) throw Error('Invalid email evidence file.');
        const buffer = Buffer.alloc(limit + 1);
        let offset = 0;
        while (offset < buffer.length) {
            const count = readSync(fd, buffer, offset, buffer.length - offset, null);
            if (count === 0) return buffer.subarray(0, offset);
            offset += count;
        }
        throw Error('Invalid email evidence file.');
    } finally {
        closeSync(fd);
    }
}

function readSignedEmail(files: z.output<typeof signedEmailFiles> | undefined) {
    if (!files) return undefined;
    const { emlPath, publicKeyPath, ...identity } = files;
    return { ...identity, message: readEvidenceFile(emlPath, maxSignedEmailBytes),
        publicKeyPem: readEvidenceFile(publicKeyPath, 8192).toString('utf8') };
}

if (import.meta.main) {
    async function main() {
        const { emailReceipts, reminderSignature, campaignSignature, requireSignedEmailEvidence, ...session } =
            cliInput.parse(process.stdin.isTTY ? null : JSON.parse(readFileSync(0, 'utf8')));
        const report = await runCommunicationsSmoke({
            origin: process.env.STAGELINK_SMOKE_ORIGIN ?? '', webOrigin: process.env.STAGELINK_SMOKE_WEB_ORIGIN ?? '',
            session, emailReceipts, requireSignedEmailEvidence,
            reminderSignature: readSignedEmail(reminderSignature), campaignSignature: readSignedEmail(campaignSignature),
        });
        console.log(JSON.stringify(report, null, 2));
        if (!report.passed)
            process.exitCode = 1;
    }
    main().catch(() => { console.error('Check the staging HTTPS origins, administrator session and any local email evidence files.'); process.exitCode = 1; });
}
