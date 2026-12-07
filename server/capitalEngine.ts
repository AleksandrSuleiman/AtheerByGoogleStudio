import crypto from 'crypto';
import { getQuoteToAccountRate, resolveInstrumentLeverage } from './sizingAndFx.ts';
import type { PersistedState } from './store.ts';
import { computePortfolioRiskAnalytics } from './strategies.ts';
import type {
  AccountCapitalIntelligence,
  AdaptiveCapitalAllocationAdvice,
  BrokerEnvironment,
  Candle,
  DailyPerformanceRecord,
  FinancialCashFlowType,
  FinancialLedgerEntry,
  Instrument,
  InstrumentPerformanceAttribution,
  MarketQuote,
  OrderDirection,
  Position,
  SmallAccountInstrumentFeasibility,
  StrategyPerformanceAttribution,
} from './types.ts';

export function roundMoney(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

export function roundPrecise(val: number, decimals = 6): number {
  if (!Number.isFinite(val)) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round((val + Number.EPSILON) * factor) / factor;
}

/**
 * Authoritative financial accounting for a completed trade or partial leg:
 * P&L_gross = s * (P_exit - P_entry) * Q * M * FX
 * where s = +1 (BUY) / -1 (SELL), Q = executedQty, M = contractMultiplier, FX = quote-to-account conversion.
 * P&L_net = P&L_gross - |commission| - |financingCost|
 */
export function computeCompletedPositionPnl(params: {
  direction: OrderDirection;
  entryPrice: number;
  exitPrice: number;
  executedQty: number;
  contractMultiplier: number;
  quoteToAccountRate: number;
  commission?: number;
  financingCost?: number;
}): { grossPnl: number; netPnl: number; feesAndFinancing: number } {
  const s = params.direction === 'BUY' ? 1 : -1;
  const grossRaw =
    s *
    (params.exitPrice - params.entryPrice) *
    params.executedQty *
    Math.max(0.000001, params.contractMultiplier || 1) *
    Math.max(0.000001, params.quoteToAccountRate || 1);
  const fees = Math.abs(params.commission ?? 0) + Math.abs(params.financingCost ?? 0);
  const grossPnl = roundMoney(grossRaw);
  const netPnl = roundMoney(grossRaw - fees);
  return {
    grossPnl,
    netPnl,
    feesAndFinancing: roundMoney(fees),
  };
}

export function formatDateKeyInTimezone(isoOrDate: string | Date, timeZone = 'UTC'): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) {
    return new Date().toISOString().slice(0, 10);
  }
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

function getMonthKey(dateKey: string): string {
  return dateKey.slice(0, 7);
}

function getQuarterKey(dateKey: string): string {
  const year = dateKey.slice(0, 4);
  const month = Number(dateKey.slice(5, 7)) || 1;
  const q = Math.floor((month - 1) / 3) + 1;
  return `${year}-Q${q}`;
}

export function recordLedgerEntryIdempotent(
  state: PersistedState,
  entry: Omit<FinancialLedgerEntry, 'entryId' | 'dedupeKey'>
): { inserted: boolean; entry: FinancialLedgerEntry } {
  if (!Array.isArray(state.financialLedger)) {
    state.financialLedger = [];
  }
  const dedupeKey = `${entry.environment}:${entry.brokerDealId}:${entry.cashFlowType}`;
  const existing = state.financialLedger.find((e) => e.dedupeKey === dedupeKey);
  if (existing) {
    return { inserted: false, entry: existing };
  }
  const full: FinancialLedgerEntry = {
    entryId: `led-${crypto.randomBytes(5).toString('hex')}`,
    dedupeKey,
    ...entry,
    realizedPnl: roundMoney(entry.realizedPnl),
    feesAndFinancing: roundMoney(entry.feesAndFinancing),
  };
  state.financialLedger.unshift(full);
  if (state.financialLedger.length > 2000) {
    state.financialLedger.length = 2000;
  }
  return { inserted: true, entry: full };
}

export interface BrokerTransactionInput {
  reference: string;
  dealId: string;
  instrumentName: string;
  transactionType: string;
  value: number;
  size: number;
  currency: string;
  dateUtc: string;
  note: string;
}

/**
 * Synchronizes idempotent financial ledger entries from confirmed partial closes,
 * closed positions (net of already-recorded partial closes), and broker /history/transactions
 * without ever double-counting or altering authoritative broker balances.
 */
