import type {
  BrokerEnvironment,
  Candle,
  CandleResolution,
  MarketFeedHealthStatus,
  MarketQuote,
} from './types.ts';

interface CachedCandles {
  candles: Candle[];
  fetchedAtMs: number;
}

export interface QuoteIngestOptions {
  maxSourceAgeMs?: number;
  abnormalMoveThresholdPct?: number;
  nowMs?: number;
}

export interface QuoteIngestResult {
  accepted: boolean;
  reason?: 'INVALID_BID_ASK' | 'OUT_OF_ORDER_TICK' | 'STALE_SOURCE_TIMESTAMP' | 'ABNORMAL_PRICE_MOVEMENT';
  quote: MarketQuote;
}

export interface CandleValidationOptions {
  resolution?: CandleResolution;
  excludeFormingBar?: boolean;
  maxCandleAgeMs?: number;
  nowMs?: number;
}

export interface CandleValidationResult {
  validCandles: Candle[];
  droppedCount: number;
  outOfOrderCount: number;
  formingBarExcluded: boolean;
  staleFeed: boolean;
  latestTimestamp: string | null;
  reasons: string[];
}

export function resolutionToMs(resolution: CandleResolution): number {
  switch (resolution) {
    case 'MINUTE':
      return 60_000;
    case 'MINUTE_5':
      return 5 * 60_000;
    case 'MINUTE_15':
      return 15 * 60_000;
    case 'HOUR':
      return 60 * 60_000;
    case 'HOUR_4':
      return 4 * 60 * 60_000;
    case 'DAY':
      return 24 * 60 * 60_000;
  }
}

/**
 * Validates historical OHLCV bars for numerical integrity, Bid/Ask ordering,
 * chronological consistency, staleness, and optional forming-bar exclusion.
 */
export function validateCandles(
  rawCandles: Candle[],
  options?: CandleValidationOptions
): CandleValidationResult {
  const nowMs = options?.nowMs ?? Date.now();
  const reasons: string[] = [];
  let droppedCount = 0;
  let outOfOrderCount = 0;
  let prevRawTs = -Infinity;

  const structurallyValid: Array<{ candle: Candle; tsMs: number }> = [];
  for (const c of rawCandles) {
    const tsMs = Date.parse(c.timestamp);
    if (!Number.isFinite(tsMs)) {
      droppedCount++;
      continue;
    }
    if (tsMs < prevRawTs) {
      outOfOrderCount++;
    }
    prevRawTs = tsMs;

    const nums = [
      c.openBid,
      c.highBid,
      c.lowBid,
      c.closeBid,
      c.openAsk,
      c.highAsk,
      c.lowAsk,
      c.closeAsk,
    ];
    if (nums.some((n) => !Number.isFinite(n) || n <= 0)) {
      droppedCount++;
      continue;
    }
    if (
      c.highBid < Math.max(c.openBid, c.closeBid) - 1e-8 ||
      c.lowBid > Math.min(c.openBid, c.closeBid) + 1e-8 ||
      c.highAsk < Math.max(c.openAsk, c.closeAsk) - 1e-8 ||
      c.lowAsk > Math.min(c.openAsk, c.closeAsk) + 1e-8
    ) {
      droppedCount++;
      continue;
    }
    if (c.closeAsk < c.closeBid - 1e-8 || c.openAsk < c.openBid - 1e-8) {
      droppedCount++;
      continue;
    }

    structurallyValid.push({ candle: c, tsMs });
  }

  structurallyValid.sort((a, b) => a.tsMs - b.tsMs);

  // Deduplicate identical bar timestamps (keeping latest copy)
  const deduped: Candle[] = [];
  for (const item of structurallyValid) {
    const prev = deduped[deduped.length - 1];
    if (prev && Date.parse(prev.timestamp) === item.tsMs) {
      deduped[deduped.length - 1] = item.candle;
      droppedCount++;
    } else {
      deduped.push(item.candle);
    }
  }

  if (droppedCount > 0) {
    reasons.push(`Filtered ${droppedCount} incomplete/malformed or duplicate OHLC bar(s)`);
  }
  if (outOfOrderCount > 0) {
    reasons.push(`Re-ordered ${outOfOrderCount} out-of-sequence OHLC bar(s)`);
  }

  let formingBarExcluded = false;
  let validCandles = deduped;
  if (options?.excludeFormingBar && options.resolution && validCandles.length > 1) {
    const resMs = resolutionToMs(options.resolution);
    const lastMs = Date.parse(validCandles[validCandles.length - 1].timestamp);
    if (Number.isFinite(lastMs) && nowMs - lastMs < resMs) {
      validCandles = validCandles.slice(0, -1);
      formingBarExcluded = true;
      reasons.push(`Excluded trailing incomplete ${options.resolution} forming bar`);
    }
  }

  const latestTs =
    validCandles.length > 0 ? validCandles[validCandles.length - 1].timestamp : null;
  let staleFeed = false;
  if (options?.maxCandleAgeMs && latestTs) {
    const ageMs = nowMs - Date.parse(latestTs);
    if (Number.isFinite(ageMs) && ageMs > options.maxCandleAgeMs) {
      staleFeed = true;
      reasons.push(
        `Latest completed candle is stale (${Math.round(ageMs / 1000)}s old > ${Math.round(
          options.maxCandleAgeMs / 1000
        )}s limit)`
      );
    }
  } else if (validCandles.length === 0) {
    staleFeed = true;
    reasons.push('No valid completed candles available');
  }

  return {
    validCandles,
    droppedCount,
    outOfOrderCount,
    formingBarExcluded,
    staleFeed,
    latestTimestamp: latestTs,
    reasons,
  };
}

