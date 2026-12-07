import crypto from 'crypto';
import type { AuthorizationService } from './authorizationService.ts';
import type { MarketFeedStore } from './marketFeed.ts';
import type { RiskAndOmsEngine } from './riskAndOms.ts';
import { floorToDealStep, getQuoteToAccountRate } from './sizingAndFx.ts';
import type { StateStore } from './store.ts';
import {
  classifyRegimeAtIndex,
  computeATR,
  computeEMA,
  computeRSI,
  computeSMA,
  computeStdDev,
} from './strategies.ts';
import type {
  BrokerEnvironment,
  Candle,
  MarketRegime,
  OpportunityRotationCandidate,
  PortfolioPositionAnalysis,
  Position,
  PositionAdaptiveAction,
  PositionDecisionEvaluation,
  PositionExpectedValueEstimate,
  PositionPerformanceMetrics,
  PositionPriceActionMetrics,
  PositionSupervisionConfig,
  PositionSupervisionEvent,
} from './types.ts';

function computeRecentAtr(candles: Candle[] | null | undefined, period = 14): number {
  if (!candles || candles.length < 2) return 0;
  const sorted = [...candles].sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );
  const trs: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const prevClose = sorted[i - 1].closeBid;
    const tr = Math.max(
      cur.highBid - cur.lowBid,
      Math.abs(cur.highBid - prevClose),
      Math.abs(cur.lowBid - prevClose)
    );
    trs.push(tr);
  }
  const slice = trs.slice(-period);
  if (slice.length === 0) return 0;
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

function computeBaselineAtr(candles: Candle[] | null | undefined, period = 14): number {
  if (!candles || candles.length < period * 2) return computeRecentAtr(candles, period);
  const sorted = [...candles].sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );
  const earlier = sorted.slice(Math.max(0, sorted.length - period * 3), sorted.length - period);
  return computeRecentAtr(earlier, period);
}

export function roundPriceToTick(value: number, tickSize?: number): number {
  if (!tickSize || tickSize <= 0) {
    return Number(value.toFixed(Math.abs(value) < 5 ? 5 : 4));
  }
  const tickStr = tickSize.toString();
  const decimals = tickStr.includes('.') ? Math.min(7, tickStr.split('.')[1].length) : 0;
  return Number((Math.round(value / tickSize) * tickSize).toFixed(decimals));
}

export interface RatchetTrailingStopInput {
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  markPrice: number;
  currentStopLoss: number | null;
  stopRiskDist: number;
  currentRMultiple: number;
  atr: number;
  candles: Candle[];
  minStopDist: number;
  tickSize?: number;
  spread: number;
  breakevenTriggerR: number;
  trailingTriggerR: number;
  trailingDistanceR: number;
}

export interface RatchetTrailingStopResult {
  candidateSl: number | null;
  mode: 'NONE' | 'BREAKEVEN' | 'TRAILING';
  rationale: string;
}

/**
 * Computes a monotonically tightening protective stop-loss (breakeven ratchet or volatility/structure trail).
 * Never loosens an existing protective stop-loss and always respects broker minimum stop distances.
 */
export function computeRatchetedTrailingStop(
  input: RatchetTrailingStopInput
): RatchetTrailingStopResult {
  const {
    direction,
    entryPrice,
    markPrice,
    currentStopLoss,
    stopRiskDist,
    currentRMultiple,
    atr,
    candles,
    minStopDist,
    tickSize,
    spread,
    breakevenTriggerR,
    trailingTriggerR,
    trailingDistanceR,
  } = input;

  const isStrictlyTighter = (sl: number): boolean => {
    if (currentStopLoss === null || !Number.isFinite(currentStopLoss)) return true;
    return direction === 'BUY' ? sl > currentStopLoss + 1e-9 : sl < currentStopLoss - 1e-9;
  };

  const respectsMinDist = (sl: number): boolean => {
    return direction === 'BUY' ? markPrice - sl >= minStopDist : sl - markPrice >= minStopDist;
  };

  if (currentRMultiple >= trailingTriggerR && stopRiskDist > 0) {
    const atrBasedTrailDist =
      atr > 0 ? Math.min(stopRiskDist * trailingDistanceR, atr * 1.65) : stopRiskDist * trailingDistanceR;
    const volTrailRaw =
      direction === 'BUY' ? markPrice - atrBasedTrailDist : markPrice + atrBasedTrailDist;

    let structureTrailRaw: number | null = null;
    if (candles.length >= 6) {
      const recentWindow = candles.slice(-8, -1);
      if (recentWindow.length >= 3) {
        const buffer = (atr > 0 ? atr : stopRiskDist * 0.5) * 0.35;
        if (direction === 'BUY') {
          const swingLow = Math.min(...recentWindow.map((c) => c.lowBid));
          structureTrailRaw = swingLow - buffer;
        } else {
          const swingHigh = Math.max(...recentWindow.map((c) => c.highBid));
          structureTrailRaw = swingHigh + buffer;
        }
      }
    }

    const candidates = [volTrailRaw, structureTrailRaw]
      .filter((v): v is number => v !== null && Number.isFinite(v))
      .map((v) => roundPriceToTick(v, tickSize))
      .filter((v) => respectsMinDist(v) && isStrictlyTighter(v));

    if (candidates.length > 0) {
      // Pick the tightest valid protective stop without violating minStopDist
      const best =
        direction === 'BUY' ? Math.max(...candidates) : Math.min(...candidates);
      return {
        candidateSl: best,
        mode: 'TRAILING',
        rationale: `Ratcheted trailing SL to ${best} at +${currentRMultiple}R profit (volatility & structure trail)`,
      };
    }
  }

  if (currentRMultiple >= breakevenTriggerR) {
    const beOffset = Math.max(spread * 0.25, markPrice * 0.0001);
    const rawBe = direction === 'BUY' ? entryPrice + beOffset : entryPrice - beOffset;
    const rounded = roundPriceToTick(rawBe, tickSize);
    if (isStrictlyTighter(rounded) && respectsMinDist(rounded)) {
      return {
        candidateSl: rounded,
        mode: 'BREAKEVEN',
        rationale: `Protected profit: moved SL to breakeven+buffer (${rounded}) at +${currentRMultiple}R`,
      };
    }
  }

  return { candidateSl: null, mode: 'NONE', rationale: '' };
}

/**
 * Continuous Multi-Dimensional Active Position Supervision Engine.
 * Evaluates every open position independently of whether automated new entries are enabled.
 * Combines Price Action Intelligence, MFE/MAE Performance, Heuristic EV_hold, Opportunity Cost Rotation,
 * Monotonic Trailing Stops, Partial Profit Realization, Early Exits, and Structural Invalidation.
 */
export class PositionSupervisionEngine {
  private lastTickCheckMs: Map<string, number> = new Map();
  private lastEventDedupeMs: Map<string, number> = new Map();
  private lastPortfolioAnalysisByEnv: Map<BrokerEnvironment, PortfolioPositionAnalysis> = new Map();
  private inFlightPositions: Set<string> = new Set();

