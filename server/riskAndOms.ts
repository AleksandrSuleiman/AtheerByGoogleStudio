import crypto from 'crypto';
import type { CapitalComAdapter } from './capitalAdapter.ts';
import type { MarketFeedStore } from './marketFeed.ts';
import type { StateStore } from './store.ts';
import type {
  BrokerAccount,
  BrokerEnvironment,
  Instrument,
  OrderCommand,
  Position,
  RiskCheckItem,
  RiskPreflightRequest,
  RiskPreflightResult,
} from './types.ts';

interface ApprovalTokenRecord {
  approvalId: string;
  expiresAtMs: number;
  used: boolean;
  request: RiskPreflightRequest;
  specVersion: string;
  quoteId: string;
  executablePrice: number;
  estimatedMargin: number;
  policyRevision: number;
}

export class RiskAndOmsEngine {
  private approvals: Map<string, ApprovalTokenRecord> = new Map();
  private recentOrderTimestamps: number[] = [];

  constructor(
    private store: StateStore,
    private marketFeed: MarketFeedStore,
    private capitalAdapter: CapitalComAdapter
  ) {}

  /**
   * Reconciles accounts, open positions, and working orders directly from Capital.com
   * for the specified environment (DEMO or LIVE).
   */
  public async reconcileBrokerState(
    environment: BrokerEnvironment
  ): Promise<{ closedPositions: Position[]; changed: boolean }> {
    if (!this.capitalAdapter.hasActiveSession(environment)) {
      return { closedPositions: [], changed: false };
    }

    const nowIso = new Date().toISOString();
    const subAccounts = await this.capitalAdapter.fetchAccounts(environment);
    const activeSubId =
      this.capitalAdapter.getCurrentAccountId(environment) ??
      subAccounts.find((s) => s.preferred)?.accountId ??
      subAccounts[0]?.accountId ??
      null;
    const selectedSub =
      subAccounts.find((s) => s.accountId === activeSubId) ?? subAccounts[0];

    let changed = false;
    const targetAcc = this.store.state.accounts.find((a) => a.environment === environment);
    if (targetAcc && selectedSub) {
      const equity = Number((selectedSub.balance + selectedSub.profitLoss).toFixed(2));
      const availableMargin = Number(selectedSub.available.toFixed(2));
      // Capital.com balance.deposit is total cash/deposited balance, NOT margin locked in open trades.
      // Locked/used margin is the difference between account equity and available funds.
      const usedMargin = Math.max(0, Number((equity - availableMargin).toFixed(2)));
      if (
        targetAcc.accountId !== selectedSub.accountId ||
        targetAcc.balance !== selectedSub.balance ||
        targetAcc.equity !== equity ||
        targetAcc.availableMargin !== availableMargin
      ) {
        changed = true;
      }
      targetAcc.accountId = selectedSub.accountId;
      targetAcc.accountName = selectedSub.accountName;
      targetAcc.currency = selectedSub.currency;
      targetAcc.balance = selectedSub.balance;
      targetAcc.equity = equity;
      targetAcc.availableMargin = availableMargin;
      targetAcc.usedMargin = usedMargin;
      targetAcc.unrealizedPnl = selectedSub.profitLoss;
      targetAcc.peakEquity = Math.max(targetAcc.peakEquity || 0, targetAcc.equity);
      targetAcc.connected = true;
      targetAcc.mode = environment === 'LIVE' ? 'CAPITAL_LIVE' : 'CAPITAL_DEMO';
      targetAcc.lastReconciledAt = nowIso;
      targetAcc.subAccounts = subAccounts;
    }

    const accountId = targetAcc?.accountId ?? `${environment.toLowerCase()}-account`;

    // Reconcile open positions from Capital.com
    const { positions: liveOpen, quotes: posQuotes } = await this.capitalAdapter.fetchPositions(
      environment,
      accountId
    );
    for (const q of posQuotes) {
      this.marketFeed.upsertQuote(environment, q);
    }

    const liveOpenDealIds = new Set(liveOpen.map((p) => p.dealId));
    const prevOpen = this.store.state.positions.filter(
      (p) => p.environment === environment && p.status === 'OPEN'
    );
    const closedByBroker: Position[] = [];

    for (const prev of prevOpen) {
      if (!liveOpenDealIds.has(prev.dealId)) {
        const liveQ = this.marketFeed.getQuote(environment, prev.brokerEpic);
        const closePrice =
          prev.direction === 'BUY'
            ? liveQ?.bid ?? prev.currentBid ?? prev.entryPrice
            : liveQ?.ask ?? prev.currentAsk ?? prev.entryPrice;
        const inst = this.store.state.instruments.find((i) => i.brokerEpic === prev.brokerEpic);
        const contractSize = inst?.spec.contractSize ?? 1;
        const realized =
          prev.direction === 'BUY'
            ? (closePrice - prev.entryPrice) * prev.size * contractSize
            : (prev.entryPrice - closePrice) * prev.size * contractSize;
        const realizedRounded = Number(realized.toFixed(2));

        const closedRecord: Position = {
          ...prev,
          status: 'CLOSED',
          closePrice,
          realizedPnl: realizedRounded,
          unrealizedPnl: 0,
          closedAt: nowIso,
          lastReconciledAt: nowIso,
        };
        closedByBroker.push(closedRecord);
        changed = true;

        this.store.appendAudit({
          actor: 'Capital.com Broker',
          domain: 'OMS',
          environment,
          action: 'POSITION_CLOSED_BY_BROKER',
          correlationId: prev.dealId,
          summary: `${prev.direction} ${prev.size} ${prev.brokerEpic} closed externally by broker @ ${closePrice} (P&L ${realizedRounded >= 0 ? '+' : ''}$${realizedRounded.toFixed(2)})`,
        });
        this.store.pushNotification({
          category: 'POSITION',
          severity: realizedRounded >= 0 ? 'INFO' : 'WARNING',
          environment,
          title: `Broker Closed Position: ${prev.brokerEpic}`,
          message: `${prev.direction} ${prev.size} closed @ ${closePrice} · Est. P&L ${realizedRounded >= 0 ? '+' : ''}$${realizedRounded.toFixed(2)}`,
        });
      }
    }

    if (prevOpen.length !== liveOpen.length) {
      changed = true;
    }

    // Preserve historical CLOSED positions + newly closed-by-broker records alongside live OPEN positions
    const existingOther = this.store.state.positions.filter(
      (p) => p.environment !== environment || p.status === 'CLOSED'
    );
    const mergedClosed = [...closedByBroker, ...existingOther].slice(0, 120);
    this.store.state.positions = [...liveOpen, ...mergedClosed];

    // Reconcile active working orders from Capital.com
    const { orders: liveWorking, quotes: woQuotes } =
      await this.capitalAdapter.fetchWorkingOrders(environment, accountId);
    for (const q of woQuotes) {
      this.marketFeed.upsertQuote(environment, q);
    }

    const existingOrderMap = new Map(
      this.store.state.orders.map((o) => [o.dealId ?? o.commandId, o])
    );
    for (const wo of liveWorking) {
      if (wo.dealId && !existingOrderMap.has(wo.dealId)) {
        this.store.state.orders.unshift(wo);
        changed = true;
      }
    }
    if (this.store.state.orders.length > 200) {
      this.store.state.orders.length = 200;
    }

    this.store.save();
    return { closedPositions: closedByBroker, changed };
  }

