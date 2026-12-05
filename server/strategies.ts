import crypto from 'crypto';
import type {
  BacktestResult,
  BacktestTrade,
  BrokerEnvironment,
  Candle,
  CandleResolution,
  Instrument,
  MarketQuote,
  OrderDirection,
  SignalItem,
  StrategyDefinition,
  StrategyEligibilityResult,
} from './types.ts';

export function computeSMA(values: number[], period: number): (number | null)[] {
  return values.map((_, idx) => {
    if (idx + 1 < period) return null;
    let sum = 0;
    for (let i = idx - period + 1; i <= idx; i++) sum += values[i];
    return sum / period;
  });
}

export function computeEMA(values: number[], period: number): (number | null)[] {
  const result: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < period) return result;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  result[period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    result[i] = prev;
  }
  return result;
}

export function computeATR(candles: Candle[], period: number): (number | null)[] {
  const result: (number | null)[] = new Array(candles.length).fill(null);
  if (candles.length <= period) return result;
  const trs: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (i === 0) {
      trs.push(c.highBid - c.lowBid);
    } else {
      const prevClose = candles[i - 1].closeBid;
      trs.push(
        Math.max(
          c.highBid - c.lowBid,
          Math.abs(c.highBid - prevClose),
          Math.abs(c.lowBid - prevClose)
        )
      );
    }
  }
  let sum = 0;
  for (let i = 0; i < period; i++) sum += trs[i];
  let prevAtr = sum / period;
  result[period - 1] = prevAtr;
  for (let i = period; i < trs.length; i++) {
    prevAtr = (prevAtr * (period - 1) + trs[i]) / period;
    result[i] = prevAtr;
  }
  return result;
}

export function computeStdDev(values: number[], period: number): (number | null)[] {
  const sma = computeSMA(values, period);
  return values.map((_, idx) => {
    const mean = sma[idx];
    if (mean === null || idx + 1 < period) return null;
    let sq = 0;
    for (let i = idx - period + 1; i <= idx; i++) {
      const d = values[i] - mean;
      sq += d * d;
    }
    return Math.sqrt(sq / period);
  });
}