  constructor(
    private store: StateStore,
    private marketFeed: MarketFeedStore,
    private riskEngine: RiskAndOmsEngine,
    private authorizationService: AuthorizationService
  ) {}

  public getConfig(): PositionSupervisionConfig {
    if (!this.store.state.positionSupervisionConfig) {
      this.store.state.positionSupervisionConfig = {
        enabled: true,
        autoAdjustProtection: true,
        autoExecuteAdaptiveExits: true,
        breakevenTriggerR: 1.0,
        trailingTriggerR: 1.8,
        trailingDistanceR: 1.0,
        partialCloseTriggerR: 1.1,
        partialCloseFraction: 0.5,
        maxSpreadToAtrWarningPct: 35,
        volatilitySpikeMultiplier: 2.2,
      };
    }
    return this.store.state.positionSupervisionConfig;
  }

  public updateConfig(
    next: PositionSupervisionConfig,
    actor: string
  ): PositionSupervisionConfig {
    this.store.state.positionSupervisionConfig = { ...next };
    this.store.appendAudit({
      actor,
      domain: 'POSITION_SUPERVISION',
      environment: 'GLOBAL',
      action: 'SUPERVISION_CONFIG_UPDATED',
      correlationId: `sup-cfg-${Date.now()}`,
      summary: `Enabled=${next.enabled}, AutoSL=${next.autoAdjustProtection}, AutoExits=${next.autoExecuteAdaptiveExits ?? true}, BE=${next.breakevenTriggerR}R, Trail=${next.trailingTriggerR}R, Partial=${next.partialCloseTriggerR ?? 1.1}R`,
    });
    this.store.save();
    return this.store.state.positionSupervisionConfig;
  }

  public getLastPortfolioAnalysis(environment: BrokerEnvironment): PortfolioPositionAnalysis | null {
    return this.lastPortfolioAnalysisByEnv.get(environment) ?? null;
  }

  private pushEvent(ev: PositionSupervisionEvent): void {
    const dedupeKey = `${ev.positionId}:${ev.action}`;
    const now = Date.now();
    const lastMs = this.lastEventDedupeMs.get(dedupeKey) ?? 0;
    if (!ev.executed && now - lastMs < 5 * 60_000) {
      return;
    }
    this.lastEventDedupeMs.set(dedupeKey, now);

    if (!this.store.state.positionSupervisionEvents) {
      this.store.state.positionSupervisionEvents = [];
    }
    this.store.state.positionSupervisionEvents.unshift(ev);
    if (this.store.state.positionSupervisionEvents.length > 150) {
      this.store.state.positionSupervisionEvents.length = 150;
    }
  }

  public async evaluatePositionTick(
    environment: BrokerEnvironment,
    brokerEpic: string,
    alternativeCandidates: OpportunityRotationCandidate[] = []
  ): Promise<PositionSupervisionEvent[]> {
    const cfg = this.getConfig();
    if (!cfg.enabled) return [];

    const throttleKey = `${environment}:${brokerEpic}`;
    const now = Date.now();
    if (now - (this.lastTickCheckMs.get(throttleKey) ?? 0) < 3_000) {
      return [];
    }
    this.lastTickCheckMs.set(throttleKey, now);

    const openForEpic = this.store.state.positions.filter(
      (p) => p.environment === environment && p.status === 'OPEN' && p.brokerEpic === brokerEpic
    );
    if (openForEpic.length === 0) return [];

    const events: PositionSupervisionEvent[] = [];
    for (const pos of openForEpic) {
      const ev = await this.evaluateActivePositionDecision(pos, {
        manualTrigger: false,
        alternativeCandidates,
      });
      if (ev.event) events.push(ev.event);
    }
    return events;
  }

  public async evaluateActivePortfolio(
    environment: BrokerEnvironment,
    options?: {
      manualTrigger?: boolean;
      alternativeCandidates?: OpportunityRotationCandidate[];
    }
  ): Promise<{ analysis: PortfolioPositionAnalysis; events: PositionSupervisionEvent[] }> {
    const manualTrigger = options?.manualTrigger ?? false;
    const alternativeCandidates = options?.alternativeCandidates ?? [];
    const envPositions = this.store.state.positions.filter(
      (p) => p.environment === environment && p.status !== 'CLOSED'
    );

    const decisions: PositionDecisionEvaluation[] = [];
    const events: PositionSupervisionEvent[] = [];

    for (const pos of envPositions) {
      const res = await this.evaluateActivePositionDecision(pos, {
        manualTrigger,
        alternativeCandidates,
      });
      if (res.evaluation) decisions.push(res.evaluation);
      if (res.event) events.push(res.event);
    }

    const totalUnrealizedPnl = Number(
      envPositions.reduce((sum, p) => sum + p.unrealizedPnl, 0).toFixed(2)
    );
    const totalRealizedPartialPnl = Number(
      envPositions.reduce((sum, p) => sum + (p.realizedPartialPnl ?? 0), 0).toFixed(2)
    );
    const totalMarginCommitted = Number(
      envPositions.reduce((sum, p) => sum + Math.max(0, p.marginUsed), 0).toFixed(2)
    );

    const sortedAlts = [...alternativeCandidates].sort(
      (a, b) => b.expectedNetReturnR - a.expectedNetReturnR
    );

    const analysis: PortfolioPositionAnalysis = {
      evaluatedAt: new Date().toISOString(),
      environment,
      openCount: envPositions.length,
      totalUnrealizedPnl,
      totalRealizedPartialPnl,
      totalMarginCommitted,
      decisions,
      topAlternative: sortedAlts[0] ?? null,
    };
    this.lastPortfolioAnalysisByEnv.set(environment, analysis);
    return { analysis, events };
  }

  public async runSupervisionSweep(
    environment?: BrokerEnvironment,
    manualTrigger = false,
    alternativeCandidates: OpportunityRotationCandidate[] = []
  ): Promise<PositionSupervisionEvent[]> {
    const cfg = this.getConfig();
    if (!cfg.enabled && !manualTrigger) return [];

    const envs: BrokerEnvironment[] = environment ? [environment] : ['DEMO', 'LIVE'];
    const allEvents: PositionSupervisionEvent[] = [];
    for (const env of envs) {
      const hasNonClosed = this.store.state.positions.some(
        (p) => p.environment === env && p.status !== 'CLOSED'
      );
      if (!hasNonClosed) {
        this.lastPortfolioAnalysisByEnv.set(env, {
          evaluatedAt: new Date().toISOString(),
          environment: env,
          openCount: 0,
          totalUnrealizedPnl: 0,
          totalRealizedPartialPnl: 0,
          totalMarginCommitted: 0,
          decisions: [],
          topAlternative: alternativeCandidates[0] ?? null,
        });
        continue;
      }
      const res = await this.evaluateActivePortfolio(env, {
        manualTrigger,
        alternativeCandidates,
      });
      allEvents.push(...res.events);
    }
    return allEvents;
  }