interface FeedTelemetry {
  lastStreamTickAt: string | null;
  lastRestFallbackAt: string | null;
  reconnectCount: number;
  rejectedInvalidBidAskCount: number;
  rejectedOutOfOrderCount: number;
  abnormalMoveCount: number;
  candleValidationFailures: number;
}

function emptyTelemetry(): FeedTelemetry {
  return {
    lastStreamTickAt: null,
    lastRestFallbackAt: null,
    reconnectCount: 0,
    rejectedInvalidBidAskCount: 0,
    rejectedOutOfOrderCount: 0,
    abnormalMoveCount: 0,
    candleValidationFailures: 0,
  };
}

/**
 * Stores ONLY authentic market quotes and OHLCV bars ingested from Capital.com
 * REST and WebSocket endpoints. Never fabricates or extrapolates prices.
 * Distinguishes source market timestamps from server ingestion & processing times.
 */
export class MarketFeedStore {
  private quotesByEnv: Record<BrokerEnvironment, Record<string, MarketQuote>> = {
    DEMO: {},
    LIVE: {},
  };

  private candlesByKey: Map<string, CachedCandles> = new Map();

  private telemetryByEnv: Record<BrokerEnvironment, FeedTelemetry> = {
    DEMO: emptyTelemetry(),
    LIVE: emptyTelemetry(),
  };

  public getQuote(environment: BrokerEnvironment, epic: string): MarketQuote | undefined {
    return this.quotesByEnv[environment][epic];
  }

  public getAllQuotes(environment: BrokerEnvironment): Record<string, MarketQuote> {
    return { ...this.quotesByEnv[environment] };
  }