  public refreshAccountMarkToMarket(): void {
    for (const acc of this.store.state.accounts) {
      if (!acc.connected) continue;
      const quotes = this.marketFeed.getAllQuotes(acc.environment);
      const openPositions = this.store.state.positions.filter(
        (p) => p.environment === acc.environment && p.status === 'OPEN'
      );
      let unrealized = 0;
      for (const pos of openPositions) {
        const inst = this.store.state.instruments.find(
          (i) => i.brokerEpic === pos.brokerEpic || i.instrumentId === pos.instrumentId
        );
        const q = quotes[pos.brokerEpic];
        if (q) {
          pos.currentBid = q.bid;
          pos.currentAsk = q.ask;
          const markPrice = pos.direction === 'BUY' ? q.bid : q.ask;
          const contractSize = inst?.spec.contractSize ?? 1;
          const pnl =
            pos.direction === 'BUY'
              ? (markPrice - pos.entryPrice) * pos.size * contractSize
              : (pos.entryPrice - markPrice) * pos.size * contractSize;
          pos.unrealizedPnl = Number(pnl.toFixed(2));
        }
        unrealized += pos.unrealizedPnl;
      }
      if (openPositions.length > 0) {
        acc.unrealizedPnl = Number(unrealized.toFixed(2));
        acc.equity = Number((acc.balance + acc.unrealizedPnl).toFixed(2));
        acc.usedMargin = Math.max(0, Number(acc.usedMargin.toFixed(2)));
        acc.availableMargin = Math.max(0, Number((acc.equity - acc.usedMargin).toFixed(2)));
        acc.peakEquity = Math.max(acc.peakEquity, acc.equity);
      } else {
        acc.unrealizedPnl = 0;
        acc.usedMargin = Math.max(0, Number((acc.equity - acc.availableMargin).toFixed(2)));
      }
    }
  }

