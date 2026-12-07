import type { Instrument, LeverageMarginConfig, MarketQuote } from './types.ts';

/**
 * Resolves live FX conversion factor from an instrument's quote currency
 * into the active Capital.com account settlement currency using real broker quotes.
 */
export function getQuoteToAccountRate(
  quoteCurrency: string,
  accountCurrency: string,
  quotes: Record<string, MarketQuote>
): number {
  const from = (quoteCurrency || 'USD').toUpperCase();
  const to = (accountCurrency || 'USD').toUpperCase();
  if (from === to) return 1;

  const midOf = (epic: string): number | null => {
    const q = quotes[epic];
    if (!q || !Number.isFinite(q.bid) || !Number.isFinite(q.ask) || q.bid <= 0 || q.ask <= 0) {
      return null;
    }
    return (q.bid + q.ask) / 2;
  };

  const direct = midOf(`${from}${to}`);
  if (direct && direct > 0) return direct;

  const inverse = midOf(`${to}${from}`);
  if (inverse && inverse > 0) return 1 / inverse;

  // Cross via USD when neither direct nor inverse pair is directly quoted
  const toUsd = (ccy: string): number | null => {
    if (ccy === 'USD') return 1;
    const d = midOf(`${ccy}USD`);
    if (d && d > 0) return d;
    const inv = midOf(`USD${ccy}`);
    if (inv && inv > 0) return 1 / inv;
    return null;
  };

  const fromInUsd = toUsd(from);
  const acctInUsd = toUsd(to);
  if (fromInUsd && acctInUsd && acctInUsd > 0) {
    return fromInUsd / acctInUsd;
  }

  return 1;
}

export function stepDecimals(step: number): number {
  const s = step.toString();
  if (s.includes('e-')) {
    const exp = Number(s.split('e-')[1]);
    return Number.isFinite(exp) ? Math.min(8, exp) : 4;
  }
  return s.includes('.') ? Math.min(8, s.split('.')[1].length) : 0;
}

export function floorToDealStep(rawSize: number, stepInput: number, maxDealSize: number): number {
  if (!Number.isFinite(rawSize) || rawSize <= 0) return 0;
  const step = Math.max(0.000001, stepInput || 0.01);
  const dec = stepDecimals(step);
  const floored = Math.floor(rawSize / step + 1e-9) * step;
  const clamped = Math.min(maxDealSize || Infinity, floored);
  return Math.max(0, Number(clamped.toFixed(dec)));
}

export function resolveInstrumentLeverage(
  inst: Pick<Instrument, 'spec'>,
  leverageCfg?: LeverageMarginConfig | null
): {
  brokerLeverageMax: number;
  brokerMarginFactor: number;
  policyLeverageCap: number;
  effectiveLeverage: number;
  effectiveMarginFactor: number;
} {
  const brokerMarginPct = Math.max(0.01, inst.spec.marginFactorPct || 0.5);
  const brokerLeverageMax =
    inst.spec.leverageMax && inst.spec.leverageMax > 0
      ? inst.spec.leverageMax
      : Number((100 / brokerMarginPct).toFixed(2));
  const brokerMarginFactor = brokerMarginPct / 100;

  const policyLeverageCap = Math.max(1, Number(leverageCfg?.preferredLeverageCap || 200));
  const respectBrokerMax = leverageCfg?.respectBrokerMaxLeverage !== false;
  const effectiveLeverage = respectBrokerMax
    ? Number(Math.min(policyLeverageCap, brokerLeverageMax).toFixed(2))
    : Number(policyLeverageCap.toFixed(2));
  const policyMarginFactor = 1 / Math.max(1, effectiveLeverage);
  const effectiveMarginFactor = respectBrokerMax
    ? Math.max(brokerMarginFactor, policyMarginFactor)
    : policyMarginFactor;

  return {
    brokerLeverageMax,
    brokerMarginFactor,
    policyLeverageCap,
    effectiveLeverage,
    effectiveMarginFactor,
  };
}

export interface FixedFractionalSizingResult {
  requestedRiskPct: number;
  maxRiskCash: number;
  stopDistance: number;
  quoteToAccountRate: number;
  riskPerUnitCash: number;
  rawSize: number;
  flooredSize: number;
  belowMinDealSize: boolean;
  minDealSize: number;
  actualWorstCaseRiskCash: number;
  actualWorstCaseRiskPct: number;
  initialMarginCash: number;
  effectiveLeverage: number;
  withinAvailableMargin: boolean;
}

/**
 * Computes fixed-fractional risk position size using decimal-safe arithmetic.
 * Never rounds a risk-limited quantity upward to meet broker minDealSize.
 */
export function computeFixedFractionalSizing(params: {
  equity: number;
  availableMargin: number;
  riskPct: number;
  entryPrice: number;
  stopPrice: number;
  instrument: Pick<Instrument, 'spec' | 'quoteCurrency'>;
  accountCurrency: string;
  quotes: Record<string, MarketQuote>;
  leverageMargin?: LeverageMarginConfig | null;
  includeSpreadCost?: boolean;
  spreadPrice?: number;
}): FixedFractionalSizingResult {
  const equity = Math.max(0, params.equity);
  const riskPct = Math.max(0, params.riskPct);
  const maxRiskCash = Math.round((equity * (riskPct / 100) + Number.EPSILON) * 100) / 100;
  const stopDistance = Math.abs(params.entryPrice - params.stopPrice);
  const contractSize = Math.max(0.000001, params.instrument.spec.contractSize || 1);
  const fx = getQuoteToAccountRate(
    params.instrument.quoteCurrency || 'USD',
    params.accountCurrency || 'USD',
    params.quotes
  );
  const spreadAllowancePerUnit =
    params.includeSpreadCost && (params.spreadPrice ?? 0) > 0
      ? (params.spreadPrice ?? 0) * contractSize * fx
      : 0;
  const riskPerUnitCash = stopDistance * contractSize * fx + spreadAllowancePerUnit;
  const rawSize = riskPerUnitCash > 0 ? maxRiskCash / riskPerUnitCash : 0;
  const step = Math.max(
    0.000001,
    params.instrument.spec.sizeIncrement || params.instrument.spec.minDealSize || 0.01
  );
  const minDealSize = Math.max(0.000001, params.instrument.spec.minDealSize || 0.01);
  const flooredSize = floorToDealStep(rawSize, step, params.instrument.spec.maxDealSize);
  const belowMinDealSize = flooredSize < minDealSize;

  const lev = resolveInstrumentLeverage(params.instrument, params.leverageMargin);
  const notional = params.entryPrice * flooredSize * contractSize * fx;
  const initialMarginCash =
    Math.round((notional * lev.effectiveMarginFactor + Number.EPSILON) * 100) / 100;
  const actualWorstCaseRiskCash =
    Math.round((flooredSize * riskPerUnitCash + Number.EPSILON) * 100) / 100;
  const actualWorstCaseRiskPct =
    equity > 0 ? Math.round(((actualWorstCaseRiskCash / equity) * 100 + Number.EPSILON) * 1000) / 1000 : 0;

  return {
    requestedRiskPct: riskPct,
    maxRiskCash,
    stopDistance,
    quoteToAccountRate: fx,
    riskPerUnitCash,
    rawSize,
    flooredSize,
    belowMinDealSize,
    minDealSize,
    actualWorstCaseRiskCash,
    actualWorstCaseRiskPct,
    initialMarginCash,
    effectiveLeverage: lev.effectiveLeverage,
    withinAvailableMargin: initialMarginCash <= params.availableMargin,
  };
}

