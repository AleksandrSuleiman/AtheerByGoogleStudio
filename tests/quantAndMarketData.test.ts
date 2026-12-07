import { describe, expect, it, vi } from 'vitest';
import { AuthorizationService } from '../server/authorizationService.ts';
import type { CapitalComAdapter } from '../server/capitalAdapter.ts';
import { MarketFeedStore, validateCandles } from '../server/marketFeed.ts';
import { RiskAndOmsEngine } from '../server/riskAndOms.ts';
import { computeFixedFractionalSizing } from '../server/sizingAndFx.ts';
import { StateStore } from '../server/store.ts';
import {
  computeATR,
  computeBollingerBands,
  computeEMA,
  computePortfolioRiskAnalytics,
  computeProbabilityCalibration,
  computeRSI,
  computeSMA,
  computeStdDev,
  evaluateLiveSignal,
} from '../server/strategies.ts';
import type {
  BacktestTrade,
  Candle,
  Instrument,
  MarketQuote,
  Position,
  StrategyDefinition,
} from '../server/types.ts';

function buildInstrument(epic: string, minDealSize = 0.1, quoteCurrency = 'USD'): Instrument {
  return {
    instrumentId: `CAP-${epic}`,
    provider: 'CAPITAL_COM',
    brokerEpic: epic,
    displayName: epic,
    normalizedSymbol: epic,
    assetClass: 'COMMODITY',
    underlyingKind: 'CFD',
    contractType: 'CFD',
    marketRegion: 'Global',
    baseCurrency: epic.slice(0, 3),
    quoteCurrency,
    marketStatus: 'TRADEABLE',
    accountEligibility: 'ELIGIBLE',
    eligibilityReason: 'Verified',
    inWatchlist: true,
    spec: {
      specVersion: 'v1',
      tickSize: 0.01,
      lotSize: 1,
      contractSize: 1,
      minDealSize,
      maxDealSize: 500,
      sizeIncrement: 0.01,
      minStopDistancePct: 0.05,
      leverageMax: 100,
      marginFactorPct: 1,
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

function makeBar(tsMs: number, open: number, high: number, low: number, close: number, spread = 0.2): Candle {
  return {
    timestamp: new Date(tsMs).toISOString(),
    openBid: open,
    highBid: high,
    lowBid: low,
    closeBid: close,
    openAsk: open + spread,
    highAsk: high + spread,
    lowAsk: low + spread,
    closeAsk: close + spread,
    lastTradedVolume: 100,
    volumeSemantics: 'VOLUME_UNCLASSIFIED',
    source: 'CAPITAL_DEMO',
  };
}

describe('Phase 4: Quantitative Mathematics, Sizing, Calibration & Market Data Integrity', () => {
  it('matches independent reference formulas for SMA, EMA, RSI, ATR, StdDev, and Bollinger Bands', () => {
    const closes = [100, 102, 101, 104, 106, 105, 108, 110, 109, 112];
    const sma3 = computeSMA(closes, 3);
    expect(sma3[0]).toBeNull();
    expect(sma3[1]).toBeNull();
    expect(sma3[2]).toBeCloseTo((100 + 102 + 101) / 3, 8);
    expect(sma3[9]).toBeCloseTo((110 + 109 + 112) / 3, 8);

    const ema3 = computeEMA(closes, 3);
    const k = 2 / (3 + 1); // 0.5
    const e2 = (100 + 102 + 101) / 3; // 101
    const e3 = 104 * k + e2 * (1 - k); // 102.5
    expect(ema3[2]).toBeCloseTo(e2, 8);
    expect(ema3[3]).toBeCloseTo(e3, 8);

    // StdDev & Bollinger Bands check
    const sd3 = computeStdDev(closes, 3);
    const meanLast3 = (110 + 109 + 112) / 3;
    const refVariance =
      (Math.pow(110 - meanLast3, 2) + Math.pow(109 - meanLast3, 2) + Math.pow(112 - meanLast3, 2)) / 3;
    expect(sd3[9]).toBeCloseTo(Math.sqrt(refVariance), 8);

    const bb = computeBollingerBands(closes, 3, 2);
    expect(bb[9].middle).toBeCloseTo(meanLast3, 8);
    expect(bb[9].upper).toBeCloseTo(meanLast3 + 2 * Math.sqrt(refVariance), 8);
    expect(bb[9].lower).toBeCloseTo(meanLast3 - 2 * Math.sqrt(refVariance), 8);

    // Wilder RSI exact boundary check (period=3 -> first valid at index 3)
    const rsi3 = computeRSI([100, 102, 101, 104], 3);
    // diffs: +2, -1, +3 => avgGain = (2+0+3)/3 = 5/3, avgLoss = (0+1+0)/3 = 1/3 => RS = 5 => RSI = 100 - 100/6 = 83.3333
    expect(rsi3[2]).toBeNull();
    expect(rsi3[3]).toBeCloseTo(100 - 100 / 6, 6);

    // ATR exact boundary check: candles.length === period MUST return valid ATR at index period - 1
    const baseMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    const candles3: Candle[] = [
      makeBar(baseMs, 100, 103, 99, 102), // TR = 4
      makeBar(baseMs + 300_000, 102, 105, 101, 104), // TR = max(4, |105-102|=3, |101-102|=1) = 4
      makeBar(baseMs + 600_000, 104, 106, 100, 101), // TR = max(6, |106-104|=2, |100-104|=4) = 6
    ];
    const atr3 = computeATR(candles3, 3);
    expect(atr3[0]).toBeNull();
    expect(atr3[1]).toBeNull();
    expect(atr3[2]).toBeCloseTo((4 + 4 + 6) / 3, 8);
  });

  it('evaluates live signals strictly on completed bars with zero future forming-bar leakage', () => {
    const inst = buildInstrument('GOLD', 0.1);
    const strat: StrategyDefinition = {
      strategyId: 'STRAT-BREAKOUT',
      name: 'Trend Breakout',
      version: '1.0',
      category: 'TREND_BREAKOUT',
      hypothesis: 'Breakout test',
      status: 'VALIDATED_DEMO',
      lifecycleStage: 'ACTIVE',
      armedEnvironments: ['DEMO'],
      assignedEpics: ['GOLD'],
      resolution: 'MINUTE_5',
      parameters: { lookback: 10, emaFast: 5, emaSlow: 15, atrPeriod: 14, stopAtrMultiplier: 1.5, takeProfitRMultiple: 2 },
      compatibility: {
        providers: ['CAPITAL_COM'],
        environments: ['DEMO'],
        supportedAssetClasses: ['COMMODITY'],
        supportedContractTypes: ['CFD'],
        minimumResolution: 'MINUTE_5',
        minimumHistoryBars: 60,
        requireStopLoss: true,
        requireVolume: false,
        maxQuoteAgeMs: 15000,
        orderCapabilities: ['MARKET'],
      },
      lastSignalAt: null,
      totalSignalsToday: 0,
    };

    const startMs = Date.UTC(2026, 5, 1, 8, 0, 0);
    // Steady uptrend ending cleanly with breakout on index 68 (completed bar = length - 2)
    const baseCandles: Candle[] = [];
    for (let i = 0; i < 69; i++) {
      const p = 2400 + i * 1.2;
      baseCandles.push(makeBar(startMs + i * 300_000, p - 0.5, p + 1, p - 1, p + (i === 68 ? 15 : 0.2)));
    }
    // Forming bar #69 (crash outlier) that would trigger SELL if leaked, MUST be ignored!
    const crashForming = makeBar(startMs + 69 * 300_000, 2500, 2502, 2100, 2105);
    const upForming = makeBar(startMs + 69 * 300_000, 2500, 2520, 2498, 2515);

    const quote: MarketQuote = {
      quoteId: 'q1',
      instrumentId: inst.instrumentId,
      brokerEpic: 'GOLD',
      bid: 2498,
      ask: 2498.3,
      spread: 0.3,
      changePct24h: 0.5,
      high24h: 2510,
      low24h: 2450,
      source: 'CAPITAL_DEMO',
      quality: 'VALID',
      volumeSemantics: 'VOLUME_UNCLASSIFIED',
      lastTradedVolume: 500,
      timestamp: new Date().toISOString(),
      ingestedAt: new Date().toISOString(),
    };

    const sigA = evaluateLiveSignal(strat, inst, [...baseCandles, crashForming], quote, 'DEMO');
    const sigB = evaluateLiveSignal(strat, inst, [...baseCandles, upForming], quote, 'DEMO');
    expect(sigA?.direction).toBe('BUY');
    expect(sigB?.direction).toBe('BUY');
    expect(sigA?.rationale).toBe(sigB?.rationale);
  });

  it('computes fixed-fractional sizing accurately with FX and never rounds risk-limited size upward', () => {
    const gold = buildInstrument('GOLD', 0.1, 'USD');
    gold.spec.sizeIncrement = 0.1;

    // $1,000 equity, 1% risk = $10 max risk, stop distance = $25 -> raw 0.40 -> floored 0.4
    const resOk = computeFixedFractionalSizing({
      equity: 1000,
      availableMargin: 1000,
      riskPct: 1.0,
      entryPrice: 2500,
      stopPrice: 2475,
      instrument: gold,
      accountCurrency: 'USD',
      quotes: {},
    });
    expect(resOk.maxRiskCash).toBe(10);
    expect(resOk.rawSize).toBeCloseTo(0.4, 8);
    expect(resOk.flooredSize).toBe(0.4);
    expect(resOk.belowMinDealSize).toBe(false);
    expect(resOk.actualWorstCaseRiskCash).toBe(10);

    // Small risk budget: $100 equity, 1% risk = $1 max risk, stop distance = $25 -> raw 0.04 < minDealSize 0.1
    // Must floor to 0 and flag belowMinDealSize=true (NEVER round up to 0.1!)
    const resTooSmall = computeFixedFractionalSizing({
      equity: 100,
      availableMargin: 100,
      riskPct: 1.0,
      entryPrice: 2500,
      stopPrice: 2475,
      instrument: gold,
      accountCurrency: 'USD',
      quotes: {},
    });
    expect(resTooSmall.maxRiskCash).toBe(1);
    expect(resTooSmall.rawSize).toBeCloseTo(0.04, 8);
    expect(resTooSmall.flooredSize).toBe(0);
    expect(resTooSmall.belowMinDealSize).toBe(true);
  });

  it('aligns portfolio VaR / CVaR / Covariance strictly by timestamp (not index) and handles insufficient overlap honestly', () => {
    const gold = buildInstrument('GOLD', 0.1, 'USD');
    const silver = buildInstrument('SILVER', 1, 'USD');
    const nowIso = new Date().toISOString();

    const makePos = (id: string, epic: string, size: number, entry: number): Position => ({
      positionId: id,
      dealId: id,
      environment: 'DEMO',
      accountId: 'acc-1',
      instrumentId: `CAP-${epic}`,
      brokerEpic: epic,
      direction: 'BUY',
      size,
      entryPrice: entry,
      currentBid: entry,
      currentAsk: entry + 0.1,
      stopLoss: entry * 0.98,
      takeProfit: entry * 1.04,
      marginUsed: 100,
      unrealizedPnl: 0,
      financingCost: 0,
      origin: 'STRATEGY',
      strategyId: 'S1',
      openedAt: nowIso,
      lastReconciledAt: nowIso,
      status: 'OPEN',
    });

    const t0 = Date.UTC(2026, 2, 1, 0, 0, 0);
    const step = 3600_000;
    const goldCandles: Candle[] = [];
    const silverCandles: Candle[] = [];

    // Create 20 aligned timestamps where GOLD & SILVER move identically (+1%, -1%, +2%, -2%...)
    // BUT prepend 3 offset-only bars to GOLD so naive index-based alignment would shift GOLD by 3 bars!
    for (let k = -3; k < 0; k++) {
      goldCandles.push(makeBar(t0 + k * step, 2000, 2005, 1995, 2000));
    }
    const returns = [0.01, -0.01, 0.02, -0.02, 0.015, -0.015, 0.01, -0.005, 0.012, -0.018, 0.008, -0.011, 0.014, -0.009, 0.011, -0.013, 0.006, -0.007, 0.009, -0.012];
    let gp = 2000;
    let sp = 25;
    goldCandles.push(makeBar(t0, gp, gp + 1, gp - 1, gp));
    silverCandles.push(makeBar(t0, sp, sp + 0.1, sp - 0.1, sp));
    for (let i = 0; i < returns.length; i++) {
      gp = gp * (1 + returns[i]);
      sp = sp * (1 + returns[i]);
      const ts = t0 + (i + 1) * step;
      goldCandles.push(makeBar(ts, gp, gp + 1, gp - 1, gp));
      silverCandles.push(makeBar(ts, sp, sp + 0.1, sp - 0.1, sp));
    }

    const quotes: Record<string, MarketQuote> = {
      GOLD: {
        quoteId: 'qg',
        instrumentId: 'CAP-GOLD',
        brokerEpic: 'GOLD',
        bid: gp,
        ask: gp + 0.5,
        spread: 0.5,
        changePct24h: 0,
        high24h: gp + 10,
        low24h: gp - 10,
        source: 'CAPITAL_DEMO',
        quality: 'VALID',
        volumeSemantics: 'VOLUME_UNCLASSIFIED',
        lastTradedVolume: 100,
        timestamp: nowIso,
        ingestedAt: nowIso,
      },
      SILVER: {
        quoteId: 'qs',
        instrumentId: 'CAP-SILVER',
        brokerEpic: 'SILVER',
        bid: sp,
        ask: sp + 0.05,
        spread: 0.05,
        changePct24h: 0,
        high24h: sp + 1,
        low24h: sp - 1,
        source: 'CAPITAL_DEMO',
        quality: 'VALID',
        volumeSemantics: 'VOLUME_UNCLASSIFIED',
        lastTradedVolume: 100,
        timestamp: nowIso,
        ingestedAt: nowIso,
      },
    };

    const analytics = computePortfolioRiskAnalytics({
      environment: 'DEMO',
      positions: [makePos('p1', 'GOLD', 1, gp), makePos('p2', 'SILVER', 100, sp)],
      instruments: [gold, silver],
      candlesByEpic: { GOLD: goldCandles, SILVER: silverCandles },
      quotes,
      accountCurrency: 'USD',
    });

    expect(analytics.overlapSufficient).toBe(true);
    expect(analytics.fallbackAssumptionUsed).toBe(false);
    expect(analytics.alignedTimestampsCount).toBe(20);
    // Because returns were aligned by timestamp (not shifted by GOLD's 3 extra bars), correlation MUST be +1.0!
    const cross = analytics.covarianceMatrix.find(
      (c) => (c.epicA === 'GOLD' && c.epicB === 'SILVER') || (c.epicA === 'SILVER' && c.epicB === 'GOLD')
    )!;
    expect(cross.correlation).toBeCloseTo(1.0, 3);
    expect(analytics.expectedShortfall95).toBeGreaterThanOrEqual(analytics.historicalVar95);
    expect(analytics.historicalVar99).toBeGreaterThanOrEqual(analytics.historicalVar95);

    // Insufficient timestamp overlap (< 12 bars) must disclose fallback assumption explicitly
    const sparse = computePortfolioRiskAnalytics({
      environment: 'DEMO',
      positions: [makePos('p1', 'GOLD', 1, gp)],
      instruments: [gold],
      candlesByEpic: { GOLD: goldCandles.slice(0, 5) },
      quotes,
      accountCurrency: 'USD',
      fallbackBarVolPct: 1.5,
    });
    expect(sparse.overlapSufficient).toBe(false);
    expect(sparse.fallbackAssumptionUsed).toBe(true);
    expect(sparse.disclosure).toContain('fallback');
  });

  it('strictly isolates out-of-sample trades in probability calibration and never reuses training trades', () => {
    const mkTrade = (split: 'IN_SAMPLE' | 'OUT_OF_SAMPLE', win: boolean, _i: number): BacktestTrade => ({
      entryTime: new Date().toISOString(),
      exitTime: new Date().toISOString(),
      split,
      regime: 'TRENDING_UP',
      direction: 'BUY',
      entryPrice: 100,
      exitPrice: win ? 105 : 98,
      size: 1,
      spreadAndSlippageCost: 0.15,
      financingCost: 0,
      grossPnl: win ? 5 : -2,
      netPnl: win ? 4.85 : -2.15,
      rMultiple: win ? 2.4 : -1.05,
    });

    // 20 IN_SAMPLE trades + only 4 OOS trades (< 6 minimum) -> MUST return INSUFFICIENT_SAMPLE!
    const tradesInsufficient: BacktestTrade[] = [
      ...Array.from({ length: 20 }, (_, i) => mkTrade('IN_SAMPLE', true, i)),
      ...Array.from({ length: 4 }, (_, i) => mkTrade('OUT_OF_SAMPLE', i % 2 === 0, 100 + i)),
    ];
    const insuf = computeProbabilityCalibration(tradesInsufficient);
    expect(insuf.calibrationQuality).toBe('INSUFFICIENT_SAMPLE');
    expect(insuf.sampleSize).toBe(4);
    expect(insuf.disclosure).toContain('Training trades are never reused');

    // 10 OOS trades -> valid calibration computed strictly on OOS (sampleSize = 10, not 30!)
    const tradesSufficient: BacktestTrade[] = [
      ...Array.from({ length: 20 }, (_, i) => mkTrade('IN_SAMPLE', true, i)),
      ...Array.from({ length: 10 }, (_, i) => mkTrade('OUT_OF_SAMPLE', i < 7, 100 + i)),
    ];
    const validCal = computeProbabilityCalibration(tradesSufficient);
    expect(validCal.calibrationQuality).not.toBe('INSUFFICIENT_SAMPLE');
    expect(validCal.sampleSize).toBe(10);
    expect(validCal.outOfSampleWinRatePct).toBe(70);
  });

  it('rejects stale source timestamps even when freshly ingested, out-of-order ticks, bad Bid/Ask, spikes, and bad candles', async () => {
    const store = new StateStore({ memoryOnly: true });
    const marketFeed = new MarketFeedStore();
    const gold = buildInstrument('GOLD', 0.1);
    store.state.instruments = [gold];
    const acc = store.state.accounts.find((a) => a.environment === 'DEMO')!;
    acc.connected = true;
    acc.balance = 10_000;
    acc.equity = 10_000;
    acc.availableMargin = 10_000;

    const mockAdapter = {
      hasActiveSession: vi.fn().mockReturnValue(true),
      getCurrentAccountId: vi.fn().mockReturnValue(acc.accountId),
    } as unknown as CapitalComAdapter;

    const riskOms = new RiskAndOmsEngine(store, marketFeed, mockAdapter, new AuthorizationService(store));

    const nowMs = Date.now();
    // 1. Stale broker source timestamp (60s old) even though ingestedAt is NOW!
    const staleIngest = marketFeed.applyStreamingTickChecked(
      'DEMO',
      gold.instrumentId,
      {
        brokerEpic: 'GOLD',
        bid: 2500,
        ask: 2500.5,
        timestamp: new Date(nowMs - 60_000).toISOString(),
      },
      { maxSourceAgeMs: 15_000, nowMs }
    );
    expect(staleIngest.accepted).toBe(false);
    expect(staleIngest.reason).toBe('STALE_SOURCE_TIMESTAMP');
    expect(staleIngest.quote.quality).toBe('STALE');
    expect(staleIngest.quote.networkLatencyMs).toBeGreaterThanOrEqual(59_000);

    // Risk Preflight MUST reject stale source quote
    const preflightStale = await riskOms.evaluatePreflight({
      environment: 'DEMO',
      accountId: acc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'MANUAL',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 0.5,
      stopLoss: 2490,
    });
    expect(preflightStale.decision).toBe('REJECT');
    expect(preflightStale.checks.some((c) => c.code === 'QUOTE_STALE_OR_UNKNOWN' && c.status === 'FAIL')).toBe(true);

    // 2. Valid fresh quote accepted
    const validTick = marketFeed.applyStreamingTickChecked(
      'DEMO',
      gold.instrumentId,
      {
        brokerEpic: 'GOLD',
        bid: 2501,
        ask: 2501.5,
        timestamp: new Date(nowMs - 500).toISOString(),
      },
      { maxSourceAgeMs: 15_000, nowMs }
    );
    expect(validTick.accepted).toBe(true);
    expect(validTick.quote.quality).toBe('VALID');

    // 3. Out-of-order tick (older source timestamp than previous valid tick) rejected
    const oosTick = marketFeed.applyStreamingTickChecked(
      'DEMO',
      gold.instrumentId,
      {
        brokerEpic: 'GOLD',
        bid: 2499,
        ask: 2499.5,
        timestamp: new Date(nowMs - 2_000).toISOString(),
      },
      { maxSourceAgeMs: 15_000, nowMs }
    );
    expect(oosTick.accepted).toBe(false);
    expect(oosTick.reason).toBe('OUT_OF_ORDER_TICK');
    expect(marketFeed.getQuote('DEMO', 'GOLD')!.bid).toBe(2501); // Preserved prior valid quote

    // 4. Invalid Bid/Ask (bid >= ask) rejected
    const badSpread = marketFeed.applyStreamingTickChecked(
      'DEMO',
      gold.instrumentId,
      {
        brokerEpic: 'GOLD',
        bid: 2505,
        ask: 2504,
        timestamp: new Date(nowMs).toISOString(),
      },
      { maxSourceAgeMs: 15_000, nowMs }
    );
    expect(badSpread.accepted).toBe(false);
    expect(badSpread.reason).toBe('INVALID_BID_ASK');

    // 5. Abnormal single-tick spike (> 12%) flagged GAP
    const spikeTick = marketFeed.applyStreamingTickChecked(
      'DEMO',
      gold.instrumentId,
      {
        brokerEpic: 'GOLD',
        bid: 3100,
        ask: 3101,
        timestamp: new Date(nowMs + 100).toISOString(),
      },
      { maxSourceAgeMs: 15_000, nowMs: nowMs + 100 }
    );
    expect(spikeTick.accepted).toBe(false);
    expect(spikeTick.reason).toBe('ABNORMAL_PRICE_MOVEMENT');
    expect(spikeTick.quote.quality).toBe('GAP');

    // 6. WebSocket disconnect -> REST fallback -> Reconnect health telemetry
    marketFeed.recordRestFallback('DEMO');
    marketFeed.recordStreamReconnect('DEMO');
    const healthFallback = marketFeed.getHealthStatus('DEMO', 15_000, false);
    expect(healthFallback.restFallbackActive).toBe(true);
    expect(healthFallback.reconnectCount).toBe(1);
    expect(healthFallback.rejectedOutOfOrderCount).toBe(1);
    expect(healthFallback.rejectedInvalidBidAskCount).toBe(1);
    expect(healthFallback.abnormalMoveCount).toBe(1);

    // 7. Candle validation filters malformed/inverted/NaN/duplicate bars and trailing forming bar
    const baseMs = Date.UTC(2026, 4, 1, 10, 0, 0);
    const res = validateCandles(
      [
        makeBar(baseMs + 300_000, 102, 104, 101, 103), // out-of-order (t=1 before t=0)
        makeBar(baseMs, 100, 102, 99, 101), // t=0
        makeBar(baseMs + 600_000, 103, 101, 102, 104), // malformed high < close -> dropped
        makeBar(baseMs + 900_000, 104, 106, 103, 105), // forming bar (age < 5m)
      ],
      {
        resolution: 'MINUTE_5',
        excludeFormingBar: true,
        nowMs: baseMs + 950_000,
      }
    );
    expect(res.droppedCount).toBe(1);
    expect(res.outOfOrderCount).toBe(1);
    expect(res.formingBarExcluded).toBe(true);
    expect(res.validCandles).toHaveLength(2);
    expect(res.validCandles[0].timestamp).toBe(new Date(baseMs).toISOString());
    expect(res.validCandles[1].timestamp).toBe(new Date(baseMs + 300_000).toISOString());
  });
});