export function syncLedgerFromStateAndBrokerTransactions(
  state: PersistedState,
  environment: BrokerEnvironment,
  accountId: string,
  brokerTransactions: BrokerTransactionInput[] = []
): number {
  const nowIso = new Date().toISOString();
  let insertedCount = 0;

  // 1. Confirmed partial-close operations contribute strictly their own realized leg
  for (const op of state.positionOperations ?? []) {
    if (
      op.environment !== environment ||
      op.operationType !== 'PARTIAL_CLOSE' ||
      op.status !== 'CONFIRMED' ||
      typeof op.realizedPnl !== 'number'
    ) {
      continue;
    }
    const pos = state.positions.find(
      (p) => p.positionId === op.positionId || p.dealId === op.dealId
    );
    const dealKey = op.dealReference || op.operationId;
    const res = recordLedgerEntryIdempotent(state, {
      brokerDealId: dealKey,
      orderId: op.operationId,
      accountId: op.accountId,
      environment,
      instrument: pos?.brokerEpic ?? op.dealId,
      executedQty: op.executedSize ?? op.requestedSize ?? 0,
      executionPrice: op.executedPrice ?? null,
      realizedPnl: op.realizedPnl,
      feesAndFinancing: 0,
      cashFlowType: 'PARTIAL_CLOSE_PNL',
      origin: pos?.origin === 'STRATEGY' ? 'STRATEGY' : 'MANUAL',
      strategyId: pos?.strategyId ?? null,
      executionTimestamp: op.updatedAt || op.createdAt,
      reconciliationTimestamp: nowIso,
      accountingStatus: 'BROKER_CONFIRMED',
      note: `Partial close of ${pos?.brokerEpic ?? op.dealId} (${op.executedSize ?? 0} units)`,
    });
    if (res.inserted) insertedCount++;
  }

  // 2. Closed positions record final remaining leg P&L = total realizedPnl - already recorded realizedPartialPnl
  for (const pos of state.positions) {
    if (pos.environment !== environment || pos.status !== 'CLOSED') continue;
    const finalLegPnl = roundMoney((pos.realizedPnl ?? 0) - (pos.realizedPartialPnl ?? 0));
    const res = recordLedgerEntryIdempotent(state, {
      brokerDealId: pos.dealId,
      orderId: pos.positionId,
      accountId: pos.accountId,
      environment,
      instrument: pos.brokerEpic,
      executedQty: pos.size,
      executionPrice: pos.closePrice ?? null,
      realizedPnl: finalLegPnl,
      feesAndFinancing: roundMoney(Math.abs(pos.financingCost ?? 0)),
      cashFlowType: 'TRADE_PNL',
      origin: pos.origin === 'STRATEGY' ? 'STRATEGY' : 'MANUAL',
      strategyId: pos.strategyId ?? null,
      executionTimestamp: pos.closedAt || pos.lastReconciledAt,
      reconciliationTimestamp: nowIso,
      accountingStatus: 'RECONCILED_FROM_POSITION',
      note: `Closed ${pos.direction} ${pos.size} ${pos.brokerEpic} @ ${pos.closePrice ?? 'N/A'}`,
    });
    if (res.inserted) insertedCount++;
  }

  // 3. Authoritative Capital.com /history/transactions events (deposits, withdrawals, overnight fees, commissions)
  for (const tx of brokerTransactions) {
    const typeUpper = tx.transactionType.toUpperCase();
    let cashFlowType: FinancialCashFlowType | null = null;
    if (typeUpper.includes('DEPOSIT')) cashFlowType = 'DEPOSIT';
    else if (typeUpper.includes('WITHDRAW')) cashFlowType = 'WITHDRAWAL';
    else if (typeUpper.includes('COMMISSION')) cashFlowType = 'COMMISSION';
    else if (typeUpper.includes('SWAP') || typeUpper.includes('FINANC') || typeUpper.includes('OVERNIGHT')) {
      cashFlowType = 'OVERNIGHT_FINANCING';
    }
    // Note: broker TRADE rows matching an existing closed dealId should not double-count our reconciled leg
    else if (typeUpper.includes('TRADE')) {
      const alreadyTracked = (state.financialLedger ?? []).some(
        (e) =>
          e.environment === environment &&
          (e.brokerDealId === tx.dealId || e.brokerDealId === tx.reference) &&
          (e.cashFlowType === 'TRADE_PNL' || e.cashFlowType === 'PARTIAL_CLOSE_PNL')
      );
      if (!alreadyTracked) {
        cashFlowType = 'TRADE_PNL';
      }
    }
    if (!cashFlowType) continue;

    const dealKey = tx.reference || tx.dealId;
    const isFee = cashFlowType === 'COMMISSION' || cashFlowType === 'OVERNIGHT_FINANCING';
    const res = recordLedgerEntryIdempotent(state, {
      brokerDealId: dealKey,
      orderId: tx.dealId || null,
      accountId,
      environment,
      instrument: tx.instrumentName || 'ACCOUNT',
      executedQty: tx.size || 0,
      executionPrice: null,
      realizedPnl: cashFlowType === 'WITHDRAWAL' ? -Math.abs(tx.value) : tx.value,
      feesAndFinancing: isFee ? Math.abs(tx.value) : 0,
      cashFlowType,
      origin: 'BROKER_EXTERNAL',
      strategyId: null,
      executionTimestamp: tx.dateUtc,
      reconciliationTimestamp: nowIso,
      accountingStatus: 'BROKER_CONFIRMED',
      note: tx.note || `${tx.transactionType} (${tx.currency})`,
    });
    if (res.inserted) insertedCount++;
  }

  return insertedCount;
}

