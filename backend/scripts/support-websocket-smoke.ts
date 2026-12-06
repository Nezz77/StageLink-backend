import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import type { Socket } from 'socket.io-client';
import { z } from 'zod';
import { openSmokeWebSocket, webSocketSmokeClient, webSocketSmokeOrigin, webSocketSmokeTimeout, webSocketSmokeToken } from './websocket-smoke-client.js';

export const supportSmokeFixtureSubject = 'StageLink WebSocket smoke case';
const uuid = z.uuid().transform(id => id.toLowerCase());
const session = z.object({
  accessToken: webSocketSmokeToken,
  csrfToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
}).strict();
const sessions = z.object({ member: session, staff: session, outsider: webSocketSmokeToken }).strict()
  .refine(({ member, staff, outsider }) => new Set([member.accessToken, staff.accessToken, outsider]).size === 3);
const settings = z.object({
  origin: webSocketSmokeOrigin, webOrigin: webSocketSmokeOrigin, caseId: uuid, sessions,
});
const fixture = z.object({ id: uuid, status: z.literal('open'), subject: z.literal(supportSmokeFixtureSubject) });
const signal = z.object({ caseId: uuid }).strict();
const joined = z.object({ ok: z.literal(true), data: signal });
const denied = z.object({ ok: z.literal(false), error: z.object({ code: z.literal('SUPPORT_CASE_NOT_FOUND') }) });
const entry = z.object({ id: z.string().regex(/^[1-9][0-9]{0,18}$/), body: z.string(), staff: z.boolean() });
const history = z.object({ items: z.array(entry) });
const noteEntry = entry.extend({ kind: z.literal('note') });
const staffHistory = z.object({ items: z.array(entry.extend({ kind: z.string() })) });
type Config = z.output<typeof settings>;
type Session = z.output<typeof session>;

function requireResult(condition: unknown): asserts condition {
  if (!condition) throw new Error('The support response did not match the fixture.');
}

function observedSignals(socket: Socket) {
  const events: unknown[] = [];
  socket.on('support:changed', event => events.push(event));
  return events;
}

async function waitForSignal(events: unknown[], index: number, caseId: string) {
  const deadline = performance.now() + webSocketSmokeTimeout;
  while (events.length <= index && performance.now() < deadline) await delay(25);
  requireResult(signal.parse(events[index]).caseId === caseId);
}