  public ingestQuote(
    environment: BrokerEnvironment,
    quote: MarketQuote,
    options?: QuoteIngestOptions
  ): QuoteIngestResult {
    const nowMs = options?.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const maxSourceAgeMs = options?.maxSourceAgeMs ?? 15_000;
    const abnormalMoveThresholdPct = options?.abnormalMoveThresholdPct ?? 12.0;
    const prev = this.quotesByEnv[environment][quote.brokerEpic];
    const telemetry = this.telemetryByEnv[environment];

    const sourceMs = Date.parse(quote.timestamp);
    const ingestedMs = Date.parse(quote.ingestedAt || nowIso);

    // 1. Validate finite positive Bid < Ask and valid timestamps
    if (
      !Number.isFinite(quote.bid) ||
      !Number.isFinite(quote.ask) ||
      quote.bid <= 0 ||
      quote.ask <= 0 ||
      quote.bid >= quote.ask ||
      !Number.isFinite(sourceMs)
    ) {
      telemetry.rejectedInvalidBidAskCount++;
      const rejectedQuote: MarketQuote = {
        ...(prev ?? quote),
        quality: prev ? prev.quality : 'UNKNOWN',
        qualityReason: `INVALID_BID_ASK (${quote.bid}/${quote.ask})`,
        processedAt: nowIso,
      };
      if (!prev) {
        this.quotesByEnv[environment][quote.brokerEpic] = {
          ...quote,
          quality: 'UNKNOWN',
          qualityReason: 'INVALID_BID_ASK',
          sourceTimestamp: quote.timestamp,
          processedAt: nowIso,
        };
      }
      return {
        accepted: false,
        reason: 'INVALID_BID_ASK',
        quote: prev ?? rejectedQuote,
      };
    }

    // 2. Reject out-of-order ticks relative to last valid broker source timestamp
    if (prev && prev.quality !== 'UNKNOWN') {
      const prevSourceMs = Date.parse(prev.sourceTimestamp ?? prev.timestamp);
      if (Number.isFinite(prevSourceMs) && sourceMs < prevSourceMs) {
        telemetry.rejectedOutOfOrderCount++;
        return {
          accepted: false,
          reason: 'OUT_OF_ORDER_TICK',
          quote: prev,
        };
      }
    }

    const validIngestedMs = Number.isFinite(ingestedMs) ? ingestedMs : nowMs;
    const sourceAgeMs = Math.max(0, nowMs - sourceMs);
    const ingestedAgeMs = Math.max(0, nowMs - validIngestedMs);
    const networkLatencyMs = Math.max(0, validIngestedMs - sourceMs);
    const spread = Number((quote.ask - quote.bid).toFixed(6));

    // 3. Stale source timestamp must NEVER become VALID merely because ingestedAt is fresh
    let quality = quote.quality;
    let qualityReason: string | undefined = quote.qualityReason;
    let reason: QuoteIngestResult['reason'] | undefined;
    let abnormalMoveDetected = false;

    if (sourceAgeMs > maxSourceAgeMs) {
      quality = 'STALE';
      qualityReason = `STALE_SOURCE_TIMESTAMP (source age ${Math.round(sourceAgeMs)}ms > ${maxSourceAgeMs}ms)`;
      reason = 'STALE_SOURCE_TIMESTAMP';
    }

    // 4. Abnormal single-tick price spike protection (> abnormalMoveThresholdPct vs previous valid quote)
    if (prev && prev.quality === 'VALID' && prev.bid > 0 && prev.ask > 0) {
      const prevMid = (prev.bid + prev.ask) / 2;
      const nextMid = (quote.bid + quote.ask) / 2;
      const movePct = prevMid > 0 ? (Math.abs(nextMid - prevMid) / prevMid) * 100 : 0;
      if (movePct > abnormalMoveThresholdPct) {
        abnormalMoveDetected = true;
        telemetry.abnormalMoveCount++;
        quality = 'GAP';
        qualityReason = `ABNORMAL_PRICE_MOVEMENT (${movePct.toFixed(2)}% jump from ${prevMid.toFixed(4)} to ${nextMid.toFixed(4)})`;
        reason = 'ABNORMAL_PRICE_MOVEMENT';
      }
    }

    const stored: MarketQuote = {
      ...prev,
      ...quote,
      spread,
      quality,
      qualityReason,
      sourceTimestamp: new Date(sourceMs).toISOString(),
      ingestedAt: new Date(validIngestedMs).toISOString(),
      processedAt: nowIso,
      lastValidUpdateAt: quality === 'VALID' ? nowIso : prev?.lastValidUpdateAt,
      sourceAgeMs,
      ingestedAgeMs,
      networkLatencyMs,
      abnormalMoveDetected,
    };

    this.quotesByEnv[environment][quote.brokerEpic] = stored;
    return {
      accepted: quality === 'VALID',
      reason,
      quote: stored,
    };
  }