export function trackIntradayEquityPoint(
  state: PersistedState,
  environment: BrokerEnvironment,
  accountId: string,
  equity: number,
  timeZone = 'UTC'
): void {
  if (!Number.isFinite(equity) || equity <= 0) return;
  if (!state.dailyEquityTrackers) state.dailyEquityTrackers = {};
  const todayKey = formatDateKeyInTimezone(new Date(), timeZone);
  const trackerKey = `${environment}:${accountId}:${todayKey}`;
  const prev = state.dailyEquityTrackers[trackerKey];
  if (!prev) {
    state.dailyEquityTrackers[trackerKey] = {
      dateKey: todayKey,
      openingEquity: roundMoney(equity),
      highestEquityToday: roundMoney(equity),
      endingEquity: roundMoney(equity),
    };
  } else {
    prev.highestEquityToday = roundMoney(Math.max(prev.highestEquityToday, equity));
    prev.endingEquity = roundMoney(equity);
  }
}

export function evaluateSmallAccountConstraints(params: {
  instruments: Instrument[];
  quotes: Record<string, { bid: number; ask: number } | undefined>;
  availableMargin: number;
  accountCurrency: string;
  leverageMargin: PersistedState['leverageMargin'];
}): SmallAccountInstrumentFeasibility[] {
  const results: SmallAccountInstrumentFeasibility[] = [];
  for (const inst of params.instruments.slice(0, 25)) {
    const q = params.quotes[inst.brokerEpic];
    const price = q ? q.ask : 0;
    const minDeal = Math.max(0.0001, inst.spec.minDealSize || 0.1);
    const inc = Math.max(0.0001, inst.spec.sizeIncrement || minDeal);
    const supportsFractional = minDeal < 1 || inc < 1;
    const lev = resolveInstrumentLeverage(inst, params.leverageMargin);
    const fx = getQuoteToAccountRate(inst.quoteCurrency || 'USD', params.accountCurrency || 'USD', params.quotes as never);
    const contractSize = Math.max(0.0001, inst.spec.contractSize || 1);

    const minNotional = price * minDeal * contractSize * fx;
    const minMarginRequired = roundMoney(minNotional * lev.effectiveMarginFactor);
    const recStopDist = price > 0 ? roundPrecise(price * Math.max(inst.spec.minStopDistancePct || 0.05, 0.4) / 100, 4) : 0;
    const minRiskLoss = roundMoney(recStopDist * minDeal * contractSize * fx);
    const minAccountCapitalRequired = roundMoney(Math.max(minMarginRequired * 1.25, minMarginRequired + minRiskLoss));
    const feasibleForAvailableMargin = price > 0 && params.availableMargin >= minMarginRequired;

    let reason = '';
    if (price <= 0) {
      reason = `${inst.brokerEpic}: awaiting live broker price to compute margin requirement`;
    } else if (feasibleForAvailableMargin) {
      reason = `Feasible at min ${minDeal} units (~$${minMarginRequired.toFixed(2)} initial margin @ ${lev.effectiveLeverage}x)`;
    } else {
      reason = `Unavailable for $${params.availableMargin.toFixed(2)} capital: Capital.com min size ${minDeal} requires ~$${minMarginRequired.toFixed(2)} initial margin (minimum ~${minAccountCapitalRequired.toFixed(2)} USD recommended; never rounds risk size up)`;
    }

    results.push({
      epic: inst.brokerEpic,
      displayName: inst.displayName,
      minDealSize: minDeal,
      sizeIncrement: inc,
      supportsFractional,
      effectiveLeverage: lev.effectiveLeverage,
      executablePrice: price,
      minMarginRequired,
      recommendedStopDistance: recStopDist,
      minRiskAt1UnitOrMinDeal: minRiskLoss,
      minAccountCapitalRequired,
      feasibleForAvailableMargin,
      reason,
    });
  }
  return results;
}