  public async evaluatePreflight(req: RiskPreflightRequest): Promise<RiskPreflightResult> {
    this.refreshAccountMarkToMarket();
    const state = this.store.state;
    const checks: RiskCheckItem[] = [];
    const reasons: string[] = [];

    const account = state.accounts.find(
      (a) => a.accountId === req.accountId && a.environment === req.environment
    );
    let inst = state.instruments.find((i) => i.instrumentId === req.instrumentId);

    // Refresh authentic dealing rules & live bid/ask from Capital.com when session active
    if (inst && this.capitalAdapter.hasActiveSession(req.environment)) {
      try {
        const detail = await this.capitalAdapter.fetchMarketDetail(
          req.environment,
          inst.brokerEpic
        );
        inst.marketStatus = detail.instrument.marketStatus;
        inst.accountEligibility = detail.instrument.accountEligibility;
        inst.spec = detail.instrument.spec;
        if (detail.quote) {
          this.marketFeed.upsertQuote(req.environment, detail.quote);
        }
      } catch {
        // Use latest cached broker quote if REST detail temporarily unavailable
      }
    }

    const quote = inst ? this.marketFeed.getQuote(req.environment, inst.brokerEpic) : undefined;
    const policy = state.riskPolicy[req.environment];

    // 1. Broker session & Environment / Live Arming check
    if (!account) {
      checks.push({
        code: 'ENV_ACCOUNT_MISMATCH',
        label: 'Environment & Account Binding',
        status: 'FAIL',
        detail: `Account ${req.accountId} not bound to ${req.environment}`,
      });
      reasons.push('Account/environment mismatch');
    } else if (!this.capitalAdapter.hasActiveSession(req.environment) || !account.connected) {
      checks.push({
        code: 'BROKER_SESSION_REQUIRED',
        label: 'Capital.com Session',
        status: 'FAIL',
        detail: `Authenticate Capital.com ${req.environment} credentials in API Vault before submitting real orders`,
      });
      reasons.push(`Capital.com ${req.environment} session disconnected`);
    } else if (req.environment === 'LIVE' && !account.liveArmed) {
      checks.push({
        code: 'LIVE_DISARMED',
        label: 'Live Execution Arming',
        status: 'FAIL',
        detail: 'Live writer is DISARMED; arm in Demo / Live Selector after verifying readiness checks',
      });
      reasons.push('Live execution disarmed');
    } else {
      checks.push({
        code: 'ENV_ACCOUNT_OK',
        label: 'Capital.com Session & Binding',
        status: 'PASS',
        detail: `${req.environment} · ${account.accountName} (${account.currency}) authenticated`,
      });
    }

    // 2. Emergency control check
    const emergency = state.emergency;
    const blockedByEmergency =
      emergency.globalNewEntriesBlocked ||
      (req.environment === 'DEMO' && emergency.demoNewEntriesBlocked) ||
      (req.environment === 'LIVE' && emergency.liveNewEntriesBlocked) ||
      (inst && emergency.blockedEpics.includes(inst.brokerEpic)) ||
      (req.strategyId && emergency.blockedStrategyIds.includes(req.strategyId));

    if (blockedByEmergency) {
      checks.push({
        code: 'EMERGENCY_BLOCK',
        label: 'Emergency Control Plane',
        status: 'FAIL',
        detail: emergency.reason ?? 'New entries blocked by Emergency Controls',
      });
      reasons.push('Blocked by Emergency Controls');
    } else {
      checks.push({
        code: 'EMERGENCY_CLEAR',
        label: 'Emergency Control Plane',
        status: 'PASS',
        detail: 'No active entry halt on environment or instrument',
      });
    }

    // 3. Instrument & Market status
    if (!inst) {
      checks.push({
        code: 'INSTRUMENT_MISSING',
        label: 'Instrument Specification',
        status: 'FAIL',
        detail: 'Instrument not found in Capital.com catalogue',
      });
      reasons.push('Instrument missing');
    } else if (inst.marketStatus !== 'TRADEABLE') {
      checks.push({
        code: 'MARKET_NOT_TRADEABLE',
        label: 'Broker Dealing Status',
        status: 'FAIL',
        detail: `${inst.brokerEpic} status on Capital.com is ${inst.marketStatus}`,
      });
      reasons.push(`Market status ${inst.marketStatus}`);
    } else {
      checks.push({
        code: 'INSTRUMENT_OK',
        label: 'Instrument & Market Status',
        status: 'PASS',
        detail: `${inst.brokerEpic} (${inst.spec.specVersion}) TRADEABLE`,
      });
    }

    // 4. Quote freshness & side pricing
    const quoteAgeMs = quote ? Date.now() - new Date(quote.ingestedAt).getTime() : Infinity;
    if (!quote || quote.quality !== 'VALID' || quoteAgeMs > policy.maxQuoteAgeMs) {
      checks.push({
        code: 'QUOTE_STALE_OR_UNKNOWN',
        label: 'Market Data Freshness',
        status: 'FAIL',
        detail: `Capital.com quote ${quote?.quality ?? 'UNAVAILABLE'} (age ${
          Number.isFinite(quoteAgeMs) ? `${quoteAgeMs}ms` : 'N/A'
        })`,
      });
      reasons.push('Stale or unavailable Capital.com quote');
    } else {
      checks.push({
        code: 'QUOTE_VALID',
        label: 'Market Data Freshness',
        status: 'PASS',
        detail: `Bid ${quote.bid} / Ask ${quote.ask} · ${quoteAgeMs}ms old (${quote.source})`,
      });
    }

    const executablePrice =
      req.orderType === 'MARKET'
        ? req.direction === 'BUY'
          ? quote?.ask ?? 0
          : quote?.bid ?? 0
        : req.limitOrStopPrice ?? (req.direction === 'BUY' ? quote?.ask ?? 0 : quote?.bid ?? 0);

    // 5. Size & dealing increment validation
    const size = Number(req.requestedSize);
    if (inst) {
      if (!Number.isFinite(size) || size < inst.spec.minDealSize || size > inst.spec.maxDealSize) {
        checks.push({
          code: 'SIZE_OUT_OF_BOUNDS',
          label: 'Broker Dealing Size Bounds',
          status: 'FAIL',
          detail: `Requested ${size} outside Capital.com [${inst.spec.minDealSize}, ${inst.spec.maxDealSize}]`,
        });
        reasons.push('Order size outside broker bounds');
      } else {
        checks.push({
          code: 'SIZE_BOUNDS_OK',
          label: 'Broker Dealing Size Bounds',
          status: 'PASS',
          detail: `${size} units within [${inst.spec.minDealSize}, ${inst.spec.maxDealSize}]`,
        });
      }
    }

    // 6. Stop-loss requirement & minimum stop distance
    let stopDistance = 0;
    if (
      policy.requireStopLoss &&
      (req.stopLoss === undefined || req.stopLoss === null || !Number.isFinite(req.stopLoss))
    ) {
      checks.push({
        code: 'STOP_LOSS_REQUIRED',
        label: 'Stop-Loss Guardrail',
        status: 'FAIL',
        detail: 'Central Risk Policy requires an explicit stop-loss on every entry',
      });
      reasons.push('Stop-loss required by policy');
    } else if (inst && executablePrice > 0 && req.stopLoss !== undefined && req.stopLoss !== null) {
      const validSide =
        req.direction === 'BUY' ? req.stopLoss < executablePrice : req.stopLoss > executablePrice;
      stopDistance = Math.abs(executablePrice - req.stopLoss);
      const minStopDist = executablePrice * (inst.spec.minStopDistancePct / 100);
      if (!validSide) {
        checks.push({
          code: 'STOP_LOSS_WRONG_SIDE',
          label: 'Stop-Loss Guardrail',
          status: 'FAIL',
          detail: `${req.direction} stop-loss (${req.stopLoss}) must be ${
            req.direction === 'BUY' ? 'below' : 'above'
          } entry (${executablePrice})`,
        });
        reasons.push('Stop-loss on wrong side of entry price');
      } else if (stopDistance < minStopDist) {
        checks.push({
          code: 'STOP_TOO_CLOSE',
          label: 'Stop-Loss Guardrail',
          status: 'FAIL',
          detail: `Stop distance ${stopDistance.toFixed(4)} below broker minimum ${minStopDist.toFixed(4)}`,
        });
        reasons.push('Stop distance below broker minimum');
      } else {
        checks.push({
          code: 'STOP_LOSS_OK',
          label: 'Stop-Loss Guardrail',
          status: 'PASS',
          detail: `Stop at ${req.stopLoss} (distance ${stopDistance.toFixed(4)})`,
        });
      }
    }

    // 7. Financial calculations: notional, margin, worst-case risk, recommended size
    const contractSize = inst?.spec.contractSize ?? 1;
    const marginFactor = (inst?.spec.marginFactorPct ?? 5) / 100;
    const estimatedNotional = executablePrice * size * contractSize;
    const estimatedMargin = estimatedNotional * marginFactor;
    const estimatedSpreadCost = (quote?.spread ?? 0) * size * contractSize;
    // For MARKET orders, executablePrice is already on the entry side (ask for BUY, bid for SELL),
    // so stopDistance = |executablePrice - stopLoss| already embeds the entry-to-exit spread.
    const spreadAllowance =
      req.orderType !== 'MARKET' && state.positionSizing.includeEstimatedCosts
        ? estimatedSpreadCost
        : 0;
    const worstCaseRiskCash =
      stopDistance > 0
        ? stopDistance * size * contractSize + spreadAllowance
        : estimatedMargin;
    const equity = account && account.equity > 0 ? account.equity : 0;
    const worstCaseRiskPct = equity > 0 ? (worstCaseRiskCash / equity) * 100 : 100;

    let recommendedSize = size;
    if (inst && stopDistance > 0 && account && account.equity > 0) {
      const maxCashRisk = account.equity * (policy.maxRiskPerTradePct / 100);
      const unitSpreadAllowance =
        req.orderType !== 'MARKET' && state.positionSizing.includeEstimatedCosts
          ? (quote?.spread ?? 0) * contractSize
          : 0;
      const riskPerUnit = stopDistance * contractSize + unitSpreadAllowance;
      const rawRec = riskPerUnit > 0 ? maxCashRisk / riskPerUnit : 0;
      const step = inst.spec.sizeIncrement || 0.01;
      const stepStr = step.toString();
      const stepDecimals = stepStr.includes('.') ? Math.min(8, stepStr.split('.')[1].length) : 0;
      recommendedSize = Math.max(
        0,
        Number((Math.floor(rawRec / step) * step).toFixed(stepDecimals))
      );
    }

    if (account && account.equity > 0 && worstCaseRiskPct > policy.maxRiskPerTradePct) {
      checks.push({
        code: 'PER_TRADE_RISK_EXCEEDED',
        label: 'Per-Trade Risk Cap',
        status: 'FAIL',
        detail: `Estimated risk ${worstCaseRiskPct.toFixed(2)}% ($${worstCaseRiskCash.toFixed(
          2
        )}) exceeds ${policy.maxRiskPerTradePct}% cap (max size: ${recommendedSize})`,
      });
      reasons.push(`Risk ${worstCaseRiskPct.toFixed(2)}% exceeds ${policy.maxRiskPerTradePct}% cap`);
    } else if (account && account.equity > 0) {
      checks.push({
        code: 'PER_TRADE_RISK_OK',
        label: 'Per-Trade Risk Cap',
        status: 'PASS',
        detail: `${worstCaseRiskPct.toFixed(2)}% ($${worstCaseRiskCash.toFixed(2)}) within ${
          policy.maxRiskPerTradePct
        }% cap`,
      });
    }

    // 8. Margin reserve & concurrent positions
    if (account && account.connected) {
      const currentUsedMargin = Math.max(0, account.usedMargin);
      const postUsedMargin = currentUsedMargin + estimatedMargin;
      const postMarginReservePct =
        account.equity > 0 ? ((account.equity - postUsedMargin) / account.equity) * 100 : 0;
      if (
        estimatedMargin > account.availableMargin ||
        postMarginReservePct < policy.marginReserveMinPct
      ) {
        checks.push({
          code: 'MARGIN_RESERVE_BREACH',
          label: 'Margin Reserve & Utilization',
          status: 'FAIL',
          detail:
            estimatedMargin > account.availableMargin
              ? `Est. margin $${estimatedMargin.toFixed(2)} exceeds available margin $${account.availableMargin.toFixed(2)}`
              : `Post-trade margin reserve ${postMarginReservePct.toFixed(
                  1
                )}% below minimum ${policy.marginReserveMinPct}% (est. margin $${estimatedMargin.toFixed(2)})`,
        });
        reasons.push('Insufficient margin reserve');
      } else {
        checks.push({
          code: 'MARGIN_RESERVE_OK',
          label: 'Margin Reserve & Utilization',
          status: 'PASS',
          detail: `Est. margin $${estimatedMargin.toFixed(2)} · post-trade reserve ${postMarginReservePct.toFixed(
            1
          )}% (min ${policy.marginReserveMinPct}%)`,
        });
      }

      const openCount = state.positions.filter(
        (p) => p.environment === req.environment && p.status === 'OPEN'
      ).length;
      if (openCount >= policy.maxConcurrentPositions) {
        checks.push({
          code: 'MAX_POSITIONS_REACHED',
          label: 'Concurrent Position Limit',
          status: 'FAIL',
          detail: `${openCount}/${policy.maxConcurrentPositions} positions already open`,
        });
        reasons.push('Max concurrent positions reached');
      } else {
        checks.push({
          code: 'MAX_POSITIONS_OK',
          label: 'Concurrent Position Limit',
          status: 'PASS',
          detail: `${openCount}/${policy.maxConcurrentPositions} open positions`,
        });
      }

      const drawdownPct =
        account.peakEquity > 0
          ? Math.max(0, ((account.peakEquity - account.equity) / account.peakEquity) * 100)
          : 0;
      if (drawdownPct >= policy.maxDrawdownPct) {
        checks.push({
          code: 'DRAWDOWN_CAP',
          label: 'Drawdown Circuit Breaker',
          status: 'FAIL',
          detail: `Drawdown ${drawdownPct.toFixed(2)}% breached ${policy.maxDrawdownPct}% policy cap`,
        });
        reasons.push('Drawdown limit breached');
      } else {
        checks.push({
          code: 'DRAWDOWN_OK',
          label: 'Drawdown Circuit Breaker',
          status: 'PASS',
          detail: `Drawdown ${drawdownPct.toFixed(2)}% within ${policy.maxDrawdownPct}% limit`,
        });
      }
    }

    // 9. Order rate limit
    const oneMinAgo = Date.now() - 60_000;
    this.recentOrderTimestamps = this.recentOrderTimestamps.filter((ts) => ts >= oneMinAgo);
    if (this.recentOrderTimestamps.length >= policy.maxOrdersPerMinute) {
      checks.push({
        code: 'ORDER_RATE_LIMIT',
        label: 'Order Rate Limiter',
        status: 'FAIL',
        detail: `${this.recentOrderTimestamps.length}/${policy.maxOrdersPerMinute} orders in last 60s`,
      });
      reasons.push('Order rate limit exceeded');
    }

    const approved = reasons.length === 0 && Boolean(account && inst && quote);
    let approvalId: string | null = null;
    let expiresAt: string | null = null;

    if (approved && account && inst && quote) {
      approvalId = `rsk-${crypto.randomBytes(5).toString('hex')}`;
      const expMs = Date.now() + 45_000;
      expiresAt = new Date(expMs).toISOString();
      this.approvals.set(approvalId, {
        approvalId,
        expiresAtMs: expMs,
        used: false,
        request: req,
        specVersion: inst.spec.specVersion,
        quoteId: quote.quoteId,
        executablePrice,
        estimatedMargin,
        policyRevision: policy.revision,
      });
    }

    return {
      approvalId,
      decision: approved ? 'APPROVE' : 'REJECT',
      expiresAt,
      environment: req.environment,
      accountId: req.accountId,
      instrumentId: req.instrumentId,
      specVersion: inst?.spec.specVersion ?? 'UNKNOWN',
      quoteId: quote?.quoteId ?? 'UNAVAILABLE',
      quoteAgeMs: Number.isFinite(quoteAgeMs) ? Math.round(quoteAgeMs) : -1,
      executablePrice: Number(
        executablePrice.toFixed(
          Math.abs(executablePrice) < 0.05 ? 7 : Math.abs(executablePrice) < 5 ? 5 : 4
        )
      ),
      estimatedNotional: Number(estimatedNotional.toFixed(2)),
      estimatedMargin: Number(estimatedMargin.toFixed(2)),
      estimatedSpreadCost: Number(estimatedSpreadCost.toFixed(2)),
      worstCaseRiskCash: Number(worstCaseRiskCash.toFixed(2)),
      worstCaseRiskPct: Number(worstCaseRiskPct.toFixed(2)),
      recommendedSize,
      checks,
      reasons,
    };
  }