  public upsertQuote(
    environment: BrokerEnvironment,
    quote: MarketQuote,
    options?: QuoteIngestOptions
  ): MarketQuote {
    return this.ingestQuote(environment, quote, options).quote;
  }

  public applyStreamingTickChecked(
    environment: BrokerEnvironment,
    instrumentId: string,
    tick: {
      brokerEpic: string;
      bid: number;
      ask: number;
      bidQty?: number | null;
      askQty?: number | null;
      timestamp: string;
    },
    options?: QuoteIngestOptions
  ): QuoteIngestResult {
    const nowMs = options?.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const prev = this.quotesByEnv[environment][tick.brokerEpic];
    const incoming: MarketQuote = {
      quoteId: `cap-ws-${tick.brokerEpic}-${nowMs}`,
      instrumentId: prev?.instrumentId ?? instrumentId,
      brokerEpic: tick.brokerEpic,
      bid: tick.bid,
      ask: tick.ask,
      bidQty: tick.bidQty ?? prev?.bidQty ?? null,
      askQty: tick.askQty ?? prev?.askQty ?? null,
      spread:
        Number.isFinite(tick.ask) && Number.isFinite(tick.bid)
          ? Number((tick.ask - tick.bid).toFixed(6))
          : 0,
      changePct24h: prev?.changePct24h ?? 0,
      high24h:
        prev?.high24h && Number.isFinite(tick.ask) && tick.ask > 0
          ? Math.max(prev.high24h, tick.ask)
          : tick.ask,
      low24h:
        prev?.low24h && Number.isFinite(tick.bid) && tick.bid > 0
          ? Math.min(prev.low24h, tick.bid)
          : tick.bid,
      source: environment === 'LIVE' ? 'CAPITAL_LIVE' : 'CAPITAL_DEMO',
      quality: 'VALID',
      volumeSemantics: 'VOLUME_UNCLASSIFIED',
      lastTradedVolume: prev?.lastTradedVolume ?? null,
      timestamp: tick.timestamp,
      ingestedAt: nowIso,
    };
    const res = this.ingestQuote(environment, incoming, options);
    if (res.accepted || res.reason === 'STALE_SOURCE_TIMESTAMP') {
      this.telemetryByEnv[environment].lastStreamTickAt = nowIso;
    }
    return res;
  }

  public applyStreamingTick(
    environment: BrokerEnvironment,
    instrumentId: string,
    tick: {
      brokerEpic: string;
      bid: number;
      ask: number;
      bidQty?: number | null;
      askQty?: number | null;
      timestamp: string;
    },
    options?: QuoteIngestOptions
  ): MarketQuote {
    return this.applyStreamingTickChecked(environment, instrumentId, tick, options).quote;
  }

  public setCandles(
    environment: BrokerEnvironment,
    epic: string,
    resolution: CandleResolution,
    candles: Candle[]
  ): void {
    const validated = validateCandles(candles, { resolution });
    if (validated.droppedCount > 0 || validated.outOfOrderCount > 0) {
      this.telemetryByEnv[environment].candleValidationFailures +=
        validated.droppedCount + validated.outOfOrderCount;
    }
    const key = `${environment}:${epic}:${resolution}`;
    this.candlesByKey.set(key, {
      candles: validated.validCandles,
      fetchedAtMs: Date.now(),
    });
  }

  public getCandles(
    environment: BrokerEnvironment,
    epic: string,
    resolution: CandleResolution,
    maxAgeMs = 4500
  ): Candle[] | null {
    const key = `${environment}:${epic}:${resolution}`;
    const entry = this.candlesByKey.get(key);
    if (!entry) return null;
    if (Date.now() - entry.fetchedAtMs > maxAgeMs) return null;
    return entry.candles;
  }

