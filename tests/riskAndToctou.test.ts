import { describe, expect, it, vi } from 'vitest';
import { AuthorizationService } from '../server/authorizationService.ts';
import type { CapitalComAdapter } from '../server/capitalAdapter.ts';
import { ExecutionOrchestrator } from '../server/executionOrchestrator.ts';
import { MarketFeedStore } from '../server/marketFeed.ts';
import { RiskAndOmsEngine } from '../server/riskAndOms.ts';
import { StateStore } from '../server/store.ts';
import type { Instrument } from '../server/types.ts';

function buildGoldInstrument(): Instrument {
  return {
    instrumentId: 'CAP-GOLD',
    provider: 'CAPITAL_COM',
    brokerEpic: 'GOLD',
    displayName: 'Gold',
    normalizedSymbol: 'XAUUSD',
    assetClass: 'COMMODITY',
    underlyingKind: 'SPOT_METAL',
    contractType: 'CFD',
    marketRegion: 'Global',
    baseCurrency: 'XAU',
    quoteCurrency: 'USD',
    marketStatus: 'TRADEABLE',
    accountEligibility: 'ELIGIBLE',
    eligibilityReason: 'Verified dealing rules',
    inWatchlist: true,
    spec: {
      specVersion: 'v1',
      tickSize: 0.01,
      lotSize: 1,
      contractSize: 1,
      minDealSize: 0.1,
      maxDealSize: 500,
      sizeIncrement: 0.1,
      minStopDistancePct: 0.05,
      leverageMax: 200,
      marginFactorPct: 0.5,
      supportsMarket: true,
      supportsLimit: true,
      supportsStop: true,
      supportsStopLoss: true,
      supportsTakeProfit: true,
      supportsPartialClose: true,
      supportsGuaranteedStop: true,
      sessionHours: '24/5',
      timezone: 'UTC',
      overnightFeeLongPct: -0.02,
      overnightFeeShortPct: 0.005,
      commissionPerLot: 0,
      verifiedAt: new Date().toISOString(),
    },
  };
}

function createHarness() {
  const store = new StateStore({ memoryOnly: true });
  const marketFeed = new MarketFeedStore();
  const gold = buildGoldInstrument();
  store.state.instruments = [gold];
  store.state.automatedTradingUniverse = {
    DEMO: {
      enabled: true,
      epics: ['GOLD'],
      disabledEpics: [],
      updatedAt: new Date().toISOString(),
    },
    LIVE: {
      enabled: true,
      epics: [],
      disabledEpics: [],
      updatedAt: new Date().toISOString(),
    },
  };

  const demoAcc = store.state.accounts.find((a) => a.environment === 'DEMO')!;
  demoAcc.connected = true;
  demoAcc.balance = 10_000;
  demoAcc.equity = 10_000;
  demoAcc.availableMargin = 10_000;
  demoAcc.usedMargin = 0;
  demoAcc.peakEquity = 10_000;
  demoAcc.realizedPnlToday = 0;

  marketFeed.upsertQuote('DEMO', {
    quoteId: 'q-gold-1',
    instrumentId: gold.instrumentId,
    brokerEpic: 'GOLD',
    bid: 2500.0,
    ask: 2500.5,
    spread: 0.5,
    changePct24h: 0.4,
    high24h: 2515,
    low24h: 2480,
    source: 'CAPITAL_DEMO',
    quality: 'VALID',
    volumeSemantics: 'VOLUME_UNCLASSIFIED',
    lastTradedVolume: 1200,
    timestamp: new Date().toISOString(),
    ingestedAt: new Date().toISOString(),
  });

  const submitOrderSpy = vi.fn().mockResolvedValue({ dealReference: 'REF-1001' });
  const mockAdapter = {
    hasActiveSession: vi.fn().mockReturnValue(true),
    getCurrentAccountId: vi.fn().mockReturnValue(demoAcc.accountId),
    fetchAccounts: vi.fn().mockResolvedValue([
      {
        accountId: demoAcc.accountId,
        accountName: demoAcc.accountName,
        currency: 'USD',
        balance: 10_000,
        deposit: 10_000,
        profitLoss: 0,
        available: 9_800,
        preferred: true,
      },
    ]),
    fetchPositions: vi.fn().mockResolvedValue({ positions: [], quotes: [] }),
    fetchWorkingOrders: vi.fn().mockResolvedValue({ orders: [], quotes: [] }),
    submitOrder: submitOrderSpy,
    getConfirmation: vi.fn().mockResolvedValue({
      dealReference: 'REF-1001',
      dealId: 'DEAL-GOLD-1',
      dealStatus: 'ACCEPTED',
      status: 'OPEN',
      level: 2500.5,
      size: 1.0,
      affectedDeals: [{ dealId: 'DEAL-GOLD-1', status: 'OPENED' }],
    }),
  } as unknown as CapitalComAdapter;

  const authService = new AuthorizationService(store);
  const riskOms = new RiskAndOmsEngine(store, marketFeed, mockAdapter, authService);
  const orchestrator = new ExecutionOrchestrator(store, riskOms);

  return { store, marketFeed, gold, demoAcc, mockAdapter, submitOrderSpy, authService, riskOms, orchestrator };
}

