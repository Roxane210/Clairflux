import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { AI_GEMINI_FALLBACK_MODELS } from './ai-categorizer.js';
import {
  AiMonthlyBriefGenerationError,
  AiMonthlyBriefRequestSchema,
  buildAiMonthlyBriefPrompt,
  createHttpGeminiMonthlyBriefClient,
  generateAiMonthlyBrief,
  parseAiMonthlyBriefSummary,
  type AiMonthlyBriefRequest,
} from './ai-monthly-brief.js';
import { createWorkerApp } from './gemini-pipeline.js';

// ============================================================================
// Deterministic Anonymized Aggregates Fixture
// ============================================================================

const SAMPLE_BRIEF_REQUEST: AiMonthlyBriefRequest = {
  month: '2026-11',
  scope_key: 'all_eur',
  display_currency: 'EUR',
  aggregates: {
    income_cents: 420_000,
    expenses_cents: 285_000,
    net_savings_cents: 135_000,
    savings_rate_bp: 3214,
    top_categories: [
      {
        name: 'Logement',
        spent_cents: 120_000,
        share_bp: 4211,
        avg_3m_cents: 120_000,
      },
      {
        name: 'Alimentation',
        spent_cents: 62_500,
        share_bp: 2193,
        avg_3m_cents: 54_000,
      },
    ],
    budget_warnings: [
      {
        category_name: 'Alimentation',
        limit_cents: 60_000,
        spent_cents: 62_500,
        available_cents: -2_500,
        status: 'exceeded',
      },
    ],
    recurring_alerts: [
      {
        display_name: 'Spotify Premium',
        expected_amount_cents: -1_199,
        price_change_pct_bp: 910,
      },
    ],
  },
};

const VALID_GEMINI_SUMMARY = {
  headline: 'Un mois de novembre bien maîtrisé avec 1 350,00 € d’épargne nette (32,1 %).',
  highlights: [
    'Le logement reste le premier poste (1 200,00 €, stable par rapport aux 3 derniers mois).',
    'L’alimentation atteint 625,00 €, soit +15,7 % au-dessus de votre moyenne 3 mois.',
  ],
  budget_warnings: [
    'Alimentation : dépassement de 25,00 € sur l’enveloppe de 600,00 €.',
    'Spotify Premium : hausse tarifaire détectée (+9,1 %).',
  ],
  savings_note:
    'Votre taux d’épargne de 32,1 % vous donne une bonne marge pour lisser les dépenses de fin d’année.',
};

// ============================================================================
// Tests
// ============================================================================