  public refreshFreshness(
    environment: BrokerEnvironment,
    maxAgeMs: number,
    nowMs = Date.now()
  ): void {
    const map = this.quotesByEnv[environment];
    for (const epic of Object.keys(map)) {
      const q = map[epic];
      if (!q) continue;
      const ingestedAgeMs = nowMs - new Date(q.ingestedAt).getTime();
      const sourceAgeMs = nowMs - new Date(q.sourceTimestamp ?? q.timestamp).getTime();
      const effectiveAge = Math.max(
        Number.isFinite(ingestedAgeMs) ? ingestedAgeMs : Infinity,
        Number.isFinite(sourceAgeMs) ? sourceAgeMs : Infinity
      );
      if (q.quality === 'VALID' && effectiveAge > maxAgeMs) {
        map[epic] = {
          ...q,
          quality: 'STALE',
          sourceAgeMs: Number.isFinite(sourceAgeMs) ? Math.max(0, sourceAgeMs) : undefined,
          ingestedAgeMs: Number.isFinite(ingestedAgeMs) ? Math.max(0, ingestedAgeMs) : undefined,
          qualityReason:
            sourceAgeMs > maxAgeMs
              ? `STALE_SOURCE_TIMESTAMP (${Math.round(sourceAgeMs)}ms)`
              : `STALE_INGESTION_AGE (${Math.round(ingestedAgeMs)}ms)`,
        };
      }
    }
  }

  public recordRestFallback(environment: BrokerEnvironment, atIso = new Date().toISOString()): void {
    this.telemetryByEnv[environment].lastRestFallbackAt = atIso;
  }

  public recordStreamReconnect(environment: BrokerEnvironment): void {
    this.telemetryByEnv[environment].reconnectCount++;
  }

  public recordCandleFailure(environment: BrokerEnvironment): void {
    this.telemetryByEnv[environment].candleValidationFailures++;
  }

  public getHealthStatus(
    environment: BrokerEnvironment,
    maxAgeMs: number,
    streamConnected: boolean
  ): MarketFeedHealthStatus {
    this.refreshFreshness(environment, maxAgeMs);
    const quotes = Object.values(this.quotesByEnv[environment]);
    const validQuoteCount = quotes.filter((q) => q.quality === 'VALID').length;
    const staleQuoteCount = quotes.filter((q) => q.quality !== 'VALID').length;
    const t = this.telemetryByEnv[environment];
    const now = Date.now();
    const lastRestMs = t.lastRestFallbackAt ? Date.parse(t.lastRestFallbackAt) : 0;
    const restFallbackActive = !streamConnected && lastRestMs > 0 && now - lastRestMs < 60_000;

    let status: MarketFeedHealthStatus['status'] = 'DISCONNECTED';
    let detail = 'No live market quotes ingested yet';
    if (streamConnected && validQuoteCount > 0) {
      status = t.abnormalMoveCount > 0 ? 'DEGRADED' : 'HEALTHY';
      detail = `WebSocket stream active (${validQuoteCount} valid, ${staleQuoteCount} stale/flagged)`;
    } else if (restFallbackActive && validQuoteCount > 0) {
      status = 'REST_FALLBACK';
      detail = `WebSocket disconnected; REST fallback polling active (${validQuoteCount} valid quotes)`;
    } else if (validQuoteCount > 0 || staleQuoteCount > 0) {
      status = validQuoteCount > 0 ? 'REST_FALLBACK' : 'DEGRADED';
      detail = `${validQuoteCount} valid / ${staleQuoteCount} stale quotes`;
    }

    return {
      environment,
      streamConnected,
      lastStreamTickAt: t.lastStreamTickAt,
      restFallbackActive,
      lastRestFallbackAt: t.lastRestFallbackAt,
      reconnectCount: t.reconnectCount,
      validQuoteCount,
      staleQuoteCount,
      rejectedInvalidBidAskCount: t.rejectedInvalidBidAskCount,
      rejectedOutOfOrderCount: t.rejectedOutOfOrderCount,
      abnormalMoveCount: t.abnormalMoveCount,
      candleValidationFailures: t.candleValidationFailures,
      status,
      detail,
    };
  }

  public clearEnvironment(environment: BrokerEnvironment): void {
    this.quotesByEnv[environment] = {};
    this.telemetryByEnv[environment] = emptyTelemetry();
    for (const k of this.candlesByKey.keys()) {
      if (k.startsWith(`${environment}:`)) {
        this.candlesByKey.delete(k);
      }
    }
  }
}