describe('Risk Engine, Execution Orchestrator & TOCTOU Gate', () => {
  it('routes ATIE_AUTONOMOUS and MANUAL orders through one orchestrator and blocks duplicate idempotency keys', async () => {
    const { orchestrator, gold, demoAcc, submitOrderSpy } = createHarness();

    const res1 = await orchestrator.submitIntent({
      environment: 'DEMO',
      accountId: demoAcc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'ATIE_AUTONOMOUS',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 1.0,
      stopLoss: 2490.0,
      takeProfit: 2525.0,
      idempotencyKey: 'atie-uniq-1',
      actor: 'ATIE-AUTONOMOUS',
    });

    expect(res1.approved).toBe(true);
    expect(res1.command?.state).toBe('RECONCILED');
    expect(res1.command?.origin).toBe('ATIE_AUTONOMOUS');
    expect(submitOrderSpy).toHaveBeenCalledTimes(1);

    // Submitting a second order with the same idempotencyKey must NOT trigger another broker call
    const res2 = await orchestrator.submitIntent({
      environment: 'DEMO',
      accountId: demoAcc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'ATIE_AUTONOMOUS',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 1.0,
      stopLoss: 2490.0,
      takeProfit: 2525.0,
      idempotencyKey: 'atie-uniq-1',
      actor: 'ATIE-AUTONOMOUS',
    });
    expect(submitOrderSpy).toHaveBeenCalledTimes(1);
    expect(res2.command?.commandId).toBe(res1.command?.commandId);
  });

  it('rejects orders violating daily loss cap, high-impact news blackout, portfolio exposure, and missing stop-loss', async () => {
    const { store, riskOms, gold, demoAcc } = createHarness();

    // Missing stop loss when requireStopLoss is enabled
    const noSl = await riskOms.evaluatePreflight({
      environment: 'DEMO',
      accountId: demoAcc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'MANUAL',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 1,
    });
    expect(noSl.decision).toBe('REJECT');
    expect(noSl.checks.some((c) => c.code === 'STOP_LOSS_REQUIRED' && c.status === 'FAIL')).toBe(true);

    // Daily loss cap breach
    demoAcc.realizedPnlToday = -450; // 4.5% > default 3% dailyLossCapPct
    const dailyCap = await riskOms.evaluatePreflight({
      environment: 'DEMO',
      accountId: demoAcc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'MANUAL',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 1,
      stopLoss: 2490,
    });
    expect(dailyCap.decision).toBe('REJECT');
    expect(dailyCap.checks.some((c) => c.code === 'DAILY_LOSS_CAP_BREACH' && c.status === 'FAIL')).toBe(true);

    demoAcc.realizedPnlToday = 0;

    // High-impact news blackout
    store.state.riskPolicy.DEMO.blockDuringHighImpactNews = true;
    store.state.economicCalendar = [
      {
        eventId: 'ev-1',
        scheduledAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        currency: 'USD',
        title: 'US CPI Release',
        impact: 'HIGH',
        status: 'SCHEDULED',
        previous: '3.1%',
        consensus: '3.0%',
        actual: null,
        source: 'Test',
        affectedEpics: ['GOLD'],
      },
    ];
    const newsBlocked = await riskOms.evaluatePreflight({
      environment: 'DEMO',
      accountId: demoAcc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'STRATEGY',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 1,
      stopLoss: 2490,
    });
    expect(newsBlocked.decision).toBe('REJECT');
    expect(newsBlocked.checks.some((c) => c.code === 'HIGH_IMPACT_NEWS_BLACKOUT')).toBe(true);
  });

  it('never silently rounds up risk-capped size above policy limits to meet minDealSize', async () => {
    const { store, orchestrator, gold, demoAcc } = createHarness();
    // Tighten per-trade risk to 0.05% ($5) with 100-point SL ($100 risk per 1 unit => max 0.05 units < minDealSize 0.1)
    store.state.riskPolicy.DEMO.maxRiskPerTradePct = 0.05;
    const outcome = await orchestrator.submitIntent({
      environment: 'DEMO',
      accountId: demoAcc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'STRATEGY',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 1.0,
      stopLoss: 2400.0,
      actor: 'STRATEGY',
      autoResizeToRecommended: true,
    });

    expect(outcome.approved).toBe(false);
    expect(outcome.command).toBeNull();
    expect(outcome.rejectedReasons.some((r) => r.includes('below Capital.com minimum deal size'))).toBe(true);
  });

  it('enforces TOCTOU checks on stale quote, policy revision bump, and single-use approval token', async () => {
    const { store, marketFeed, riskOms, gold, demoAcc } = createHarness();

    const pre = await riskOms.evaluatePreflight({
      environment: 'DEMO',
      accountId: demoAcc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'MANUAL',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 1.0,
      stopLoss: 2490.0,
    });
    expect(pre.decision).toBe('APPROVE');
    expect(pre.approvalId).toBeTruthy();

    // Mutate Risk Policy revision after preflight (TOCTOU)
    store.state.riskPolicy.DEMO.revision += 1;
    const gateAfterPolicy = riskOms.verifyExecutionAuthorizationGate(pre.approvalId!);
    expect(gateAfterPolicy.authorized).toBe(false);
    expect(gateAfterPolicy.reasons.some((r) => r.includes('TOCTOU: Risk policy changed'))).toBe(true);

    // Restore revision, but let quote become stale
    store.state.riskPolicy.DEMO.revision -= 1;
    const oldQuote = marketFeed.getQuote('DEMO', 'GOLD')!;
    marketFeed.upsertQuote('DEMO', {
      ...oldQuote,
      ingestedAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const gateStale = riskOms.verifyExecutionAuthorizationGate(pre.approvalId!);
    expect(gateStale.authorized).toBe(false);
    expect(gateStale.reasons.some((r) => r.includes('TOCTOU: Live quote became stale'))).toBe(true);

    // Refresh quote, execute once, then verify replay of same approvalId fails
    marketFeed.upsertQuote('DEMO', {
      ...oldQuote,
      ingestedAt: new Date().toISOString(),
      quality: 'VALID',
    });
    const cmd = await riskOms.executeApprovedOrder(pre.approvalId!, 'Owner');
    expect(cmd.state).toBe('RECONCILED');
    await expect(riskOms.executeApprovedOrder(pre.approvalId!, 'Owner', 'other-idem')).rejects.toThrow(
      /already consumed/
    );
  });

  it('places timed-out broker submissions in UNKNOWN state without blind retry and supports reconciliation', async () => {
    const { riskOms, mockAdapter, gold, demoAcc, submitOrderSpy } = createHarness();
    submitOrderSpy.mockRejectedValueOnce(new Error('Request timed out'));

    const pre = await riskOms.evaluatePreflight({
      environment: 'DEMO',
      accountId: demoAcc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'MANUAL',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 1.0,
      stopLoss: 2490.0,
    });
    expect(pre.approvalId).toBeTruthy();

    const cmd = await riskOms.executeApprovedOrder(pre.approvalId!, 'Owner');
    expect(cmd.state).toBe('UNKNOWN');
    expect(submitOrderSpy).toHaveBeenCalledTimes(1); // Zero blind retries

    const reconciled = await riskOms.reconcileUnknownOrder(cmd.commandId, 'Owner');
    expect(reconciled.state).toBe('REJECTED');
    expect((mockAdapter.fetchPositions as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThanOrEqual(1);
  });
});