export function computeAdaptiveCapitalAllocation(params: {
  equity: number;
  availableFunds: number;
  usedMargin: number;
  currentDrawdownPct: number;
  dailyLossPct: number;
  dailyLossCapPct: number;
  baseRiskPerTradePct: number;
  openCount: number;
}): AdaptiveCapitalAllocationAdvice {
  const equity = Math.max(0, params.equity);
  const marginUtilPct = equity > 0 ? (params.usedMargin / equity) * 100 : 0;
  const marginHeadroomPct = roundMoney(Math.max(0, 100 - marginUtilPct));
  const dailyLossUsedRatio =
    params.dailyLossCapPct > 0 ? params.dailyLossPct / params.dailyLossCapPct : 0;

  let posture: AdaptiveCapitalAllocationAdvice['posture'] = 'BALANCED_COMPOUNDING';
  let recommendedAction: AdaptiveCapitalAllocationAdvice['recommendedAction'] =
    'DEPLOY_NEW_OPPORTUNITY';
  let riskCeiling = params.baseRiskPerTradePct;
  let rationale = '';

  if (equity <= 0 || params.availableFunds <= 0) {
    posture = 'PRESERVE_CASH';
    recommendedAction = 'REMAIN_IN_CASH';
    riskCeiling = 0;
    rationale = 'No deployable funds available; remain in cash and await verified broker equity.';
  } else if (dailyLossUsedRatio >= 0.75 || params.currentDrawdownPct >= 6 || marginUtilPct >= 65) {
    posture = 'PRESERVE_CASH';
    recommendedAction = params.openCount > 0 ? 'REDUCE_EXPOSURE' : 'REMAIN_IN_CASH';
    riskCeiling = roundPrecise(Math.min(params.baseRiskPerTradePct * 0.35, params.baseRiskPerTradePct), 2);
    rationale = `Drawdown (${params.currentDrawdownPct.toFixed(2)}%), daily loss ratio (${(dailyLossUsedRatio * 100).toFixed(0)}%), or margin utilization (${marginUtilPct.toFixed(1)}%) requires defensive cash preservation.`;
  } else if (params.currentDrawdownPct >= 2.5 || marginUtilPct >= 40) {
    posture = 'DEFENSIVE_THROTTLE';
    recommendedAction = 'MAINTAIN_EXISTING';
    riskCeiling = roundPrecise(Math.min(params.baseRiskPerTradePct * 0.65, params.baseRiskPerTradePct), 2);
    rationale = `Moderate drawdown (${params.currentDrawdownPct.toFixed(2)}%) or margin load (${marginUtilPct.toFixed(1)}%); throttle per-trade risk ceiling to ${riskCeiling}% and prioritize position supervision.`;
  } else if (params.currentDrawdownPct < 1.0 && marginUtilPct < 25 && params.availableFunds > 0) {
    posture = 'EXPAND_WITHIN_CEILING';
    recommendedAction = 'DEPLOY_NEW_OPPORTUNITY';
    // Strictly capped by policy ceiling (Rule: compounding never breaks explicit policy risk cap!)
    riskCeiling = params.baseRiskPerTradePct;
    rationale = `Healthy equity near peak (${params.currentDrawdownPct.toFixed(2)}% DD) with ${marginHeadroomPct.toFixed(1)}% margin headroom; allow compounding up to explicit ${riskCeiling}% policy ceiling on verified setups.`;
  } else {
    posture = 'BALANCED_COMPOUNDING';
    recommendedAction = 'DEPLOY_NEW_OPPORTUNITY';
    riskCeiling = params.baseRiskPerTradePct;
    rationale = `Balanced risk utilization (${marginUtilPct.toFixed(1)}% margin used); continue compounding strictly inside ${riskCeiling}% per-trade ceiling.`;
  }

  return {
    posture,
    recommendedAction,
    effectiveRiskPerTradeCeilingPct: riskCeiling,
    deployableCapital: roundMoney(params.availableFunds),
    marginHeadroomPct,
    rationale,
  };
}

/**
 * Computes full Account, Daily, Cumulative (with Time-Weighted Return across external deposits/withdrawals),
 * Attribution (Instrument / Strategy / Manual vs Automated), Capital Growth History,
 * Adaptive Capital Allocation, and Honest Small-Account Feasibility.
 */
