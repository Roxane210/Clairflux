import type { DetectedTransferPair } from '@clairflux/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  buildTransferDecisionsPayload,
  evaluateTransferPairsWithGeminiDecisions,
} from './ai-transfer-decisions.js';
import { createWorkerApp } from './gemini-pipeline.js';

const SAMPLE_PAIR: DetectedTransferPair = {
  pair_key: '33333333-3333-4333-8333-333333333001:33333333-3333-4333-8333-333333333002',
  debit_tx_id: '33333333-3333-4333-8333-333333333001',
  credit_tx_id: '33333333-3333-4333-8333-333333333002',
  debit_account_id: '11111111-1111-4111-8111-111111111111',
  credit_account_id: '22222222-2222-4222-8222-222222222222',
  debit_bank: 'boursobank',
  credit_bank: 'revolut',
  debit_date: '2026-11-15',
  credit_date: '2026-11-20',
  debit_amount_cents: -50000,
  credit_amount_cents: 53500,
  debit_currency: 'EUR',
  credit_currency: 'USD',
  debit_amount_eur_cents: -50000,
  credit_amount_eur_cents: 49200,
  debit_label: 'VIREMENT FR7630006000011234567890189 REVOLUT',
  credit_label: 'Top up USD',
  match_kind: 'cross_currency_fx',
  tier: 'ambiguous_review',
  date_delta_days: 5,
  eur_delta_cents: 800,
  ai_confidence_bp: null,
  ai_reason: null,
  ai_model: null,
};