describe('ai-monthly-brief — strict anonymized schema, prompt & Gemini fallback', () => {
  it('génère un bilan mensuel nominal validé par AiMonthlyBriefSummarySchema avec header x-goog-api-key uniquement', async () => {
    const calledUrls: string[] = [];
    const calledHeaders: Array<HeadersInit | undefined> = [];

    const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
      calledUrls.push(String(url));
      calledHeaders.push(init?.headers);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify(VALID_GEMINI_SUMMARY) }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const result = await generateAiMonthlyBrief({
      request: SAMPLE_BRIEF_REQUEST,
      apiKey: 'secret-brief-key-2026',
      fetchImpl,
      timeoutMs: 5000,
    });

    expect(result.model_used).toBe('gemini-helium');
    expect(result.summary).toEqual(VALID_GEMINI_SUMMARY);

    expect(calledUrls).toHaveLength(1);
    expect(calledUrls[0]).not.toContain('key=');
    expect(calledUrls[0]).not.toContain('secret-brief-key-2026');
    const headersRecord = calledHeaders[0] as Record<string, string>;
    expect(headersRecord['x-goog-api-key']).toBe('secret-brief-key-2026');

    const prompt = buildAiMonthlyBriefPrompt(SAMPLE_BRIEF_REQUEST);
    expect(prompt).toContain('"income_cents":420000');
    expect(prompt).toContain('Spotify Premium');
  });

  it('rejette strictement les champs non anonymisés en entrée et les réponses Gemini invalides ou contenant du HTML', () => {
    const withRawIban = AiMonthlyBriefRequestSchema.safeParse({
      ...SAMPLE_BRIEF_REQUEST,
      iban: 'FR7630006000011234567890189',
    });
    expect(withRawIban.success).toBe(false);

    const withRawTransactions = AiMonthlyBriefRequestSchema.safeParse({
      ...SAMPLE_BRIEF_REQUEST,
      aggregates: {
        ...SAMPLE_BRIEF_REQUEST.aggregates,
        transactions: [{ raw_label: 'CB SECRET' }],
      },
    });
    expect(withRawTransactions.success).toBe(false);

    const withFloatCents = AiMonthlyBriefRequestSchema.safeParse({
      ...SAMPLE_BRIEF_REQUEST,
      aggregates: {
        ...SAMPLE_BRIEF_REQUEST.aggregates,
        income_cents: 4200.5,
      },
    });
    expect(withFloatCents.success).toBe(false);

    // Output Zod & anti-HTML checks
    const htmlSummary = parseAiMonthlyBriefSummary(
      JSON.stringify({
        ...VALID_GEMINI_SUMMARY,
        headline: '<b>Bilan</b> <script>alert(1)</script>',
      }),
    );
    expect(htmlSummary.ok).toBe(false);

    const svgOnloadSummary = parseAiMonthlyBriefSummary(
      JSON.stringify({
        ...VALID_GEMINI_SUMMARY,
        highlights: ['Alerte <svg/onload=1> détectée'],
      }),
    );
    expect(svgOnloadSummary.ok).toBe(false);

    const htmlCommentSummary = parseAiMonthlyBriefSummary(
      JSON.stringify({
        ...VALID_GEMINI_SUMMARY,
        savings_note: 'Épargne solide <!-- test --> ce mois-ci.',
      }),
    );
    expect(htmlCommentSummary.ok).toBe(false);

    // Numeric comparison symbols (< 500 €) remain allowed in plain text
    const numericComparisonSummary = parseAiMonthlyBriefSummary(
      JSON.stringify({
        ...VALID_GEMINI_SUMMARY,
        savings_note: 'Objectif atteint : dépenses variables < 500 € et taux > 30 %.',
      }),
    );
    expect(numericComparisonSummary.ok).toBe(true);

    const tooManyHighlights = parseAiMonthlyBriefSummary(
      JSON.stringify({
        ...VALID_GEMINI_SUMMARY,
        highlights: ['1', '2', '3', '4', '5', '6', '7'],
      }),
    );
    expect(tooManyHighlights.ok).toBe(false);

    const missingSavingsNote = parseAiMonthlyBriefSummary(
      JSON.stringify({
        headline: 'Synthèse ok',
        highlights: [],
        budget_warnings: [],
        savings_note: '   ',
      }),
    );
    expect(missingSavingsNote.ok).toBe(false);
  });

  it('bascule sur la chaîne de fallback complète sur 429 puis JSON invalide/HTML et réussit sur le dernier modèle', async () => {
    const modelsTried: string[] = [];

    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      const urlStr = String(url);
      if (urlStr.includes('gemini-helium')) {
        modelsTried.push('gemini-helium');
        return new Response(JSON.stringify({ error: { message: 'Quota exceeded Helium' } }), {
          status: 429,
        });
      }
      if (urlStr.includes('gemini-4-hydrogen')) {
        modelsTried.push('gemini-4-hydrogen');
        return new Response(JSON.stringify({ error: { message: 'Quota exceeded' } }), {
          status: 429,
        });
      }
      if (urlStr.includes('gemini-3.8-flash')) {
        modelsTried.push('gemini-3.8-flash');
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        ...VALID_GEMINI_SUMMARY,
                        savings_note: '<script>bad()</script>',
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      modelsTried.push('gemini-3.1-flash-lite');
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify(VALID_GEMINI_SUMMARY) }],
              },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const client = createHttpGeminiMonthlyBriefClient({
      apiKey: 'secret-fallback-key',
      fetchImpl,
      timeoutMs: 5000,
    });

    const result = await generateAiMonthlyBrief({
      request: SAMPLE_BRIEF_REQUEST,
      client,
    });

    expect(modelsTried).toEqual([...AI_GEMINI_FALLBACK_MODELS]);
    expect(result.model_used).toBe('gemini-3.1-flash-lite');
    expect(result.summary).toEqual(VALID_GEMINI_SUMMARY);

    // Verify failure across all 3 models throws typed AiMonthlyBriefGenerationError
    const always503Client = createHttpGeminiMonthlyBriefClient({
      apiKey: 'secret-fallback-key',
      fetchImpl: vi.fn<typeof fetch>(async () => new Response('Service Unavailable', { status: 503 })),
    });
    await expect(
      generateAiMonthlyBrief({
        request: SAMPLE_BRIEF_REQUEST,
        client: always503Client,
      }),
    ).rejects.toBeInstanceOf(AiMonthlyBriefGenerationError);
  });
});