export function computeRSI(values: number[], period = 14): (number | null)[] {
  const result: (number | null)[] = new Array(values.length).fill(null);
  if (values.length <= period || period < 2) return result;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  result[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    result[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return result;
}

function priceDecimals(price: number): number {
  const abs = Math.abs(price);
  return abs < 0.05 ? 7 : abs < 5 ? 5 : abs < 200 ? 2 : 1;
}

export function evaluateStrategyCompatibility(
  strategy: StrategyDefinition,
  instrument: Instrument,
  environment: BrokerEnvironment,
  availableBars: number,
  quote?: MarketQuote
): StrategyEligibilityResult {
  const reasons: string[] = [];
  const manifest = strategy.compatibility;

  if (!manifest.environments.includes(environment)) {
    reasons.push(`Environment ${environment} not declared in strategy manifest`);
  }
  if (!manifest.supportedAssetClasses.includes(instrument.assetClass)) {
    reasons.push(`Asset class ${instrument.assetClass} unsupported by strategy`);
  }
  if (!manifest.supportedContractTypes.includes(instrument.contractType)) {
    reasons.push(`Contract type ${instrument.contractType} unsupported by strategy`);
  }
  if (instrument.accountEligibility !== 'ELIGIBLE') {
    reasons.push(`Instrument eligibility is ${instrument.accountEligibility}: ${instrument.eligibilityReason}`);
  }
  if (instrument.marketStatus !== 'TRADEABLE') {
    reasons.push(`Market status is ${instrument.marketStatus}`);
  }
  if (manifest.requireStopLoss && !instrument.spec.supportsStopLoss) {
    reasons.push('Instrument does not support required Stop-Loss orders');
  }
  if (availableBars < manifest.minimumHistoryBars) {
    reasons.push(`Insufficient history: ${availableBars}/${manifest.minimumHistoryBars} bars`);
  }
  if (!quote || quote.quality !== 'VALID') {
    reasons.push(`Quote data quality is ${quote?.quality ?? 'UNKNOWN'}`);
  }

  const hasUnknown =
    instrument.accountEligibility === 'UNKNOWN' ||
    instrument.marketStatus === 'UNKNOWN' ||
    !quote ||
    quote.quality === 'UNKNOWN';

  return {
    strategyId: strategy.strategyId,
    strategyVersion: strategy.version,
    instrumentId: instrument.instrumentId,
    brokerEpic: instrument.brokerEpic,
    specVersion: instrument.spec.specVersion,
    result: reasons.length === 0 ? 'ELIGIBLE' : hasUnknown ? 'UNKNOWN' : 'INELIGIBLE',
    reasons: reasons.length === 0 ? ['All compatibility and quote gates satisfied'] : reasons,
    evaluatedAt: new Date().toISOString(),
  };
}

export function runDeterministicBacktest(
  strategy: StrategyDefinition,
  instrument: Instrument,
  rawCandles: Candle[],
  resolution: CandleResolution,
  initialCapital = 25_000,
  riskPerTradePct = 1.0
): BacktestResult {
  const candles = [...rawCandles].sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );
  const closes = candles.map((c) => c.closeBid);
  const lookback = Number(strategy.parameters.lookback ?? 20);
  const atrPeriod = Number(strategy.parameters.atrPeriod ?? 14);
  const emaFastP = Number(strategy.parameters.emaFast ?? 20);
  const emaSlowP = Number(strategy.parameters.emaSlow ?? 50);
  const rsiPeriod = Number(strategy.parameters.rsiPeriod ?? 14);
  const rsiBullMin = Number(strategy.parameters.rsiBullMin ?? 52);
  const rsiBearMax = Number(strategy.parameters.rsiBearMax ?? 48);
  const stopMult = Number(strategy.parameters.stopAtrMultiplier ?? 1.8);
  const tpRMult = Number(strategy.parameters.takeProfitRMultiple ?? 2.1);
  const zThreshold = Number(strategy.parameters.zScoreThreshold ?? 1.8);

  const emaFast = computeEMA(closes, emaFastP);
  const emaSlow = computeEMA(closes, emaSlowP);
  const atr = computeATR(candles, atrPeriod);
  const sma = computeSMA(closes, lookback);
  const std = computeStdDev(closes, lookback);
  const rsi = computeRSI(closes, rsiPeriod);

  const splitIndex = Math.floor(candles.length * 0.65);
  let equity = initialCapital;
  let peakEquity = initialCapital;
  let maxDrawdownPct = 0;
  let totalSpreadCost = 0;
  let totalSlippageCost = 0;
  let totalFinancingCost = 0;

  const equityCurve: BacktestResult['equityCurve'] = [];
  const trades: BacktestTrade[] = [];

  let openPos: {
    direction: OrderDirection;
    entryTime: string;
    entryPrice: number;
    stopPrice: number;
    targetPrice: number;
    size: number;
    entryIdx: number;
    split: 'IN_SAMPLE' | 'OUT_OF_SAMPLE';
  } | null = null;

  const startBar = Math.max(lookback, emaSlowP, atrPeriod, rsiPeriod) + 2;

  for (let i = startBar; i < candles.length; i++) {
    const bar = candles[i];
    const prev = candles[i - 1];
    const split: 'IN_SAMPLE' | 'OUT_OF_SAMPLE' = i < splitIndex ? 'IN_SAMPLE' : 'OUT_OF_SAMPLE';
    const curAtr = atr[i - 1] ?? bar.closeBid * 0.005;

    if (openPos) {
      let exitPrice: number | null = null;
      if (openPos.direction === 'BUY') {
        if (bar.lowBid <= openPos.stopPrice) {
          exitPrice = openPos.stopPrice;
        } else if (bar.highBid >= openPos.targetPrice) {
          exitPrice = openPos.targetPrice;
        } else if (
          strategy.category === 'MEAN_REVERSION' &&
          sma[i - 1] !== null &&
          bar.closeBid >= (sma[i - 1] as number)
        ) {
          exitPrice = bar.closeBid;
        }
      } else {
        if (bar.highAsk >= openPos.stopPrice) {
          exitPrice = openPos.stopPrice;
        } else if (bar.lowAsk <= openPos.targetPrice) {
          exitPrice = openPos.targetPrice;
        } else if (
          strategy.category === 'MEAN_REVERSION' &&
          sma[i - 1] !== null &&
          bar.closeAsk <= (sma[i - 1] as number)
        ) {
          exitPrice = bar.closeAsk;
        }
      }

      if (exitPrice !== null || i === candles.length - 1) {
        const finalExit =
          exitPrice ?? (openPos.direction === 'BUY' ? bar.closeBid : bar.closeAsk);
        const rawDiff =
          openPos.direction === 'BUY'
            ? finalExit - openPos.entryPrice
            : openPos.entryPrice - finalExit;
        const grossPnl = rawDiff * openPos.size * instrument.spec.contractSize;
        const spreadCost =
          (bar.closeAsk - bar.closeBid) * openPos.size * instrument.spec.contractSize;
        const slippageCost =
          curAtr * 0.04 * openPos.size * instrument.spec.contractSize;
        const barsHeld = Math.max(1, i - openPos.entryIdx);
        const financingCost =
          Math.abs(openPos.entryPrice * openPos.size * instrument.spec.contractSize) *
          0.00008 *
          (barsHeld / 24);
        const netPnl = grossPnl - slippageCost - financingCost;

        totalSpreadCost += spreadCost;
        totalSlippageCost += slippageCost;
        totalFinancingCost += financingCost;
        equity += netPnl;

        const riskDist = Math.abs(openPos.entryPrice - openPos.stopPrice);
        const rMult = riskDist > 0 ? rawDiff / riskDist : 0;

        trades.push({
          entryTime: openPos.entryTime,
          exitTime: bar.timestamp,
          direction: openPos.direction,
          entryPrice: Number(openPos.entryPrice.toFixed(4)),
          exitPrice: Number(finalExit.toFixed(4)),
          size: openPos.size,
          grossPnl: Number(grossPnl.toFixed(2)),
          spreadAndSlippageCost: Number((spreadCost + slippageCost).toFixed(2)),
          financingCost: Number(financingCost.toFixed(2)),
          netPnl: Number(netPnl.toFixed(2)),
          rMultiple: Number(rMult.toFixed(2)),
          split: openPos.split,
        });
        openPos = null;
      }
    }

    if (!openPos && i < candles.length - 2) {
      let signalDir: OrderDirection | null = null;
      const ef = emaFast[i - 1];
      const es = emaSlow[i - 1];
      const mean = sma[i - 1];
      const sd = std[i - 1];

      if (strategy.category === 'TREND_BREAKOUT' && ef !== null && es !== null) {
        let highest = -Infinity;
        let lowest = Infinity;
        for (let k = i - lookback; k < i - 1; k++) {
          highest = Math.max(highest, candles[k].highBid);
          lowest = Math.min(lowest, candles[k].lowBid);
        }
        if (prev.closeBid > highest && ef > es) signalDir = 'BUY';
        else if (prev.closeBid < lowest && ef < es) signalDir = 'SELL';
      } else if (
        strategy.category === 'MEAN_REVERSION' &&
        mean !== null &&
        sd !== null &&
        sd > 0
      ) {
        const z = (prev.closeBid - mean) / sd;
        if (z < -zThreshold) signalDir = 'BUY';
        else if (z > zThreshold) signalDir = 'SELL';
      } else if (strategy.category === 'VOLATILITY_COMPRESSION' && mean !== null && sd !== null) {
        let prevMaxH = -Infinity;
        let prevMinL = Infinity;
        for (let k = i - lookback; k < i - 1; k++) {
          prevMaxH = Math.max(prevMaxH, candles[k].highBid);
          prevMinL = Math.min(prevMinL, candles[k].lowBid);
        }
        const bw = (4 * sd) / mean;
        if (bw < 0.035 && prev.closeBid > prevMaxH) signalDir = 'BUY';
        else if (bw < 0.035 && prev.closeBid < prevMinL) signalDir = 'SELL';
      } else if (strategy.category === 'MOMENTUM_ADAPTIVE' && ef !== null && es !== null) {
        const curRsi = rsi[i - 1];
        const prevEf = emaFast[i - 2];
        const prevEs = emaSlow[i - 2];
        let highest = -Infinity;
        let lowest = Infinity;
        for (let k = i - lookback; k < i - 1; k++) {
          highest = Math.max(highest, candles[k].highBid);
          lowest = Math.min(lowest, candles[k].lowBid);
        }
        const bullCross = prevEf !== null && prevEs !== null && prevEf <= prevEs && ef > es;
        const bearCross = prevEf !== null && prevEs !== null && prevEf >= prevEs && ef < es;
        if (curRsi !== null) {
          if (ef > es && curRsi >= rsiBullMin && curRsi < 78 && (prev.closeBid > highest || (bullCross && prev.closeBid > ef))) {
            signalDir = 'BUY';
          } else if (ef < es && curRsi <= rsiBearMax && curRsi > 22 && (prev.closeBid < lowest || (bearCross && prev.closeBid < ef))) {
            signalDir = 'SELL';
          }
        }
      }

      if (signalDir) {
        // Side-aware entry: BUY on Ask, SELL on Bid (at next bar open, no look-ahead!)
        const entryPrice = signalDir === 'BUY' ? bar.openAsk : bar.openBid;
        const stopDist = Math.max(curAtr * stopMult, entryPrice * (instrument.spec.minStopDistancePct / 100));
        const stopPrice = signalDir === 'BUY' ? entryPrice - stopDist : entryPrice + stopDist;
        const targetPrice =
          signalDir === 'BUY' ? entryPrice + stopDist * tpRMult : entryPrice - stopDist * tpRMult;

        const riskCash = equity * (riskPerTradePct / 100);
        const riskPerUnit = stopDist * instrument.spec.contractSize;
        const rawSize = riskPerUnit > 0 ? riskCash / riskPerUnit : 0;
        const step = Math.max(0.0001, instrument.spec.sizeIncrement || 0.01);
        const stepStr = step.toString();
        const stepDecimals = stepStr.includes('.') ? Math.min(8, stepStr.split('.')[1].length) : 0;
        const flooredSize = Math.floor(rawSize / step) * step;
        const size = Math.min(
          instrument.spec.maxDealSize,
          Number(flooredSize.toFixed(stepDecimals))
        );

        if (size >= instrument.spec.minDealSize) {
          openPos = {
            direction: signalDir,
            entryTime: bar.timestamp,
            entryPrice,
            stopPrice,
            targetPrice,
            size,
            entryIdx: i,
            split,
          };
        }
      }
    }

    peakEquity = Math.max(peakEquity, equity);
    const dd = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
    maxDrawdownPct = Math.max(maxDrawdownPct, dd);

    if (i % 2 === 0 || i === candles.length - 1) {
      equityCurve.push({
        timestamp: bar.timestamp,
        equity: Number(equity.toFixed(2)),
        split,
      });
    }
  }

  const wins = trades.filter((t) => t.netPnl > 0);
  const losses = trades.filter((t) => t.netPnl <= 0);
  const grossWin = wins.reduce((acc, t) => acc + t.netPnl, 0);
  const grossLoss = Math.abs(losses.reduce((acc, t) => acc + t.netPnl, 0));
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 3.0 : 0;
  const winRatePct = trades.length > 0 ? (wins.length / trades.length) * 100 : 0;
  const netReturnPct = ((equity - initialCapital) / initialCapital) * 100;

  const meanR =
    trades.length > 0 ? trades.reduce((a, t) => a + t.rMultiple, 0) / trades.length : 0;
  const varR =
    trades.length > 1
      ? trades.reduce((a, t) => a + Math.pow(t.rMultiple - meanR, 2), 0) / (trades.length - 1)
      : 1;
  const sharpeRatio = varR > 0 ? (meanR / Math.sqrt(varR)) * Math.sqrt(Math.max(1, trades.length)) : 0;

  return {
    backtestId: `bt-${crypto.randomBytes(4).toString('hex')}`,
    strategyId: strategy.strategyId,
    strategyVersion: strategy.version,
    instrumentId: instrument.instrumentId,
    brokerEpic: instrument.brokerEpic,
    resolution,
    barsTested: candles.length,
    inSampleBars: splitIndex,
    outOfSampleBars: candles.length - splitIndex,
    initialCapital,
    finalCapital: Number(equity.toFixed(2)),
    netReturnPct: Number(netReturnPct.toFixed(2)),
    profitFactor: Number(profitFactor.toFixed(2)),
    winRatePct: Number(winRatePct.toFixed(1)),
    maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
    sharpeRatio: Number(sharpeRatio.toFixed(2)),
    totalTrades: trades.length,
    totalSpreadCost: Number(totalSpreadCost.toFixed(2)),
    totalSlippageCost: Number(totalSlippageCost.toFixed(2)),
    totalFinancingCost: Number(totalFinancingCost.toFixed(2)),
    equityCurve,
    trades: trades.slice(-40).reverse(),
    runAt: new Date().toISOString(),
  };
}

export function evaluateLiveSignal(
  strategy: StrategyDefinition,
  instrument: Instrument,
  rawCandles: Candle[],
  quote: MarketQuote,
  environment: BrokerEnvironment
): SignalItem | null {
  const candles = [...rawCandles].sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );
  if (candles.length < 60 || quote.quality !== 'VALID') return null;

  const closes = candles.map((c) => c.closeBid);
  const lookback = Number(strategy.parameters.lookback ?? 20);
  const atrPeriod = Number(strategy.parameters.atrPeriod ?? 14);
  const emaFastP = Number(strategy.parameters.emaFast ?? 20);
  const emaSlowP = Number(strategy.parameters.emaSlow ?? 50);
  const rsiPeriod = Number(strategy.parameters.rsiPeriod ?? 14);
  const rsiBullMin = Number(strategy.parameters.rsiBullMin ?? 52);
  const rsiBearMax = Number(strategy.parameters.rsiBearMax ?? 48);
  const stopMult = Number(strategy.parameters.stopAtrMultiplier ?? 1.8);
  const tpRMult = Number(strategy.parameters.takeProfitRMultiple ?? 2.1);

  const emaFast = computeEMA(closes, emaFastP);
  const emaSlow = computeEMA(closes, emaSlowP);
  const atr = computeATR(candles, atrPeriod);
  const sma = computeSMA(closes, lookback);
  const std = computeStdDev(closes, lookback);
  const rsi = computeRSI(closes, rsiPeriod);

  const idx = candles.length - 2; // Completed bar only (never incomplete bar)
  if (idx < lookback || idx < emaSlowP || idx < rsiPeriod) return null;
  const completedBar = candles[idx];
  const curAtr = atr[idx] ?? completedBar.closeBid * 0.005;
  let direction: OrderDirection | null = null;
  let rationale = '';

  if (strategy.category === 'TREND_BREAKOUT') {
    const ef = emaFast[idx];
    const es = emaSlow[idx];
    let hi = -Infinity;
    let lo = Infinity;
    for (let k = Math.max(0, idx - lookback); k < idx; k++) {
      hi = Math.max(hi, candles[k].highBid);
      lo = Math.min(lo, candles[k].lowBid);
    }
    if (ef !== null && es !== null) {
      if (completedBar.closeBid > hi && ef > es) {
        direction = 'BUY';
        rationale = `Completed close (${completedBar.closeBid}) broke ${lookback}-bar high (${hi.toFixed(2)}) with EMA(${emaFastP}>${emaSlowP})`;
      } else if (completedBar.closeBid < lo && ef < es) {
        direction = 'SELL';
        rationale = `Completed close (${completedBar.closeBid}) broke ${lookback}-bar low (${lo.toFixed(2)}) with EMA(${emaFastP}<${emaSlowP})`;
      }
    }
  } else if (strategy.category === 'MEAN_REVERSION') {
    const mean = sma[idx];
    const sd = std[idx];
    const zThresh = Number(strategy.parameters.zScoreThreshold ?? 1.8);
    if (mean !== null && sd !== null && sd > 0) {
      const z = (completedBar.closeBid - mean) / sd;
      if (z < -zThresh) {
        direction = 'BUY';
        rationale = `Rolling Z-score (${z.toFixed(2)}) extended below -${zThresh} mean reversion band`;
      } else if (z > zThresh) {
        direction = 'SELL';
        rationale = `Rolling Z-score (${z.toFixed(2)}) extended above +${zThresh} mean reversion band`;
      }
    }
  } else if (strategy.category === 'VOLATILITY_COMPRESSION') {
    const mean = sma[idx];
    const sd = std[idx];
    if (mean !== null && sd !== null && mean > 0) {
      let hi = -Infinity;
      let lo = Infinity;
      for (let k = Math.max(0, idx - lookback); k < idx; k++) {
        hi = Math.max(hi, candles[k].highBid);
        lo = Math.min(lo, candles[k].lowBid);
      }
      const bw = (4 * sd) / mean;
      if (bw < 0.04 && completedBar.closeBid > hi) {
        direction = 'BUY';
        rationale = `Bollinger bandwidth compressed (${(bw * 100).toFixed(2)}%) with upside breakout above ${hi.toFixed(2)}`;
      } else if (bw < 0.04 && completedBar.closeBid < lo) {
        direction = 'SELL';
        rationale = `Bollinger bandwidth compressed (${(bw * 100).toFixed(2)}%) with downside breakout below ${lo.toFixed(2)}`;
      }
    }
  } else if (strategy.category === 'MOMENTUM_ADAPTIVE') {
    const ef = emaFast[idx];
    const es = emaSlow[idx];
    const prevEf = emaFast[idx - 1];
    const prevEs = emaSlow[idx - 1];
    const curRsi = rsi[idx];
    let hi = -Infinity;
    let lo = Infinity;
    for (let k = Math.max(0, idx - lookback); k < idx; k++) {
      hi = Math.max(hi, candles[k].highBid);
      lo = Math.min(lo, candles[k].lowBid);
    }
    const bullCross = prevEf !== null && prevEs !== null && prevEf <= prevEs && ef !== null && es !== null && ef > es;
    const bearCross = prevEf !== null && prevEs !== null && prevEf >= prevEs && ef !== null && es !== null && ef < es;
    if (ef !== null && es !== null && curRsi !== null) {
      if (ef > es && curRsi >= rsiBullMin && curRsi < 78 && (completedBar.closeBid > hi || (bullCross && completedBar.closeBid > ef))) {
        direction = 'BUY';
        rationale = `Bitcoin bullish momentum: EMA(${emaFastP}>${emaSlowP}), RSI ${curRsi.toFixed(1)}, ${
          bullCross ? 'EMA crossover' : `${lookback}-bar breakout > ${hi.toFixed(1)}`
        }`;
      } else if (ef < es && curRsi <= rsiBearMax && curRsi > 22 && (completedBar.closeBid < lo || (bearCross && completedBar.closeBid < ef))) {
        direction = 'SELL';
        rationale = `Bitcoin bearish momentum: EMA(${emaFastP}<${emaSlowP}), RSI ${curRsi.toFixed(1)}, ${
          bearCross ? 'EMA crossover' : `${lookback}-bar breakdown < ${lo.toFixed(1)}`
        }`;
      }
    }
  }

  if (!direction) return null;

  const entry = direction === 'BUY' ? quote.ask : quote.bid;
  const dec = priceDecimals(entry);
  const stopDist = Math.max(curAtr * stopMult, entry * (instrument.spec.minStopDistancePct / 100));
  const suggestedStop = Number((direction === 'BUY' ? entry - stopDist : entry + stopDist).toFixed(dec));
  const suggestedTarget = Number((direction === 'BUY' ? entry + stopDist * tpRMult : entry - stopDist * tpRMult).toFixed(dec));

  const now = Date.now();
  return {
    signalId: `sig-${crypto.randomBytes(4).toString('hex')}`,
    strategyId: strategy.strategyId,
    strategyVersion: strategy.version,
    environment,
    instrumentId: instrument.instrumentId,
    brokerEpic: instrument.brokerEpic,
    direction,
    triggerPrice: entry,
    suggestedStop,
    suggestedTarget,
    rationale,
    status: 'ACTIVE',
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 10 * 60_000).toISOString(),
    linkedCommandId: null,
  };
}