export function computeAccountCapitalIntelligence(
  state: PersistedState,
  environment: BrokerEnvironment,
  liveQuotes: Record<string, { bid: number; ask: number } | undefined> = {},
  now = new Date(),
  candlesByEpic: Record<string, Candle[]> = {}
): AccountCapitalIntelligence {
  const acc = state.accounts.find((a) => a.environment === environment);
  const reportingTimezone = state.preferences?.timezone || 'UTC';
  const todayDateKey = formatDateKeyInTimezone(now, reportingTimezone);
  const currentMonthKey = getMonthKey(todayDateKey);
  const currentQuarterKey = getQuarterKey(todayDateKey);

  const accountId = acc?.accountId ?? `${environment.toLowerCase()}-account`;
  const accountCurrency = acc?.currency ?? 'USD';
  const balance = roundMoney(acc?.balance ?? 0);
  const equity = roundMoney(acc?.equity ?? 0);
  const availableFunds = roundMoney(acc?.availableMargin ?? 0);
  const usedMargin = roundMoney(Math.max(0, acc?.usedMargin ?? equity - availableFunds));
  const freeMargin = availableFunds;
  const marginUtilizationPct = equity > 0 ? roundMoney((usedMargin / equity) * 100) : 0;

  const openPositions = state.positions.filter(
    (p) => p.environment === environment && p.status !== 'CLOSED'
  );
  const unrealizedPnl = roundMoney(openPositions.reduce((s, p) => s + (p.unrealizedPnl || 0), 0));
  const openExposureNotional = roundMoney(
    openPositions.reduce((s, p) => {
      const mark = p.direction === 'BUY' ? p.currentBid || p.entryPrice : p.currentAsk || p.entryPrice;
      const inst = state.instruments.find((i) => i.brokerEpic === p.brokerEpic);
      const mult = inst?.spec.contractSize ?? 1;
      return s + mark * p.size * mult;
    }, 0)
  );

  // Filter ledger entries for this environment
  const ledger = (state.financialLedger ?? []).filter((e) => e.environment === environment);
  const tradeEvents = ledger.filter(
    (e) => e.cashFlowType === 'TRADE_PNL' || e.cashFlowType === 'PARTIAL_CLOSE_PNL'
  );
  const commissionEvents = ledger.filter((e) => e.cashFlowType === 'COMMISSION');
  const financingEvents = ledger.filter((e) => e.cashFlowType === 'OVERNIGHT_FINANCING');
  const depositEvents = ledger.filter((e) => e.cashFlowType === 'DEPOSIT');
  const withdrawalEvents = ledger.filter((e) => e.cashFlowType === 'WITHDRAWAL');

  const dayMap = new Map<string, DailyPerformanceRecord>();
  const ensureDay = (dateKey: string): DailyPerformanceRecord => {
    let rec = dayMap.get(dateKey);
    if (!rec) {
      rec = {
        dateKey,
        startingEquity: 0,
        endingEquity: 0,
        peakEquityIntraday: 0,
        intradayDrawdownPct: 0,
        externalCashFlows: 0,
        realizedProfit: 0,
        realizedLoss: 0,
        netRealizedPnl: 0,
        commissions: 0,
        financingFees: 0,
        dailyReturnPct: 0,
        tradesOpened: 0,
        tradesClosed: 0,
        winningCloses: 0,
        losingCloses: 0,
      };
      dayMap.set(dateKey, rec);
    }
    return rec;
  };

  for (const pos of state.positions) {
    if (pos.environment !== environment) continue;
    const openedKey = formatDateKeyInTimezone(pos.openedAt, reportingTimezone);
    ensureDay(openedKey).tradesOpened += 1;
  }

  for (const ev of tradeEvents) {
    const k = formatDateKeyInTimezone(ev.executionTimestamp, reportingTimezone);
    const rec = ensureDay(k);
    if (ev.realizedPnl >= 0) {
      rec.realizedProfit = roundMoney(rec.realizedProfit + ev.realizedPnl);
      rec.winningCloses += 1;
    } else {
      rec.realizedLoss = roundMoney(rec.realizedLoss + ev.realizedPnl);
      rec.losingCloses += 1;
    }
    rec.netRealizedPnl = roundMoney(rec.netRealizedPnl + ev.realizedPnl);
    rec.tradesClosed += 1;
    if (ev.feesAndFinancing > 0) {
      rec.financingFees = roundMoney(rec.financingFees + ev.feesAndFinancing);
    }
  }
  for (const ev of commissionEvents) {
    const k = formatDateKeyInTimezone(ev.executionTimestamp, reportingTimezone);
    const rec = ensureDay(k);
    rec.commissions = roundMoney(rec.commissions + Math.abs(ev.realizedPnl));
  }
  for (const ev of financingEvents) {
    const k = formatDateKeyInTimezone(ev.executionTimestamp, reportingTimezone);
    const rec = ensureDay(k);
    rec.financingFees = roundMoney(rec.financingFees + Math.abs(ev.realizedPnl));
  }
  for (const ev of depositEvents) {
    const k = formatDateKeyInTimezone(ev.executionTimestamp, reportingTimezone);
    ensureDay(k).externalCashFlows = roundMoney(
      ensureDay(k).externalCashFlows + Math.abs(ev.realizedPnl)
    );
  }
  for (const ev of withdrawalEvents) {
    const k = formatDateKeyInTimezone(ev.executionTimestamp, reportingTimezone);
    ensureDay(k).externalCashFlows = roundMoney(
      ensureDay(k).externalCashFlows - Math.abs(ev.realizedPnl)
    );
  }

  ensureDay(todayDateKey);
  const sortedKeys = Array.from(dayMap.keys()).sort();

  const totalNetRealizedAll = roundMoney(tradeEvents.reduce((s, e) => s + e.realizedPnl, 0));
  const totalCommissionsAll = roundMoney(commissionEvents.reduce((s, e) => s + Math.abs(e.realizedPnl), 0));
  const totalFinancingAll = roundMoney(
    financingEvents.reduce((s, e) => s + Math.abs(e.realizedPnl), 0)
  );
  const totalDeposits = roundMoney(depositEvents.reduce((s, e) => s + Math.abs(e.realizedPnl), 0));
  const totalWithdrawals = roundMoney(
    withdrawalEvents.reduce((s, e) => s + Math.abs(e.realizedPnl), 0)
  );
  const netExternalCashFlows = roundMoney(totalDeposits - totalWithdrawals);

  // Reconstruct initial pre-ledger capital when broker deposits weren't explicitly logged separately:
  // Ending equity = InitialCapital + NetExternalCashFlows + NetTradingProfit + Unrealized - StandaloneFees
  const standaloneFees = totalCommissionsAll + totalFinancingAll;
  const inferredInitialCapital = roundMoney(
    Math.max(0, equity - netExternalCashFlows - totalNetRealizedAll - unrealizedPnl + standaloneFees)
  );

  // Walk chronologically to compute daily equity curve & Time-Weighted Return (TWR) across cashflows
  let runningEquity = inferredInitialCapital;
  let runningPeak = runningEquity;
  let historicalMaxDrawdownPct = 0;
  let twrFactor = 1.0;

  for (const k of sortedKeys) {
    const rec = dayMap.get(k)!;
    const isToday = k === todayDateKey;
    const tracker = state.dailyEquityTrackers?.[`${environment}:${accountId}:${k}`];
    rec.startingEquity = roundMoney(runningEquity);
    const dayCosts = rec.commissions + rec.financingFees;
    const dayUnrealized = isToday ? unrealizedPnl : 0;
    const computedEnd = roundMoney(
      runningEquity + rec.externalCashFlows + rec.netRealizedPnl + dayUnrealized - dayCosts
    );
    rec.endingEquity = isToday && equity > 0 ? equity : computedEnd;

    // Sub-period TWR: exclude external cash flow from trading return!
    const capitalBaseForReturn = rec.startingEquity + Math.max(0, rec.externalCashFlows);
    const tradingGain = rec.endingEquity - rec.startingEquity - rec.externalCashFlows;
    if (capitalBaseForReturn > 0) {
      const subRet = tradingGain / capitalBaseForReturn;
      rec.dailyReturnPct = roundMoney(subRet * 100);
      twrFactor *= 1 + subRet;
    } else {
      rec.dailyReturnPct = 0;
    }

    rec.peakEquityIntraday = roundMoney(
      Math.max(
        rec.startingEquity,
        rec.endingEquity,
        tracker?.highestEquityToday ?? rec.endingEquity
      )
    );
    rec.intradayDrawdownPct =
      rec.peakEquityIntraday > 0
        ? roundMoney(Math.max(0, ((rec.peakEquityIntraday - rec.endingEquity) / rec.peakEquityIntraday) * 100))
        : 0;

    runningEquity = rec.endingEquity;
    runningPeak = Math.max(runningPeak, rec.peakEquityIntraday);
    const ddPct = runningPeak > 0 ? ((runningPeak - runningEquity) / runningPeak) * 100 : 0;
    historicalMaxDrawdownPct = Math.max(historicalMaxDrawdownPct, ddPct);
  }

  const todayRec = dayMap.get(todayDateKey)!;
  const peakEquity = roundMoney(Math.max(acc?.peakEquity ?? 0, runningPeak, equity, todayRec.peakEquityIntraday));
  const currentDrawdownCash = roundMoney(Math.max(0, peakEquity - equity));
  const currentDrawdownPct = peakEquity > 0 ? roundMoney((currentDrawdownCash / peakEquity) * 100) : 0;

  // Monthly & quarterly rollups
  const monthRecs = sortedKeys.filter((k) => getMonthKey(k) === currentMonthKey).map((k) => dayMap.get(k)!);
  const quarterRecs = sortedKeys.filter((k) => getQuarterKey(k) === currentQuarterKey).map((k) => dayMap.get(k)!);
  const monthlyNetRealizedPnl = roundMoney(monthRecs.reduce((s, r) => s + r.netRealizedPnl, 0));
  const quarterlyNetRealizedPnl = roundMoney(quarterRecs.reduce((s, r) => s + r.netRealizedPnl, 0));
  const monthStartEq = monthRecs[0]?.startingEquity || equity || 1;
  const quarterStartEq = quarterRecs[0]?.startingEquity || equity || 1;

  const totalRealizedProfit = roundMoney(
    tradeEvents.filter((e) => e.realizedPnl >= 0).reduce((s, e) => s + e.realizedPnl, 0)
  );
  const totalRealizedLoss = roundMoney(
    tradeEvents.filter((e) => e.realizedPnl < 0).reduce((s, e) => s + e.realizedPnl, 0)
  );
  const totalNetRealizedPnl = roundMoney(totalNetRealizedAll - standaloneFees);
  const netAccountPerformance = roundMoney(totalNetRealizedPnl + unrealizedPnl);

  const capitalBase = inferredInitialCapital + totalDeposits;
  const cumulativeReturnPct =
    capitalBase > 0 ? roundMoney((netAccountPerformance / capitalBase) * 100) : 0;
  const timeWeightedReturnPct = roundMoney((twrFactor - 1) * 100);

  // Attribution by Instrument, Strategy, and Manual vs Automated
  const instAttrMap = new Map<string, InstrumentPerformanceAttribution>();
  const stratAttrMap = new Map<string, StrategyPerformanceAttribution>();
  const manualAttr: StrategyPerformanceAttribution = {
    strategyKey: 'MANUAL',
    category: 'MANUAL',
    trades: 0,
    wins: 0,
    winRatePct: 0,
    netRealizedPnl: 0,
    openUnrealizedPnl: 0,
  };
  const autoAttr: StrategyPerformanceAttribution = {
    strategyKey: 'AUTOMATED',
    category: 'AUTOMATED',
    trades: 0,
    wins: 0,
    winRatePct: 0,
    netRealizedPnl: 0,
    openUnrealizedPnl: 0,
  };

  for (const ev of tradeEvents) {
    const ia = instAttrMap.get(ev.instrument) ?? {
      instrument: ev.instrument,
      trades: 0,
      wins: 0,
      losses: 0,
      grossRealizedPnl: 0,
      feesAndFinancing: 0,
      netRealizedPnl: 0,
      openUnrealizedPnl: 0,
    };
    ia.trades += 1;
    if (ev.realizedPnl >= 0) ia.wins += 1;
    else ia.losses += 1;
    ia.feesAndFinancing = roundMoney(ia.feesAndFinancing + ev.feesAndFinancing);
    ia.grossRealizedPnl = roundMoney(ia.grossRealizedPnl + ev.realizedPnl + ev.feesAndFinancing);
    ia.netRealizedPnl = roundMoney(ia.netRealizedPnl + ev.realizedPnl);
    instAttrMap.set(ev.instrument, ia);

    const isAuto = ev.origin === 'STRATEGY' || ev.origin === 'ATIE_AUTONOMOUS';
    const stratKey = isAuto ? ev.strategyId || ev.origin : 'MANUAL_TRADING';
    const sa = stratAttrMap.get(stratKey) ?? {
      strategyKey: stratKey,
      category: isAuto ? 'AUTOMATED' : 'MANUAL',
      trades: 0,
      wins: 0,
      winRatePct: 0,
      netRealizedPnl: 0,
      openUnrealizedPnl: 0,
    };
    sa.trades += 1;
    if (ev.realizedPnl >= 0) sa.wins += 1;
    sa.netRealizedPnl = roundMoney(sa.netRealizedPnl + ev.realizedPnl);
    sa.winRatePct = sa.trades > 0 ? roundMoney((sa.wins / sa.trades) * 100) : 0;
    stratAttrMap.set(stratKey, sa);

    const bucket = isAuto ? autoAttr : manualAttr;
    bucket.trades += 1;
    if (ev.realizedPnl >= 0) bucket.wins += 1;
    bucket.netRealizedPnl = roundMoney(bucket.netRealizedPnl + ev.realizedPnl);
    bucket.winRatePct = bucket.trades > 0 ? roundMoney((bucket.wins / bucket.trades) * 100) : 0;
  }

  for (const pos of openPositions) {
    const ia = instAttrMap.get(pos.brokerEpic) ?? {
      instrument: pos.brokerEpic,
      trades: 0,
      wins: 0,
      losses: 0,
      grossRealizedPnl: 0,
      feesAndFinancing: 0,
      netRealizedPnl: 0,
      openUnrealizedPnl: 0,
    };
    ia.openUnrealizedPnl = roundMoney(ia.openUnrealizedPnl + pos.unrealizedPnl);
    instAttrMap.set(pos.brokerEpic, ia);

    const isAuto = pos.origin === 'STRATEGY';
    const bucket = isAuto ? autoAttr : manualAttr;
    bucket.openUnrealizedPnl = roundMoney(bucket.openUnrealizedPnl + pos.unrealizedPnl);
  }

  const dailyLossPct = todayRec.dailyReturnPct < 0 ? Math.abs(todayRec.dailyReturnPct) : 0;
  const dailyProfitPct = todayRec.dailyReturnPct > 0 ? todayRec.dailyReturnPct : 0;

  const allocationAdvice = computeAdaptiveCapitalAllocation({
    equity,
    availableFunds,
    usedMargin,
    currentDrawdownPct,
    dailyLossPct,
    dailyLossCapPct: state.riskPolicy[environment].dailyLossCapPct,
    baseRiskPerTradePct: state.riskPolicy[environment].maxRiskPerTradePct,
    openCount: openPositions.length,
  });

  // Evaluate small-account feasibility for watched / universe / core instruments
  const selectedEpics = new Set(state.automatedTradingUniverse?.[environment]?.epics ?? []);
  const relevantInstruments = state.instruments.filter(
    (i) => i.inWatchlist || selectedEpics.has(i.brokerEpic)
  );
  const feasibleTargets = relevantInstruments.length > 0 ? relevantInstruments : state.instruments.slice(0, 10);
  const quotesByEpic: Record<string, { bid: number; ask: number } | undefined> = { ...liveQuotes };
  for (const p of openPositions) {
    if (!quotesByEpic[p.brokerEpic]) {
      quotesByEpic[p.brokerEpic] = { bid: p.currentBid, ask: p.currentAsk };
    }
  }
  const smallAccountFeasibility = evaluateSmallAccountConstraints({
    instruments: feasibleTargets,
    quotes: quotesByEpic,
    availableMargin: availableFunds,
    accountCurrency,
    leverageMargin: state.leverageMargin,
  });

  const portfolioRisk = computePortfolioRiskAnalytics({
    environment,
    positions: state.positions,
    instruments: state.instruments,
    candlesByEpic,
    quotes: liveQuotes as Record<string, MarketQuote>,
    accountCurrency,
  });

  return {
    computedAt: now.toISOString(),
    environment,
    accountId,
    accountCurrency,
    reportingTimezone,
    todayDateKey,
    balance,
    equity,
    availableFunds,
    usedMargin,
    freeMargin,
    marginUtilizationPct,
    openExposureNotional,
    totalRealizedPnl: totalNetRealizedPnl,
    unrealizedPnl,
    netAccountPerformance,
    peakEquity,
    currentDrawdownCash,
    currentDrawdownPct,
    daily: {
      realizedProfit: todayRec.realizedProfit,
      realizedLoss: todayRec.realizedLoss,
      netRealizedPnl: todayRec.netRealizedPnl,
      unrealizedPnl,
      commissions: todayRec.commissions,
      financingFees: todayRec.financingFees,
      otherCosts: roundMoney(todayRec.commissions + todayRec.financingFees),
      dailyProfitPct,
      dailyLossPct,
      highestEquityToday: todayRec.peakEquityIntraday,
      intradayDrawdownPct: todayRec.intradayDrawdownPct,
      positionsOpened: todayRec.tradesOpened,
      positionsClosed: todayRec.tradesClosed,
      winningCloses: todayRec.winningCloses,
      losingCloses: todayRec.losingCloses,
    },
    cumulative: {
      totalRealizedProfit,
      totalRealizedLoss,
      totalNetRealizedPnl,
      totalDeposits,
      totalWithdrawals,
      netExternalCashFlows,
      cumulativeReturnPct,
      timeWeightedReturnPct,
      historicalMaxDrawdownPct: roundMoney(historicalMaxDrawdownPct),
      monthlyNetRealizedPnl,
      monthlyReturnPct: roundMoney((monthlyNetRealizedPnl / Math.max(1, monthStartEq)) * 100),
      quarterlyNetRealizedPnl,
      quarterlyReturnPct: roundMoney((quarterlyNetRealizedPnl / Math.max(1, quarterStartEq)) * 100),
    },
    byInstrument: Array.from(instAttrMap.values()).sort(
      (a, b) => Math.abs(b.netRealizedPnl) - Math.abs(a.netRealizedPnl)
    ),
    byStrategy: Array.from(stratAttrMap.values()),
    byOrigin: {
      manual: manualAttr,
      automated: autoAttr,
    },
    growthHistory: sortedKeys.map((k) => dayMap.get(k)!),
    allocationAdvice,
    smallAccountFeasibility,
    portfolioRisk,
  };
}
