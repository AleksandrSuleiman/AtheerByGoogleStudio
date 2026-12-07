import { describe, expect, it, vi } from 'vitest';
import { AuthorizationService } from '../server/authorizationService.ts';
import type { CapitalComAdapter } from '../server/capitalAdapter.ts';
import { MarketFeedStore } from '../server/marketFeed.ts';
import {
  computeRatchetedTrailingStop,
  PositionSupervisionEngine,
} from '../server/positionManager.ts';
import { RiskAndOmsEngine } from '../server/riskAndOms.ts';
import { StateStore } from '../server/store.ts';
import type { Candle, Instrument, OpportunityRotationCandidate, Position } from '../server/types.ts';

function buildGold(): Instrument {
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

function makeCandlesFromCloses(closes: number[], upperWickLast = 0): Candle[] {
  const startMs = Date.now() - closes.length * 15 * 60_000;
  return closes.map((close, idx) => {
    const prev = idx > 0 ? closes[idx - 1] : close;
    const isLast = idx === closes.length - 1;
    const open = isLast && upperWickLast > 0 ? close + 1 : prev;
    const high = Math.max(open, close) + 1.5 + (isLast ? upperWickLast : 0);
    const low = Math.min(open, close) - 1.5;
    return {
      timestamp: new Date(startMs + idx * 15 * 60_000).toISOString(),
      openBid: open,
      highBid: high,
      lowBid: low,
      closeBid: close,
      openAsk: open + 0.4,
      highAsk: high + 0.4,
      lowAsk: low + 0.4,
      closeAsk: close + 0.4,
      lastTradedVolume: 400,
      volumeSemantics: 'VOLUME_UNCLASSIFIED',
      source: 'CAPITAL_DEMO',
    };
  });
}

function setupFixture(posOverrides: Partial<Position> = {}) {
  const store = new StateStore({ memoryOnly: true });
  const marketFeed = new MarketFeedStore();
  const gold = buildGold();
  store.state.instruments = [gold];
  const demoAcc = store.state.accounts.find((a) => a.environment === 'DEMO')!;
  demoAcc.connected = true;
  demoAcc.balance = 10_000;
  demoAcc.equity = 10_000;
  demoAcc.availableMargin = 9_900;
  demoAcc.usedMargin = 100;

  const auth = new AuthorizationService(store);
  auth.acceptAgreement({
    ownerIdentity: 'Owner',
    scope: {
      enabledEnvironments: ['DEMO', 'LIVE'],
      authorizedAccountIds: [],
      allowedAssetClasses: ['COMMODITY', 'CURRENCY', 'INDEX', 'EQUITY', 'ETF', 'CRYPTO'],
      allowedEpics: [],
      allowManualTrading: true,
      allowAutomatedTrading: true,
      allowAiAutonomousExecution: true,
      allowedOrderTypes: ['MARKET', 'LIMIT', 'STOP'],
      allowPositionManagement: true,
      allowStopLossTakeProfitAdjustments: true,
      allowOrderModificationCancellation: true,
      maxOrderQuantity: 1000,
      maxDailyTrades: 200,
      revocationPolicy: 'BLOCK_NEW_AND_KEEP_EXISTING',
    },
  });

  const pos: Position = {
    positionId: 'POS-TEST-1',
    dealId: 'DEAL-TEST-1',
    environment: 'DEMO',
    accountId: demoAcc.accountId,
    instrumentId: gold.instrumentId,
    brokerEpic: 'GOLD',
    direction: 'BUY',
    size: 1.0,
    initialSize: 1.0,
    entryPrice: 2500,
    currentBid: 2515,
    currentAsk: 2515.4,
    stopLoss: 2480,
    takeProfit: 2560,
    marginUsed: 12.5,
    unrealizedPnl: 15,
    realizedPartialPnl: 0,
    partialCloseCount: 0,
    financingCost: 0,
    origin: 'STRATEGY',
    strategyId: 'ATP-STRAT-GOLD-TREND',
    openedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    lastReconciledAt: new Date().toISOString(),
    status: 'OPEN',
    ...posOverrides,
  };
  store.state.positions = [pos];

  marketFeed.upsertQuote('DEMO', {
    quoteId: 'q-gold-1',
    instrumentId: gold.instrumentId,
    brokerEpic: 'GOLD',
    bid: pos.currentBid,
    ask: pos.currentAsk,
    spread: Number((pos.currentAsk - pos.currentBid).toFixed(2)),
    changePct24h: 0.4,
    high24h: pos.currentBid + 10,
    low24h: pos.currentBid - 15,
    source: 'CAPITAL_DEMO',
    quality: 'VALID',
    volumeSemantics: 'VOLUME_UNCLASSIFIED',
    lastTradedVolume: 400,
    timestamp: new Date().toISOString(),
    ingestedAt: new Date().toISOString(),
  });

  return { store, marketFeed, auth, demoAcc, pos, gold };
}

describe('Phase 1: Adaptive Active Position Management & Execution Reliability', () => {
  it('enforces monotonic trailing stop ratchets and never loosens existing SL', () => {
    const upCandles = makeCandlesFromCloses(
      Array.from({ length: 20 }, (_, i) => 2490 + i * 2)
    );
    const step1 = computeRatchetedTrailingStop({
      direction: 'BUY',
      entryPrice: 2500,
      markPrice: 2540,
      currentStopLoss: 2480,
      stopRiskDist: 20,
      currentRMultiple: 2.0,
      atr: 4,
      candles: upCandles,
      minStopDist: 1.25,
      tickSize: 0.01,
      spread: 0.4,
      breakevenTriggerR: 1.0,
      trailingTriggerR: 1.8,
      trailingDistanceR: 1.0,
    });
    expect(step1.mode).toBe('TRAILING');
    expect(step1.candidateSl).not.toBeNull();
    expect(step1.candidateSl!).toBeGreaterThan(2480);

    // Price pulls back slightly so raw trail would be lower than already-locked SL -> must NOT loosen
    const step2 = computeRatchetedTrailingStop({
      direction: 'BUY',
      entryPrice: 2500,
      markPrice: 2536,
      currentStopLoss: step1.candidateSl!,
      stopRiskDist: 20,
      currentRMultiple: 1.8,
      atr: 4,
      candles: upCandles,
      minStopDist: 1.25,
      tickSize: 0.01,
      spread: 0.4,
      breakevenTriggerR: 1.0,
      trailingTriggerR: 1.8,
      trailingDistanceR: 1.0,
    });
    expect(step2.candidateSl === null || step2.candidateSl >= step1.candidateSl!).toBe(true);
  });

  it('triggers EARLY_EXIT before original take-profit when momentum fades and EV_hold drops with rejection', async () => {
    const { store, marketFeed, auth, demoAcc, pos } = setupFixture({
      currentBid: 2514, // +0.7R (far below TP 2560)
      currentAsk: 2514.4,
      mfePrice: 2528, // +1.4R peak
      mfeR: 1.4,
    });

    // Rally up to 2528 then reverse sharply with rejection wick
    const closes = [
      2498, 2500, 2503, 2506, 2509, 2512, 2515, 2518, 2521, 2524, 2527, 2528, 2525, 2522, 2519,
      2517, 2515, 2514,
    ];
    marketFeed.setCandles('DEMO', 'GOLD', 'MINUTE_15', makeCandlesFromCloses(closes, 14));

    let brokerClosed = false;
    const closeSpy = vi.fn().mockImplementation(async () => {
      brokerClosed = true;
      return { dealReference: 'REF-EARLY-1' };
    });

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
          profitLoss: 14,
          available: 9_900,
          preferred: true,
        },
      ]),
      fetchPositions: vi.fn().mockImplementation(async () => ({
        positions: brokerClosed ? [] : [pos],
        quotes: [],
      })),
      fetchWorkingOrders: vi.fn().mockResolvedValue({ orders: [], quotes: [] }),
      closePosition: closeSpy,
      getConfirmation: vi.fn().mockResolvedValue({
        dealStatus: 'ACCEPTED',
        level: 2514.0,
      }),
    } as unknown as CapitalComAdapter;

    const riskOms = new RiskAndOmsEngine(store, marketFeed, mockAdapter, auth);
    const supervision = new PositionSupervisionEngine(store, marketFeed, riskOms, auth);

    const res = await supervision.evaluateActivePositionDecision(pos, { manualTrigger: true });
    expect(res.evaluation?.action).toBe('EARLY_EXIT');
    expect(res.evaluation?.expectedValue.calibrationStatus).toBe('ESTIMATE_UNVERIFIED');
    expect(res.evaluation?.executed).toBe(true);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(pos.status).toBe('CLOSED');
    expect(pos.realizedPnl).toBe(14);
  });

  it('triggers STRUCTURAL_EXIT on losing position thesis invalidation and still operates when allowAutomatedTrading is false', async () => {
    const { store, marketFeed, auth, demoAcc, pos } = setupFixture({
      currentBid: 2489, // -0.55R loss, not yet hit SL 2480
      currentAsk: 2489.4,
    });
    // Disable automated new entries (Rule 13 verification)
    store.state.riskPolicy.DEMO.allowAutomatedTrading = false;

    const closes = Array.from({ length: 40 }, (_, i) =>
      i < 22 ? 2500 + i * 0.5 : 2511 - (i - 21) * 1.3
    );
    marketFeed.setCandles('DEMO', 'GOLD', 'MINUTE_15', makeCandlesFromCloses(closes, 10));

    let brokerClosed = false;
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
          profitLoss: -11,
          available: 9_900,
          preferred: true,
        },
      ]),
      fetchPositions: vi.fn().mockImplementation(async () => ({
        positions: brokerClosed ? [] : [pos],
        quotes: [],
      })),
      fetchWorkingOrders: vi.fn().mockResolvedValue({ orders: [], quotes: [] }),
      closePosition: vi.fn().mockImplementation(async () => {
        brokerClosed = true;
        return { dealReference: 'REF-STRUCT-1' };
      }),
      getConfirmation: vi.fn().mockResolvedValue({
        dealStatus: 'ACCEPTED',
        level: 2489,
      }),
    } as unknown as CapitalComAdapter;

    const riskOms = new RiskAndOmsEngine(store, marketFeed, mockAdapter, auth);
    const supervision = new PositionSupervisionEngine(store, marketFeed, riskOms, auth);

    const events = await supervision.runSupervisionSweep('DEMO', true);
    expect(events.some((e) => e.action === 'STRUCTURAL_EXIT' && e.executed)).toBe(true);
    expect(pos.status).toBe('CLOSED');
    expect(pos.realizedPnl).toBe(-11);
  });

  it('keeps close in RECONCILIATION_REQUIRED without fabricating closePrice/realizedPnl when broker confirm is PENDING', async () => {
    const { store, marketFeed, auth, demoAcc, pos } = setupFixture();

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
          profitLoss: 15,
          available: 9_900,
          preferred: true,
        },
      ]),
      fetchPositions: vi.fn().mockResolvedValue({ positions: [pos], quotes: [] }),
      fetchWorkingOrders: vi.fn().mockResolvedValue({ orders: [], quotes: [] }),
      closePosition: vi.fn().mockResolvedValue({ dealReference: 'REF-PEND-CLOSE' }),
      getConfirmation: vi.fn().mockResolvedValue({ dealStatus: 'PENDING', status: 'PENDING' }),
    } as unknown as CapitalComAdapter;

    const riskOms = new RiskAndOmsEngine(store, marketFeed, mockAdapter, auth);
    const out = await riskOms.closePosition(pos.positionId, 'Owner');

    expect(out.status).toBe('RECONCILIATION_REQUIRED');
    expect(out.closePrice).toBeUndefined();
    expect(out.realizedPnl).toBeUndefined();
    expect(store.state.incidents.some((i) => i.status === 'OPEN' && i.title.includes('RECONCILIATION_REQUIRED'))).toBe(true);
  });

  it('reverts CLOSE_PENDING to OPEN on REJECTED broker confirmation', async () => {
    const { store, marketFeed, auth, demoAcc, pos } = setupFixture();

    const mockAdapter = {
      hasActiveSession: vi.fn().mockReturnValue(true),
      getCurrentAccountId: vi.fn().mockReturnValue(demoAcc.accountId),
      closePosition: vi.fn().mockResolvedValue({ dealReference: 'REF-REJ-CLOSE' }),
      getConfirmation: vi.fn().mockResolvedValue({
        dealStatus: 'REJECTED',
        reason: 'MARKET_CLOSED',
      }),
    } as unknown as CapitalComAdapter;

    const riskOms = new RiskAndOmsEngine(store, marketFeed, mockAdapter, auth);
    await expect(riskOms.closePosition(pos.positionId, 'Owner')).rejects.toThrow(/MARKET_CLOSED/);
    expect(pos.status).toBe('OPEN');
    expect(pos.managementStatus).toBe('ACTIVE_SUPERVISION');
  });

  it('executes confirmed partialClosePosition, prevents duplicate idempotencyKey reduction, preserves remaining cost basis, and blocks unintended hedging', async () => {
    const { store, marketFeed, auth, demoAcc, pos } = setupFixture({
      size: 2.0,
      initialSize: 2.0,
      entryPrice: 2500,
      currentBid: 2530,
      currentAsk: 2530.4,
    });

    let brokerRemainingSize = 2.0;
    const partialSpy = vi.fn().mockImplementation(async (_env, req) => {
      brokerRemainingSize = Number((brokerRemainingSize - req.closeSize).toFixed(4));
      return { dealReference: 'REF-PART-1', mode: 'OPPOSING_NETTING_ORDER' };
    });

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
          profitLoss: 30,
          available: 9_950,
          preferred: true,
        },
      ]),
      fetchPositions: vi.fn().mockImplementation(async () => ({
        positions: [
          {
            ...pos,
            size: brokerRemainingSize,
          },
        ],
        quotes: [],
      })),
      fetchWorkingOrders: vi.fn().mockResolvedValue({ orders: [], quotes: [] }),
      partialClosePosition: partialSpy,
      getConfirmation: vi.fn().mockResolvedValue({
        dealStatus: 'ACCEPTED',
        level: 2530,
        size: 1.0,
      }),
    } as unknown as CapitalComAdapter;

    const riskOms = new RiskAndOmsEngine(store, marketFeed, mockAdapter, auth);

    // Concurrent calls with identical idempotencyKey must only execute ONCE
    const [p1, p2] = await Promise.all([
      riskOms.partialClosePosition(pos.positionId, 1.0, 'Owner', { idempotencyKey: 'part-idem-1' }),
      riskOms.partialClosePosition(pos.positionId, 1.0, 'Owner', { idempotencyKey: 'part-idem-1' }),
    ]);

    expect(partialSpy).toHaveBeenCalledTimes(1);
    expect(p1.size).toBe(1.0);
    expect(p2.size).toBe(1.0);
    expect(p1.entryPrice).toBe(2500); // Independent remaining cost basis preserved!
    expect(p1.realizedPartialPnl).toBe(30); // (2530 - 2500) * 1.0 = +$30
    expect(p1.partialCloseCount).toBe(1);
  });

  it('flags RECONCILIATION_REQUIRED + CRITICAL incident if partial close unexpectedly creates an opposing hedged deal', async () => {
    const { store, marketFeed, auth, demoAcc, pos } = setupFixture({
      size: 2.0,
      initialSize: 2.0,
    });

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
          available: 9_900,
          preferred: true,
        },
      ]),
      fetchPositions: vi.fn().mockResolvedValue({
        positions: [
          pos, // still 2.0 BUY
          {
            ...pos,
            positionId: 'POS-HEDGE-ERR',
            dealId: 'DEAL-HEDGE-ERR',
            direction: 'SELL',
            size: 1.0,
            openedAt: new Date().toISOString(),
          },
        ],
        quotes: [],
      }),
      fetchWorkingOrders: vi.fn().mockResolvedValue({ orders: [], quotes: [] }),
      partialClosePosition: vi.fn().mockResolvedValue({ dealReference: 'REF-HEDGE-1' }),
      getConfirmation: vi.fn().mockResolvedValue({
        dealStatus: 'ACCEPTED',
        level: 2515,
        size: 1.0,
      }),
    } as unknown as CapitalComAdapter;

    const riskOms = new RiskAndOmsEngine(store, marketFeed, mockAdapter, auth);
    const out = await riskOms.partialClosePosition(pos.positionId, 1.0, 'Owner');

    expect(out.status).toBe('RECONCILIATION_REQUIRED');
    expect(store.state.incidents.some((i) => i.severity === 'CRITICAL' && i.title.includes('Unintended Hedge'))).toBe(true);
  });

  it('rotates a stagnating position to a materially superior alternative without churning strong healthy winners', async () => {
    // 1. Stagnating position near TP ceiling
    const { store, marketFeed, auth, demoAcc, pos } = setupFixture({
      currentBid: 2553, // +2.65R, TP is 2560 (only 0.35R remaining)
      currentAsk: 2553.4,
      stopLoss: 2530,
      takeProfit: 2560,
    });
    const stagnatingCloses = [
      2500, 2510, 2520, 2530, 2540, 2550, 2554, 2556, 2555, 2554, 2553.5, 2553,
    ];
    marketFeed.setCandles('DEMO', 'GOLD', 'MINUTE_15', makeCandlesFromCloses(stagnatingCloses));

    const strongOilAlt: OpportunityRotationCandidate = {
      epic: 'OIL_CRUDE',
      instrumentId: 'CAP-OIL',
      direction: 'BUY',
      expectedNetReturnR: 1.45,
      estimatedCostR: 0.04,
      spreadToAtrPct: 4.5,
      correlationPenalty: 0.12,
      marginRequired: 5.0,
      minDealFeasible: true,
      rationale: 'Fresh breakout aligned across primary & 1H timeframes',
    };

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
          profitLoss: 53,
          available: 9_950,
          preferred: true,
        },
      ]),
      fetchPositions: vi.fn().mockResolvedValue({ positions: [], quotes: [] }),
      fetchWorkingOrders: vi.fn().mockResolvedValue({ orders: [], quotes: [] }),
      closePosition: vi.fn().mockResolvedValue({ dealReference: 'REF-ROT-1' }),
      getConfirmation: vi.fn().mockResolvedValue({ dealStatus: 'ACCEPTED', level: 2553 }),
    } as unknown as CapitalComAdapter;

    const riskOms = new RiskAndOmsEngine(store, marketFeed, mockAdapter, auth);
    const supervision = new PositionSupervisionEngine(store, marketFeed, riskOms, auth);

    const rotRes = await supervision.evaluateActivePositionDecision(pos, {
      manualTrigger: true,
      alternativeCandidates: [strongOilAlt],
    });
    expect(rotRes.evaluation?.action).toBe('OPPORTUNITY_ROTATION');

    // 2. Strong healthy winner with ample remaining target and aligned trend must NOT rotate
    const strongSetup = setupFixture({
      positionId: 'POS-STRONG',
      currentBid: 2520,
      currentAsk: 2520.4,
      stopLoss: 2498,
      takeProfit: 2580,
    });
    const strongCloses = Array.from({ length: 40 }, (_, i) => 2480 + i * 1.1);
    strongSetup.marketFeed.setCandles('DEMO', 'GOLD', 'MINUTE_15', makeCandlesFromCloses(strongCloses));
    const sup2 = new PositionSupervisionEngine(
      strongSetup.store,
      strongSetup.marketFeed,
      new RiskAndOmsEngine(strongSetup.store, strongSetup.marketFeed, mockAdapter, strongSetup.auth),
      strongSetup.auth
    );
    const holdRes = await sup2.evaluateActivePositionDecision(strongSetup.pos, {
      manualTrigger: true,
      alternativeCandidates: [{ ...strongOilAlt, expectedNetReturnR: 1.0 }],
    });
    expect(holdRes.evaluation?.action).not.toBe('OPPORTUNITY_ROTATION');
  });
});
