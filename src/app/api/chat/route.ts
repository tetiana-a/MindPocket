import OpenAI from 'openai';
import { NextRequest, NextResponse } from 'next/server';

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

const MAX_MESSAGE = 2000;
const MAX_HISTORY = 10;
// Per IP and server instance; the free 10-message limit in the UI is a product hint, this stops abuse.
// shortcut: in-memory, not shared between serverless instances; use a shared store before paid use.
const LIMIT = 30;
const WINDOW_MS = 60 * 60 * 1000;
const hits = new Map<string, number[]>();

function allow(ip: string, now = Date.now()): boolean {
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  const ok = recent.length < LIMIT;
  if (ok) recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.delete(hits.keys().next().value as string);
  return ok;
}

type Turn = { role: 'user' | 'assistant'; content: string };

/** Only user/assistant turns with text from the client: a client cannot inject a "system" prompt. */
function cleanHistory(history: unknown): Turn[] {
  if (!Array.isArray(history)) return [];
  return history
    .filter(
      (m): m is Turn =>
        !!m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string',
    )
    .slice(-MAX_HISTORY)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_MESSAGE) }));
}

export async function POST(request: NextRequest) {
  try {
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
    if (!allow(ip)) {
      return NextResponse.json(
        { message: 'Příliš mnoho zpráv. Zkuste to prosím později.' },
        { status: 429 },
      );
    }

    const { message, history, consent } = await request.json();

    // Messages may contain health information (GDPR art. 9): processing needs explicit consent.
    if (consent !== true) {
      return NextResponse.json(
        { message: 'Pro použití chatu je potřeba váš souhlas se zpracováním zpráv.' },
        { status: 403 },
      );
    }

    if (!message || typeof message !== 'string' || message.length > MAX_MESSAGE) {
      return NextResponse.json(
        { message: `Zpráva je povinná (nejvýše ${MAX_MESSAGE} znaků).` },
        { status: 400 }
      );
    }

    const messages = [
      {
        role: 'system' as const,
        content: `
You are MindPocket AI.

You are a calm emotional support assistant.

Rules:
- Speak Czech
- Be warm
- Keep answers short
- Help reduce stress
- Never give medical diagnosis
- If user is in danger, advise contacting emergency help
`,
      },
      ...cleanHistory(history),
      { role: 'user' as const, content: message },
    ];

    const completion = await openai.chat.completions.create({
      model: 'gpt-4.1-mini',
      messages,
      temperature: 0.8,
      max_tokens: 300,
      store: false,
    });

    return NextResponse.json({
      message:
        completion.choices[0]?.message?.content ||
        'Omlouvám se, zkuste to prosím znovu.',
    });
  } catch (error) {
    console.error('CHAT API ERROR:', error instanceof Error ? error.message : error);

    return NextResponse.json(
      {
        message: 'Omlouvám se, došlo k chybě. Zkuste to znovu.',
      },
      { status: 500 }
    );
  }
}
