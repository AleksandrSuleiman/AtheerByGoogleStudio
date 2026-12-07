import { describe, expect, it, vi } from 'vitest';
import { AuthorizationService } from '../server/authorizationService.ts';
import type { CapitalComAdapter } from '../server/capitalAdapter.ts';
import { ExecutionOrchestrator } from '../server/executionOrchestrator.ts';
import { MarketFeedStore } from '../server/marketFeed.ts';
import { PositionSupervisionEngine } from '../server/positionManager.ts';
import { RiskAndOmsEngine } from '../server/riskAndOms.ts';
import {
  ensureAutomatedTradingUniverse,
  getAuthorizedAutomatedEpics,
  isEpicAuthorizedForAutomatedEntry,
  StateStore,
} from '../server/store.ts';
import type { Candle, Instrument, Position } from '../server/types.ts';

function buildInstrument(epic: string, name: string, assetClass: Instrument['assetClass'], price: number): Instrument {
  return {
    instrumentId: `CAP-${epic}`,
    provider: 'CAPITAL_COM',
    brokerEpic: epic,
    displayName: name,
    normalizedSymbol: epic,
    assetClass,
    underlyingKind: 'CFD',
    contractType: 'CFD',
    marketRegion: 'Global',
    baseCurrency: epic.slice(0, 3),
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

function setupUniverseHarness() {
  const store = new StateStore({ memoryOnly: true });
  const marketFeed = new MarketFeedStore();

  const gold = buildInstrument('GOLD', 'Gold', 'COMMODITY', 2500);
  const oil = buildInstrument('OIL_CRUDE', 'WTI Crude Oil', 'COMMODITY', 75);
  const eurusd = buildInstrument('EURUSD', 'EUR/USD', 'CURRENCY', 1.1);
  store.state.instruments = [gold, oil, eurusd];

  for (const env of ['DEMO', 'LIVE'] as const) {
    const acc = store.state.accounts.find((a) => a.environment === env)!;
    acc.connected = true;
    acc.balance = 10_000;
    acc.equity = 10_000;
    acc.availableMargin = 10_000;
    acc.usedMargin = 0;
    acc.peakEquity = 10_000;
    if (env === 'LIVE') acc.liveArmed = true;

    const addQ = (inst: Instrument, bid: number, spread: number) => {
      marketFeed.upsertQuote(env, {
        quoteId: `q-${env}-${inst.brokerEpic}`,
        instrumentId: inst.instrumentId,
        brokerEpic: inst.brokerEpic,
        bid,
        ask: Number((bid + spread).toFixed(4)),
        spread,
        changePct24h: 0.2,
        high24h: bid + 5,
        low24h: bid - 5,
        source: env === 'LIVE' ? 'CAPITAL_LIVE' : 'CAPITAL_DEMO',
        quality: 'VALID',
        volumeSemantics: 'VOLUME_UNCLASSIFIED',
        lastTradedVolume: 500,
        timestamp: new Date().toISOString(),
        ingestedAt: new Date().toISOString(),
      });
    };
    addQ(gold, 2500, 0.5);
    addQ(oil, 75, 0.05);
    addQ(eurusd, 1.1, 0.0002);
  }

  const submitOrderSpy = vi.fn().mockResolvedValue({ dealReference: 'REF-UNIV-1' });
  const amendSpy = vi.fn().mockResolvedValue({ dealReference: 'REF-AMEND-1' });
  const mockAdapter = {
    hasActiveSession: vi.fn().mockReturnValue(true),
    getCurrentAccountId: vi.fn((env: 'DEMO' | 'LIVE') => store.state.accounts.find((a) => a.environment === env)!.accountId),
    fetchAccounts: vi.fn(async (env: 'DEMO' | 'LIVE') => {
      const a = store.state.accounts.find((acc) => acc.environment === env)!;
      return [{
        accountId: a.accountId,
        accountName: a.accountName,
        currency: 'USD',
        balance: a.balance,
        deposit: a.balance,
        profitLoss: 0,
        available: a.availableMargin,
        preferred: true,
      }];
    }),
    fetchPositions: vi.fn().mockResolvedValue({ positions: [], quotes: [] }),
    fetchWorkingOrders: vi.fn().mockResolvedValue({ orders: [], quotes: [] }),
    fetchMarketDetail: vi.fn(async (env: 'DEMO' | 'LIVE', epic: string) => ({
      instrument: store.state.instruments.find((i) => i.brokerEpic === epic)!,
      quote: marketFeed.getQuote(env, epic) ?? null,
    })),
    submitOrder: submitOrderSpy,
    amendPosition: amendSpy,
    getConfirmation: vi.fn().mockResolvedValue({
      dealReference: 'REF-UNIV-1',
      dealId: 'DEAL-UNIV-1',
      dealStatus: 'ACCEPTED',
      status: 'OPEN',
      level: 2500.5,
      size: 0.2,
      affectedDeals: [{ dealId: 'DEAL-UNIV-1', status: 'OPENED' }],
    }),
  } as unknown as CapitalComAdapter;

  const authService = new AuthorizationService(store);
  const riskOms = new RiskAndOmsEngine(store, marketFeed, mockAdapter, authService);
  const orchestrator = new ExecutionOrchestrator(store, riskOms);
  const supervision = new PositionSupervisionEngine(store, marketFeed, riskOms, authService);

  return {
    store,
    marketFeed,
    gold,
    oil,
    eurusd,
    mockAdapter,
    submitOrderSpy,
    amendSpy,
    riskOms,
    orchestrator,
    supervision,
  };
}

describe('Phase 2: Owner-Defined Automated Trading Universe & Isolation', () => {
  it('enforces fail-closed default: empty automated trading universe permits zero automated entries', async () => {
    const { store, orchestrator, gold, oil, submitOrderSpy } = setupUniverseHarness();
    const demoAcc = store.state.accounts.find((a) => a.environment === 'DEMO')!;

    expect(getAuthorizedAutomatedEpics(store.state, 'DEMO')).toEqual([]);
    expect(getAuthorizedAutomatedEpics(store.state, 'LIVE')).toEqual([]);

    const atieAttempt = await orchestrator.submitIntent({
      environment: 'DEMO',
      accountId: demoAcc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'ATIE_AUTONOMOUS',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 0.2,
      stopLoss: 2490,
      takeProfit: 2525,
      actor: 'ATIE-AUTO',
    });
    expect(atieAttempt.approved).toBe(false);
    expect(atieAttempt.rejectedReasons.some((r) => r.includes('empty'))).toBe(true);

    const stratAttempt = await orchestrator.submitIntent({
      environment: 'DEMO',
      accountId: demoAcc.accountId,
      instrumentId: oil.instrumentId,
      origin: 'STRATEGY',
      strategyId: 'ATP-STRAT-OIL-VOL',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 0.5,
      stopLoss: 72,
      takeProfit: 80,
      actor: 'ATP-STRAT-OIL-VOL',
    });
    expect(stratAttempt.approved).toBe(false);
    expect(submitOrderSpy).not.toHaveBeenCalled();
  });

  it('allows only selected GOLD and OIL_CRUDE automated entries while blocking unselected EURUSD', async () => {
    const { store, orchestrator, gold, oil, eurusd, submitOrderSpy } = setupUniverseHarness();
    const demoAcc = store.state.accounts.find((a) => a.environment === 'DEMO')!;

    const universe = ensureAutomatedTradingUniverse(store.state);
    universe.DEMO.epics = ['GOLD', 'OIL_CRUDE'];

    expect(getAuthorizedAutomatedEpics(store.state, 'DEMO')).toEqual(['GOLD', 'OIL_CRUDE']);
    expect(isEpicAuthorizedForAutomatedEntry(store.state, 'DEMO', 'GOLD').allowed).toBe(true);
    expect(isEpicAuthorizedForAutomatedEntry(store.state, 'DEMO', 'OIL_CRUDE').allowed).toBe(true);
    expect(isEpicAuthorizedForAutomatedEntry(store.state, 'DEMO', 'EURUSD').allowed).toBe(false);

    const goldRes = await orchestrator.submitIntent({
      environment: 'DEMO',
      accountId: demoAcc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'ATIE_AUTONOMOUS',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 0.2,
      stopLoss: 2490,
      takeProfit: 2525,
      actor: 'ATIE-AUTO',
    });
    expect(goldRes.approved).toBe(true);

    const oilRes = await orchestrator.submitIntent({
      environment: 'DEMO',
      accountId: demoAcc.accountId,
      instrumentId: oil.instrumentId,
      origin: 'STRATEGY',
      strategyId: 'ATP-STRAT-OIL-VOL',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 0.5,
      stopLoss: 72,
      takeProfit: 80,
      actor: 'ATP-STRAT-OIL-VOL',
    });
    expect(oilRes.approved).toBe(true);

    const eurRes = await orchestrator.submitIntent({
      environment: 'DEMO',
      accountId: demoAcc.accountId,
      instrumentId: eurusd.instrumentId,
      origin: 'STRATEGY',
      strategyId: 'ATP-STRAT-GOLD-MR',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 1.0,
      stopLoss: 1.09,
      takeProfit: 1.12,
      actor: 'ATP-STRAT-GOLD-MR',
    });
    expect(eurRes.approved).toBe(false);
    expect(eurRes.rejectedReasons.some((r) => r.includes('not in the owner'))).toBe(true);
    expect(submitOrderSpy).toHaveBeenCalledTimes(2);
  });

  it('maintains DEMO vs LIVE universe isolation and preserves manual trading on non-universe instruments', async () => {
    const { store, orchestrator, gold, eurusd, submitOrderSpy } = setupUniverseHarness();
    const demoAcc = store.state.accounts.find((a) => a.environment === 'DEMO')!;
    const liveAcc = store.state.accounts.find((a) => a.environment === 'LIVE')!;

    // Owner authorizes GOLD only in DEMO, leaving LIVE empty
    const universe = ensureAutomatedTradingUniverse(store.state);
    universe.DEMO.epics = ['GOLD'];
    universe.LIVE.epics = [];

    expect(getAuthorizedAutomatedEpics(store.state, 'DEMO')).toEqual(['GOLD']);
    expect(getAuthorizedAutomatedEpics(store.state, 'LIVE')).toEqual([]);

    const liveAtie = await orchestrator.submitIntent({
      environment: 'LIVE',
      accountId: liveAcc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'ATIE_AUTONOMOUS',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 0.2,
      stopLoss: 2490,
      takeProfit: 2525,
      actor: 'ATIE-AUTO',
    });
    expect(liveAtie.approved).toBe(false);

    // Manual trading on EURUSD remains available even though EURUSD is not in DEMO automated universe
    const manualEur = await orchestrator.submitIntent({
      environment: 'DEMO',
      accountId: demoAcc.accountId,
      instrumentId: eurusd.instrumentId,
      origin: 'MANUAL',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 1.0,
      stopLoss: 1.09,
      takeProfit: 1.12,
      actor: 'Owner',
    });
    expect(manualEur.approved).toBe(true);
    expect(submitOrderSpy).toHaveBeenCalledTimes(1);
  });

  it('preserves active position supervision after removing or pausing an instrument in the automated universe', async () => {
    const { store, marketFeed, gold, mockAdapter, amendSpy, riskOms, supervision } = setupUniverseHarness();
    const demoAcc = store.state.accounts.find((a) => a.environment === 'DEMO')!;

    // Authorize GOLD -> open position -> then remove GOLD from automated universe & pause universe
    const universe = ensureAutomatedTradingUniverse(store.state);
    universe.DEMO.epics = ['GOLD'];

    const pos: Position = {
      positionId: 'POS-UNIV-1',
      dealId: 'DEAL-UNIV-KEEP',
      environment: 'DEMO',
      accountId: demoAcc.accountId,
      instrumentId: gold.instrumentId,
      brokerEpic: 'GOLD',
      direction: 'BUY',
      size: 1.0,
      initialSize: 1.0,
      entryPrice: 2500,
      currentBid: 2525,
      currentAsk: 2525.5,
      stopLoss: 2480,
      takeProfit: 2560,
      marginUsed: 12.5,
      unrealizedPnl: 25,
      financingCost: 0,
      origin: 'STRATEGY',
      strategyId: 'ATP-STRAT-GOLD-TREND',
      openedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
      lastReconciledAt: new Date().toISOString(),
      status: 'OPEN',
    };
    store.state.positions.push(pos);

    // Provide healthy upward candles + quote for breakeven move
    const candles: Candle[] = Array.from({ length: 20 }, (_, i) => ({
      timestamp: new Date(Date.now() - (20 - i) * 15 * 60_000).toISOString(),
      openBid: 2498 + i * 1.2,
      highBid: 2500 + i * 1.2,
      lowBid: 2497 + i * 1.2,
      closeBid: 2499 + i * 1.2,
      openAsk: 2498.5 + i * 1.2,
      highAsk: 2500.5 + i * 1.2,
      lowAsk: 2497.5 + i * 1.2,
      closeAsk: 2499.5 + i * 1.2,
      lastTradedVolume: 400,
      volumeSemantics: 'VOLUME_UNCLASSIFIED',
      source: 'CAPITAL_DEMO',
    }));
    marketFeed.setCandles('DEMO', 'GOLD', 'MINUTE_15', candles);
    marketFeed.upsertQuote('DEMO', {
      quoteId: 'q-gold-move',
      instrumentId: gold.instrumentId,
      brokerEpic: 'GOLD',
      bid: 2525,
      ask: 2525.5,
      spread: 0.5,
      changePct24h: 1.0,
      high24h: 2530,
      low24h: 2495,
      source: 'CAPITAL_DEMO',
      quality: 'VALID',
      volumeSemantics: 'VOLUME_UNCLASSIFIED',
      lastTradedVolume: 500,
      timestamp: new Date().toISOString(),
      ingestedAt: new Date().toISOString(),
    });
    (mockAdapter.fetchPositions as ReturnType<typeof vi.fn>).mockResolvedValue({
      positions: [pos],
      quotes: [],
    });

    // Now remove GOLD from automated entry universe completely
    universe.DEMO.epics = [];

    // New automated entry on GOLD must fail preflight
    const newEntry = await riskOms.evaluatePreflight({
      environment: 'DEMO',
      accountId: demoAcc.accountId,
      instrumentId: gold.instrumentId,
      origin: 'STRATEGY',
      direction: 'BUY',
      orderType: 'MARKET',
      requestedSize: 0.2,
      stopLoss: 2510,
    });
    expect(newEntry.decision).toBe('REJECT');

    // Existing open GOLD position must STILL be actively supervised and protected!
    const events = await supervision.runSupervisionSweep('DEMO', true);
    expect(events).toHaveLength(1);
    expect(events[0].executed).toBe(true);
    expect(events[0].newStopLoss!).toBeGreaterThan(2500);
    expect(amendSpy).toHaveBeenCalledTimes(1);
  });
});
