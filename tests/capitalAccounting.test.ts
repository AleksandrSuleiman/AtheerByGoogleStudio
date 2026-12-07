import { describe, expect, it } from 'vitest';
import {
  computeAccountCapitalIntelligence,
  computeAdaptiveCapitalAllocation,
  computeCompletedPositionPnl,
  evaluateSmallAccountConstraints,
  syncLedgerFromStateAndBrokerTransactions,
} from '../server/capitalEngine.ts';
import { getQuoteToAccountRate } from '../server/sizingAndFx.ts';
import { StateStore } from '../server/store.ts';
import type { Instrument, MarketQuote } from '../server/types.ts';

function buildInstrument(epic: string, minDealSize: number, quoteCurrency = 'USD'): Instrument {
  return {
    instrumentId: `CAP-${epic}`,
    provider: 'CAPITAL_COM',
    brokerEpic: epic,
    displayName: epic,
    normalizedSymbol: epic,
    assetClass: quoteCurrency === 'USD' ? 'COMMODITY' : 'INDEX',
    underlyingKind: 'CFD',
    contractType: 'CFD',
    marketRegion: 'Global',
    baseCurrency: epic.slice(0, 3),
    quoteCurrency,
    marketStatus: 'TRADEABLE',
    accountEligibility: 'ELIGIBLE',
    eligibilityReason: 'Verified dealing rules',
    inWatchlist: true,
    spec: {
      specVersion: 'v1',
      tickSize: 0.01,
      lotSize: 1,
      contractSize: 1,
      minDealSize,
      maxDealSize: 500,
      sizeIncrement: minDealSize,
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

describe('Phase 3: Capital Intelligence, Idempotent Ledger, TWR & Small-Account Honesty', () => {
  it('computes authoritative trade gross/net P&L with FX conversions accurately', () => {
    // 0.5 units BUY GOLD from 2500 -> 2540 (+40 * 0.5 * 1 * 1 = +20.00), minus $1.20 financing = +18.80
    const goldBuy = computeCompletedPositionPnl({
      direction: 'BUY',
      entryPrice: 2500,
      exitPrice: 2540,
      executedQty: 0.5,
      contractMultiplier: 1,
      quoteToAccountRate: 1,
      financingCost: 1.2,
    });
    expect(goldBuy.grossPnl).toBe(20);
    expect(goldBuy.netPnl).toBe(18.8);

    // Multi-currency FX conversion: DE40 quoted in EUR on USD account with EURUSD=1.10 mid
    const quotes: Record<string, MarketQuote> = {
      EURUSD: {
        quoteId: 'q-eurusd',
        instrumentId: 'CAP-EURUSD',
        brokerEpic: 'EURUSD',
        bid: 1.0999,
        ask: 1.1001,
        spread: 0.0002,
        changePct24h: 0,
        high24h: 1.11,
        low24h: 1.09,
        source: 'CAPITAL_DEMO',
        quality: 'VALID',
        volumeSemantics: 'VOLUME_UNCLASSIFIED',
        lastTradedVolume: 100,
        timestamp: new Date().toISOString(),
        ingestedAt: new Date().toISOString(),
      },
    };
    const eurToUsd = getQuoteToAccountRate('EUR', 'USD', quotes);
    expect(eurToUsd).toBeCloseTo(1.1, 4);

    const sellFx = computeCompletedPositionPnl({
      direction: 'SELL',
      entryPrice: 18000,
      exitPrice: 17950,
      executedQty: 1,
      contractMultiplier: 1,
      quoteToAccountRate: eurToUsd,
      commission: 2,
    });
    expect(sellFx.grossPnl).toBe(55);
    expect(sellFx.netPnl).toBe(53);
  });

  it('records partial closes, full closes, financing, and deposits idempotently without double-counting', () => {
    const store = new StateStore({ memoryOnly: true });
    const acc = store.state.accounts.find((a) => a.environment === 'DEMO')!;
    acc.balance = 2550; // Suppose $1000 deposit earlier + $1550 external/prior capital -> broker authoritative
    acc.equity = 2550;
    acc.availableMargin = 2550;
    acc.peakEquity = 2550;

    const day1 = new Date(Date.now() - 86_400_000).toISOString();
    const today = new Date().toISOString();

    // Confirmed partial close (+$60) and subsequent closed remaining leg (+$40) -> total position $100
    store.state.positionOperations = [
      {
        operationId: 'op-pc-1',
        positionId: 'POS-1',
        dealId: 'DEAL-1',
        environment: 'DEMO',
        accountId: acc.accountId,
        operationType: 'PARTIAL_CLOSE',
        requestedSize: 0.5,
        executedSize: 0.5,
        executedPrice: 2560,
        realizedPnl: 60,
        dealReference: 'REF-PC-1',
        status: 'CONFIRMED',
        reason: 'Partial take profit',
        actor: 'PositionSupervisionEngine',
        createdAt: today,
        updatedAt: today,
      },
    ];
    store.state.positions = [
      {
        positionId: 'POS-1',
        dealId: 'DEAL-1',
        environment: 'DEMO',
        accountId: acc.accountId,
        instrumentId: 'CAP-GOLD',
        brokerEpic: 'GOLD',
        direction: 'BUY',
        size: 0.5,
        initialSize: 1.0,
        entryPrice: 2440,
        currentBid: 2520,
        currentAsk: 2520.5,
        stopLoss: 2490,
        takeProfit: 2600,
        marginUsed: 0,
        unrealizedPnl: 0,
        realizedPartialPnl: 60,
        partialCloseCount: 1,
        financingCost: 0,
        origin: 'STRATEGY',
        strategyId: 'ATIE-AUTO',
        openedAt: today,
        lastReconciledAt: today,
        status: 'CLOSED',
        closePrice: 2520,
        realizedPnl: 100, // 60 partial + 40 final leg
        closedAt: today,
      },
      {
        positionId: 'POS-2',
        dealId: 'DEAL-2',
        environment: 'DEMO',
        accountId: acc.accountId,
        instrumentId: 'CAP-OIL_CRUDE',
        brokerEpic: 'OIL_CRUDE',
        direction: 'SELL',
        size: 1.0,
        entryPrice: 75,
        currentBid: 77,
        currentAsk: 77.05,
        stopLoss: 77,
        takeProfit: 71,
        marginUsed: 0,
        unrealizedPnl: 0,
        financingCost: 0,
        origin: 'MANUAL',
        strategyId: null,
        openedAt: today,
        lastReconciledAt: today,
        status: 'CLOSED',
        closePrice: 77,
        realizedPnl: -20, // Losing closed leg today
        closedAt: today,
      },
    ];

    const brokerTxs = [
      {
        reference: 'TX-DEP-1',
        dealId: 'TX-DEP-1',
        instrumentName: '',
        transactionType: 'DEPOSIT',
        value: 1000,
        size: 0,
        currency: 'USD',
        dateUtc: day1,
        note: 'Owner deposit',
      },
      {
        reference: 'TX-FEE-1',
        dealId: 'TX-FEE-1',
        instrumentName: 'GOLD',
        transactionType: 'SWAP',
        value: -5,
        size: 0,
        currency: 'USD',
        dateUtc: today,
        note: 'Overnight funding',
      },
    ];

    const inserted1 = syncLedgerFromStateAndBrokerTransactions(store.state, 'DEMO', acc.accountId, brokerTxs);
    const inserted2 = syncLedgerFromStateAndBrokerTransactions(store.state, 'DEMO', acc.accountId, brokerTxs);

    expect(inserted1).toBe(5); // partial + closed final + losing closed + deposit + swap
    expect(inserted2).toBe(0); // Strictly idempotent on re-sync!

    const intel = computeAccountCapitalIntelligence(store.state, 'DEMO');
    expect(intel.daily.realizedProfit).toBe(100); // 60 + 40 (no double count!)
    expect(intel.daily.realizedLoss).toBe(-20);
    expect(intel.daily.netRealizedPnl).toBe(80);
    expect(intel.daily.financingFees).toBe(5);
    expect(intel.cumulative.totalDeposits).toBe(1000);
    // TWR must NOT treat $1000 deposit as trading profit
    expect(intel.cumulative.totalNetRealizedPnl).toBe(75); // 100 - 20 - 5
    expect(intel.byOrigin.automated.netRealizedPnl).toBe(100);
    expect(intel.byOrigin.manual.netRealizedPnl).toBe(-20);
    // Broker authoritative balance was never altered by local re-adding
    expect(acc.balance).toBe(2550);
  });

  it('honestly reports $1 small-account constraints without fabricating fractional capabilities or rounding risk up', () => {
    const gold = buildInstrument('GOLD', 0.1);
    const eurusd = buildInstrument('EURUSD', 0.01);
    const quotes = {
      GOLD: { bid: 2500, ask: 2500.5 },
      EURUSD: { bid: 1.1, ask: 1.1002 },
    };

    const feasibility = evaluateSmallAccountConstraints({
      instruments: [gold, eurusd],
      quotes,
      availableMargin: 1.0, // $1 account!
      accountCurrency: 'USD',
      leverageMargin: {
        revision: 1,
        preferredLeverageCap: 200,
        respectBrokerMaxLeverage: true,
        marginCallWarningPct: 120,
        autoReduceMarginBufferPct: 140,
      },
    });

    const goldCheck = feasibility.find((f) => f.epic === 'GOLD')!;
    // 0.1 GOLD @ $2500.50 / 200x = $1.25 margin > $1.00 available! Must be honest false!
    expect(goldCheck.minMarginRequired).toBe(1.25);
    expect(goldCheck.feasibleForAvailableMargin).toBe(false);
    expect(goldCheck.reason).toContain('Unavailable for $1.00 capital');

    const eurCheck = feasibility.find((f) => f.epic === 'EURUSD')!;
    // 0.01 EURUSD @ 1.1002 / 200x = $0.01 margin <= $1.00 available
    expect(eurCheck.feasibleForAvailableMargin).toBe(true);

    // Compounding ceiling rule: never exceed explicit policy ceiling!
    const advice = computeAdaptiveCapitalAllocation({
      equity: 1000,
      availableFunds: 950,
      usedMargin: 50,
      currentDrawdownPct: 0.2,
      dailyLossPct: 0,
      dailyLossCapPct: 3.0,
      baseRiskPerTradePct: 1.0,
      openCount: 0,
    });
    expect(advice.effectiveRiskPerTradeCeilingPct).toBeLessThanOrEqual(1.0);
  });
});