export async function runSupportWebSocketSmoke(config: Config) {
  const { member, staff, outsider } = config.sessions;
  const room = { caseId: config.caseId };
  const casePath = '/api/v1/cases/' + room.caseId;
  const adminPath = '/api/v1/admin/cases/' + room.caseId;
  const client = (accessToken: string) => webSocketSmokeClient(config.origin, config.webOrigin, accessToken);
  const memberSocket = client(member.accessToken);
  const staffSocket = client(staff.accessToken);
  const outsiderSocket = client(outsider);
  const memberSignals = observedSignals(memberSocket);
  const staffSignals = observedSignals(staffSocket);
  const outsiderSignals = observedSignals(outsiderSocket);
  const checks: { check: string; passed: boolean }[] = [];

  async function check<T>(name: string, action: () => Promise<T>) {
    try {
      const result = await action();
      checks.push({ check: name, passed: true });
      return result;
    } catch (error) {
      checks.push({ check: name, passed: false });
      throw error;
    }
  }

  async function request<T>(path: string, actor: Session, shape: z.ZodType<T>, body?: string): Promise<T> {
    const response = await fetch(new URL(path, config.origin), {
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(webSocketSmokeTimeout),
      headers: {
        Authorization: 'Bearer ' + actor.accessToken,
        ...(body ? { Origin: config.webOrigin, 'Content-Type': 'application/json', 'X-CSRF-Token': actor.csrfToken } : {}),
      },
      ...(body ? { method: 'POST', body: JSON.stringify({ requestKey: randomUUID(), body }) } : {}),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new Error('The support request failed.');
    }
    return shape.parse(await response.json());
  }

  async function join(socket: Socket) {
    const result = joined.parse(await socket.timeout(webSocketSmokeTimeout).emitWithAck('support:join', room));
    requireResult(result.data.caseId === room.caseId);
  }

  async function publicReply(path: string, actor: Session, body: string, memberConnected: boolean) {
    const beforeMember = memberSignals.length;
    const beforeStaff = staffSignals.length;
    const saved = await request(path + '/replies', actor, entry, body);
    requireResult(saved.body === body);
    await Promise.all([
      waitForSignal(staffSignals, beforeStaff, room.caseId),
      ...(memberConnected ? [waitForSignal(memberSignals, beforeMember, room.caseId)] : []),
    ]);
    return saved;
  }

  try {
    await check('disposable_open_case', async () => {
      const [memberCase, staffCase] = await Promise.all([
        request(casePath, member, fixture), request(adminPath, staff, fixture),
      ]);
      requireResult(memberCase.id === room.caseId && staffCase.id === room.caseId);
    });
    const [firstConnection] = await check('websocket_connections', () =>
      Promise.all([openSmokeWebSocket(memberSocket), openSmokeWebSocket(staffSocket), openSmokeWebSocket(outsiderSocket)]));
    await check('case_membership', async () => {
      await Promise.all([join(memberSocket), join(staffSocket)]);
      denied.parse(await outsiderSocket.timeout(webSocketSmokeTimeout).emitWithAck('support:join', room));
    });
    await check('public_reply_signal', () =>
      publicReply(casePath, member, 'Support smoke fixture: member reply.', true));

    const privateNote = await check('staff_note_is_private', async () => {
      const beforeMember = memberSignals.length;
      const beforeStaff = staffSignals.length;
      const body = 'Support smoke fixture: private note ' + randomUUID();
      const note = await request(adminPath + '/notes', staff, noteEntry, body);
      requireResult(note.body === body);
      await waitForSignal(staffSignals, beforeStaff, room.caseId);
      const [memberHistory, adminHistory] = await Promise.all([
        request(casePath + '/replies', member, history), request(adminPath + '/entries', staff, staffHistory),
      ]);
      requireResult(adminHistory.items.some(item => item.id === note.id && item.body === note.body && item.kind === 'note'));
      requireResult(memberHistory.items.every(item => item.id !== note.id && item.body !== note.body));
      await delay(250);
      requireResult(memberSignals.length === beforeMember && outsiderSignals.length === 0);
      return note;
    });
    const missed = await check('reply_during_disconnect', async () => {
      memberSocket.disconnect();
      requireResult(!memberSocket.connected);
      return publicReply(adminPath, staff, 'Support smoke fixture: reply during member disconnect.', false);
    });
    await check('reconnect_and_recover', async () => {
      requireResult(await openSmokeWebSocket(memberSocket) !== firstConnection);
      await join(memberSocket);
      const recovered = await request(casePath + '/replies', member, history);
      requireResult(recovered.items.some(item => item.id === missed.id && item.staff && item.body === missed.body));
      requireResult(recovered.items.every(item => item.id !== privateNote.id && item.body !== privateNote.body));
    });
    await check('resumed_reply_signal', async () => {
      await publicReply(adminPath, staff, 'Support smoke fixture: reply after reconnect.', true);
      requireResult(outsiderSignals.length === 0);
    });
    return { passed: true, checks };
  } catch {
    return { passed: false, checks };
  } finally {
    memberSocket.close();
    staffSocket.close();
    outsiderSocket.close();
  }
}

if (import.meta.main) {
  async function main() {
    const credentials: unknown = process.stdin.isTTY ? null : JSON.parse(readFileSync(0, 'utf8'));
    const config = settings.parse({
      origin: process.env.STAGELINK_SMOKE_ORIGIN, webOrigin: process.env.STAGELINK_SMOKE_WEB_ORIGIN,
      caseId: process.env.STAGELINK_SMOKE_CASE_ID, sessions: credentials,
    });
    const report = await runSupportWebSocketSmoke(config);
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exitCode = 1;
  }
  main().catch(() => {
    console.error('Set the API and web HTTPS origins and disposable support case ID, then pipe member, staff and outsider sessions through protected stdin.');
    process.exitCode = 1;
  });
}