describe('createWorkerApp — POST /internal/ai/monthly-brief', () => {
  const INTERNAL_TOKEN = 'super-secret-internal-worker-token-2026';

  it('protège la route par X-Internal-Token (401), valide le schéma (422) et retourne 200 { summary, model_used }', async () => {
    const generateSpy = vi.fn(async () => ({
      ok: true as const,
      summary: VALID_GEMINI_SUMMARY,
      modelUsed: 'gemini-4-hydrogen' as const,
    }));

    const app = createWorkerApp({
      internalWorkerToken: INTERNAL_TOKEN,
      triggerSync: async () => ({
        ok: true,
        runId: randomUUID(),
        acceptedAt: '2026-11-30T10:00:00.000Z',
      }),
      generateMonthlyBrief: generateSpy,
    });

    // 1. Missing token -> 401
    const noTokenRes = await app.request('/internal/ai/monthly-brief', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(SAMPLE_BRIEF_REQUEST),
    });
    expect(noTokenRes.status).toBe(401);

    // 2. Wrong X-Internal-Token -> 401
    const wrongTokenRes = await app.request('/internal/ai/monthly-brief', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Token': 'wrong-internal-token',
      },
      body: JSON.stringify(SAMPLE_BRIEF_REQUEST),
    });
    expect(wrongTokenRes.status).toBe(401);

    // 3. Invalid payload (extra IBAN field) -> 422
    const invalidPayloadRes = await app.request('/internal/ai/monthly-brief', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Token': INTERNAL_TOKEN,
      },
      body: JSON.stringify({
        ...SAMPLE_BRIEF_REQUEST,
        iban: 'FR761234567890',
      }),
    });
    expect(invalidPayloadRes.status).toBe(422);
    expect(generateSpy).not.toHaveBeenCalled();

    // 4. Valid request with X-Internal-Token -> 200 { summary, model_used }
    const okRes = await app.request('/internal/ai/monthly-brief', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Token': INTERNAL_TOKEN,
      },
      body: JSON.stringify(SAMPLE_BRIEF_REQUEST),
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({
      summary: VALID_GEMINI_SUMMARY,
      model_used: 'gemini-4-hydrogen',
    });
    expect(generateSpy).toHaveBeenCalledTimes(1);
  });

  it('applique modelConfig personnalisé et envoie thinkingConfig uniquement aux modèles Gemini 4', async () => {
    const calls: Array<{ readonly url: string; readonly generationConfig: Record<string, unknown> }> = [];
    const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        generationConfig?: Record<string, unknown>;
      };
      calls.push({ url: String(url), generationConfig: body.generationConfig ?? {} });
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { thought: true, text: 'Synthèse des agrégats en cours...' },
                  { text: JSON.stringify(VALID_GEMINI_SUMMARY) },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const result = await generateAiMonthlyBrief({
      request: SAMPLE_BRIEF_REQUEST,
      apiKey: 'secret-brief-custom-model',
      fetchImpl,
      modelConfig: { model: 'gemini-4-neon', thinkingLevel: 'xhigh' },
    });

    expect(result.model_used).toBe('gemini-4-neon');
    expect(result.summary).toEqual(VALID_GEMINI_SUMMARY);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain('gemini-4-neon');
    expect(calls[0]?.generationConfig['maxOutputTokens']).toBe(8192);
    expect(calls[0]?.generationConfig['thinkingConfig']).toEqual({ thinkingLevel: 'xhigh' });
  });
});