  public async evaluateActivePositionDecision(
    pos: Position,
    options?: {
      manualTrigger?: boolean;
      alternativeCandidates?: OpportunityRotationCandidate[];
    }
  ): Promise<{
    evaluation: PositionDecisionEvaluation | null;
    event: PositionSupervisionEvent | null;
  }> {
    if (this.inFlightPositions.has(pos.positionId)) {
      return { evaluation: pos.lastEvaluation ?? null, event: null };
    }
    this.inFlightPositions.add(pos.positionId);

    try {
      const manualTrigger = options?.manualTrigger ?? false;
      const alternativeCandidates = options?.alternativeCandidates ?? [];
      const cfg = this.getConfig();
      const state = this.store.state;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();

      if (pos.status !== 'OPEN') {
        pos.managementStatus =
          pos.status === 'CLOSE_PENDING'
            ? 'CLOSE_PENDING'
            : pos.status === 'RECONCILIATION_REQUIRED'
            ? 'RECONCILIATION_REQUIRED'
            : 'CLOSED';
        return { evaluation: pos.lastEvaluation ?? null, event: null };
      }

      const inst = state.instruments.find((i) => i.brokerEpic === pos.brokerEpic);
      const quote = this.marketFeed.getQuote(pos.environment, pos.brokerEpic);
      const envAccount = state.accounts.find((a) => a.environment === pos.environment);
      const matchingSub = envAccount?.subAccounts?.find((sa) => sa.accountId === pos.accountId);
      const account =
        envAccount && envAccount.accountId === pos.accountId
          ? envAccount
          : envAccount && matchingSub
          ? {
              ...envAccount,
              accountId: matchingSub.accountId,
              accountName: matchingSub.accountName,
              currency: matchingSub.currency,
              balance: matchingSub.balance,
              equity:
                matchingSub.equity ??
                Number((matchingSub.balance + matchingSub.profitLoss).toFixed(2)),
              availableMargin: matchingSub.available,
              usedMargin:
                matchingSub.usedMargin ??
                Math.max(
                  0,
                  Number((matchingSub.balance + matchingSub.profitLoss - matchingSub.available).toFixed(2))
                ),
            }
          : envAccount;
      const policy = state.riskPolicy[pos.environment];

      const bid = quote?.bid ?? pos.currentBid;
      const ask = quote?.ask ?? pos.currentAsk;
      const markPrice = pos.direction === 'BUY' ? bid : ask;
      const spread = quote?.spread ?? Math.max(0, ask - bid);

      const resolution =
        state.strategies.find((s) => s.strategyId === pos.strategyId)?.resolution ?? 'MINUTE_15';
      const rawCandles = this.marketFeed.getCandles(pos.environment, pos.brokerEpic, resolution) ?? [];
      const candles = [...rawCandles].sort(
        (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
      );
      const recentAtr = computeRecentAtr(candles, 14);
      const baselineAtr = computeBaselineAtr(candles, 14);
      const volatilityRatio =
        baselineAtr > 0 ? Number((recentAtr / baselineAtr).toFixed(2)) : 1.0;

      const fallbackAtr = recentAtr > 0 ? recentAtr : Math.max(1e-6, markPrice * 0.005);
      const spreadToAtrPct =
        fallbackAtr > 0 ? Number(((spread / fallbackAtr) * 100).toFixed(1)) : 0;

      const stopRiskDist =
        pos.stopLoss !== null && Number.isFinite(pos.stopLoss)
          ? Math.max(1e-8, Math.abs(pos.entryPrice - pos.stopLoss))
          : fallbackAtr * 1.5;
      const directionalProfit =
        pos.direction === 'BUY' ? markPrice - pos.entryPrice : pos.entryPrice - markPrice;
      const currentRMultiple =
        stopRiskDist > 0 ? Number((directionalProfit / stopRiskDist).toFixed(2)) : 0;

      // Update continuous MFE / MAE excursion tracking
      if (pos.mfePrice === undefined) {
        pos.mfePrice = pos.direction === 'BUY' ? Math.max(pos.entryPrice, markPrice) : Math.min(pos.entryPrice, markPrice);
      } else {
        pos.mfePrice =
          pos.direction === 'BUY'
            ? Math.max(pos.mfePrice, markPrice)
            : Math.min(pos.mfePrice, markPrice);
      }
      if (pos.maePrice === undefined) {
        pos.maePrice = pos.direction === 'BUY' ? Math.min(pos.entryPrice, markPrice) : Math.max(pos.entryPrice, markPrice);
      } else {
        pos.maePrice =
          pos.direction === 'BUY'
            ? Math.min(pos.maePrice, markPrice)
            : Math.max(pos.maePrice, markPrice);
      }

      const mfeDist =
        pos.direction === 'BUY'
          ? Math.max(0, pos.mfePrice - pos.entryPrice)
          : Math.max(0, pos.entryPrice - pos.mfePrice);
      const maeDist =
        pos.direction === 'BUY'
          ? Math.max(0, pos.entryPrice - pos.maePrice)
          : Math.max(0, pos.maePrice - pos.entryPrice);
      pos.mfeR = stopRiskDist > 0 ? Number((mfeDist / stopRiskDist).toFixed(2)) : 0;
      pos.maeR = stopRiskDist > 0 ? Number((maeDist / stopRiskDist).toFixed(2)) : 0;

      // A. Price Action Intelligence
      let velocityPctPerBar = 0;
      let accelerationPctPerBar = 0;
      let momentumDeterioration = false;
      let trendAligned = true;
      let failedBreakoutDetected = false;
      let rejectionCandleDetected = false;
      let regime: MarketRegime = 'TRANSITIONAL_UNCERTAIN';
      let higherTfAligned: PositionPriceActionMetrics['higherTfAligned'] = 'UNAVAILABLE';

      if (candles.length >= 6) {
        const closes = candles.map((c) => c.closeBid);
        const efArr = computeEMA(closes, 12);
        const esArr = computeEMA(closes, 36);
        const atrArr = computeATR(candles, 14);
        const smaArr = computeSMA(closes, 20);
        const stdArr = computeStdDev(closes, 20);
        const rsiArr = computeRSI(closes, 14);
        const lastIdx = candles.length - 1;
        const cLast = candles[lastIdx];
        const cPrev3 = candles[Math.max(0, lastIdx - 3)];
        const cPrev5 = candles[Math.max(0, lastIdx - 5)];

        const recentVel = cPrev3.closeBid > 0 ? ((cLast.closeBid - cPrev3.closeBid) / cPrev3.closeBid) / 3 * 100 : 0;
        const priorVel = cPrev5.closeBid > 0 ? ((cPrev3.closeBid - cPrev5.closeBid) / cPrev5.closeBid) / 2 * 100 : 0;
        velocityPctPerBar = Number(recentVel.toFixed(4));
        accelerationPctPerBar = Number((recentVel - priorVel).toFixed(4));

        const ef = efArr[lastIdx];
        const es = esArr[lastIdx];
        const curRsi = rsiArr[lastIdx] ?? 50;
        const prevRsi = rsiArr[Math.max(0, lastIdx - 2)] ?? curRsi;

        if (ef !== null && es !== null) {
          trendAligned =
            pos.direction === 'BUY'
              ? ef >= es || markPrice >= ef
              : ef <= es || markPrice <= ef;
        } else {
          const overallBias = closes[lastIdx] - closes[0];
          trendAligned =
            pos.direction === 'BUY'
              ? velocityPctPerBar >= -0.03 || overallBias > 0
              : velocityPctPerBar <= 0.03 || overallBias < 0;
        }

        // Momentum deterioration check relative to position direction (includes sustained adverse velocity)
        if (pos.direction === 'BUY') {
          momentumDeterioration =
            velocityPctPerBar <= -0.035 ||
            (velocityPctPerBar < -0.015 && accelerationPctPerBar < -0.02) ||
            (prevRsi >= 62 && curRsi <= prevRsi - 6);
        } else {
          momentumDeterioration =
            velocityPctPerBar >= 0.035 ||
            (velocityPctPerBar > 0.015 && accelerationPctPerBar > 0.02) ||
            (prevRsi <= 38 && curRsi >= prevRsi + 6);
        }

        // Rejection candle detection from adverse wick >= 55% of bar range
        const range = Math.max(1e-9, cLast.highBid - cLast.lowBid);
        if (pos.direction === 'BUY') {
          const upperWick = cLast.highBid - Math.max(cLast.openBid, cLast.closeBid);
          if (upperWick / range >= 0.55 && cLast.closeBid <= cLast.openBid) {
            rejectionCandleDetected = true;
          }
        } else {
          const lowerWick = Math.min(cLast.openBid, cLast.closeBid) - cLast.lowBid;
          if (lowerWick / range >= 0.55 && cLast.closeBid >= cLast.openBid) {
            rejectionCandleDetected = true;
          }
        }

        // Failed breakout detection across trailing 10 bars
        if (candles.length >= 10) {
          const look = candles.slice(-11, -2);
          const priorHigh = Math.max(...look.map((c) => c.highBid));
          const priorLow = Math.min(...look.map((c) => c.lowBid));
          const recentMaxHigh = Math.max(...candles.slice(-3).map((c) => c.highBid));
          const recentMinLow = Math.min(...candles.slice(-3).map((c) => c.lowBid));
          if (
            pos.direction === 'BUY' &&
            recentMaxHigh > priorHigh &&
            markPrice < priorHigh - fallbackAtr * 0.25
          ) {
            failedBreakoutDetected = true;
          } else if (
            pos.direction === 'SELL' &&
            recentMinLow < priorLow &&
            markPrice > priorLow + fallbackAtr * 0.25
          ) {
            failedBreakoutDetected = true;
          }
        }

        if (candles.length >= 26) {
          regime = classifyRegimeAtIndex(candles, efArr, esArr, atrArr, smaArr, stdArr, lastIdx).regime;
        } else if (volatilityRatio >= 1.45) {
          regime = 'HIGH_VOLATILITY';
        }
      }

      // Higher-timeframe alignment
      const higherRes =
        resolution === 'MINUTE' || resolution === 'MINUTE_5' || resolution === 'MINUTE_15'
          ? 'HOUR'
          : 'DAY';
      const hCandles = this.marketFeed.getCandles(pos.environment, pos.brokerEpic, higherRes);
      if (hCandles && hCandles.length >= 30) {
        const hSorted = [...hCandles].sort(
          (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
        );
        const hCloses = hSorted.map((c) => c.closeBid);
        const hEf = computeEMA(hCloses, 12);
        const hEs = computeEMA(hCloses, 36);
        const hAtr = computeATR(hSorted, 14);
        const hIdx = hSorted.length - 1;
        const hf = hEf[hIdx];
        const hs = hEs[hIdx];
        const ha = hAtr[hIdx] ?? fallbackAtr;
        if (hf !== null && hs !== null && ha > 0) {
          const sep = (hf - hs) / ha;
          if (sep > 0.25) {
            higherTfAligned = pos.direction === 'BUY' ? 'ALIGNED' : 'COUNTER';
          } else if (sep < -0.25) {
            higherTfAligned = pos.direction === 'SELL' ? 'ALIGNED' : 'COUNTER';
          } else {
            higherTfAligned = 'NEUTRAL';
          }
        }
      }

      const priceAction: PositionPriceActionMetrics = {
        bid,
        ask,
        spread,
        spreadToAtrPct,
        velocityPctPerBar,
        accelerationPctPerBar,
        momentumDeterioration,
        trendAligned,
        failedBreakoutDetected,
        rejectionCandleDetected,
        volatilityRatio,
        regime,
        higherTfAligned,
      };

      // B. Position Performance Intelligence
      const contractSize = inst?.spec.contractSize ?? 1;
      const envQuotes = this.marketFeed.getAllQuotes(pos.environment);
      const fxRate = getQuoteToAccountRate(
        inst?.quoteCurrency ?? 'USD',
        account?.currency ?? 'USD',
        envQuotes
      );
      const stopDistance =
        pos.stopLoss !== null ? Math.abs(markPrice - pos.stopLoss) : stopRiskDist;
      const remainingTargetDistance =
        pos.takeProfit !== null
          ? Math.max(
              0,
              pos.direction === 'BUY' ? pos.takeProfit - markPrice : markPrice - pos.takeProfit
            )
          : null;
      const remainingRewardR =
        remainingTargetDistance !== null && stopRiskDist > 0
          ? Number((remainingTargetDistance / stopRiskDist).toFixed(2))
          : null;
      const remainingRiskR =
        stopRiskDist > 0 ? Math.max(0.15, Number((stopDistance / stopRiskDist).toFixed(2))) : 1.0;

      const estimatedCostCash = Number(
        (
          (spread * pos.size * contractSize + Math.abs(pos.financingCost || 0)) *
          fxRate
        ).toFixed(2)
      );
      const notionalCommitted = Number((markPrice * pos.size * contractSize * fxRate).toFixed(2));
      const timeInPositionMs = Math.max(0, nowMs - Date.parse(pos.openedAt || nowIso));

      const performance: PositionPerformanceMetrics = {
        unrealizedPnl: Number(pos.unrealizedPnl.toFixed(2)),
        realizedPartialPnl: Number((pos.realizedPartialPnl ?? 0).toFixed(2)),
        currentRMultiple,
        mfePrice: pos.mfePrice,
        maePrice: pos.maePrice,
        mfeR: pos.mfeR,
        maeR: pos.maeR,
        stopDistance: Number(stopDistance.toFixed(5)),
        remainingTargetDistance:
          remainingTargetDistance !== null ? Number(remainingTargetDistance.toFixed(5)) : null,
        remainingRewardR,
        estimatedCostCash,
        timeInPositionMs,
        marginCommitted: Number(pos.marginUsed.toFixed(2)),
        notionalCommitted,
      };

      // C. Expected Value Intelligence (barrier-ratio baseline + state adjustments; explicitly unverified heuristic)
      const remRewardForEv = remainingRewardR ?? 1.25;
      const barrierBase =
        remRewardForEv + remainingRiskR > 0
          ? remainingRiskR / (remRewardForEv + remainingRiskR)
          : 0.5;
      let pTarget = barrierBase;
      if (trendAligned) pTarget += 0.12;
      else pTarget -= 0.12;
      if (higherTfAligned === 'ALIGNED') pTarget += 0.08;
      else if (higherTfAligned === 'COUNTER') pTarget -= 0.10;
      if (momentumDeterioration) pTarget -= 0.10;
      if (rejectionCandleDetected) pTarget -= 0.08;
      if (failedBreakoutDetected) pTarget -= 0.10;
      if (currentRMultiple >= 0.5 && trendAligned && !momentumDeterioration) pTarget += 0.04;
      pTarget = Math.min(0.86, Math.max(0.05, Number(pTarget.toFixed(3))));
      const pStop = Number((1 - pTarget).toFixed(3));

      const estimatedRemainingCostR =
        stopRiskDist > 0
          ? Number(
              (
                (spread + Math.abs(pos.financingCost || 0) / Math.max(1e-8, pos.size * contractSize)) /
                stopRiskDist
              ).toFixed(3)
            )
          : 0.04;
      const evHoldR = Number(
        (pTarget * remRewardForEv - pStop * remainingRiskR - estimatedRemainingCostR).toFixed(3)
      );

      const expectedValue: PositionExpectedValueEstimate = {
        probabilityTargetEstimate: pTarget,
        probabilityStopEstimate: pStop,
        remainingRewardR: remRewardForEv,
        remainingRiskR,
        estimatedRemainingCostR,
        evHoldR,
        calibrationStatus: 'ESTIMATE_UNVERIFIED',
        disclosure:
          'Heuristic market-state estimate (not statistically calibrated out-of-sample probability).',
      };

      // D. Opportunity Cost Intelligence (strictly restricted to supplied eligible owner-universe candidates)
      let bestAlt: OpportunityRotationCandidate | null = null;
      let netOpportunityAdvantageR: number | null = null;
      const eligibleAlts = alternativeCandidates.filter(
        (c) =>
          c.epic !== pos.brokerEpic &&
          c.minDealFeasible &&
          c.expectedNetReturnR > 0
      );
      if (eligibleAlts.length > 0) {
        for (const alt of eligibleAlts) {
          const adjReturn = alt.expectedNetReturnR - alt.correlationPenalty;
          const advantage = Number((adjReturn - Math.max(0, evHoldR)).toFixed(3));
          if (netOpportunityAdvantageR === null || advantage > netOpportunityAdvantageR) {
            bestAlt = alt;
            netOpportunityAdvantageR = advantage;
          }
        }
      }

      const quoteAgeMs = quote ? nowMs - Date.parse(quote.ingestedAt) : Infinity;

      // Stale Quote / Market Feed Degradation -> Protect by holding without fabricated closing
      if (!quote || quote.quality !== 'VALID' || quoteAgeMs > policy.maxQuoteAgeMs * 2) {
        pos.managementStatus = 'SUSPENDED_DEGRADED';
        const rationale = `Quote freshness degraded (${
          Number.isFinite(quoteAgeMs) ? `${Math.round(quoteAgeMs)}ms` : 'MISSING'
        }); preserving broker SL/TP and suspending adaptive exits`;
        const evaluation: PositionDecisionEvaluation = {
          evaluatedAt: nowIso,
          positionId: pos.positionId,
          dealId: pos.dealId,
          brokerEpic: pos.brokerEpic,
          action: 'HOLD',
          urgency: 'HIGH',
          confidencePct: 0,
          proposedStopLoss: null,
          proposedTakeProfit: null,
          partialCloseRatio: null,
          priceAction,
          performance,
          expectedValue,
          alternativeOpportunity: bestAlt,
          netOpportunityAdvantageR,
          nextProtectiveAction: 'Restore fresh Capital.com market feed before modifying position',
          rationale,
          executed: false,
        };
        pos.lastEvaluation = evaluation;
        const ev: PositionSupervisionEvent = {
          eventId: `sup-${crypto.randomBytes(4).toString('hex')}`,
          timestamp: nowIso,
          environment: pos.environment,
          positionId: pos.positionId,
          dealId: pos.dealId,
          brokerEpic: pos.brokerEpic,
          action: 'ALERT_STALE_QUOTE',
          executed: false,
          previousStopLoss: pos.stopLoss,
          newStopLoss: pos.stopLoss,
          currentRMultiple,
          spreadToAtrPct,
          volatilityRatio,
          evHoldR,
          rationale,
        };
        this.pushEvent(ev);
        return { evaluation, event: ev };
      }

      pos.managementStatus = 'ACTIVE_SUPERVISION';

      const authCheck = this.authorizationService.checkExecutionAuthorized({
        environment: pos.environment,
        accountId: pos.accountId,
        origin: pos.origin === 'MANUAL' ? 'MANUAL' : 'STRATEGY',
        orderType: 'MARKET',
        assetClass: inst?.assetClass ?? 'COMMODITY',
        brokerEpic: pos.brokerEpic,
        quantity: pos.size,
        isPositionManagement: true,
      });

      const autoProtect = cfg.autoAdjustProtection && authCheck.allowed;
      const autoExits = (cfg.autoExecuteAdaptiveExits ?? true) && authCheck.allowed;

      // Margin Pressure Monitoring & Critical Margin Emergency Exit
      if (account && account.equity > 0 && account.usedMargin > 0) {
        const marginLevelPct = (account.equity / account.usedMargin) * 100;
        const marginWarningThreshold = state.leverageMargin?.marginCallWarningPct ?? 120;
        if (marginLevelPct < marginWarningThreshold) {
          const isCritical = marginLevelPct < Math.min(85, marginWarningThreshold * 0.72);
          let executed = false;
          let note: string | undefined;
          if (isCritical && autoExits) {
            try {
              await this.riskEngine.closePosition(
                pos.positionId,
                'ATHEER Position Supervision',
                {
                  idempotencyKey: `sup-emg-${pos.positionId}-${Math.floor(nowMs / 30_000)}`,
                  reason: `Critical margin level ${marginLevelPct.toFixed(1)}% below emergency threshold`,
                }
              );
              executed = true;
            } catch (err) {
              note = err instanceof Error ? err.message : 'Emergency close failed';
            }
          }
          const action: PositionAdaptiveAction = isCritical ? 'EMERGENCY_EXIT' : 'HOLD';
          const rationale = `Margin level ${marginLevelPct.toFixed(1)}% below threshold ${marginWarningThreshold}%${
            note ? ` (${note})` : ''
          }`;
          const evaluation: PositionDecisionEvaluation = {
            evaluatedAt: nowIso,
            positionId: pos.positionId,
            dealId: pos.dealId,
            brokerEpic: pos.brokerEpic,
            action,
            urgency: isCritical ? 'CRITICAL' : 'HIGH',
            confidencePct: 90,
            proposedStopLoss: null,
            proposedTakeProfit: null,
            partialCloseRatio: null,
            priceAction,
            performance,
            expectedValue,
            alternativeOpportunity: bestAlt,
            netOpportunityAdvantageR,
            nextProtectiveAction: isCritical ? 'Close position to relieve critical margin pressure' : 'Monitor margin utilization closely',
            rationale,
            executed,
            executionNote: note,
          };
          pos.lastEvaluation = evaluation;
          const ev: PositionSupervisionEvent = {
            eventId: `sup-${crypto.randomBytes(4).toString('hex')}`,
            timestamp: nowIso,
            environment: pos.environment,
            positionId: pos.positionId,
            dealId: pos.dealId,
            brokerEpic: pos.brokerEpic,
            action: isCritical ? 'EMERGENCY_EXIT' : 'ALERT_MARGIN_PRESSURE',
            executed,
            previousStopLoss: pos.stopLoss,
            newStopLoss: pos.stopLoss,
            currentRMultiple,
            spreadToAtrPct,
            volatilityRatio,
            evHoldR,
            rationale,
          };
          this.pushEvent(ev);
          return { evaluation, event: ev };
        }
      }

      // Emit Spread/Volatility/Drift monitoring alerts WITHOUT suppressing protective SL or adaptive exits
      if (spreadToAtrPct > cfg.maxSpreadToAtrWarningPct) {
        this.pushEvent({
          eventId: `sup-${crypto.randomBytes(4).toString('hex')}`,
          timestamp: nowIso,
          environment: pos.environment,
          positionId: pos.positionId,
          dealId: pos.dealId,
          brokerEpic: pos.brokerEpic,
          action: 'ALERT_SPREAD_EXPANSION',
          executed: false,
          previousStopLoss: pos.stopLoss,
          newStopLoss: pos.stopLoss,
          currentRMultiple,
          spreadToAtrPct,
          volatilityRatio,
          evHoldR,
          rationale: `Spread-to-ATR expanded to ${spreadToAtrPct}% (warning limit ${cfg.maxSpreadToAtrWarningPct}%)`,
        });
      }
      if (volatilityRatio >= cfg.volatilitySpikeMultiplier) {
        this.pushEvent({
          eventId: `sup-${crypto.randomBytes(4).toString('hex')}`,
          timestamp: nowIso,
          environment: pos.environment,
          positionId: pos.positionId,
          dealId: pos.dealId,
          brokerEpic: pos.brokerEpic,
          action: 'ALERT_VOLATILITY_SPIKE',
          executed: false,
          previousStopLoss: pos.stopLoss,
          newStopLoss: pos.stopLoss,
          currentRMultiple,
          spreadToAtrPct,
          volatilityRatio,
          evHoldR,
          rationale: `ATR volatility spiked ${volatilityRatio}x above baseline (${cfg.volatilitySpikeMultiplier}x threshold)`,
        });
      }

      // 1. Structural Invalidation / Market Reversal (Losing position thesis broken)
      const structuralBroken =
        !trendAligned &&
        ((currentRMultiple <= -0.35 &&
          (higherTfAligned === 'COUNTER' || failedBreakoutDetected || rejectionCandleDetected) &&
          evHoldR < -0.10) ||
          (currentRMultiple <= -0.50 && (momentumDeterioration || rejectionCandleDetected) && evHoldR < -0.15));

      if (structuralBroken) {
        let executed = false;
        let executionNote: string | undefined;
        const rationale = `Structural invalidation (${pos.direction} @ ${currentRMultiple}R, EV_hold=${evHoldR}R): ${
          failedBreakoutDetected
            ? 'failed breakout'
            : rejectionCandleDetected
            ? 'adverse rejection candle'
            : higherTfAligned === 'COUNTER'
            ? 'higher-TF counter trend'
            : 'trend & momentum reversal'
        }`;

        if (autoExits) {
          try {
            await this.riskEngine.closePosition(
              pos.positionId,
              'ATHEER Position Supervision',
              {
                idempotencyKey: `sup-struct-${pos.positionId}-${Math.floor(nowMs / 60_000)}`,
                reason: rationale,
              }
            );
            executed = true;
          } catch (err) {
            executionNote = err instanceof Error ? err.message : 'Broker close skipped';
          }
        } else {
          executionNote = !authCheck.allowed
            ? `Blocked by Owner Authorization: ${authCheck.reasons.join(', ')}`
            : 'Auto adaptive exits disabled; advisory STRUCTURAL_EXIT only';
        }

        const evaluation: PositionDecisionEvaluation = {
          evaluatedAt: nowIso,
          positionId: pos.positionId,
          dealId: pos.dealId,
          brokerEpic: pos.brokerEpic,
          action: 'STRUCTURAL_EXIT',
          urgency: 'HIGH',
          confidencePct: 82,
          proposedStopLoss: null,
          proposedTakeProfit: null,
          partialCloseRatio: null,
          priceAction,
          performance,
          expectedValue,
          alternativeOpportunity: bestAlt,
          netOpportunityAdvantageR,
          nextProtectiveAction: 'Close invalidated position to preserve capital before full stop-out',
          rationale: executionNote ? `${rationale} (${executionNote})` : rationale,
          executed,
          executionNote,
        };
        pos.lastEvaluation = evaluation;
        const ev: PositionSupervisionEvent = {
          eventId: `sup-${crypto.randomBytes(4).toString('hex')}`,
          timestamp: nowIso,
          environment: pos.environment,
          positionId: pos.positionId,
          dealId: pos.dealId,
          brokerEpic: pos.brokerEpic,
          action: 'STRUCTURAL_EXIT',
          executed,
          previousStopLoss: pos.stopLoss,
          newStopLoss: pos.stopLoss,
          currentRMultiple,
          spreadToAtrPct,
          volatilityRatio,
          evHoldR,
          rationale: evaluation.rationale,
        };
        this.pushEvent(ev);
        if (executed) this.store.save();
        return { evaluation, event: ev };
      }

      // 2. Opportunity Cost Rotation (checked before generic EARLY_EXIT when superior eligible candidate exists)
      const positionStagnatingOrNearCap =
        evHoldR < 0.35 ||
        momentumDeterioration ||
        (currentRMultiple >= 0.65 && remainingRewardR !== null && remainingRewardR < 0.6);
      const strongHealthyWinner =
        trendAligned &&
        !momentumDeterioration &&
        higherTfAligned !== 'COUNTER' &&
        currentRMultiple > 0.3 &&
        evHoldR >= 0.45;

      if (
        bestAlt &&
        netOpportunityAdvantageR !== null &&
        netOpportunityAdvantageR >= 0.45 &&
        positionStagnatingOrNearCap &&
        !strongHealthyWinner
      ) {
        let executed = false;
        let executionNote: string | undefined;
        const rationale = `Opportunity rotation: closing ${pos.brokerEpic} (EV_hold=${evHoldR}R) to release $${pos.marginUsed.toFixed(2)} margin for ${bestAlt.epic} (${bestAlt.direction}, net advantage +${netOpportunityAdvantageR.toFixed(2)}R after costs)`;

        if (autoExits) {
          try {
            await this.riskEngine.closePosition(
              pos.positionId,
              'ATHEER Position Supervision',
              {
                idempotencyKey: `sup-rot-${pos.positionId}-${bestAlt.epic}-${Math.floor(nowMs / 60_000)}`,
                reason: rationale,
              }
            );
            executed = true;
          } catch (err) {
            executionNote = err instanceof Error ? err.message : 'Opportunity rotation close skipped';
          }
        } else {
          executionNote = 'Auto adaptive exits disabled; advisory OPPORTUNITY_ROTATION only';
        }

        const evaluation: PositionDecisionEvaluation = {
          evaluatedAt: nowIso,
          positionId: pos.positionId,
          dealId: pos.dealId,
          brokerEpic: pos.brokerEpic,
          action: 'OPPORTUNITY_ROTATION',
          urgency: 'MEDIUM',
          confidencePct: 74,
          proposedStopLoss: null,
          proposedTakeProfit: null,
          partialCloseRatio: null,
          priceAction,
          performance,
          expectedValue,
          alternativeOpportunity: bestAlt,
          netOpportunityAdvantageR,
          nextProtectiveAction: `Rotate freed capital into ${bestAlt.epic} via RiskAndOmsEngine preflight`,
          rationale: executionNote ? `${rationale} (${executionNote})` : rationale,
          executed,
          executionNote,
        };
        pos.lastEvaluation = evaluation;
        const ev: PositionSupervisionEvent = {
          eventId: `sup-${crypto.randomBytes(4).toString('hex')}`,
          timestamp: nowIso,
          environment: pos.environment,
          positionId: pos.positionId,
          dealId: pos.dealId,
          brokerEpic: pos.brokerEpic,
          action: 'OPPORTUNITY_ROTATION',
          executed,
          previousStopLoss: pos.stopLoss,
          newStopLoss: pos.stopLoss,
          currentRMultiple,
          spreadToAtrPct,
          volatilityRatio,
          evHoldR,
          rationale: evaluation.rationale,
        };
        this.pushEvent(ev);
        if (executed) this.store.save();
        return { evaluation, event: ev };
      }

      // 3. Early Exit Before Original Take-Profit when remaining EV becomes unattractive
      const earlyExitTriggered =
        currentRMultiple >= 0.45 &&
        ((evHoldR <= 0.10 &&
          momentumDeterioration &&
          (rejectionCandleDetected || failedBreakoutDetected || !trendAligned)) ||
          (pos.mfeR >= 1.0 &&
            currentRMultiple <= pos.mfeR * 0.55 &&
            (momentumDeterioration || rejectionCandleDetected) &&
            evHoldR < 0.25));

      if (earlyExitTriggered) {
        let executed = false;
        let executionNote: string | undefined;
        const rationale = `Early exit before TP: +${currentRMultiple}R captured (MFE +${pos.mfeR}R), EV_hold dropped to ${evHoldR}R with ${
          rejectionCandleDetected
            ? 'price rejection'
            : failedBreakoutDetected
            ? 'failed breakout'
            : 'momentum exhaustion'
        }`;

        if (autoExits) {
          try {
            await this.riskEngine.closePosition(
              pos.positionId,
              'ATHEER Position Supervision',
              {
                idempotencyKey: `sup-early-${pos.positionId}-${Math.floor(nowMs / 60_000)}`,
                reason: rationale,
              }
            );
            executed = true;
          } catch (err) {
            executionNote = err instanceof Error ? err.message : 'Early close skipped';
          }
        } else {
          executionNote = !authCheck.allowed
            ? `Blocked by Owner Authorization: ${authCheck.reasons.join(', ')}`
            : 'Auto adaptive exits disabled; advisory EARLY_EXIT only';
        }

        const evaluation: PositionDecisionEvaluation = {
          evaluatedAt: nowIso,
          positionId: pos.positionId,
          dealId: pos.dealId,
          brokerEpic: pos.brokerEpic,
          action: 'EARLY_EXIT',
          urgency: 'HIGH',
          confidencePct: 79,
          proposedStopLoss: null,
          proposedTakeProfit: null,
          partialCloseRatio: null,
          priceAction,
          performance,
          expectedValue,
          alternativeOpportunity: bestAlt,
          netOpportunityAdvantageR,
          nextProtectiveAction: 'Close position early to lock gains as expected remaining return turned unfavorable',
          rationale: executionNote ? `${rationale} (${executionNote})` : rationale,
          executed,
          executionNote,
        };
        pos.lastEvaluation = evaluation;
        const ev: PositionSupervisionEvent = {
          eventId: `sup-${crypto.randomBytes(4).toString('hex')}`,
          timestamp: nowIso,
          environment: pos.environment,
          positionId: pos.positionId,
          dealId: pos.dealId,
          brokerEpic: pos.brokerEpic,
          action: 'EARLY_EXIT',
          executed,
          previousStopLoss: pos.stopLoss,
          newStopLoss: pos.stopLoss,
          currentRMultiple,
          spreadToAtrPct,
          volatilityRatio,
          evHoldR,
          rationale: evaluation.rationale,
        };
        this.pushEvent(ev);
        if (executed) this.store.save();
        return { evaluation, event: ev };
      }

      // 4. Partial Close (scale out and realize partial profit when extended & decelerating)
      const minDeal = inst?.spec.minDealSize ?? 0.01;
      const step = inst?.spec.sizeIncrement || minDeal;
      const partialTriggerR = cfg.partialCloseTriggerR ?? 1.1;
      const partialFrac = cfg.partialCloseFraction ?? 0.5;
      const desiredClose = floorToDealStep(pos.size * partialFrac, step, pos.size);
      const remainingAfterPartial = Number((pos.size - desiredClose).toFixed(8));
      const canPartiallyClose =
        desiredClose >= minDeal &&
        remainingAfterPartial >= minDeal &&
        (pos.partialCloseCount ?? 0) === 0 &&
        currentRMultiple >= partialTriggerR &&
        (momentumDeterioration ||
          volatilityRatio >= cfg.volatilitySpikeMultiplier ||
          (remainingRewardR !== null && remainingRewardR <= 0.75));

      if (canPartiallyClose) {
        let executed = false;
        let executionNote: string | undefined;
        const rationale = `Partial close ${(partialFrac * 100).toFixed(0)}% (${desiredClose} units) at +${currentRMultiple}R: realizing partial gain while retaining ${remainingAfterPartial} upside`;

        if (autoExits) {
          try {
            await this.riskEngine.partialClosePosition(
              pos.positionId,
              desiredClose,
              'ATHEER Position Supervision',
              {
                idempotencyKey: `sup-part-${pos.positionId}-leg1`,
                reason: rationale,
              }
            );
            executed = true;
          } catch (err) {
            executionNote = err instanceof Error ? err.message : 'Partial close skipped';
          }
        } else {
          executionNote = !authCheck.allowed
            ? `Blocked by Owner Authorization: ${authCheck.reasons.join(', ')}`
            : 'Auto adaptive exits disabled; advisory PARTIAL_CLOSE only';
        }

        const evaluation: PositionDecisionEvaluation = {
          evaluatedAt: nowIso,
          positionId: pos.positionId,
          dealId: pos.dealId,
          brokerEpic: pos.brokerEpic,
          action: 'PARTIAL_CLOSE',
          urgency: 'MEDIUM',
          confidencePct: 76,
          proposedStopLoss: null,
          proposedTakeProfit: null,
          partialCloseRatio: partialFrac,
          priceAction,
          performance,
          expectedValue,
          alternativeOpportunity: bestAlt,
          netOpportunityAdvantageR,
          nextProtectiveAction: `Scale out ${desiredClose} units & keep ${remainingAfterPartial} under trailing protection`,
          rationale: executionNote ? `${rationale} (${executionNote})` : rationale,
          executed,
          executionNote,
        };
        pos.lastEvaluation = evaluation;
        const ev: PositionSupervisionEvent = {
          eventId: `sup-${crypto.randomBytes(4).toString('hex')}`,
          timestamp: nowIso,
          environment: pos.environment,
          positionId: pos.positionId,
          dealId: pos.dealId,
          brokerEpic: pos.brokerEpic,
          action: 'PARTIAL_CLOSE',
          executed,
          previousStopLoss: pos.stopLoss,
          newStopLoss: pos.stopLoss,
          currentRMultiple,
          spreadToAtrPct,
          volatilityRatio,
          evHoldR,
          rationale: evaluation.rationale,
        };
        this.pushEvent(ev);
        if (executed) this.store.save();
        return { evaluation, event: ev };
      }

      // 5. Monotonic Protective Stop-Loss Advancement (Breakeven / Trailing)
      const minStopDist = markPrice * ((inst?.spec.minStopDistancePct ?? 0.05) / 100);
      const ratchet = computeRatchetedTrailingStop({
        direction: pos.direction,
        entryPrice: pos.entryPrice,
        markPrice,
        currentStopLoss: pos.stopLoss,
        stopRiskDist,
        currentRMultiple,
        atr: fallbackAtr,
        candles,
        minStopDist,
        tickSize: inst?.spec.tickSize,
        spread,
        breakevenTriggerR: cfg.breakevenTriggerR,
        trailingTriggerR: cfg.trailingTriggerR,
        trailingDistanceR: cfg.trailingDistanceR,
      });

      if (ratchet.candidateSl !== null && ratchet.mode !== 'NONE') {
        const legacyEventAction: PositionSupervisionEvent['action'] =
          ratchet.mode === 'TRAILING' ? 'TRAIL_STOP_LOSS' : 'MOVE_SL_BREAKEVEN';
        const adaptiveAction: PositionAdaptiveAction =
          ratchet.mode === 'TRAILING' ? 'TRAIL_STOP' : 'PROTECT_PROFIT';

        let executed = false;
        let executionNote: string | undefined;
        let fullRationale = ratchet.rationale;
        const prevSl = pos.stopLoss;

        if (autoProtect) {
          try {
            await this.riskEngine.amendPosition(
              pos.positionId,
              ratchet.candidateSl,
              pos.takeProfit,
              'ATHEER Position Supervision'
            );
            executed = true;
          } catch (err) {
            executionNote = err instanceof Error ? err.message : 'session inactive';
            fullRationale += ` (Broker amend skipped: ${executionNote})`;
          }
        } else if (!authCheck.allowed) {
          executionNote = `Blocked by Owner Authorization: ${authCheck.reasons.join(', ')}`;
          fullRationale += ` (${executionNote})`;
        } else {
          executionNote = 'Auto-adjust disabled; advisory recommendation only';
          fullRationale += ` (${executionNote})`;
        }

        const evaluation: PositionDecisionEvaluation = {
          evaluatedAt: nowIso,
          positionId: pos.positionId,
          dealId: pos.dealId,
          brokerEpic: pos.brokerEpic,
          action: adaptiveAction,
          urgency: 'MEDIUM',
          confidencePct: 84,
          proposedStopLoss: ratchet.candidateSl,
          proposedTakeProfit: pos.takeProfit,
          partialCloseRatio: null,
          priceAction,
          performance,
          expectedValue,
          alternativeOpportunity: bestAlt,
          netOpportunityAdvantageR,
          nextProtectiveAction: `${ratchet.mode === 'TRAILING' ? 'Trail' : 'Lock'} SL at ${ratchet.candidateSl}`,
          rationale: fullRationale,
          executed,
          executionNote,
        };
        pos.lastEvaluation = evaluation;

        const ev: PositionSupervisionEvent = {
          eventId: `sup-${crypto.randomBytes(4).toString('hex')}`,
          timestamp: nowIso,
          environment: pos.environment,
          positionId: pos.positionId,
          dealId: pos.dealId,
          brokerEpic: pos.brokerEpic,
          action: legacyEventAction,
          executed,
          previousStopLoss: prevSl,
          newStopLoss: ratchet.candidateSl,
          currentRMultiple,
          spreadToAtrPct,
          volatilityRatio,
          evHoldR,
          rationale: fullRationale,
        };
        this.pushEvent(ev);
        if (executed) {
          this.store.appendAudit({
            actor: 'ATHEER Position Supervision',
            domain: 'POSITION_SUPERVISION',
            environment: pos.environment,
            action: legacyEventAction,
            correlationId: pos.dealId,
            summary: `${pos.brokerEpic}: ${fullRationale}`,
          });
          this.store.save();
        }
        return { evaluation, event: ev };
      }

      // 6. HOLD — thesis intact and expected holding value positive or neutral
      const holdRationale = `Hold thesis intact at ${currentRMultiple}R (MFE +${pos.mfeR}R, EV_hold=${evHoldR}R est.) · Regime ${regime} · Spread/ATR ${spreadToAtrPct}%`;
      const nextStep =
        currentRMultiple < cfg.breakevenTriggerR
          ? `Monitor toward +${cfg.breakevenTriggerR}R breakeven ratchet`
          : `Maintain trailing protection toward TP ${pos.takeProfit ?? 'open'}`;

      const evaluation: PositionDecisionEvaluation = {
        evaluatedAt: nowIso,
        positionId: pos.positionId,
        dealId: pos.dealId,
        brokerEpic: pos.brokerEpic,
        action: 'HOLD',
        urgency: 'LOW',
        confidencePct: Math.round(pTarget * 100),
        proposedStopLoss: pos.stopLoss,
        proposedTakeProfit: pos.takeProfit,
        partialCloseRatio: null,
        priceAction,
        performance,
        expectedValue,
        alternativeOpportunity: bestAlt,
        netOpportunityAdvantageR,
        nextProtectiveAction: nextStep,
        rationale: holdRationale,
        executed: false,
      };
      pos.lastEvaluation = evaluation;

      if (manualTrigger) {
        const holdEv: PositionSupervisionEvent = {
          eventId: `sup-${crypto.randomBytes(4).toString('hex')}`,
          timestamp: nowIso,
          environment: pos.environment,
          positionId: pos.positionId,
          dealId: pos.dealId,
          brokerEpic: pos.brokerEpic,
          action: 'HOLD',
          executed: false,
          previousStopLoss: pos.stopLoss,
          newStopLoss: pos.stopLoss,
          currentRMultiple,
          spreadToAtrPct,
          volatilityRatio,
          evHoldR,
          rationale: holdRationale,
        };
        this.pushEvent(holdEv);
        return { evaluation, event: holdEv };
      }

      return { evaluation, event: null };
    } finally {
      this.inFlightPositions.delete(pos.positionId);
    }
  }
}