describe('ai-transfer-decisions — gemini-decision-2, repli decision-1 & route interne', () => {
  it('envoie x-goog-api-key en header, masque les IBAN et retourne internal_transfer >= 85 % via gemini-decision-2', async () => {
    const payload = buildTransferDecisionsPayload([SAMPLE_PAIR]);
    expect(payload.input).not.toContain('FR7630006000011234567890189');
    expect(payload.questions['p1']).toMatchObject({
      type: 'choice',
      criteria: { internal_transfer: '', external_operation: '' },
    });
    expect(payload.questions['p1']?.instructions).toContain('p1');

    const capturedHeaders: HeadersInit[] = [];
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      capturedHeaders.push(init?.headers ?? {});
      return new Response(
        JSON.stringify({
          answers: {
            p1: {
              choice: 'internal_transfer',
              confidence: 0.92,
              probabilities: {
                internal_transfer: 0.92,
                external_operation: 0.08,
              },
            },
          },
          usage: { total_tokens: 180 },
        }),
        { status: 200 },
      );
    });

    const result = await evaluateTransferPairsWithGeminiDecisions({
      pairs: [SAMPLE_PAIR],
      apiKey: 'secret-gemini-test-key',
      fetchImpl,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.decisions[0]).toEqual({
        pair_key: SAMPLE_PAIR.pair_key,
        verdict: 'internal_transfer',
        confidence_bp: 9200,
        reason: 'Virement interne probable (92 %).',
        model: 'gemini-decision-2',
      });
    }
    expect(capturedHeaders[0]).toMatchObject({
      'x-goog-api-key': 'secret-gemini-test-key',
    });
  });

  it('produit une explication claire en cas d hésitation (< 85 %) et gère HTTP 503 sans crash', async () => {
    const hesitantRes = await evaluateTransferPairsWithGeminiDecisions({
      pairs: [SAMPLE_PAIR],
      apiKey: 'secret-gemini-test-key',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            answers: {
              p1: {
                choice: 'internal_transfer',
                confidence: 0.64,
                probabilities: {
                  internal_transfer: 0.64,
                  external_operation: 0.36,
                },
              },
            },
          }),
          { status: 200 },
        ),
    });

    expect(hesitantRes.ok).toBe(true);
    if (hesitantRes.ok) {
      expect(hesitantRes.decisions[0]?.confidence_bp).toBe(6400);
      expect(hesitantRes.decisions[0]?.reason).toBe(
        'Hésitation : Virement interne (64 %) vs Opération externe (36 %).',
      );
    }

    const errorRes = await evaluateTransferPairsWithGeminiDecisions({
      pairs: [SAMPLE_PAIR],
      apiKey: 'secret-gemini-test-key',
      fetchImpl: async () => new Response('Unavailable', { status: 503 }),
    });
    expect(errorRes.ok).toBe(false);
  });

  it('bascule automatiquement sur gemini-decision-1 si gemini-decision-2 échoue (503), échoue vite sur 401, et gère les bornes [0, 1]', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const requestedModels: string[] = [];
      const fallbackRes = await evaluateTransferPairsWithGeminiDecisions({
        pairs: [SAMPLE_PAIR],
        apiKey: 'secret-gemini-test-key',
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
          requestedModels.push(body.model ?? '');
          if (body.model === 'gemini-decision-2') {
            return new Response('Unavailable', { status: 503 });
          }
          return new Response(
            JSON.stringify({
              answers: {
                p1: {
                  choice: 'internal_transfer',
                  confidence: 0.91,
                  probabilities: {
                    internal_transfer: 0.91,
                    external_operation: 0.09,
                  },
                },
              },
            }),
            { status: 200 },
          );
        },
      });

      expect(requestedModels).toEqual(['gemini-decision-2', 'gemini-decision-1']);
      expect(fallbackRes.ok).toBe(true);
      if (fallbackRes.ok) {
        expect(fallbackRes.decisions[0]?.model).toBe('gemini-decision-1');
        expect(fallbackRes.decisions[0]?.confidence_bp).toBe(9100);
      }

      // Fail-fast on HTTP 401 (no retry on gemini-decision-1)
      const authFetch = vi.fn(async () => new Response('Invalid key', { status: 401 }));
      const authRes = await evaluateTransferPairsWithGeminiDecisions({
        pairs: [SAMPLE_PAIR],
        apiKey: 'bad-key',
        fetchImpl: authFetch,
      });
      expect(authRes.ok).toBe(false);
      expect(authFetch).toHaveBeenCalledTimes(1);

      // Full [0, 1] calibration boundaries (1.0 / 0.0 and 0.004 / 0.996)
      const exactOneRes = await evaluateTransferPairsWithGeminiDecisions({
        pairs: [SAMPLE_PAIR],
        apiKey: 'secret-gemini-test-key',
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              answers: {
                p1: {
                  choice: 'internal_transfer',
                  confidence: 1.0,
                  probabilities: {
                    internal_transfer: 1.0,
                    external_operation: 0.0,
                  },
                },
              },
            }),
            { status: 200 },
          ),
      });
      expect(exactOneRes.ok).toBe(true);
      if (exactOneRes.ok) {
        expect(exactOneRes.decisions[0]?.confidence_bp).toBe(10000);
        expect(exactOneRes.decisions[0]?.verdict).toBe('internal_transfer');
        expect(exactOneRes.decisions[0]?.reason).toBe('Virement interne probable (100 %).');
      }

      const nearZeroRes = await evaluateTransferPairsWithGeminiDecisions({
        pairs: [SAMPLE_PAIR],
        apiKey: 'secret-gemini-test-key',
        decisionModel: 'gemini-decision-1',
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
          expect(body.model).toBe('gemini-decision-1');
          return new Response(
            JSON.stringify({
              answers: {
                p1: {
                  choice: 'external_operation',
                  confidence: 0.996,
                  probabilities: {
                    internal_transfer: 0.004,
                    external_operation: 0.996,
                  },
                },
              },
            }),
            { status: 200 },
          );
        },
      });
      expect(nearZeroRes.ok).toBe(true);
      if (nearZeroRes.ok) {
        expect(nearZeroRes.decisions[0]?.model).toBe('gemini-decision-1');
        expect(nearZeroRes.decisions[0]?.verdict).toBe('external_operation');
        expect(nearZeroRes.decisions[0]?.confidence_bp).toBe(9960);
      }
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('protège POST /internal/ai/transfer-decisions par jeton interne (401 -> 200)', async () => {
    const token = 'worker-internal-token-12345';
    const app = createWorkerApp({
      internalWorkerToken: token,
      triggerSync: async () => ({
        ok: true,
        runId: '11111111-1111-4111-8111-111111111111',
        acceptedAt: '2026-12-08T12:00:00.000Z',
      }),
      evaluateTransferPairs: async (pairs) => ({
        ok: true,
        decisions: pairs.map((p) => ({
          pair_key: p.pair_key,
          verdict: 'internal_transfer' as const,
          confidence_bp: 9100,
          reason: 'Virement interne probable (91 %).',
          model: 'gemini-decision-2',
        })),
      }),
    });

    const unauth = await app.request('/internal/ai/transfer-decisions', {
      method: 'POST',
      body: JSON.stringify({ pairs: [SAMPLE_PAIR] }),
    });
    expect(unauth.status).toBe(401);

    const okRes = await app.request('/internal/ai/transfer-decisions', {
      method: 'POST',
      headers: {
        'X-Internal-Worker-Token': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ pairs: [SAMPLE_PAIR] }),
    });
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as { decisions: Array<{ confidence_bp: number }> };
    expect(body.decisions).toHaveLength(1);
    expect(body.decisions[0]?.confidence_bp).toBe(9100);
  });
});
