import { describe, expect, it, vi } from 'vitest';
import { AuthorizationService } from '../server/authorizationService.ts';
import type { CapitalComAdapter } from '../server/capitalAdapter.ts';
import { ExecutionOrchestrator } from '../server/executionOrchestrator.ts';
import { MarketFeedStore } from '../server/marketFeed.ts';
import { RiskAndOmsEngine } from '../server/riskAndOms.ts';
import { StateStore } from '../server/store.ts';
import type { Instrument, OrderCommand, Position } from '../server/types.ts';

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

  const acc = store.state.accounts.find((a) => a.environment === 'DEMO')!;
  acc.connected = true;
  acc.balance = 10_000;
  acc.equity = 10_000;
  acc.availableMargin = 10_000;
  acc.usedMargin = 0;
  acc.peakEquity = 10_000;
  acc.realizedPnlToday = 0;

  marketFeed.upsertQuote('DEMO', {
    quoteId: 'q-gold-exec',
    instrumentId: gold.instrumentId,
    brokerEpic: 'GOLD',
    bid: 2500.0,
    ask: 2500.5,
    spread: 0.5,
    changePct24h: 0.1,
    high24h: 2510,
    low24h: 2490,
    source: 'CAPITAL_DEMO',
    quality: 'VALID',
    volumeSemantics: 'VOLUME_UNCLASSIFIED',
    lastTradedVolume: 1000,
    timestamp: new Date().toISOString(),
    ingestedAt: new Date().toISOString(),
  });

  const submitOrder = vi.fn().mockResolvedValue({ dealReference: 'REF-EXEC-1' });
  const getConfirmation = vi.fn().mockResolvedValue({
    dealReference: 'REF-EXEC-1',
    dealId: 'DEAL-GOLD-1',
    dealStatus: 'ACCEPTED',
    status: 'OPEN',
    level: 2500.5,
    size: 0.5,
    affectedDeals: [{ dealId: 'DEAL-GOLD-1', status: 'OPENED' }],
  });
  const fetchAccounts = vi.fn().mockResolvedValue([
    {
      accountId: acc.accountId,
      accountName: acc.accountName,
      currency: 'USD',
      balance: 10_000,
      deposit: 10_000,
      profitLoss: 0,
      available: 9_900,
      preferred: true,
    },
  ]);
  const fetchPositions = vi.fn().mockResolvedValue({ positions: [], quotes: [] });
  const fetchWorkingOrders = vi.fn().mockResolvedValue({ orders: [], quotes: [] });

  const mockAdapter = {
    hasActiveSession: vi.fn().mockReturnValue(true),
    getCurrentAccountId: vi.fn().mockReturnValue(acc.accountId),
    fetchAccounts,
    fetchPositions,
    fetchWorkingOrders,
    submitOrder,
    getConfirmation,
  } as unknown as CapitalComAdapter;

  const authService = new AuthorizationService(store);
  const riskOms = new RiskAndOmsEngine(store, marketFeed, mockAdapter, authService);
  const orchestrator = new ExecutionOrchestrator(store, riskOms);

  return {
    store,
    marketFeed,
    gold,
    acc,
    mockAdapter,
    submitOrder,
    getConfirmation,
    fetchPositions,
    authService,
    riskOms,
    orchestrator,
  };
}

