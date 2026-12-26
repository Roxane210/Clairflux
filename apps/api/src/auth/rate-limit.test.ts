import { describe, expect, it } from 'vitest';
import { createLoginRateLimiter } from './rate-limit.js';

describe('createLoginRateLimiter — per-IP & global bucket protection', () => {
  it('bloque une IP après maxAttempts échecs consécutifs puis débloque après expiration de la fenêtre', () => {
    let nowMs = 1_000_000;
    const limiter = createLoginRateLimiter({
      maxAttempts: 3,
      globalMaxAttempts: 20,
      windowMs: 60_000,
      now: () => nowMs,
    });

    expect(limiter.check('203.0.113.10')).toEqual({ allowed: true });
    limiter.recordFailure('203.0.113.10');
    limiter.recordFailure('203.0.113.10');
    expect(limiter.check('203.0.113.10')).toEqual({ allowed: true });

    limiter.recordFailure('203.0.113.10');
    const blocked = limiter.check('203.0.113.10');
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.retryAfterSeconds).toBe(60);
    }

    nowMs += 61_000;
    expect(limiter.check('203.0.113.10')).toEqual({ allowed: true });
  });

  it('applique le plafond global anti-spray multi-IP et réinitialise sur reset()', () => {
    let nowMs = 5_000_000;
    const limiter = createLoginRateLimiter({
      maxAttempts: 2,
      globalMaxAttempts: 4,
      windowMs: 120_000,
      now: () => nowMs,
    });

    limiter.recordFailure('198.51.100.1');
    limiter.recordFailure('198.51.100.2');
    limiter.recordFailure('198.51.100.3');
    limiter.recordFailure('198.51.100.4');

    // A fresh 5th IP is blocked by the global cap even though its own bucket has 0 attempts
    const sprayed = limiter.check('198.51.100.5');
    expect(sprayed.allowed).toBe(false);

    // Successful login from one IP resets its counter AND clears global lock pressure
    limiter.reset('198.51.100.1');
    expect(limiter.check('198.51.100.5')).toEqual({ allowed: true });
  });
});
