/** Outgoing email (magic links). Resend over plain fetch in production; console logging in local dev. */

export interface Email {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface EmailSender {
  send(email: Email): Promise<void>;
}

export class EmailError extends Error {}

/** https://resend.com/docs/api-reference/emails/send-email */
export class ResendSender implements EmailSender {
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    /** Where replies go; the From mailbox on the sending subdomain may have no inbox. */
    private readonly replyTo?: string,
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  async send(email: Email): Promise<void> {
    const res = await this.fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: this.from,
        to: [email.to],
        ...(this.replyTo ? { reply_to: this.replyTo } : {}),
        subject: email.subject,
        text: email.text,
        html: email.html,
      }),
    });
    if (!res.ok) {
      // The body may echo the recipient; log only the status.
      throw new EmailError(`Email provider error (HTTP ${res.status})`);
    }
  }
}

/** Local development only: prints the email (including the sign-in link) to the console. */
export class ConsoleSender implements EmailSender {
  constructor(private readonly log: (msg: string) => void = (m) => console.log(m)) {}
  async send(email: Email): Promise<void> {
    this.log(`[dev email] to=${email.to} subject=${JSON.stringify(email.subject)}\n${email.text}`);
  }
}

/** Captures emails in memory (tests, demo). */
export class MemorySender implements EmailSender {
  readonly sent: Email[] = [];
  async send(email: Email): Promise<void> {
    this.sent.push(email);
  }
}

const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

export function magicLinkEmail(to: string, url: string, minutes: number): Email {
  return {
    to,
    subject: 'Your sign-in link for Mission Sheets',
    text: [
      'Tap this link to sign in to Mission Sheets:',
      '',
      url,
      '',
      `The link works once and expires in ${minutes} minutes.`,
      'If you did not ask for it, ignore this email: nobody can sign in without the link.',
    ].join('\n'),
    html: `<!doctype html><html><body style="font:16px/1.5 system-ui,sans-serif;color:#1e1b4b">
<p>Tap the button to sign in to <b>Mission Sheets</b>:</p>
<p><a href="${esc(url)}" style="display:inline-block;background:#4f46e5;color:#fff;padding:14px 22px;border-radius:12px;text-decoration:none;font-weight:700">Sign in</a></p>
<p style="color:#6b7280;font-size:14px">The link works once and expires in ${minutes} minutes. If you did not ask for it, ignore this email: nobody can sign in without the link.</p>
</body></html>`,
  };
}