describe('Phase 5: Execution Infrastructure, Idempotency & Crash Recovery', () => {
  it('handles broker accepted, broker rejected, and pending/ambiguous confirmation honestly', async () => {
    const { orchestrator, getConfirmation, gold, acc } = createHarness();

    // 1. Accepted
    const accOutcome = await orchestrator.submitIntent({
      environment: 'DEMO',
      accountId: acc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'MANUAL',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 0.5,
      stopLoss: 2490,
      idempotencyKey: 'k-accepted',
      actor: 'Owner',
    });
    expect(accOutcome.approved).toBe(true);
    expect(accOutcome.command?.state).toBe('RECONCILED');
    expect(accOutcome.command?.dealId).toBe('DEAL-GOLD-1');

    // 2. Rejected
    getConfirmation.mockResolvedValueOnce({
      dealReference: 'REF-REJ-1',
      dealStatus: 'REJECTED',
      status: 'REJECTED',
      reason: 'INSUFFICIENT_FUNDS',
    });
    const rejOutcome = await orchestrator.submitIntent({
      environment: 'DEMO',
      accountId: acc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'MANUAL',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 0.5,
      stopLoss: 2490,
      idempotencyKey: 'k-rejected',
      actor: 'Owner',
    });
    expect(rejOutcome.approved).toBe(false);
    expect(rejOutcome.command?.state).toBe('REJECTED');
    expect(rejOutcome.command?.rejectReason).toContain('INSUFFICIENT_FUNDS');
  });

  it('places network-timed-out submissions into UNKNOWN with incident and zero blind retries', async () => {
    const { orchestrator, submitOrder, store, gold, acc } = createHarness();
    submitOrder.mockRejectedValueOnce(new Error('ETIMEDOUT socket hangup'));

    const res = await orchestrator.submitIntent({
      environment: 'DEMO',
      accountId: acc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'MANUAL',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 0.5,
      stopLoss: 2490,
      idempotencyKey: 'k-timeout',
      actor: 'Owner',
    });

    expect(submitOrder).toHaveBeenCalledTimes(1);
    expect(res.command?.state).toBe('UNKNOWN');
    expect(store.state.incidents.some((i) => i.title.includes(res.command!.commandId) && i.status === 'OPEN')).toBe(
      true
    );
  });

  it('deduplicates sequential AND concurrent duplicate idempotency requests to a single broker order', async () => {
    const { orchestrator, riskOms, submitOrder, gold, acc } = createHarness();

    // Slow broker response to force real async overlap between concurrent callers
    submitOrder.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ dealReference: 'REF-CONC-1' }), 35)
        )
    );

    // A. Concurrent submitIntent calls with identical idempotencyKey
    const [o1, o2, o3] = await Promise.all([
      orchestrator.submitIntent({
        environment: 'DEMO',
        accountId: acc.accountId,
        instrumentId: gold.instrumentId,
        origin: 'STRATEGY',
        direction: 'BUY',
        orderType: 'MARKET',
        requestedSize: 0.5,
        stopLoss: 2490,
        idempotencyKey: 'conc-intent-1',
        actor: 'StrategyEngine',
      }),
      orchestrator.submitIntent({
        environment: 'DEMO',
        accountId: acc.accountId,
        instrumentId: gold.instrumentId,
        origin: 'STRATEGY',
        direction: 'BUY',
        orderType: 'MARKET',
        requestedSize: 0.5,
        stopLoss: 2490,
        idempotencyKey: 'conc-intent-1',
        actor: 'StrategyEngine',
      }),
      orchestrator.submitIntent({
        environment: 'DEMO',
        accountId: acc.accountId,
        instrumentId: gold.instrumentId,
        origin: 'STRATEGY',
        direction: 'BUY',
        orderType: 'MARKET',
        requestedSize: 0.5,
        stopLoss: 2490,
        idempotencyKey: 'conc-intent-1',
        actor: 'StrategyEngine',
      }),
    ]);

    expect(submitOrder).toHaveBeenCalledTimes(1);
    expect(o1.command?.commandId).toBe(o2.command?.commandId);
    expect(o2.command?.commandId).toBe(o3.command?.commandId);

    // B. Sequential replay also returns same command without extra broker calls
    const seqReplay = await orchestrator.submitIntent({
      environment: 'DEMO',
      accountId: acc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'STRATEGY',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 0.5,
      stopLoss: 2490,
      idempotencyKey: 'conc-intent-1',
      actor: 'StrategyEngine',
    });
    expect(submitOrder).toHaveBeenCalledTimes(1);
    expect(seqReplay.command?.commandId).toBe(o1.command?.commandId);

    // C. Direct concurrent RiskAndOmsEngine.executeApprovedOrder calls sharing an idempotencyKey
    const preA = await riskOms.evaluatePreflight({
      environment: 'DEMO',
      accountId: acc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'MANUAL',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 0.3,
      stopLoss: 2490,
      idempotencyKey: 'direct-conc-1',
    });
    const preB = await riskOms.evaluatePreflight({
      environment: 'DEMO',
      accountId: acc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'MANUAL',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 0.3,
      stopLoss: 2490,
      idempotencyKey: 'direct-conc-1',
    });

    const [cmdA, cmdB] = await Promise.all([
      riskOms.executeApprovedOrder(preA.approvalId!, 'Owner', 'direct-conc-1'),
      riskOms.executeApprovedOrder(preB.approvalId!, 'Owner', 'direct-conc-1'),
    ]);
    expect(submitOrder).toHaveBeenCalledTimes(2); // Exactly 1 new order for direct-conc-1
    expect(cmdA.commandId).toBe(cmdB.commandId);
  });

  it('recovers interrupted SUBMISSION_PENDING orders and CLOSE_PENDING positions safely on server restart', async () => {
    const { store, marketFeed, mockAdapter, authService, getConfirmation, acc, gold } = createHarness();
    const nowIso = new Date().toISOString();

    // Simulate state persisted right before sudden crash mid-order-submission and mid-position-close
    const crashedOrder: OrderCommand = {
      commandId: 'cmd-crashed-1',
      correlationId: 'corr-crash-1',
      idempotencyKey: 'idem-crash-1',
      dealReference: 'REF-CRASH-1',
      dealId: null,
      environment: 'DEMO',
      accountId: acc.accountId,
      instrumentId: gold.instrumentId,
      brokerEpic: 'GOLD',
      specVersion: 'v1',
      origin: 'MANUAL',
      strategyId: null,
      strategyVersion: null,
      direction: 'BUY',
      orderType: 'MARKET',
      size: 0.4,
      filledSize: 0,
      remainingSize: 0.4,
      requestedPrice: 2500.5,
      executedPrice: null,
      stopLoss: 2490,
      takeProfit: 2520,
      riskApprovalId: 'app-crash',
      riskPolicyRevision: 1,
      authorizationId: authService.getAgreement().agreementId,
      state: 'SUBMISSION_PENDING',
      rejectReason: null,
      brokerResponseSummary: 'Persisted before submitOrder completed',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const crashedClosePos: Position = {
      positionId: 'pos-crashed-close',
      dealId: 'DEAL-CLOSE-CRASH',
      environment: 'DEMO',
      accountId: acc.accountId,
      instrumentId: gold.instrumentId,
      brokerEpic: 'GOLD',
      direction: 'BUY',
      size: 0.2,
      entryPrice: 2490,
      currentBid: 2505,
      currentAsk: 2505.5,
      stopLoss: 2480,
      takeProfit: 2530,
      marginUsed: 25,
      unrealizedPnl: 3,
      financingCost: 0,
      origin: 'MANUAL',
      strategyId: null,
      openedAt: nowIso,
      lastReconciledAt: nowIso,
      status: 'CLOSE_PENDING',
      managementStatus: 'CLOSE_PENDING',
      pendingOperationId: 'op-crash-close',
      pendingDealReference: 'REF-CLOSE-CRASH',
      pendingOperationType: 'CLOSE',
    };

    store.state.orders.unshift(crashedOrder);
    store.state.positions.unshift(crashedClosePos);
    store.state.positionOperations = store.state.positionOperations ?? [];
    store.state.positionOperations.unshift({
      operationId: 'op-crash-close',
      positionId: 'pos-crashed-close',
      dealId: 'DEAL-CLOSE-CRASH',
      environment: 'DEMO',
      accountId: acc.accountId,
      operationType: 'CLOSE',
      requestedSize: 0.2,
      dealReference: 'REF-CLOSE-CRASH',
      status: 'PENDING',
      reason: 'Closing before crash',
      actor: 'Owner',
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    // Simulate server reboot by constructing a fresh RiskAndOmsEngine against the persisted store
    const restartedOms = new RiskAndOmsEngine(store, marketFeed, mockAdapter, authService);

    expect(store.state.orders.find((o) => o.commandId === 'cmd-crashed-1')!.state).toBe('UNKNOWN');
    expect(store.state.positions.find((p) => p.positionId === 'pos-crashed-close')!.status).toBe(
      'RECONCILIATION_REQUIRED'
    );
    expect(store.state.positionOperations?.find((op) => op.operationId === 'op-crash-close')?.status).toBe(
      'RECONCILIATION_REQUIRED'
    );

    // Reconcile recovered records cleanly against broker confirmations
    getConfirmation.mockImplementation(async (_env, ref) => {
      if (ref === 'REF-CRASH-1') {
        return {
          dealReference: 'REF-CRASH-1',
          dealId: 'DEAL-RECOVERED-1',
          dealStatus: 'ACCEPTED',
          status: 'OPEN',
          level: 2501.2,
          size: 0.4,
          affectedDeals: [{ dealId: 'DEAL-RECOVERED-1', status: 'OPENED' }],
        };
      }
      return {
        dealReference: ref,
        dealStatus: 'ACCEPTED',
        status: 'CLOSED',
        level: 2506.0,
        size: 0.2,
      };
    });

    const reconciledOrder = await restartedOms.reconcileUnknownOrder('cmd-crashed-1', 'Owner');
    expect(reconciledOrder.state).toBe('RECONCILED');
    expect(reconciledOrder.dealId).toBe('DEAL-RECOVERED-1');

    const closedPos = store.state.positions.find((p) => p.positionId === 'pos-crashed-close')!;
    expect(closedPos.status).toBe('CLOSED');
    expect(closedPos.closePrice).toBe(2506.0);
    expect(closedPos.realizedPnl).toBe(3.2); // (2506 - 2490) * 0.2 = 3.20
  });

  it('preserves UNKNOWN / RECONCILIATION_REQUIRED and raises CRITICAL incident when reconciliation fails without fabricating P&L or status', async () => {
    const { store, riskOms, fetchPositions, getConfirmation, submitOrder, orchestrator, acc, gold } = createHarness();

    submitOrder.mockRejectedValueOnce(new Error('Network dropped'));
    const res = await orchestrator.submitIntent({
      environment: 'DEMO',
      accountId: acc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'MANUAL',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 0.5,
      stopLoss: 2490,
      idempotencyKey: 'k-reconcile-fail',
      actor: 'Owner',
    });
    const cmd = res.command!;
    expect(cmd.state).toBe('UNKNOWN');

    // Simulate broker REST outage during manual reconciliation
    fetchPositions.mockRejectedValueOnce(new Error('503 Service Unavailable'));
    await expect(riskOms.reconcileUnknownOrder(cmd.commandId, 'Owner')).rejects.toThrow(
      /Reconciliation failed/
    );

    // Status MUST remain UNKNOWN (never fabricated REJECTED or RECONCILED) and CRITICAL incident opened
    const persisted = store.state.orders.find((o) => o.commandId === cmd.commandId)!;
    expect(persisted.state).toBe('UNKNOWN');
    expect(
      store.state.incidents.some(
        (i) => i.severity === 'CRITICAL' && i.status === 'OPEN' && i.title.includes(cmd.commandId)
      )
    ).toBe(true);

    // Also test ambiguous/pending confirmation response on confirm lookup -> preserves UNKNOWN
    persisted.dealReference = 'REF-AMBIGUOUS';
    getConfirmation.mockResolvedValue({
      dealReference: 'REF-AMBIGUOUS',
      dealStatus: 'PENDING',
    });
    const stillUnknown = await riskOms.reconcileUnknownOrder(cmd.commandId, 'Owner');
    expect(stillUnknown.state).toBe('UNKNOWN');
  });
});
