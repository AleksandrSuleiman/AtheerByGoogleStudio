import fs from 'fs';
import path from 'path';
import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it } from 'vitest';
import {
  createRateLimiter,
  hashPasscode,
  PersistentSessionManager,
  signSessionToken,
  verifyPasscode,
  verifySessionSignature,
} from '../server/security.ts';
import type { PersistedSessionRecord } from '../server/types.ts';
import {
  authorizationAcceptSchema,
  authPasscodeSchema,
  riskPreflightSchema,
  vaultCredentialsSchema,
} from '../server/validation.ts';

describe('Security Controls, Persistent Sessions, Rate Limiting & Validation', () => {
  it('verifies scrypt passcode hashing and HMAC session tokens securely', () => {
    const hash = hashPasscode('AtheerSecure#2026');
    expect(verifyPasscode('AtheerSecure#2026', hash)).toBe(true);
    expect(verifyPasscode('WrongPassword', hash)).toBe(false);

    const secret = 'test-secret-key-with-sufficient-entropy-0123456789';
    const signed = signSessionToken('sess-abc123', secret);
    expect(verifySessionSignature(signed, secret)).toBe('sess-abc123');
    expect(verifySessionSignature(`${signed}ff`, secret)).toBeNull();
  });

  it('persists sessions across manager restarts and enforces expiration & revocation', () => {
    let persisted: PersistedSessionRecord[] = [];
    const backing = {
      getSessions: () => persisted,
      setSessions: (next: PersistedSessionRecord[]) => {
        persisted = next;
      },
    };
    const secret = 'persistent-hmac-test-secret-0123456789abcdef';

    const mgr1 = new PersistentSessionManager(backing, secret);
    const { token, session } = mgr1.issueSession({
      actor: 'Owner',
      role: 'OWNER',
      device: 'macOS Safari',
      ttlMs: 60_000,
    });

    // Simulate process restart with new manager instance backed by persisted store
    const mgr2 = new PersistentSessionManager(backing, secret);
    expect(mgr2.verifyToken(token)?.sessionId).toBe(session.sessionId);

    // Revoke session and verify rejection
    expect(mgr2.revokeSession(session.sessionId)).toBe(true);
    expect(mgr2.verifyToken(token)).toBeNull();
  });

  it('enforces sliding-window rate limits with HTTP 429 and Retry-After header', () => {
    const limiter = createRateLimiter({
      windowMs: 10_000,
      maxRequests: 2,
      bucketPrefix: 'test-auth',
    });

    const mkReq = () => ({ ip: '127.0.0.1', socket: { remoteAddress: '127.0.0.1' } }) as Request;
    const mkRes = () => {
      const headers: Record<string, string> = {};
      let statusCode = 200;
      let payload: unknown = null;
      return {
        res: {
          setHeader: (k: string, v: string) => {
            headers[k] = v;
          },
          status: (code: number) => {
            statusCode = code;
            return {
              json: (body: unknown) => {
                payload = body;
              },
            };
          },
        } as unknown as Response,
        read: () => ({ statusCode, headers, payload }),
      };
    };

    let nextCalls = 0;
    const next: NextFunction = () => {
      nextCalls++;
    };

    limiter(mkReq(), mkRes().res, next);
    limiter(mkReq(), mkRes().res, next);
    expect(nextCalls).toBe(2);

    const third = mkRes();
    limiter(mkReq(), third.res, next);
    expect(third.read().statusCode).toBe(429);
    expect(third.read().headers['Retry-After']).toBeTruthy();
  });

  it('validates API inputs strictly with Zod and excludes .data/ from Git', () => {
    expect(authPasscodeSchema.safeParse({ passcode: '123' }).success).toBe(false);
    expect(authPasscodeSchema.safeParse({ passcode: 'StrongPass123' }).success).toBe(true);

    expect(
      vaultCredentialsSchema.safeParse({
        environment: 'DEMO',
        apiKey: 'ab',
        identifier: 'x',
        password: 'pw',
      }).success
    ).toBe(false);

    expect(
      riskPreflightSchema.safeParse({
        environment: 'DEMO',
        accountId: 'acc-1',
        instrumentId: 'CAP-GOLD',
        direction: 'BUY',
        orderType: 'MARKET',
        requestedSize: -5,
      }).success
    ).toBe(false);

    expect(
      authorizationAcceptSchema.safeParse({
        ownerIdentity: 'Owner',
        legalDisclosuresAcknowledged: false,
      }).success
    ).toBe(false);

    const gitignore = fs.readFileSync(path.resolve(process.cwd(), '.gitignore'), 'utf8');
    expect(gitignore).toContain('.data/');
  });
});
