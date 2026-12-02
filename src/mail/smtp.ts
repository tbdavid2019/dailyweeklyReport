import { getBranding } from '../branding';
import type { Env } from '../env';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  replyTo?: string;
}

export class SmtpError extends Error {
  constructor(readonly kind: 'temporary' | 'permanent' | 'unknown', message: string, readonly providerRejected = false) {
    super(message);
    this.name = 'SmtpError';
  }
}

export function smtpReplyError(code: number, stage: string, afterBody = false): SmtpError {
  const kind = code >= 400 && code < 500 ? 'temporary'
    : code >= 500 && code < 600 ? 'permanent' : afterBody ? 'unknown' : 'permanent';
  return new SmtpError(kind, `SES SMTP ${stage}: ${code}`, code >= 400 && code < 600);
}

export function isMailbox(value: string): boolean {
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(value) && value.length <= 254 && !value.includes('..');
}

function websiteUrl(value?: string): URL | null {
  if (!value) return null;
  const url = URL.parse(value);
  return url && (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url : null;
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function htmlLink(url: string, label: string): string {
  return `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`;
}

function brandedBodies(mail: Mail, name: string, logoPath: string | null, site: URL | null) {
  const siteLabel = '網站 / Website';
  const replyLabel = '回覆日報 / Reply with your report';
  const text = [name, mail.text, site && `${siteLabel}: ${site.href}`, mail.replyTo && `${replyLabel}: ${mail.replyTo}`]
    .filter(Boolean).join('\n\n');
  const body = mail.text.split(/\r\n?|\n/).map(line => {
    // Confirmation notices carry an absolute, stand-alone link to this site.
    const url = site && websiteUrl(line.trim());
    return url && url.origin === site?.origin ? htmlLink(url.href, line.trim()) : escapeHtml(line);
  }).join('<br>');
  const logo = logoPath && site ? `<p><img src="${escapeHtml(new URL(logoPath, site).href)}" alt="${escapeHtml(name)}" width="120"></p>` : '';
  const website = site ? `<p>${htmlLink(site.href, siteLabel)}<br>${escapeHtml(site.href)}</p>` : '';
  const reply = mail.replyTo ? `<p>${htmlLink(`mailto:${mail.replyTo}`, replyLabel)}</p>` : '';
  const html = `<div>${logo}<h1>${escapeHtml(name)}</h1><p>${body}</p>${website}${reply}</div>`;
  return { text, html };
}

function fromHeader(name: string, email: string): string {
  // worker-mailer quotes names without escaping ASCII quotes or backslashes.
  if (/^[\x20-\x7e]+$/.test(name) && !name.includes('=?')) {
    return `"${name.replace(/["\\]/g, '\\$&')}" <${email}>`;
  }
  const encoder = new TextEncoder();
  const words: string[] = [];
  let bytes = '';
  for (const character of name) {
    const encoded = encoder.encode(character);
    if (bytes.length + encoded.length > 42) {
      words.push(`=?UTF-8?B?${btoa(bytes)}?=`);
      bytes = '';
    }
    bytes += String.fromCharCode(...encoded);
  }
  words.push(`=?UTF-8?B?${btoa(bytes)}?=`);
  return `${words.join('\r\n ')}\r\n <${email}>`;
}

export async function mailPresentation(env: Env, mail: Mail, from: string) {
  const branding = await getBranding(env);
  const name = `${branding.name} | Daily Report Agents`;
  return {
    from: { name, email: from },
    to: mail.to,
    reply: mail.replyTo,
    subject: mail.subject,
    ...brandedBodies(mail, name, branding.logoUrl, websiteUrl(env.APP_BASE_URL)),
    headers: { From: fromHeader(name, from), 'Auto-Submitted': 'auto-generated' },
  };
}

export async function sendMail(env: Env, mail: Mail): Promise<{ messageId?: string }> {
  const { SMTP_HOST: host, SMTP_FROM: from, SMTP_USER: user, SMTP_PASS: password } = env;
  const port = env.SMTP_PORT || '465';
  if (!host || !from || !user || !password || (port !== '465' && port !== '587')) {
    throw new SmtpError('permanent', 'SES SMTP configuration is incomplete or invalid');
  }
  if (!isMailbox(from) || !isMailbox(mail.to) || (mail.replyTo !== undefined && !isMailbox(mail.replyTo)) || /[\x00-\x1f\x7f]/.test(mail.subject)) {
    throw new SmtpError('permanent', 'Invalid message address or subject');
  }

  const [presentation, { connect }, { Email }] = await Promise.all([
    mailPresentation(env, mail, from), import('cloudflare:sockets'), import('worker-mailer'),
  ]);
  const encoder = new TextEncoder();
  const wire = encoder.encode(new Email(presentation).getEmailData());
  let socket: Socket | undefined;
  let bodyStarted = false;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const exchange = async () => {
    socket = connect({ hostname: host, port: Number(port) }, { secureTransport: port === '465' ? 'on' : 'starttls', allowHalfOpen: false });
    let reader = socket.readable.getReader();
    let writer = socket.writable.getWriter();
    const decoder = new TextDecoder();
    let buffered = '';

    async function line(): Promise<string> {
      while (!buffered.includes('\r\n')) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error('SMTP connection ended');
        buffered += decoder.decode(chunk.value, { stream: true });
        if (buffered.length > 16_384) throw new Error('SMTP response too large');
      }
      const boundary = buffered.indexOf('\r\n');
      const value = buffered.slice(0, boundary);
      buffered = buffered.slice(boundary + 2);
      return value;
    }

    async function expect(stage: string, ...accepted: number[]): Promise<string> {
      let code: number | undefined;
      for (let i = 0; i < 50; i++) {
        const match = /^(\d{3})([- ]?)(.*)$/.exec(await line());
        if (!match || (!match[2] && match[3]) || (code !== undefined && code !== Number(match[1]))) {
          throw new Error('Malformed SMTP response');
        }
        code = Number(match[1]);
        if (match[2] === '-') continue;
        if (!accepted.includes(code)) throw smtpReplyError(code, stage, bodyStarted);
        return match[3];
      }
      throw new Error('Too many SMTP response lines');
    }

    async function command(value: string, stage: string, ...accepted: number[]): Promise<string> {
      await writer.write(encoder.encode(`${value}\r\n`));
      return expect(stage, ...accepted);
    }

    try {
      await socket.opened;
      await expect('greeting', 220);
      await command('EHLO [127.0.0.1]', 'EHLO', 250);
      if (port === '587') {
        await command('STARTTLS', 'STARTTLS', 220);
        reader.releaseLock();
        writer.releaseLock();
        buffered = '';
        socket = socket.startTls({ expectedServerHostname: host });
        reader = socket.readable.getReader();
        writer = socket.writable.getWriter();
        await socket.opened;
        await command('EHLO [127.0.0.1]', 'EHLO', 250);
      }
      await command('AUTH LOGIN', 'authentication', 334);
      await command(btoa(user), 'authentication', 334);
      await command(btoa(password), 'authentication', 235);
      await command(`MAIL FROM:<${from}>`, 'MAIL FROM', 250);
      await command(`RCPT TO:<${mail.to}>`, 'RCPT TO', 250, 251);
      await command('DATA', 'DATA', 354);
      if (timedOut) throw new Error('SMTP deadline reached');
      bodyStarted = true;
      await writer.write(wire);
      const response = await expect('message acceptance', 250);
      const messageId = /^Ok\s+([a-z\d-]+)\b/i.exec(response)?.[1];
      return messageId ? { messageId } : {};
    } finally {
      reader.releaseLock();
      writer.releaseLock();
    }
  };

  try {
    return await Promise.race([exchange(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new Error('SMTP deadline reached'));
      }, 25_000);
    })]);
  } catch (error) {
    if (error instanceof SmtpError) throw error;
    throw new SmtpError(bodyStarted ? 'unknown' : 'temporary', bodyStarted
      ? 'SES SMTP acceptance was not confirmed' : 'SES SMTP connection failed before message submission');
  } finally {
    clearTimeout(timer);
    void socket?.close().catch(() => undefined);
  }
}
