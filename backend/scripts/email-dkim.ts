import { createHash, createPublicKey, verify } from 'node:crypto';
import { z } from 'zod';

export const maxSignedEmailBytes = 1024 * 1024;
const dnsLabels = z.string().max(253).refine(value => value.split('.').every(label =>
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))).transform(value => value.toLowerCase());
export const emailDkimIdentity = z.object({
  domain: dnsLabels, selector: dnsLabels, recipient: z.email().max(254),
}).strict();

const messageHeaders = ['from', 'to', 'message-id'];
const campaignHeaders = [...messageHeaders, 'list-unsubscribe', 'list-unsubscribe-post'];
const fieldName = /^[a-z0-9-]+$/i;
const signatureTags = new Set(['v', 'a', 'c', 'd', 'q', 's', 'bh', 'h', 'b']);
const base64 = /^[a-z0-9+/]+={0,2}$/i;
const relaxedValue = (value: string) => value.replace(/[ \t]+/g, ' ').replace(/^ | $/g, '');

function readMessage(bytes: Buffer) {
  if (bytes.length === 0 || bytes.length > maxSignedEmailBytes) return null;
  const raw = bytes.toString('latin1');
  if (/\r(?!\n)|\x00/.test(raw)) return null;
  const lines = raw.replace(/\r\n/g, '\n');
  const split = lines.indexOf('\n\n');
  if (split < 0 || split > 64 * 1024) return null;
  const fields = new Map<string, string[]>();
  for (const line of lines.slice(0, split).replace(/\n(?=[ \t])/g, '').split('\n')) {
    const colon = line.indexOf(':');
    const name = line.slice(0, colon).toLowerCase();
    if (colon < 1 || !fieldName.test(name)) return null;
    const previous = fields.get(name) ?? [];
    previous.push(relaxedValue(line.slice(colon + 1)));
    fields.set(name, previous);
  }
  const body = lines.slice(split + 2).split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').replace(/ $/, ''));
  while (body.at(-1) === '') body.pop();
  const bodyHash = createHash('sha256').update(body.length ? body.join('\r\n') + '\r\n' : '', 'latin1').digest('base64');
  return { fields, bodyHash };
}

function readSignature(value: string, required: string[]) {
  // Accept the RSA-SHA256 relaxed/relaxed profile emitted by the StageLink worker.
  const tags = new Map<string, string>();
  for (const part of value.split(';')) {
    const tag = /^ *([a-z]+) *= *(.*?) *$/.exec(part);
    if (!tag?.[1] || !signatureTags.has(tag[1]) || tags.has(tag[1])) return null;
    tags.set(tag[1], tag[2] ?? '');
  }
  if (tags.get('v') !== '1' || tags.get('a') !== 'rsa-sha256' || tags.get('c') !== 'relaxed/relaxed' ||
      tags.get('q') !== 'dns/txt') return null;
  const names = tags.get('h')?.toLowerCase().split(':').map(name => name.trim()) ?? [];
  if (names.length > 40 || names.some(name => !fieldName.test(name)) ||
      new Set(names).size !== names.length || required.some(name => !names.includes(name))) return null;
  const signature = tags.get('b')?.replace(/ /g, '') ?? '';
  if (!base64.test(signature)) return null;
  return { tags, names, signature: Buffer.from(signature, 'base64') };
}

type SigningIdentity = z.output<typeof emailDkimIdentity>;

function verifyEmailDkim(
  bytes: Buffer, publicKeyPem: string, identity: SigningIdentity, purpose: 'reminder' | 'campaign',
): string | null {
  const required = purpose === 'campaign' ? campaignHeaders : messageHeaders;
  const message = readMessage(bytes);
  if (!message || required.some(name => message.fields.get(name)?.length !== 1)) return null;
  const { fields, bodyHash } = message;
  const from = fields.get('from')![0]!;
  const to = fields.get('to')![0]!;
  const id = fields.get('message-id')![0]!;
  const fromAddress = z.email().safeParse(from);
  if (!fromAddress.success || from.slice(from.lastIndexOf('@') + 1).toLowerCase() !== identity.domain ||
      to !== identity.recipient || !/^<[a-z0-9-]+@[a-z0-9.-]+>$/i.test(id)) return null;
  if (purpose === 'campaign' && (fields.get('list-unsubscribe-post')![0] !== 'List-Unsubscribe=One-Click' ||
      !/^<https:\/\/[^<>\s]+>$/.test(fields.get('list-unsubscribe')![0]!))) return null;

  try {
    if (!publicKeyPem.trimStart().startsWith('-----BEGIN PUBLIC KEY-----')) return null;
    const key = createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 1024) return null;
    for (const raw of fields.get('dkim-signature') ?? []) {
      const parsed = readSignature(raw, required);
      if (!parsed || parsed.tags.get('d')?.toLowerCase() !== identity.domain ||
          parsed.tags.get('s')?.toLowerCase() !== identity.selector || parsed.tags.get('bh') !== bodyHash) continue;
      if (parsed.names.some(name => fields.get(name)?.length !== 1)) continue;
      const canonical = parsed.names.map(name => name + ':' + fields.get(name)![0] + '\r\n').join('') +
        'dkim-signature:' + relaxedValue(raw.replace(/(^|;)( *b *=) *[^;]*/, '$1$2'));
      if (verify('RSA-SHA256', Buffer.from(canonical, 'latin1'), key, parsed.signature)) return id;
    }
  } catch { return null; }
  return null;
}

export function verifyReminderDkim(bytes: Buffer, publicKeyPem: string, identity: SigningIdentity) {
  return verifyEmailDkim(bytes, publicKeyPem, identity, 'reminder');
}

export function verifyCampaignDkim(bytes: Buffer, publicKeyPem: string, identity: SigningIdentity) {
  return verifyEmailDkim(bytes, publicKeyPem, identity, 'campaign');
}