  public async executeApprovedOrder(
    approvalId: string,
    actor: string
  ): Promise<OrderCommand> {
    const token = this.approvals.get(approvalId);
    if (!token) {
      throw new Error('Risk approval token missing or unrecognized');
    }
    if (token.used) {
      throw new Error('Risk approval token already consumed (duplicate submit prevented)');
    }
    if (Date.now() > token.expiresAtMs) {
      this.approvals.delete(approvalId);
      throw new Error('Risk approval token expired; run preflight again');
    }

    token.used = true;
    const req = token.request;
    const state = this.store.state;
    const account = state.accounts.find(
      (a) => a.accountId === req.accountId && a.environment === req.environment
    );
    const inst = state.instruments.find((i) => i.instrumentId === req.instrumentId);

    if (!account || !inst) {
      throw new Error('Account or instrument no longer valid for approval token');
    }
    if (!this.capitalAdapter.hasActiveSession(req.environment)) {
      throw new Error(`Capital.com ${req.environment} session inactive — cannot route order`);
    }
    if (req.environment === 'LIVE' && !account.liveArmed) {
      throw new Error('Cross-gate safety block: Live account is disarmed');
    }

    this.recentOrderTimestamps.push(Date.now());
    const nowIso = new Date().toISOString();
    const commandId = `cmd-${crypto.randomBytes(4).toString('hex')}`;
    const correlationId = `corr-${crypto.randomBytes(4).toString('hex')}`;

    const command: OrderCommand = {
      commandId,
      correlationId,
      dealReference: null,
      dealId: null,
      environment: req.environment,
      accountId: req.accountId,
      instrumentId: req.instrumentId,
      brokerEpic: inst.brokerEpic,
      specVersion: token.specVersion,
      origin: req.origin,
      strategyId: req.strategyId ?? null,
      strategyVersion: req.strategyId
        ? state.strategies.find((s) => s.strategyId === req.strategyId)?.version ?? null
        : null,
      direction: req.direction,
      orderType: req.orderType,
      size: req.requestedSize,
      requestedPrice: token.executablePrice,
      executedPrice: null,
      stopLoss: req.stopLoss ?? null,
      takeProfit: req.takeProfit ?? null,
      riskApprovalId: approvalId,
      riskPolicyRevision: token.policyRevision,
      state: 'SUBMISSION_PENDING',
      rejectReason: null,
      brokerResponseSummary: `Persisted before Capital.com ${req.environment} submission`,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    state.orders.unshift(command);
    this.store.save();

    try {
      command.state = 'SUBMITTED';
      const submitRes = await this.capitalAdapter.submitOrder(req.environment, {
        epic: inst.brokerEpic,
        direction: req.direction,
        size: req.requestedSize,
        orderType: req.orderType,
        level: req.orderType === 'MARKET' ? undefined : req.limitOrStopPrice,
        stopLevel: req.stopLoss ?? null,
        profitLevel: req.takeProfit ?? null,
      });
      command.dealReference = submitRes.dealReference;
      const confirm = await this.capitalAdapter.getConfirmation(
        req.environment,
        submitRes.dealReference
      );

      if (confirm.dealStatus === 'ACCEPTED') {
        const positionDealId = confirm.affectedDeals?.[0]?.dealId ?? confirm.dealId ?? submitRes.dealReference;
        command.dealId = positionDealId;
        command.executedPrice = confirm.level ?? token.executablePrice;
        command.state = req.orderType === 'MARKET' ? 'RECONCILED' : 'CONFIRMED';
        command.brokerResponseSummary = `Capital.com ${req.environment} deal confirmed (${positionDealId})`;
        // Sync authoritative Capital.com positions, working orders, and account balances
        await this.reconcileBrokerState(req.environment);
      } else {
        command.state = 'REJECTED';
        command.rejectReason = confirm.reason ?? confirm.status ?? 'Rejected by Capital.com';
        command.brokerResponseSummary = `Capital.com rejected: ${command.rejectReason}`;
      }
    } catch (err) {
      command.state = 'UNKNOWN';
      command.brokerResponseSummary =
        err instanceof Error
          ? `${err.message} (reconcile required before any retry)`
          : 'Broker transport ambiguity; reconcile required';

      state.incidents.unshift({
        incidentId: `INC-${String(state.incidents.length + 1).padStart(3, '0')}`,
        severity: 'HIGH',
        status: 'OPEN',
        environment: req.environment,
        title: `Ambiguous Broker Response (${command.commandId})`,
        summary: `Order ${command.direction} ${command.size} ${command.brokerEpic} entered UNKNOWN; blind retry suppressed pending read-only /confirms reconciliation.`,
        blocksNewEntries: false,
        owner: actor,
        createdAt: new Date().toISOString(),
        resolvedAt: null,
      });
    }

    command.updatedAt = new Date().toISOString();
    this.refreshAccountMarkToMarket();

    this.store.appendAudit({
      actor,
      domain: 'OMS',
      environment: req.environment,
      action: `ORDER_${command.state}`,
      correlationId,
      summary: `${command.direction} ${command.size} ${command.brokerEpic} -> ${command.state} (${
        command.dealId ?? command.dealReference ?? 'N/A'
      })`,
    });

    this.store.pushNotification({
      category: 'ORDER',
      severity:
        command.state === 'UNKNOWN' ? 'CRITICAL' : command.state === 'REJECTED' ? 'WARNING' : 'INFO',
      environment: req.environment,
      title: `Order ${command.state}: ${command.direction} ${command.brokerEpic}`,
      message: `${command.size} units @ ${command.executedPrice ?? command.requestedPrice} (${command.brokerResponseSummary})`,
    });

    this.store.save();
    return command;
  }

  public async reconcileUnknownOrder(commandId: string, actor: string): Promise<OrderCommand> {
    const cmd = this.store.state.orders.find((o) => o.commandId === commandId);
    if (!cmd) throw new Error('Order command not found');
    if (cmd.state !== 'UNKNOWN') return cmd;

    if (!this.capitalAdapter.hasActiveSession(cmd.environment)) {
      throw new Error(`Capital.com ${cmd.environment} session required to reconcile order`);
    }

    if (cmd.dealReference) {
      const confirm = await this.capitalAdapter.getConfirmation(cmd.environment, cmd.dealReference);
      if (confirm.dealStatus === 'ACCEPTED') {
        cmd.dealId = confirm.affectedDeals?.[0]?.dealId ?? confirm.dealId ?? cmd.dealReference;
        cmd.executedPrice = confirm.level ?? cmd.requestedPrice;
        cmd.state = 'RECONCILED';
        cmd.brokerResponseSummary = `Reconciled via GET /confirms/${cmd.dealReference}`;
        await this.reconcileBrokerState(cmd.environment);
      } else {
        cmd.state = 'REJECTED';
        cmd.rejectReason = confirm.reason ?? 'Confirmed no fill on Capital.com';
        cmd.brokerResponseSummary = `Reconciled as REJECTED via GET /confirms/${cmd.dealReference}`;
      }
    } else {
      await this.reconcileBrokerState(cmd.environment);
      cmd.state = 'REJECTED';
      cmd.rejectReason = 'No dealReference returned prior to transport failure; verified via broker state';
      cmd.brokerResponseSummary = 'Reconciled against live Capital.com /positions & /workingorders';
    }

    cmd.updatedAt = new Date().toISOString();
    this.store.appendAudit({
      actor,
      domain: 'OMS',
      environment: cmd.environment,
      action: 'ORDER_RECONCILED_FROM_UNKNOWN',
      correlationId: cmd.correlationId,
      summary: `${cmd.commandId} resolved from UNKNOWN -> ${cmd.state}`,
    });
    this.store.save();
    return cmd;
  }

  public async closePosition(positionId: string, actor: string): Promise<Position> {
    const pos = this.store.state.positions.find((p) => p.positionId === positionId);
    if (!pos) throw new Error('Position not found');
    if (pos.status === 'CLOSED') return pos;

    if (!this.capitalAdapter.hasActiveSession(pos.environment)) {
      throw new Error(`Capital.com ${pos.environment} session inactive — cannot close position`);
    }

    const res = await this.capitalAdapter.closePosition(pos.environment, pos.dealId);
    let closePrice = pos.direction === 'BUY' ? pos.currentBid : pos.currentAsk;
    if (res.dealReference) {
      try {
        const confirm = await this.capitalAdapter.getConfirmation(pos.environment, res.dealReference);
        if (typeof confirm.level === 'number') {
          closePrice = confirm.level;
        }
      } catch {
        // Proceed with reconciliation
      }
    }

    const inst = this.store.state.instruments.find((i) => i.brokerEpic === pos.brokerEpic);
    const contractSize = inst?.spec.contractSize ?? 1;
    const realized =
      pos.direction === 'BUY'
        ? (closePrice - pos.entryPrice) * pos.size * contractSize
        : (pos.entryPrice - closePrice) * pos.size * contractSize;

    pos.status = 'CLOSED';
    pos.closePrice = closePrice;
    pos.realizedPnl = Number(realized.toFixed(2));
    pos.closedAt = new Date().toISOString();
    pos.lastReconciledAt = pos.closedAt;

    await this.reconcileBrokerState(pos.environment);

    this.store.appendAudit({
      actor,
      domain: 'OMS',
      environment: pos.environment,
      action: 'POSITION_CLOSED',
      correlationId: pos.dealId,
      summary: `Closed ${pos.direction} ${pos.size} ${pos.brokerEpic} @ ${closePrice} on Capital.com ${pos.environment}`,
    });
    this.store.pushNotification({
      category: 'POSITION',
      severity: 'INFO',
      environment: pos.environment,
      title: `Position Closed: ${pos.brokerEpic}`,
      message: `Closed @ ${closePrice} on Capital.com ${pos.environment}`,
    });
    this.store.save();
    return pos;
  }

  public async amendPosition(
    positionId: string,
    stopLoss: number | null,
    takeProfit: number | null,
    actor: string
  ): Promise<Position> {
    const pos = this.store.state.positions.find((p) => p.positionId === positionId);
    if (!pos) throw new Error('Position not found');

    if (!this.capitalAdapter.hasActiveSession(pos.environment)) {
      throw new Error(`Capital.com ${pos.environment} session inactive — cannot amend position`);
    }

    await this.capitalAdapter.amendPosition(pos.environment, pos.dealId, stopLoss, takeProfit);
    await this.reconcileBrokerState(pos.environment);

    this.store.appendAudit({
      actor,
      domain: 'OMS',
      environment: pos.environment,
      action: 'POSITION_AMENDED',
      correlationId: pos.dealId,
      summary: `Amended ${pos.brokerEpic} SL=${stopLoss ?? 'none'} TP=${takeProfit ?? 'none'}`,
    });
    this.store.save();
    return this.store.state.positions.find((p) => p.positionId === positionId) ?? pos;
  }

  public async cancelWorkingOrder(commandId: string, actor: string): Promise<OrderCommand> {
    const cmd = this.store.state.orders.find((o) => o.commandId === commandId);
    if (!cmd) throw new Error('Order not found');
    if (!this.capitalAdapter.hasActiveSession(cmd.environment) || !cmd.dealId) {
      throw new Error(`Capital.com ${cmd.environment} session and dealId required to cancel working order`);
    }

    await this.capitalAdapter.cancelWorkingOrder(cmd.environment, cmd.dealId);
    cmd.state = 'CLOSED';
    cmd.brokerResponseSummary = `Working order cancelled on Capital.com ${cmd.environment}`;
    cmd.updatedAt = new Date().toISOString();

    await this.reconcileBrokerState(cmd.environment);

    this.store.appendAudit({
      actor,
      domain: 'OMS',
      environment: cmd.environment,
      action: 'WORKING_ORDER_CANCELLED',
      correlationId: cmd.correlationId,
      summary: `Cancelled working order ${cmd.commandId} (${cmd.brokerEpic})`,
    });
    this.store.save();
    return cmd;
  }
}
