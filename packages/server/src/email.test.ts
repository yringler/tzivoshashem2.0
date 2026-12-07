import { describe, expect, it } from 'vitest';
import { ResendSender } from './email';

type Captured = { url: string; body: Record<string, unknown> };

function capture(): { calls: Captured[]; fetchImpl: typeof fetch } {
  const calls: Captured[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    return new Response('{}', { status: 200 });
  };
  return { calls, fetchImpl };
}

const email = { to: 'a@example.org', subject: 's', text: 't', html: '<p>t</p>' };

describe('ResendSender', () => {
  it('sends reply_to when configured', async () => {
    const { calls, fetchImpl } = capture();
    await new ResendSender('k', 'App <x@mail.example.org>', 'admin@example.org', fetchImpl).send(email);
    expect(calls[0]?.body).toMatchObject({ from: 'App <x@mail.example.org>', to: ['a@example.org'], reply_to: 'admin@example.org' });
  });

  it('omits reply_to when not configured', async () => {
    const { calls, fetchImpl } = capture();
    await new ResendSender('k', 'App <x@mail.example.org>', undefined, fetchImpl).send(email);
    expect(calls[0]?.body).not.toHaveProperty('reply_to');
  });
});
