import crypto from 'crypto';
import { AuthorizationService } from './authorizationService.ts';
import {
  computeAccountCapitalIntelligence,
  syncLedgerFromStateAndBrokerTransactions,
  trackIntradayEquityPoint,
  type BrokerTransactionInput,
} from './capitalEngine.ts';
import type { CapitalComAdapter } from './capitalAdapter.ts';
import type { MarketFeedStore } from './marketFeed.ts';
import {
  floorToDealStep,
  getQuoteToAccountRate,
  resolveInstrumentLeverage,
} from './sizingAndFx.ts';
import { isEpicAuthorizedForAutomatedEntry, type StateStore } from './store.ts';
import type {
  AssetClass,
  BrokerAccount,
  BrokerEnvironment,
  BrokerSubAccount,
  ExecutionAuthorizationGateResult,
  MarketQuote,
  OrderCommand,
  Position,
  PositionOperationRecord,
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
  estimatedNotional: number;
  policyRevision: number;
}

export class RiskAndOmsEngine {
  private approvals: Map<string, ApprovalTokenRecord> = new Map();
  private recentOrderTimestamps: number[] = [];
  private idempotencyRegistry: Map<string, string> = new Map();
  private idempotencyLocks: Map<string, Promise<void>> = new Map();
  private positionLocks: Map<string, Promise<void>> = new Map();
  private authorizationService: AuthorizationService;

  constructor(
    private store: StateStore,
    private marketFeed: MarketFeedStore,
    private capitalAdapter: CapitalComAdapter,
    authorizationService?: AuthorizationService
  ) {
    this.authorizationService = authorizationService ?? new AuthorizationService(store);
    for (const o of store.state.orders) {
      if (o.idempotencyKey) {
        this.idempotencyRegistry.set(o.idempotencyKey, o.commandId);
      }
    }
    if (!Array.isArray(this.store.state.positionOperations)) {
      this.store.state.positionOperations = [];
    }
    this.recoverInterruptedExecutions();
  }

  private recoverInterruptedExecutions(): void {
    const nowIso = new Date().toISOString();
    let changed = false;

    for (const o of this.store.state.orders) {
      if (o.state === 'SUBMISSION_PENDING' || o.state === 'SUBMITTED') {
        o.state = 'UNKNOWN';
        o.brokerResponseSummary =
          'Server restarted mid-submission; RECONCILIATION_REQUIRED before any retry';
        o.updatedAt = nowIso;
        changed = true;
        if (!this.store.state.incidents.some((inc) => inc.status === 'OPEN' && inc.title.includes(o.commandId))) {
          this.store.state.incidents.unshift({
            incidentId: `INC-${String(this.store.state.incidents.length + 1).padStart(3, '0')}`,
            severity: 'HIGH',
            status: 'OPEN',
            environment: o.environment,
            title: `Restart Recovery Ambiguous Order (${o.commandId})`,
            summary: `Order ${o.direction} ${o.size} ${o.brokerEpic} interrupted mid-submission during restart; moved to UNKNOWN pending Capital.com reconciliation.`,
            blocksNewEntries: false,
            owner: 'OMS-Recovery',
            createdAt: nowIso,
            resolvedAt: null,
          });
        }
        this.store.appendAudit({
          actor: 'OMS-Recovery',
          domain: 'OMS',
          environment: o.environment,
          action: 'ORDER_RECOVERY_UNKNOWN',
          correlationId: o.correlationId,
          summary: `${o.commandId} moved from interrupted submission to UNKNOWN on startup`,
        });
      } else if (o.state === 'CANCEL_PENDING') {
        o.state = 'RECONCILIATION_REQUIRED';
        o.brokerResponseSummary =
          'Server restarted while cancel was pending; RECONCILIATION_REQUIRED';
        o.updatedAt = nowIso;
        changed = true;
      }
    }

    for (const p of this.store.state.positions) {
      if (p.status === 'CLOSE_PENDING' || p.managementStatus === 'PARTIAL_CLOSE_PENDING') {
        p.status = 'RECONCILIATION_REQUIRED';
        p.managementStatus = 'RECONCILIATION_REQUIRED';
        changed = true;
        for (const op of this.store.state.positionOperations ?? []) {
          if (op.positionId === p.positionId && op.status === 'PENDING') {
            op.status = 'RECONCILIATION_REQUIRED';
            op.reason =
              'Server restarted while position operation was pending; broker reconciliation required';
            op.updatedAt = nowIso;
          }
        }
        if (!this.store.state.incidents.some((inc) => inc.status === 'OPEN' && inc.title.includes(p.dealId))) {
          this.store.state.incidents.unshift({
            incidentId: `INC-${String(this.store.state.incidents.length + 1).padStart(3, '0')}`,
            severity: 'HIGH',
            status: 'OPEN',
            environment: p.environment,
            title: `RECONCILIATION_REQUIRED: Interrupted Close ${p.brokerEpic} (${p.dealId})`,
            summary: `Position ${p.dealId} interrupted during restart; status moved to RECONCILIATION_REQUIRED without fabricating P&L.`,
            blocksNewEntries: false,
            owner: 'OMS-Recovery',
            createdAt: nowIso,
            resolvedAt: null,
          });
        }
        this.store.appendAudit({
          actor: 'OMS-Recovery',
          domain: 'OMS',
          environment: p.environment,
          action: 'POSITION_RECOVERY_RECONCILIATION_REQUIRED',
          correlationId: p.dealId,
          summary: `Position ${p.dealId} (${p.brokerEpic}) marked RECONCILIATION_REQUIRED after restart`,
        });
      }
    }

    if (changed) {
      this.store.save();
    }
  }

  private async withIdempotencyLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.idempotencyLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => current, () => current);
    this.idempotencyLocks.set(key, chained);
    await prev.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (this.idempotencyLocks.get(key) === chained) {
        this.idempotencyLocks.delete(key);
      }
    }
  }

  private async withPositionLock<T>(positionId: string, fn: () => Promise<T>): Promise<T> {
    const key = positionId;
    const prev = this.positionLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => current, () => current);
    this.positionLocks.set(key, chained);
    await prev.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (this.positionLocks.get(key) === chained) {
        this.positionLocks.delete(key);
      }
    }
  }

  private recordPositionOperation(op: PositionOperationRecord): void {
    if (!Array.isArray(this.store.state.positionOperations)) {
      this.store.state.positionOperations = [];
    }
    const idx = this.store.state.positionOperations.findIndex(
      (o) => o.operationId === op.operationId
    );
    if (idx >= 0) {
      this.store.state.positionOperations[idx] = op;
    } else {
      this.store.state.positionOperations.unshift(op);
      if (this.store.state.positionOperations.length > 300) {
        this.store.state.positionOperations.length = 300;
      }
    }
  }

  private findOperationByIdempotencyKey(
    idempotencyKey: string | undefined
  ): PositionOperationRecord | undefined {
    if (!idempotencyKey) return undefined;
    return (this.store.state.positionOperations ?? []).find(
      (o) => o.idempotencyKey === idempotencyKey && o.status !== 'REJECTED'
    );
  }

  private resolveTargetAccount(
    environment: BrokerEnvironment,
    accountId: string
  ): BrokerAccount | undefined {
    const envAcc = this.store.state.accounts.find((a) => a.environment === environment);
    if (!envAcc) return undefined;
    if (envAcc.accountId === accountId) return envAcc;

    const sub = envAcc.subAccounts?.find((sa) => sa.accountId === accountId);
    if (!sub) return undefined;

    const equity = sub.equity ?? Number((sub.balance + sub.profitLoss).toFixed(2));
    const availableMargin = Number(sub.available.toFixed(2));
    const usedMargin =
      sub.usedMargin ?? Math.max(0, Number((equity - availableMargin).toFixed(2)));
    return {
      ...envAcc,
      accountId: sub.accountId,
      accountName: sub.accountName,
      currency: sub.currency,
      balance: sub.balance,
      equity,
      availableMargin,
      usedMargin,
      unrealizedPnl: sub.profitLoss,
      peakEquity: Math.max(equity, sub.balance),
    };
  }

  /**
   * Reconciles primary + all associated Capital.com sub-accounts, open positions,
   * and working orders directly from Capital.com for the specified environment.
   */
  public async reconcileBrokerState(
    environment: BrokerEnvironment,
    options?: { fullSubAccountSweep?: boolean; preferredAccountId?: string }
  ): Promise<{ closedPositions: Position[]; changed: boolean }> {
    if (!this.capitalAdapter.hasActiveSession(environment)) {
      return { closedPositions: [], changed: false };
    }

    const nowIso = new Date().toISOString();
    const subAccounts = await this.capitalAdapter.fetchAccounts(environment);
    const targetAcc = this.store.state.accounts.find((a) => a.environment === environment);
    const prevSubMap = new Map(
      (targetAcc?.subAccounts ?? []).map((sa) => [sa.accountId, sa])
    );

    const activeSubId =
      (options?.preferredAccountId &&
      subAccounts.some((s) => s.accountId === options.preferredAccountId)
        ? options.preferredAccountId
        : undefined) ??
      (targetAcc?.accountId && subAccounts.some((s) => s.accountId === targetAcc.accountId)
        ? targetAcc.accountId
        : undefined) ??
      this.capitalAdapter.getCurrentAccountId(environment) ??
      subAccounts.find((s) => s.preferred)?.accountId ??
      subAccounts[0]?.accountId ??
      null;
    const selectedSub =
      subAccounts.find((s) => s.accountId === activeSubId) ?? subAccounts[0];

    const fullSweep = options?.fullSubAccountSweep !== false;
    const exposedSubIds = new Set<string>([
      ...this.store.state.positions
        .filter((p) => p.environment === environment && p.status === 'OPEN')
        .map((p) => p.accountId),
      ...this.store.state.orders
        .filter(
          (o) =>
            o.environment === environment &&
            o.orderType !== 'MARKET' &&
            (o.state === 'CONFIRMED' || o.state === 'SUBMITTED')
        )
        .map((o) => o.accountId),
    ]);

    const subsToQuery =
      fullSweep || subAccounts.length <= 1
        ? subAccounts
        : subAccounts.filter(
            (s) =>
              s.accountId === activeSubId ||
              exposedSubIds.has(s.accountId) ||
              s.balance !== 0 ||
              s.deposit !== 0 ||
              s.profitLoss !== 0 ||
              s.available !== 0
          );

    const liveOpen: Position[] = [];
    const liveWorking: OrderCommand[] = [];
    const activityQuotes: MarketQuote[] = [];
    let queriedSubIds = new Set<string>();

    const adapterAny = this.capitalAdapter as unknown as {
      fetchAllSubAccountsActivity?: (
        env: BrokerEnvironment,
        subs: BrokerSubAccount[],
        restoreId?: string | null
      ) => Promise<{
        positionsByAccount: Map<string, Position[]>;
        ordersByAccount: Map<string, OrderCommand[]>;
        quotes: MarketQuote[];
        queriedAccountIds: string[];
      }>;
    };

    if (typeof adapterAny.fetchAllSubAccountsActivity === 'function' && subsToQuery.length > 0) {
      const activity = await adapterAny.fetchAllSubAccountsActivity(
        environment,
        subsToQuery,
        activeSubId
      );
      queriedSubIds = new Set(activity.queriedAccountIds);
      for (const list of activity.positionsByAccount.values()) {
        liveOpen.push(...list);
      }
      for (const list of activity.ordersByAccount.values()) {
        liveWorking.push(...list);
      }
      activityQuotes.push(...activity.quotes);
    } else {
      const accountId =
        selectedSub?.accountId ?? targetAcc?.accountId ?? `${environment.toLowerCase()}-account`;
      const [posRes, woRes] = await Promise.all([
        this.capitalAdapter.fetchPositions(environment, accountId),
        this.capitalAdapter.fetchWorkingOrders(environment, accountId),
      ]);
      queriedSubIds.add(accountId);
      const subName = selectedSub?.accountName ?? targetAcc?.accountName;
      liveOpen.push(...posRes.positions.map((p) => ({ ...p, accountName: subName })));
      liveWorking.push(...woRes.orders.map((o) => ({ ...o, accountName: subName })));
      activityQuotes.push(...posRes.quotes, ...woRes.quotes);
    }

    for (const q of activityQuotes) {
      this.marketFeed.upsertQuote(environment, q);
    }

    let changed = false;
    const envQuotes = this.marketFeed.getAllQuotes(environment);
    const subCurrencyMap = new Map(subAccounts.map((s) => [s.accountId, s.currency]));
    const defaultCurrency = selectedSub?.currency ?? targetAcc?.currency ?? 'USD';

    const prevOpen = this.store.state.positions.filter(
      (p) =>
        p.environment === environment &&
        (p.status === 'OPEN' || p.status === 'CLOSE_PENDING' || p.status === 'RECONCILIATION_REQUIRED')
    );
    const prevByDealId = new Map(prevOpen.map((p) => [p.dealId, p]));

    const liveOpenDealIds = new Set(liveOpen.map((p) => p.dealId));
    for (const lp of liveOpen) {
      const inst = this.store.state.instruments.find((i) => i.brokerEpic === lp.brokerEpic);
      const acctCurr = subCurrencyMap.get(lp.accountId) ?? defaultCurrency;
      const rate = getQuoteToAccountRate(inst?.quoteCurrency ?? 'USD', acctCurr, envQuotes);
      const marginPct = inst
        ? inst.spec.marginFactorPct / 100
        : lp.marginUsed > 0 && lp.entryPrice * lp.size > 0
        ? lp.marginUsed / (lp.entryPrice * lp.size)
        : 0.005;
      const contractSize = inst?.spec.contractSize ?? 1;
      lp.marginUsed = Number((lp.entryPrice * lp.size * contractSize * rate * marginPct).toFixed(2));
      lp.leverageUsed =
        inst?.spec.leverageMax ?? (marginPct > 0 ? Math.max(1, Math.round(1 / marginPct)) : 200);

      // Preserve intelligence, attribution, and pending operation state across broker syncs
      const prev = prevByDealId.get(lp.dealId);
      if (prev) {
        lp.positionId = prev.positionId;
        lp.initialSize = prev.initialSize ?? Math.max(prev.size, lp.size);
        lp.realizedPartialPnl = prev.realizedPartialPnl ?? 0;
        lp.partialCloseCount = prev.partialCloseCount ?? 0;
        lp.origin = prev.origin;
        lp.strategyId = prev.strategyId;
        lp.mfePrice = prev.mfePrice;
        lp.maePrice = prev.maePrice;
        lp.mfeR = prev.mfeR;
        lp.maeR = prev.maeR;
        lp.lastEvaluation = prev.lastEvaluation ?? null;
        if (prev.status === 'CLOSE_PENDING' || prev.status === 'RECONCILIATION_REQUIRED') {
          lp.status = prev.status;
          lp.managementStatus = prev.managementStatus ?? prev.status;
          lp.pendingOperationId = prev.pendingOperationId ?? null;
          lp.pendingDealReference = prev.pendingDealReference ?? null;
          lp.pendingOperationType = prev.pendingOperationType ?? null;
          lp.pendingClosePrice = prev.pendingClosePrice ?? null;
        } else {
          lp.managementStatus = prev.managementStatus ?? 'ACTIVE_SUPERVISION';
        }
      } else {
        lp.initialSize = lp.size;
        lp.realizedPartialPnl = 0;
        lp.partialCloseCount = 0;
        lp.managementStatus = 'ACTIVE_SUPERVISION';
      }
    }

    const closedByBroker: Position[] = [];
    const preservedUnqueriedOpen: Position[] = [];

    for (const prev of prevOpen) {
      // Only detect broker closure on sub-accounts actually queried in this cycle
      if (!queriedSubIds.has(prev.accountId)) {
        preservedUnqueriedOpen.push(prev);
        continue;
      }
      if (!liveOpenDealIds.has(prev.dealId)) {
        const liveQ = this.marketFeed.getQuote(environment, prev.brokerEpic);
        let closePrice = prev.pendingClosePrice ?? null;
        if (closePrice === null && prev.pendingDealReference) {
          try {
            const conf = await this.capitalAdapter.getConfirmation(
              environment,
              prev.pendingDealReference,
              1
            );
            if (conf.dealStatus === 'ACCEPTED' && typeof conf.level === 'number') {
              closePrice = conf.level;
            }
          } catch {
            // Fall through to mark quote
          }
        }
        if (closePrice === null) {
          closePrice =
            prev.direction === 'BUY'
              ? liveQ?.bid ?? prev.currentBid ?? prev.entryPrice
              : liveQ?.ask ?? prev.currentAsk ?? prev.entryPrice;
        }
        const inst = this.store.state.instruments.find((i) => i.brokerEpic === prev.brokerEpic);
        const contractSize = inst?.spec.contractSize ?? 1;
        const acctCurr = subCurrencyMap.get(prev.accountId) ?? defaultCurrency;
        const rate = getQuoteToAccountRate(inst?.quoteCurrency ?? 'USD', acctCurr, envQuotes);
        const legRealized =
          (prev.direction === 'BUY'
            ? (closePrice - prev.entryPrice) * prev.size * contractSize
            : (prev.entryPrice - closePrice) * prev.size * contractSize) * rate;
        const totalRealized = Number((legRealized + (prev.realizedPartialPnl ?? 0)).toFixed(2));

        const closedRecord: Position = Object.assign(prev, {
          status: 'CLOSED' as const,
          managementStatus: 'CLOSED' as const,
          pendingOperationId: null,
          pendingDealReference: null,
          pendingOperationType: null,
          pendingClosePrice: null,
          closePrice,
          realizedPnl: totalRealized,
          unrealizedPnl: 0,
          closedAt: nowIso,
          lastReconciledAt: nowIso,
        });
        closedByBroker.push(closedRecord);
        changed = true;

        const wasPendingClose = prev.status === 'CLOSE_PENDING' || prev.status === 'RECONCILIATION_REQUIRED';
        if (prev.pendingOperationId) {
          const op = (this.store.state.positionOperations ?? []).find(
            (o) => o.operationId === prev.pendingOperationId
          );
          if (op) {
            op.status = 'CONFIRMED';
            op.executedPrice = closePrice;
            op.executedSize = prev.size;
            op.realizedPnl = Number(legRealized.toFixed(2));
            op.updatedAt = nowIso;
          }
        }

        this.store.appendAudit({
          actor: wasPendingClose ? 'OMS Reconciler' : 'Capital.com Broker',
          domain: 'OMS',
          environment,
          action: wasPendingClose ? 'POSITION_CLOSED' : 'POSITION_CLOSED_BY_BROKER',
          correlationId: prev.dealId,
          summary: `${prev.direction} ${prev.size} ${prev.brokerEpic} (${prev.accountName ?? prev.accountId}) ${
            wasPendingClose ? 'reconciled closed' : 'closed externally by broker'
          } @ ${closePrice} (P&L ${totalRealized >= 0 ? '+' : ''}$${totalRealized.toFixed(2)})`,
        });
        this.store.pushNotification({
          category: 'POSITION',
          severity: totalRealized >= 0 ? 'INFO' : 'WARNING',
          environment,
          title: `${wasPendingClose ? 'Position Closed' : 'Broker Closed Position'}: ${prev.brokerEpic}`,
          message: `${prev.accountName ?? prev.accountId}: ${prev.direction} ${prev.size} closed @ ${closePrice} · P&L ${totalRealized >= 0 ? '+' : ''}$${totalRealized.toFixed(2)}`,
        });
      }
    }

    const allEnvOpen = [...liveOpen, ...preservedUnqueriedOpen];
    if (prevOpen.length !== allEnvOpen.length) {
      changed = true;
    }

    // Preserve historical CLOSED positions + newly closed records alongside active/unresolved positions
    const existingOther = this.store.state.positions.filter(
      (p) => p.environment !== environment || p.status === 'CLOSED'
    );
    const mergedClosed = [...closedByBroker, ...existingOther].slice(0, 120);
    this.store.state.positions = [...allEnvOpen, ...mergedClosed];

    const enrichedSubAccounts: BrokerSubAccount[] = subAccounts.map((sa) => {
      const subEquity = Number((sa.balance + sa.profitLoss).toFixed(2));
      const subAvail = Number(sa.available.toFixed(2));
      const subUsedMargin = Math.max(0, Number((subEquity - subAvail).toFixed(2)));
      const openPositionCount = allEnvOpen.filter((p) => p.accountId === sa.accountId).length;
      const workingOrderCount = liveWorking.filter((w) => w.accountId === sa.accountId).length;
      const prevSub = prevSubMap.get(sa.accountId);
      return {
        ...sa,
        equity: subEquity,
        usedMargin: subUsedMargin,
        openPositionCount,
        workingOrderCount,
        lastReconciledAt: queriedSubIds.has(sa.accountId)
          ? nowIso
          : prevSub?.lastReconciledAt ?? nowIso,
      };
    });

    if (targetAcc && selectedSub) {
      const equity = Number((selectedSub.balance + selectedSub.profitLoss).toFixed(2));
      const availableMargin = Number(selectedSub.available.toFixed(2));
      const usedMargin = Math.max(0, Number((equity - availableMargin).toFixed(2)));
      if (
        targetAcc.accountId !== selectedSub.accountId ||
        targetAcc.balance !== selectedSub.balance ||
        targetAcc.equity !== equity ||
        targetAcc.availableMargin !== availableMargin ||
        (targetAcc.subAccounts?.length ?? 0) !== enrichedSubAccounts.length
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
      targetAcc.subAccounts = enrichedSubAccounts;
    }

    const liveWorkingDealIds = new Set(
      liveWorking.map((w) => w.dealId).filter((d): d is string => Boolean(d))
    );
    for (const existing of this.store.state.orders) {
      if (
        existing.environment === environment &&
        existing.orderType !== 'MARKET' &&
        existing.state === 'CONFIRMED' &&
        existing.dealId &&
        queriedSubIds.has(existing.accountId) &&
        !liveWorkingDealIds.has(existing.dealId)
      ) {
        existing.state = liveOpenDealIds.has(existing.dealId) ? 'FILLED' : 'CANCELLED';
        existing.brokerResponseSummary =
          existing.state === 'FILLED'
            ? 'Working order filled into open position'
            : 'No longer active in Capital.com working orders';
        existing.updatedAt = nowIso;
        changed = true;
      }
    }

    const existingOrderMap = new Map(
      this.store.state.orders.map((o) => [o.dealId ?? o.commandId, o])
    );
    for (const wo of liveWorking) {
      if (!wo.dealId) continue;
      const existing = existingOrderMap.get(wo.dealId);
      if (!existing) {
        this.store.state.orders.unshift(wo);
        changed = true;
      } else {
        if (
          existing.requestedPrice !== wo.requestedPrice ||
          existing.stopLoss !== wo.stopLoss ||
          existing.takeProfit !== wo.takeProfit ||
          existing.accountName !== wo.accountName
        ) {
          existing.requestedPrice = wo.requestedPrice;
          existing.stopLoss = wo.stopLoss;
          existing.takeProfit = wo.takeProfit;
          existing.accountName = wo.accountName ?? existing.accountName;
          existing.updatedAt = nowIso;
          changed = true;
        }
      }
    }
    if (this.store.state.orders.length > 200) {
      this.store.state.orders.length = 200;
    }

    // Auto-reconcile any UNKNOWN commands against confirmed deals, live open positions, or working orders
    const resolvedAnyUnknown = await this.reconcilePendingUnknownOrders(
      environment,
      allEnvOpen,
      liveWorking
    );
    if (resolvedAnyUnknown) {
      changed = true;
    }

    let brokerTxs: BrokerTransactionInput[] = [];
    const adapterWithHistory = this.capitalAdapter as unknown as {
      fetchTransactionHistory?: (
        env: BrokerEnvironment,
        accountId?: string
      ) => Promise<BrokerTransactionInput[]>;
    };
    if (fullSweep && typeof adapterWithHistory.fetchTransactionHistory === 'function') {
      try {
        brokerTxs = await adapterWithHistory.fetchTransactionHistory(
          environment,
          selectedSub?.accountId ?? targetAcc?.accountId
        );
      } catch {
        // Non-fatal if /history/transactions temporarily unavailable or mock adapter omits it
      }
    }

    const ledgerInserted = syncLedgerFromStateAndBrokerTransactions(
      this.store.state,
      environment,
      selectedSub?.accountId ?? targetAcc?.accountId ?? `${environment.toLowerCase()}-account`,
      brokerTxs
    );
    if (ledgerInserted > 0) {
      changed = true;
    }

    if (targetAcc) {
      trackIntradayEquityPoint(
        this.store.state,
        environment,
        targetAcc.accountId,
        targetAcc.equity,
        this.store.state.preferences?.timezone || 'UTC'
      );
      const capIntel = computeAccountCapitalIntelligence(
        this.store.state,
        environment,
        envQuotes
      );
      targetAcc.realizedPnlToday = capIntel.daily.netRealizedPnl;
    }

    this.store.save();
    return { closedPositions: closedByBroker, changed };
  }

  private roundToTick(price: number | null | undefined, tickSize?: number): number | null {
    if (price === undefined || price === null || !Number.isFinite(price)) return null;
    if (!tickSize || !Number.isFinite(tickSize) || tickSize <= 0) {
      return Number(price.toFixed(6));
    }
    const tickStr = tickSize.toString();
    const decimals = tickStr.includes('.') ? Math.min(6, tickStr.split('.')[1].length) : 0;
    return Number((Math.round(price / tickSize) * tickSize).toFixed(decimals));
  }

  private resolveAmbiguousIncident(commandId: string, nowIso: string): void {
    for (const inc of this.store.state.incidents) {
      if (
        inc.status === 'OPEN' &&
        inc.title.includes(commandId)
      ) {
        inc.status = 'RESOLVED';
        inc.resolvedAt = nowIso;
      }
    }
  }

  private async reconcilePendingUnknownOrders(
    environment: BrokerEnvironment,
    liveOpen: Position[],
    liveWorking: OrderCommand[]
  ): Promise<boolean> {
    const unknownOrders = this.store.state.orders.filter(
      (o) => o.environment === environment && o.state === 'UNKNOWN'
    );
    if (unknownOrders.length === 0) return false;

    const nowIso = new Date().toISOString();
    const claimedDealIds = new Set(
      this.store.state.orders
        .filter((o) => o.environment === environment && o.state !== 'UNKNOWN' && o.dealId)
        .map((o) => o.dealId as string)
    );
    let anyChanged = false;

    for (const cmd of unknownOrders) {
      if (cmd.dealReference) {
        try {
          const confirm = await this.capitalAdapter.getConfirmation(
            environment,
            cmd.dealReference,
            2
          );
          if (confirm.dealStatus === 'ACCEPTED') {
            const dealId =
              confirm.affectedDeals?.[0]?.dealId ?? confirm.dealId ?? cmd.dealReference;
            cmd.dealId = dealId;
            claimedDealIds.add(dealId);
            cmd.executedPrice = confirm.level ?? cmd.executedPrice ?? cmd.requestedPrice;
            cmd.state = cmd.orderType === 'MARKET' ? 'RECONCILED' : 'CONFIRMED';
            cmd.brokerResponseSummary = `Auto-reconciled via /confirms/${cmd.dealReference} (${dealId})`;
            cmd.updatedAt = nowIso;
            this.resolveAmbiguousIncident(cmd.commandId, nowIso);
            this.store.appendAudit({
              actor: 'OMS Reconciler',
              domain: 'OMS',
              environment,
              action: 'ORDER_RECONCILED_FROM_UNKNOWN',
              correlationId: cmd.correlationId,
              summary: `${cmd.commandId} (${cmd.brokerEpic}) resolved from UNKNOWN -> ${cmd.state} (${dealId})`,
            });
            this.store.pushNotification({
              category: 'ORDER',
              severity: 'INFO',
              environment,
              title: `Order Reconciled: ${cmd.direction} ${cmd.brokerEpic}`,
              message: `${cmd.size} units confirmed on Capital.com @ ${cmd.executedPrice} (${dealId})`,
            });
            anyChanged = true;
            continue;
          }
          if (confirm.dealStatus === 'REJECTED') {
            cmd.state = 'REJECTED';
            cmd.rejectReason = confirm.reason ?? confirm.status ?? 'Rejected by Capital.com';
            cmd.brokerResponseSummary = `Reconciled as REJECTED via /confirms/${cmd.dealReference}`;
            cmd.updatedAt = nowIso;
            this.resolveAmbiguousIncident(cmd.commandId, nowIso);
            anyChanged = true;
            continue;
          }
        } catch {
          // Fall through to live /positions and /workingorders matching
        }
      }

      const cmdCreatedMs = Date.parse(cmd.createdAt) || Date.now();
      if (cmd.orderType === 'MARKET') {
        const matchedPos = liveOpen.find((p) => {
          if (claimedDealIds.has(p.dealId)) return false;
          if (p.brokerEpic !== cmd.brokerEpic || p.direction !== cmd.direction) return false;
          if (Math.abs(p.size - cmd.size) > 1e-6) return false;
          const openedMs = Date.parse(p.openedAt) || cmdCreatedMs;
          return openedMs >= cmdCreatedMs - 30_000 && openedMs <= cmdCreatedMs + 180_000;
        });
        if (matchedPos) {
          cmd.dealId = matchedPos.dealId;
          claimedDealIds.add(matchedPos.dealId);
          cmd.executedPrice = matchedPos.entryPrice;
          cmd.state = 'RECONCILED';
          cmd.brokerResponseSummary = `Matched live Capital.com position ${matchedPos.dealId} after transport ambiguity`;
          cmd.updatedAt = nowIso;
          this.resolveAmbiguousIncident(cmd.commandId, nowIso);
          this.store.appendAudit({
            actor: 'OMS Reconciler',
            domain: 'OMS',
            environment,
            action: 'ORDER_RECONCILED_FROM_UNKNOWN',
            correlationId: cmd.correlationId,
            summary: `${cmd.commandId} matched open Capital.com position ${matchedPos.dealId} @ ${matchedPos.entryPrice}`,
          });
          this.store.pushNotification({
            category: 'ORDER',
            severity: 'INFO',
            environment,
            title: `Order Reconciled: ${cmd.direction} ${cmd.brokerEpic}`,
            message: `Broker fill matched (${matchedPos.dealId}) @ ${matchedPos.entryPrice}`,
          });
          anyChanged = true;
        }
      } else {
        const matchedWo = liveWorking.find((w) => {
          if (!w.dealId || claimedDealIds.has(w.dealId)) return false;
          if (w.brokerEpic !== cmd.brokerEpic || w.direction !== cmd.direction) return false;
          return Math.abs(w.size - cmd.size) <= 1e-6;
        });
        if (matchedWo && matchedWo.dealId) {
          cmd.dealId = matchedWo.dealId;
          claimedDealIds.add(matchedWo.dealId);
          cmd.state = 'CONFIRMED';
          cmd.brokerResponseSummary = `Matched live working order ${matchedWo.dealId} after transport ambiguity`;
          cmd.updatedAt = nowIso;
          this.resolveAmbiguousIncident(cmd.commandId, nowIso);
          this.store.appendAudit({
            actor: 'OMS Reconciler',
            domain: 'OMS',
            environment,
            action: 'ORDER_RECONCILED_FROM_UNKNOWN',
            correlationId: cmd.correlationId,
            summary: `${cmd.commandId} matched working order ${matchedWo.dealId}`,
          });
          anyChanged = true;
        }
      }
    }

    return anyChanged;
  }

  public refreshAccountMarkToMarket(): void {
    for (const acc of this.store.state.accounts) {
      if (!acc.connected) continue;
      const quotes = this.marketFeed.getAllQuotes(acc.environment);
      const openPositions = this.store.state.positions.filter(
        (p) => p.environment === acc.environment && p.status === 'OPEN'
      );
      const subMap = new Map((acc.subAccounts ?? []).map((sa) => [sa.accountId, sa]));
      const pnlBySub = new Map<string, number>();

      for (const pos of openPositions) {
        const inst = this.store.state.instruments.find(
          (i) => i.brokerEpic === pos.brokerEpic || i.instrumentId === pos.instrumentId
        );
        const q = quotes[pos.brokerEpic];
        const acctCurr = subMap.get(pos.accountId)?.currency ?? acc.currency;
        if (q) {
          pos.currentBid = q.bid;
          pos.currentAsk = q.ask;
          const markPrice = pos.direction === 'BUY' ? q.bid : q.ask;
          const contractSize = inst?.spec.contractSize ?? 1;
          const rate = getQuoteToAccountRate(inst?.quoteCurrency ?? 'USD', acctCurr, quotes);
          const pnl =
            (pos.direction === 'BUY'
              ? (markPrice - pos.entryPrice) * pos.size * contractSize
              : (pos.entryPrice - markPrice) * pos.size * contractSize) * rate;
          pos.unrealizedPnl = Number(pnl.toFixed(2));
        }
        pnlBySub.set(pos.accountId, (pnlBySub.get(pos.accountId) ?? 0) + pos.unrealizedPnl);
      }

      for (const sa of acc.subAccounts ?? []) {
        const subOpen = openPositions.filter((p) => p.accountId === sa.accountId);
        sa.openPositionCount = subOpen.length;
        if (subOpen.length > 0) {
          sa.profitLoss = Number((pnlBySub.get(sa.accountId) ?? 0).toFixed(2));
          sa.equity = Number((sa.balance + sa.profitLoss).toFixed(2));
          sa.usedMargin = Math.max(0, Number((sa.usedMargin ?? 0).toFixed(2)));
          sa.available = Math.max(0, Number((sa.equity - sa.usedMargin).toFixed(2)));
        } else {
          sa.profitLoss = 0;
          sa.equity = Number(sa.balance.toFixed(2));
          sa.usedMargin = Math.max(0, Number((sa.equity - sa.available).toFixed(2)));
        }
      }

      const activeSubPositions =
        (acc.subAccounts?.length ?? 0) > 1
          ? openPositions.filter((p) => p.accountId === acc.accountId)
          : openPositions;
      const activeUnrealized = activeSubPositions.reduce((sum, p) => sum + p.unrealizedPnl, 0);

      if (activeSubPositions.length > 0) {
        acc.unrealizedPnl = Number(activeUnrealized.toFixed(2));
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

    const account = this.resolveTargetAccount(req.environment, req.accountId);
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

    // 0. Owner Trading Authorization & AI Execution Consent check
    if (inst && account) {
      const authCheck = this.authorizationService.checkExecutionAuthorized({
        environment: req.environment,
        accountId: req.accountId,
        origin: req.origin,
        orderType: req.orderType,
        assetClass: inst.assetClass,
        brokerEpic: inst.brokerEpic,
        quantity: Number(req.requestedSize),
      });
      if (!authCheck.allowed) {
        checks.push({
          code: 'OWNER_AUTHORIZATION_DENIED',
          label: 'Owner Trading Authorization Agreement',
          status: 'FAIL',
          detail: authCheck.reasons.join('; '),
        });
        reasons.push(...authCheck.reasons);
      } else {
        checks.push({
          code: 'OWNER_AUTHORIZATION_OK',
          label: 'Owner Trading Authorization Agreement',
          status: 'PASS',
          detail: `Authorized under ${this.authorizationService.getAgreement().agreementId} (${req.origin})`,
        });
      }
    }

    // 0b. Automated Trading Policy & Owner-Defined Automated Universe check for non-manual origins
    if (req.origin !== 'MANUAL' && !policy.allowAutomatedTrading) {
      checks.push({
        code: 'AUTOMATED_TRADING_DISABLED',
        label: 'Automated Trading Policy',
        status: 'FAIL',
        detail: `${req.environment} Risk Policy has allowAutomatedTrading disabled`,
      });
      reasons.push(`Automated trading disabled in ${req.environment} policy`);
    }
    if (req.origin !== 'MANUAL' && inst) {
      const universeCheck = isEpicAuthorizedForAutomatedEntry(
        state,
        req.environment,
        inst.brokerEpic
      );
      if (!universeCheck.allowed) {
        checks.push({
          code: 'AUTOMATED_UNIVERSE_NOT_AUTHORIZED',
          label: 'Owner Automated Trading Universe',
          status: 'FAIL',
          detail: universeCheck.reason,
        });
        reasons.push(universeCheck.reason);
      } else {
        checks.push({
          code: 'AUTOMATED_UNIVERSE_OK',
          label: 'Owner Automated Trading Universe',
          status: 'PASS',
          detail: universeCheck.reason,
        });
      }
    }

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

    // 2. Emergency control & high-impact news blackout check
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

    if (policy.blockDuringHighImpactNews && inst) {
      const nowMs = Date.now();
      const blackoutMs = 30 * 60_000;
      const blockingEvent = state.economicCalendar.find((ev) => {
        if (ev.impact !== 'HIGH') return false;
        const evMs = Date.parse(ev.scheduledAt);
        if (!Number.isFinite(evMs) || Math.abs(evMs - nowMs) > blackoutMs) return false;
        const matchesEpic = ev.affectedEpics.includes(inst.brokerEpic);
        const matchesCurrency =
          ev.currency === inst.baseCurrency || ev.currency === inst.quoteCurrency;
        return matchesEpic || matchesCurrency;
      });
      if (blockingEvent) {
        checks.push({
          code: 'HIGH_IMPACT_NEWS_BLACKOUT',
          label: 'Economic News Blackout',
          status: 'FAIL',
          detail: `High-impact event "${blockingEvent.title}" (${blockingEvent.currency}) within ±30m blackout window`,
        });
        reasons.push(`High-impact news blackout: ${blockingEvent.title}`);
      }
    }

    // 3. Instrument & Market status
    if (!inst) {
      checks.push({
        code: 'INSTRUMENT_MISSING',
        label: 'Instrument Specification',
        status: 'FAIL',
        detail: 'CFD instrument not found in Capital.com markets',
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

    // 4. Quote freshness (enforce BOTH source timestamp age & server ingestion age) & side pricing
    const nowQuoteMs = Date.now();
    const ingestedAgeMs = quote ? nowQuoteMs - new Date(quote.ingestedAt).getTime() : Infinity;
    const sourceAgeMs = quote
      ? nowQuoteMs - new Date(quote.sourceTimestamp ?? quote.timestamp).getTime()
      : Infinity;
    const quoteAgeMs = Math.max(
      Number.isFinite(ingestedAgeMs) ? ingestedAgeMs : Infinity,
      Number.isFinite(sourceAgeMs) ? sourceAgeMs : Infinity
    );
    if (!quote || quote.quality !== 'VALID' || quoteAgeMs > policy.maxQuoteAgeMs) {
      checks.push({
        code: 'QUOTE_STALE_OR_UNKNOWN',
        label: 'Market Data Freshness',
        status: 'FAIL',
        detail: `Capital.com quote ${quote?.quality ?? 'UNAVAILABLE'}${
          quote?.qualityReason ? ` [${quote.qualityReason}]` : ''
        } (source age ${Number.isFinite(sourceAgeMs) ? `${Math.round(sourceAgeMs)}ms` : 'N/A'}, ingested ${
          Number.isFinite(ingestedAgeMs) ? `${Math.round(ingestedAgeMs)}ms` : 'N/A'
        })`,
      });
      reasons.push('Stale or unavailable Capital.com quote');
    } else {
      checks.push({
        code: 'QUOTE_VALID',
        label: 'Market Data Freshness',
        status: 'PASS',
        detail: `Bid ${quote.bid} / Ask ${quote.ask} · source ${Math.round(sourceAgeMs)}ms / ingested ${Math.round(ingestedAgeMs)}ms (${quote.source})`,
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

    // 7. Financial calculations: FX-converted notional, policy/broker leverage cap, margin, worst-case risk, recommended size
    const contractSize = inst?.spec.contractSize ?? 1;
    const envQuotes = this.marketFeed.getAllQuotes(req.environment);
    const quoteToAccountRate = getQuoteToAccountRate(
      inst?.quoteCurrency ?? 'USD',
      account?.currency ?? 'USD',
      envQuotes
    );
    const levInfo = inst
      ? resolveInstrumentLeverage(inst, state.leverageMargin)
      : {
          brokerLeverageMax: 200,
          brokerMarginFactor: 0.005,
          policyLeverageCap: Math.max(1, Number(state.leverageMargin?.preferredLeverageCap || 200)),
          effectiveLeverage: Math.max(1, Number(state.leverageMargin?.preferredLeverageCap || 200)),
          effectiveMarginFactor: 1 / Math.max(1, Number(state.leverageMargin?.preferredLeverageCap || 200)),
        };
    const {
      brokerLeverageMax,
      brokerMarginFactor,
      policyLeverageCap,
      effectiveLeverage,
      effectiveMarginFactor,
    } = levInfo;
    const brokerMarginPct = Number((brokerMarginFactor * 100).toFixed(4));

    const estimatedNotional = executablePrice * size * contractSize * quoteToAccountRate;
    const brokerEstimatedMargin = estimatedNotional * brokerMarginFactor;
    const estimatedMargin = estimatedNotional * effectiveMarginFactor;
    const estimatedSpreadCost = (quote?.spread ?? 0) * size * contractSize * quoteToAccountRate;
    // For MARKET orders, executablePrice is already on the entry side (ask for BUY, bid for SELL),
    // so stopDistance = |executablePrice - stopLoss| already embeds the entry-to-exit spread.
    const spreadAllowance =
      req.orderType !== 'MARKET' && state.positionSizing.includeEstimatedCosts
        ? estimatedSpreadCost
        : 0;
    const worstCaseRiskCash =
      stopDistance > 0
        ? stopDistance * size * contractSize * quoteToAccountRate + spreadAllowance
        : estimatedMargin;
    const equity = account && account.equity > 0 ? account.equity : 0;
    const worstCaseRiskPct = equity > 0 ? (worstCaseRiskCash / equity) * 100 : 100;

    if (inst) {
      const effectiveUsedMarginPct = Number((effectiveMarginFactor * 100).toFixed(2));
      if (policyLeverageCap < brokerLeverageMax) {
        checks.push({
          code: 'LEVERAGE_CAP_CHECK',
          label: 'Leverage Cap Policy',
          status: 'PASS',
          detail: `Policy cap ${policyLeverageCap}x tightens broker max ${brokerLeverageMax}x -> ${effectiveUsedMarginPct}% margin ($${estimatedMargin.toFixed(2)} vs broker $${brokerEstimatedMargin.toFixed(2)})`,
        });
      } else if (state.leverageMargin?.respectBrokerMaxLeverage === false && policyLeverageCap > brokerLeverageMax) {
        checks.push({
          code: 'LEVERAGE_CAP_CHECK',
          label: 'Leverage Cap Policy',
          status: 'WARN',
          detail: `Preferred ${policyLeverageCap}x exceeds Capital.com max ${brokerLeverageMax}x; broker margin floor ${brokerMarginPct}% ($${brokerEstimatedMargin.toFixed(2)}) enforced`,
        });
      } else {
        checks.push({
          code: 'LEVERAGE_CAP_CHECK',
          label: 'Leverage Cap Policy',
          status: 'PASS',
          detail: `Effective ${effectiveLeverage}x (Broker max ${brokerLeverageMax}x · Margin ${effectiveUsedMarginPct}%)`,
        });
      }
    }

    // Enforce LIVE safety multiplier on maximum allowed per-trade risk
    const effectiveMaxRiskPerTradePct =
      req.environment === 'LIVE'
        ? Number((policy.maxRiskPerTradePct * Math.min(1, Math.max(0.1, policy.liveSafetyCapMultiplier || 1))).toFixed(3))
        : policy.maxRiskPerTradePct;

    let recommendedSize = size;
    if (inst && stopDistance > 0 && account && account.equity > 0) {
      const maxCashRisk = account.equity * (effectiveMaxRiskPerTradePct / 100);
      const unitSpreadAllowance =
        req.orderType !== 'MARKET' && state.positionSizing.includeEstimatedCosts
          ? (quote?.spread ?? 0) * contractSize * quoteToAccountRate
          : 0;
      const riskPerUnit = stopDistance * contractSize * quoteToAccountRate + unitSpreadAllowance;
      const rawRec = riskPerUnit > 0 ? maxCashRisk / riskPerUnit : 0;
      const step = inst.spec.sizeIncrement || inst.spec.minDealSize || 0.01;
      recommendedSize = floorToDealStep(rawRec, step, inst.spec.maxDealSize);
    }

    if (account && account.equity > 0 && worstCaseRiskPct > effectiveMaxRiskPerTradePct) {
      checks.push({
        code: 'PER_TRADE_RISK_EXCEEDED',
        label: 'Per-Trade Risk Cap',
        status: 'FAIL',
        detail: `Estimated risk ${worstCaseRiskPct.toFixed(2)}% ($${worstCaseRiskCash.toFixed(
          2
        )}) exceeds ${effectiveMaxRiskPerTradePct}% cap${req.environment === 'LIVE' ? ` (safety mult ${policy.liveSafetyCapMultiplier}x)` : ''} (max size: ${recommendedSize})`,
      });
      reasons.push(`Risk ${worstCaseRiskPct.toFixed(2)}% exceeds ${effectiveMaxRiskPerTradePct}% cap`);
    } else if (account && account.equity > 0) {
      checks.push({
        code: 'PER_TRADE_RISK_OK',
        label: 'Per-Trade Risk Cap',
        status: 'PASS',
        detail: `${worstCaseRiskPct.toFixed(2)}% ($${worstCaseRiskCash.toFixed(2)}) within ${
          effectiveMaxRiskPerTradePct
        }% cap`,
      });
    }

    // 8. Margin reserve, Portfolio Exposure, Asset-Class Budget, Daily/Weekly Loss Caps, Drawdown & Concurrent positions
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

      // 8b. Portfolio Exposure Cap (scoped to target account / sub-account)
      const envAcc = state.accounts.find((a) => a.environment === req.environment);
      const hasMultiSubs = (envAcc?.subAccounts?.length ?? 0) > 1;
      const openPositionsEnv = state.positions.filter(
        (p) =>
          p.environment === req.environment &&
          p.status === 'OPEN' &&
          (!hasMultiSubs || p.accountId === account.accountId)
      );
      let existingOpenNotional = 0;
      for (const p of openPositionsEnv) {
        const pInst = state.instruments.find((i) => i.brokerEpic === p.brokerEpic);
        const pRate = getQuoteToAccountRate(pInst?.quoteCurrency ?? 'USD', account.currency, envQuotes);
        const pContract = pInst?.spec.contractSize ?? 1;
        existingOpenNotional += (p.currentBid || p.entryPrice) * p.size * pContract * pRate;
      }
      const postNotionalExposurePct =
        account.equity > 0
          ? ((existingOpenNotional + estimatedNotional) / account.equity) * 100
          : 0;
      if (account.equity > 0 && postNotionalExposurePct > policy.maxPortfolioExposurePct) {
        checks.push({
          code: 'PORTFOLIO_EXPOSURE_EXCEEDED',
          label: 'Portfolio Exposure Ceiling',
          status: 'FAIL',
          detail: `Aggregate notional exposure ${postNotionalExposurePct.toFixed(1)}% exceeds ${policy.maxPortfolioExposurePct}% policy cap`,
        });
        reasons.push('Max portfolio exposure exceeded');
      } else {
        checks.push({
          code: 'PORTFOLIO_EXPOSURE_OK',
          label: 'Portfolio Exposure Ceiling',
          status: 'PASS',
          detail: `Aggregate notional ${postNotionalExposurePct.toFixed(1)}% within ${policy.maxPortfolioExposurePct}% cap`,
        });
      }

      // 8c. Capital Allocation Asset-Class Budget (margin allocated to this asset class vs budget)
      if (inst && account.equity > 0) {
        const budgetPct = this.getAssetClassBudgetPct(inst.assetClass);
        const classUsedMargin = openPositionsEnv
          .filter((p) => {
            const pInst = state.instruments.find((i) => i.brokerEpic === p.brokerEpic);
            return pInst && this.assetClassBucket(pInst.assetClass) === this.assetClassBucket(inst.assetClass);
          })
          .reduce((acc, p) => acc + Math.max(0, p.marginUsed), 0);
        const postClassMarginPct = ((classUsedMargin + estimatedMargin) / account.equity) * 100;
        if (postClassMarginPct > budgetPct) {
          checks.push({
            code: 'CAPITAL_ALLOCATION_EXCEEDED',
            label: 'Asset-Class Capital Budget',
            status: 'FAIL',
            detail: `${inst.assetClass} margin allocation ${postClassMarginPct.toFixed(1)}% exceeds ${budgetPct}% Capital Allocation budget`,
          });
          reasons.push(`${inst.assetClass} capital allocation budget exceeded`);
        } else {
          checks.push({
            code: 'CAPITAL_ALLOCATION_OK',
            label: 'Asset-Class Capital Budget',
            status: 'PASS',
            detail: `${inst.assetClass} margin ${postClassMarginPct.toFixed(1)}% within ${budgetPct}% budget`,
          });
        }
      }

      const openCount = openPositionsEnv.length;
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

      // 8d. Daily & Weekly Loss Caps
      const { dailyLossPct, weeklyLossPct } = this.computeRealizedLossPcts(req.environment, account);
      if (dailyLossPct >= policy.dailyLossCapPct) {
        checks.push({
          code: 'DAILY_LOSS_CAP_BREACH',
          label: 'Daily Loss Circuit Breaker',
          status: 'FAIL',
          detail: `Daily loss ${dailyLossPct.toFixed(2)}% reached ${policy.dailyLossCapPct}% policy ceiling`,
        });
        reasons.push('Daily loss cap reached');
      } else {
        checks.push({
          code: 'DAILY_LOSS_OK',
          label: 'Daily Loss Circuit Breaker',
          status: 'PASS',
          detail: `Daily loss ${dailyLossPct.toFixed(2)}% within ${policy.dailyLossCapPct}% ceiling`,
        });
      }

      if (weeklyLossPct >= policy.weeklyLossCapPct) {
        checks.push({
          code: 'WEEKLY_LOSS_CAP_BREACH',
          label: 'Weekly Loss Circuit Breaker',
          status: 'FAIL',
          detail: `Weekly 7-day loss ${weeklyLossPct.toFixed(2)}% reached ${policy.weeklyLossCapPct}% policy ceiling`,
        });
        reasons.push('Weekly loss cap reached');
      } else {
        checks.push({
          code: 'WEEKLY_LOSS_OK',
          label: 'Weekly Loss Circuit Breaker',
          status: 'PASS',
          detail: `Weekly loss ${weeklyLossPct.toFixed(2)}% within ${policy.weeklyLossCapPct}% ceiling`,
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
        estimatedNotional,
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
      brokerEstimatedMargin: Number(brokerEstimatedMargin.toFixed(2)),
      brokerLeverageMax: Number(brokerLeverageMax.toFixed(2)),
      policyLeverageCap,
      effectiveLeverage: Number(effectiveLeverage.toFixed(2)),
      estimatedSpreadCost: Number(estimatedSpreadCost.toFixed(2)),
      worstCaseRiskCash: Number(worstCaseRiskCash.toFixed(2)),
      worstCaseRiskPct: Number(worstCaseRiskPct.toFixed(2)),
      recommendedSize,
      quoteToAccountRate: Number(quoteToAccountRate.toFixed(6)),
      checks,
      reasons,
    };
  }

  private assetClassBucket(cls: AssetClass): 'COMMODITY' | 'FX' | 'INDEX' | 'EQUITY_CRYPTO' {
    if (cls === 'COMMODITY') return 'COMMODITY';
    if (cls === 'CURRENCY') return 'FX';
    if (cls === 'INDEX' || cls === 'BOND' || cls === 'INTEREST_RATE') return 'INDEX';
    return 'EQUITY_CRYPTO';
  }

  private getAssetClassBudgetPct(cls: AssetClass): number {
    const alloc = this.store.state.capitalAllocation;
    const bucket = this.assetClassBucket(cls);
    if (bucket === 'COMMODITY') return alloc.commodityBudgetPct;
    if (bucket === 'FX') return alloc.fxBudgetPct;
    if (bucket === 'INDEX') return alloc.indexBudgetPct;
    return alloc.equityCryptoBudgetPct;
  }

  private computeRealizedLossPcts(
    environment: BrokerEnvironment,
    account: { equity: number; balance: number; realizedPnlToday: number }
  ): { dailyLossPct: number; weeklyLossPct: number } {
    const baseEq = account.balance > 0 ? account.balance : account.equity;
    if (baseEq <= 0) return { dailyLossPct: 0, weeklyLossPct: 0 };

    const nowMs = Date.now();
    const todayPrefix = new Date(nowMs).toISOString().slice(0, 10);
    const weekCutoffMs = nowMs - 7 * 86_400_000;

    const closedEnv = this.store.state.positions.filter(
      (p) => p.environment === environment && p.status === 'CLOSED'
    );
    const closedTodayPnl = closedEnv
      .filter((p) => (p.closedAt ?? '').startsWith(todayPrefix))
      .reduce((a, p) => a + (p.realizedPnl ?? 0), 0);
    const effectiveTodayPnl = Math.min(account.realizedPnlToday, closedTodayPnl);

    const closedWeekPnl = closedEnv
      .filter((p) => {
        const ms = Date.parse(p.closedAt ?? '');
        return Number.isFinite(ms) && ms >= weekCutoffMs;
      })
      .reduce((a, p) => a + (p.realizedPnl ?? 0), 0);

    return {
      dailyLossPct: Math.max(0, (-effectiveTodayPnl / baseEq) * 100),
      weeklyLossPct: Math.max(0, (-Math.min(effectiveTodayPnl, closedWeekPnl) / baseEq) * 100),
    };
  }

  /**
   * Final Execution Authorization Gate (TOCTOU Defense)
   * Re-verifies every material execution precondition immediately before broker submission.
   */
  public verifyExecutionAuthorizationGate(
    approvalId: string,
    idempotencyKey?: string
  ): ExecutionAuthorizationGateResult {
    const checks: RiskCheckItem[] = [];
    const reasons: string[] = [];
    const checkedAt = new Date().toISOString();

    const token = this.approvals.get(approvalId);
    if (!token) {
      return {
        authorized: false,
        checkedAt,
        checks: [{ code: 'TOKEN_MISSING', label: 'Approval Token', status: 'FAIL', detail: 'Approval token missing or unrecognized' }],
        reasons: ['Risk approval token missing or unrecognized'],
      };
    }
    if (token.used) {
      return {
        authorized: false,
        checkedAt,
        checks: [{ code: 'TOKEN_ALREADY_USED', label: 'Approval Token', status: 'FAIL', detail: 'Approval token already consumed' }],
        reasons: ['Risk approval token already consumed (duplicate submit prevented)'],
      };
    }
    if (Date.now() > token.expiresAtMs) {
      this.approvals.delete(approvalId);
      return {
        authorized: false,
        checkedAt,
        checks: [{ code: 'TOKEN_EXPIRED', label: 'Approval Token', status: 'FAIL', detail: 'Approval token expired (>45s)' }],
        reasons: ['Risk approval token expired; run preflight again'],
      };
    }

    const req = token.request;
    const effKey = idempotencyKey ?? req.idempotencyKey;
    if (effKey && this.idempotencyRegistry.has(effKey)) {
      reasons.push(`Duplicate idempotencyKey "${effKey}" already executed (${this.idempotencyRegistry.get(effKey)})`);
      checks.push({
        code: 'IDEMPOTENCY_DUPLICATE',
        label: 'Order Idempotency',
        status: 'FAIL',
        detail: reasons[reasons.length - 1],
      });
    } else {
      checks.push({
        code: 'IDEMPOTENCY_OK',
        label: 'Order Idempotency',
        status: 'PASS',
        detail: effKey ? `Idempotency key ${effKey} verified unique` : 'Atomic token lock active',
      });
    }

    const state = this.store.state;
    const account = this.resolveTargetAccount(req.environment, req.accountId);
    const inst = state.instruments.find((i) => i.instrumentId === req.instrumentId);
    const policy = state.riskPolicy[req.environment];

    if (!account || !inst) {
      reasons.push('Account or instrument no longer valid for approval token');
    }
    if (account && inst) {
      const authRes = this.authorizationService.checkExecutionAuthorized({
        environment: req.environment,
        accountId: req.accountId,
        origin: req.origin,
        orderType: req.orderType,
        assetClass: inst.assetClass,
        brokerEpic: inst.brokerEpic,
        quantity: req.requestedSize,
      });
      if (!authRes.allowed) {
        reasons.push(...authRes.reasons);
        checks.push({
          code: 'GATE_AUTH_REVOKED',
          label: 'Owner Authorization Scope',
          status: 'FAIL',
          detail: authRes.reasons.join('; '),
        });
      }
    }

    if (policy.revision !== token.policyRevision) {
      const msg = `TOCTOU: Risk policy changed from rev ${token.policyRevision} to rev ${policy.revision} after preflight`;
      reasons.push(msg);
      checks.push({ code: 'TOCTOU_POLICY_CHANGED', label: 'Risk Policy Revision', status: 'FAIL', detail: msg });
    }
    if (inst && inst.spec.specVersion !== token.specVersion) {
      const msg = `TOCTOU: Instrument spec changed (${token.specVersion} -> ${inst.spec.specVersion})`;
      reasons.push(msg);
      checks.push({ code: 'TOCTOU_SPEC_CHANGED', label: 'Instrument Spec Version', status: 'FAIL', detail: msg });
    }

    const liveQuote = inst ? this.marketFeed.getQuote(req.environment, inst.brokerEpic) : undefined;
    const nowGateMs = Date.now();
    const gateIngestedAgeMs = liveQuote ? nowGateMs - Date.parse(liveQuote.ingestedAt) : Infinity;
    const gateSourceAgeMs = liveQuote
      ? nowGateMs - Date.parse(liveQuote.sourceTimestamp ?? liveQuote.timestamp)
      : Infinity;
    const quoteAgeMs = Math.max(
      Number.isFinite(gateIngestedAgeMs) ? gateIngestedAgeMs : Infinity,
      Number.isFinite(gateSourceAgeMs) ? gateSourceAgeMs : Infinity
    );
    if (!liveQuote || liveQuote.quality !== 'VALID' || quoteAgeMs > policy.maxQuoteAgeMs) {
      const msg = `TOCTOU: Live quote became stale/invalid before submission (source age ${
        Number.isFinite(gateSourceAgeMs) ? `${Math.round(gateSourceAgeMs)}ms` : 'N/A'
      }, ingested ${Number.isFinite(gateIngestedAgeMs) ? `${Math.round(gateIngestedAgeMs)}ms` : 'N/A'})`;
      reasons.push(msg);
      checks.push({ code: 'TOCTOU_QUOTE_STALE', label: 'Quote Freshness', status: 'FAIL', detail: msg });
    }

    const blockedByEmergency =
      state.emergency.globalNewEntriesBlocked ||
      (req.environment === 'DEMO' && state.emergency.demoNewEntriesBlocked) ||
      (req.environment === 'LIVE' && state.emergency.liveNewEntriesBlocked) ||
      (inst && state.emergency.blockedEpics.includes(inst.brokerEpic)) ||
      (req.strategyId && state.emergency.blockedStrategyIds.includes(req.strategyId));
    if (blockedByEmergency) {
      const msg = 'TOCTOU: Emergency halt activated prior to order submission';
      reasons.push(msg);
      checks.push({ code: 'TOCTOU_EMERGENCY_HALT', label: 'Emergency Halt State', status: 'FAIL', detail: msg });
    }

    if (req.origin !== 'MANUAL' && !policy.allowAutomatedTrading) {
      reasons.push('TOCTOU: Automated trading disabled before submission');
    }
    if (!this.capitalAdapter.hasActiveSession(req.environment)) {
      reasons.push(`Capital.com ${req.environment} session inactive — cannot route order`);
    }
    if (req.environment === 'LIVE' && (!account || !account.liveArmed)) {
      reasons.push('Cross-gate safety block: Live account is disarmed');
    }
    if (account && account.connected) {
      const postUsedMargin = Math.max(0, account.usedMargin) + token.estimatedMargin;
      const postReservePct =
        account.equity > 0 ? ((account.equity - postUsedMargin) / account.equity) * 100 : 0;
      if (token.estimatedMargin > account.availableMargin || postReservePct < policy.marginReserveMinPct) {
        reasons.push('TOCTOU: Insufficient available margin at submission time');
      }
      const envAccGate = state.accounts.find((a) => a.environment === req.environment);
      const hasMultiSubsGate = (envAccGate?.subAccounts?.length ?? 0) > 1;
      const openCount = state.positions.filter(
        (p) =>
          p.environment === req.environment &&
          p.status === 'OPEN' &&
          (!hasMultiSubsGate || p.accountId === account.accountId)
      ).length;
      if (openCount >= policy.maxConcurrentPositions) {
        reasons.push('TOCTOU: Max concurrent positions reached prior to submission');
      }
    }

    return {
      authorized: reasons.length === 0,
      checkedAt,
      checks,
      reasons,
    };
  }

  public async executeApprovedOrder(
    approvalId: string,
    actor: string,
    idempotencyKey?: string
  ): Promise<OrderCommand> {
    const preToken = this.approvals.get(approvalId);
    const effIdempotencyKey = idempotencyKey ?? preToken?.request.idempotencyKey;
    const lockKey = effIdempotencyKey ? `idem:${effIdempotencyKey}` : `approval:${approvalId}`;

    return this.withIdempotencyLock(lockKey, async () => {
      const token = this.approvals.get(approvalId);
      if (effIdempotencyKey && this.idempotencyRegistry.has(effIdempotencyKey)) {
        const priorId = this.idempotencyRegistry.get(effIdempotencyKey)!;
        const priorCmd = this.store.state.orders.find((o) => o.commandId === priorId);
        if (priorCmd) return priorCmd;
      }

      const gate = this.verifyExecutionAuthorizationGate(approvalId, effIdempotencyKey);
      if (!gate.authorized || !token) {
        throw new Error(gate.reasons[0] || 'Execution Authorization Gate rejected order');
      }

      // Atomic single-use lock after TOCTOU verification succeeds
      token.used = true;
    const req = token.request;
    const state = this.store.state;
    const account = this.resolveTargetAccount(req.environment, req.accountId)!;
    const inst = state.instruments.find((i) => i.instrumentId === req.instrumentId)!;

    this.recentOrderTimestamps.push(Date.now());
    const nowIso = new Date().toISOString();
    const commandId = `cmd-${crypto.randomBytes(4).toString('hex')}`;
    const correlationId = `corr-${crypto.randomBytes(4).toString('hex')}`;
    const finalIdemKey = effIdempotencyKey ?? `idem-${commandId}`;
    this.idempotencyRegistry.set(finalIdemKey, commandId);

    const roundedLimit = this.roundToTick(req.limitOrStopPrice, inst.spec.tickSize);
    const roundedStop = this.roundToTick(req.stopLoss, inst.spec.tickSize);
    const roundedTarget = this.roundToTick(req.takeProfit, inst.spec.tickSize);

    const command: OrderCommand = {
      commandId,
      correlationId,
      idempotencyKey: finalIdemKey,
      dealReference: null,
      dealId: null,
      environment: req.environment,
      accountId: req.accountId,
      accountName: account.accountName,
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
      filledSize: 0,
      remainingSize: req.requestedSize,
      requestedPrice: token.executablePrice,
      executedPrice: null,
      stopLoss: roundedStop,
      takeProfit: roundedTarget,
      riskApprovalId: approvalId,
      riskPolicyRevision: token.policyRevision,
      authorizationId: this.authorizationService.getAgreement().agreementId,
      state: 'SUBMISSION_PENDING',
      rejectReason: null,
      brokerResponseSummary: `TOCTOU Gate passed (${gate.checks.length} checks); persisted before Capital.com ${req.environment} submission`,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    state.orders.unshift(command);
    this.store.save();

    try {
      command.state = 'SUBMITTED';
      const submitRes = await this.capitalAdapter.submitOrder(
        req.environment,
        {
          epic: inst.brokerEpic,
          direction: req.direction,
          size: req.requestedSize,
          orderType: req.orderType,
          level: req.orderType === 'MARKET' ? undefined : roundedLimit ?? undefined,
          stopLevel: roundedStop,
          profitLevel: roundedTarget,
        },
        req.accountId
      );
      command.dealReference = submitRes.dealReference;
      const confirm = await this.capitalAdapter.getConfirmation(
        req.environment,
        submitRes.dealReference,
        4
      );

      if (confirm.dealStatus === 'ACCEPTED') {
        const positionDealId = confirm.affectedDeals?.[0]?.dealId ?? confirm.dealId ?? submitRes.dealReference;
        const confirmedSize = typeof confirm.size === 'number' && confirm.size > 0 ? confirm.size : req.requestedSize;
        command.dealId = positionDealId;
        command.executedPrice = confirm.level ?? token.executablePrice;
        if (confirmedSize < req.requestedSize) {
          command.filledSize = confirmedSize;
          command.remainingSize = Number((req.requestedSize - confirmedSize).toFixed(6));
          command.state = 'PARTIALLY_FILLED';
          command.brokerResponseSummary = `Capital.com ${req.environment} partial fill (${confirmedSize}/${req.requestedSize}) (${positionDealId})`;
        } else {
          command.filledSize = req.requestedSize;
          command.remainingSize = 0;
          command.state = req.orderType === 'MARKET' ? 'RECONCILED' : 'CONFIRMED';
          command.brokerResponseSummary = `Capital.com ${req.environment} deal confirmed (${positionDealId})`;
        }
        // Sync authoritative Capital.com positions, working orders, and account balances
        try {
          await this.reconcileBrokerState(req.environment);
        } catch {
          // Broker deal already ACCEPTED; follow-up periodic reconcile will refresh portfolio
        }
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

      // Immediately perform read-only reconciliation so fills that already landed on Capital.com
      // appear on the platform without waiting and auto-promote UNKNOWN -> RECONCILED.
      try {
        await this.reconcileBrokerState(req.environment);
      } catch {
        // Retain UNKNOWN state safely if broker REST is temporarily unreachable
      }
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
    });
  }

  public async reconcileUnknownOrder(commandId: string, actor: string): Promise<OrderCommand> {
    const cmd = this.store.state.orders.find((o) => o.commandId === commandId);
    if (!cmd) throw new Error('Order command not found');
    if (cmd.state !== 'UNKNOWN') return cmd;

    if (!this.capitalAdapter.hasActiveSession(cmd.environment)) {
      throw new Error(`Capital.com ${cmd.environment} session required to reconcile order`);
    }

    // Reconcile full live /accounts, /positions, /workingorders, and /confirms first
    try {
      await this.reconcileBrokerState(cmd.environment);
    } catch (err) {
      const nowIso = new Date().toISOString();
      const errMsg = err instanceof Error ? err.message : 'Broker state unreachable';
      cmd.brokerResponseSummary = `Reconciliation failed (${errMsg}); retaining UNKNOWN without fabricating execution status`;
      cmd.updatedAt = nowIso;
      this.store.state.incidents.unshift({
        incidentId: `INC-${String(this.store.state.incidents.length + 1).padStart(3, '0')}`,
        severity: 'CRITICAL',
        status: 'OPEN',
        environment: cmd.environment,
        title: `Failed Reconciliation (${cmd.commandId})`,
        summary: `Reconcile aborted for ${cmd.brokerEpic}: ${errMsg}. Preserved UNKNOWN state safely.`,
        blocksNewEntries: true,
        owner: actor,
        createdAt: nowIso,
        resolvedAt: null,
      });
      this.store.save();
      throw new Error(`Reconciliation failed for ${cmd.commandId}: ${errMsg}`);
    }

    // If still UNKNOWN after full broker state + /confirms + open position matching,
    // verify explicitly before concluding no fill occurred on Capital.com
    if (cmd.state === 'UNKNOWN') {
      const nowIso = new Date().toISOString();
      if (cmd.dealReference) {
        try {
          const confirm = await this.capitalAdapter.getConfirmation(
            cmd.environment,
            cmd.dealReference,
            2
          );
          if (confirm.dealStatus === 'ACCEPTED') {
            cmd.dealId = confirm.affectedDeals?.[0]?.dealId ?? confirm.dealId ?? cmd.dealReference;
            cmd.executedPrice = confirm.level ?? cmd.requestedPrice;
            cmd.state = cmd.orderType === 'MARKET' ? 'RECONCILED' : 'CONFIRMED';
            cmd.brokerResponseSummary = `Reconciled via GET /confirms/${cmd.dealReference}`;
            await this.reconcileBrokerState(cmd.environment);
            this.resolveAmbiguousIncident(cmd.commandId, nowIso);
          } else if (confirm.dealStatus === 'REJECTED') {
            cmd.state = 'REJECTED';
            cmd.rejectReason = confirm.reason ?? 'Confirmed no fill on Capital.com';
            cmd.brokerResponseSummary = `Reconciled as REJECTED via GET /confirms/${cmd.dealReference}`;
            this.resolveAmbiguousIncident(cmd.commandId, nowIso);
          } else {
            cmd.brokerResponseSummary = `Confirmation status ${confirm.dealStatus ?? 'PENDING'} remains ambiguous; retaining UNKNOWN`;
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : '';
          if (msg.includes('404') || msg.toLowerCase().includes('not found')) {
            cmd.state = 'REJECTED';
            cmd.rejectReason = 'No confirmation or matching position/working order found on Capital.com';
            cmd.brokerResponseSummary = 'Verified against live Capital.com /confirms (404), /positions & /workingorders';
            this.resolveAmbiguousIncident(cmd.commandId, nowIso);
          } else {
            cmd.brokerResponseSummary = `Confirm lookup failed (${msg || 'unreachable'}); retaining UNKNOWN`;
            this.store.state.incidents.unshift({
              incidentId: `INC-${String(this.store.state.incidents.length + 1).padStart(3, '0')}`,
              severity: 'CRITICAL',
              status: 'OPEN',
              environment: cmd.environment,
              title: `Failed Confirm Reconciliation (${cmd.commandId})`,
              summary: `GET /confirms/${cmd.dealReference} failed (${msg}); retained UNKNOWN without fabricating status.`,
              blocksNewEntries: false,
              owner: actor,
              createdAt: nowIso,
              resolvedAt: null,
            });
          }
        }
      } else {
        cmd.state = 'REJECTED';
        cmd.rejectReason = 'No dealReference returned and no matching open position or working order on Capital.com';
        cmd.brokerResponseSummary = 'Verified against live Capital.com /positions & /workingorders';
        this.resolveAmbiguousIncident(cmd.commandId, nowIso);
      }
      cmd.updatedAt = nowIso;
      this.store.appendAudit({
        actor,
        domain: 'OMS',
        environment: cmd.environment,
        action: cmd.state === 'UNKNOWN' ? 'ORDER_RECONCILIATION_DEFERRED' : 'ORDER_RECONCILED_FROM_UNKNOWN',
        correlationId: cmd.correlationId,
        summary: `${cmd.commandId} reconciliation check -> ${cmd.state}`,
      });
      this.store.save();
    }

    return cmd;
  }

  public async closePosition(
    positionId: string,
    actor: string,
    options?: { idempotencyKey?: string; reason?: string }
  ): Promise<Position> {
    return this.withPositionLock(positionId, async () => {
      const pos = this.store.state.positions.find((p) => p.positionId === positionId);
      if (!pos) throw new Error('Position not found');
      if (pos.status === 'CLOSED') return pos;

      if (!this.capitalAdapter.hasActiveSession(pos.environment)) {
        throw new Error(`Capital.com ${pos.environment} session inactive — cannot close position`);
      }

      const existingOp = this.findOperationByIdempotencyKey(options?.idempotencyKey);
      if (existingOp) {
        return pos;
      }

      if (pos.status === 'CLOSE_PENDING' || pos.status === 'RECONCILIATION_REQUIRED') {
        await this.reconcileBrokerState(pos.environment, {
          fullSubAccountSweep: true,
          preferredAccountId: pos.accountId,
        });
        return this.store.state.positions.find((p) => p.positionId === positionId) ?? pos;
      }

      const nowIso = new Date().toISOString();
      const opId = `posop-${crypto.randomBytes(5).toString('hex')}`;
      const opRecord: PositionOperationRecord = {
        operationId: opId,
        idempotencyKey: options?.idempotencyKey,
        positionId: pos.positionId,
        dealId: pos.dealId,
        environment: pos.environment,
        accountId: pos.accountId,
        operationType: 'CLOSE',
        requestedSize: pos.size,
        dealReference: null,
        status: 'PENDING',
        reason: options?.reason ?? 'Requested position close',
        actor,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      pos.status = 'CLOSE_PENDING';
      pos.managementStatus = 'CLOSE_PENDING';
      pos.pendingOperationId = opId;
      pos.pendingOperationType = 'CLOSE';
      this.recordPositionOperation(opRecord);
      this.store.save();

      let closeRes: { dealReference?: string };
      try {
        closeRes = await this.capitalAdapter.closePosition(
          pos.environment,
          pos.dealId,
          pos.accountId
        );
      } catch (err) {
        pos.status = 'RECONCILIATION_REQUIRED';
        pos.managementStatus = 'RECONCILIATION_REQUIRED';
        opRecord.status = 'RECONCILIATION_REQUIRED';
        opRecord.reason =
          err instanceof Error
            ? `Broker close transport ambiguity: ${err.message}`
            : 'Broker close transport ambiguity';
        opRecord.updatedAt = new Date().toISOString();
        this.recordPositionOperation(opRecord);
        this.store.state.incidents.unshift({
          incidentId: `INC-${String(this.store.state.incidents.length + 1).padStart(3, '0')}`,
          severity: 'HIGH',
          status: 'OPEN',
          environment: pos.environment,
          title: `RECONCILIATION_REQUIRED: Close ${pos.brokerEpic} (${pos.dealId})`,
          summary: opRecord.reason,
          blocksNewEntries: false,
          owner: actor,
          createdAt: opRecord.updatedAt,
          resolvedAt: null,
        });
        this.store.appendAudit({
          actor,
          domain: 'OMS',
          environment: pos.environment,
          action: 'POSITION_CLOSE_RECONCILIATION_REQUIRED',
          correlationId: pos.dealId,
          summary: opRecord.reason,
        });
        this.store.save();
        try {
          await this.reconcileBrokerState(pos.environment, {
            fullSubAccountSweep: true,
            preferredAccountId: pos.accountId,
          });
        } catch {
          // Retain RECONCILIATION_REQUIRED safely
        }
        return (
          this.store.state.positions.find((p) => p.positionId === positionId) ?? pos
        );
      }

      pos.pendingDealReference = closeRes.dealReference ?? null;
      opRecord.dealReference = closeRes.dealReference ?? null;

      let confirm: {
        dealStatus?: string;
        status?: string;
        reason?: string;
        level?: number;
        size?: number;
      } | null = null;
      if (closeRes.dealReference) {
        try {
          confirm = await this.capitalAdapter.getConfirmation(
            pos.environment,
            closeRes.dealReference
          );
        } catch {
          confirm = null;
        }
      }

      if (confirm?.dealStatus === 'REJECTED') {
        pos.status = 'OPEN';
        pos.managementStatus = 'ACTIVE_SUPERVISION';
        pos.pendingOperationId = null;
        pos.pendingDealReference = null;
        pos.pendingOperationType = null;
        pos.pendingClosePrice = null;
        opRecord.status = 'REJECTED';
        opRecord.reason = confirm.reason ?? confirm.status ?? 'Close rejected by Capital.com';
        opRecord.updatedAt = new Date().toISOString();
        this.recordPositionOperation(opRecord);
        this.store.appendAudit({
          actor,
          domain: 'OMS',
          environment: pos.environment,
          action: 'POSITION_CLOSE_REJECTED',
          correlationId: pos.dealId,
          summary: `Capital.com rejected close of ${pos.dealId}: ${opRecord.reason}`,
        });
        this.store.save();
        throw new Error(`Capital.com rejected position close: ${opRecord.reason}`);
      }

      if (confirm?.dealStatus !== 'ACCEPTED') {
        pos.status = 'RECONCILIATION_REQUIRED';
        pos.managementStatus = 'RECONCILIATION_REQUIRED';
        opRecord.status = 'RECONCILIATION_REQUIRED';
        opRecord.reason = `Close confirmation ${
          confirm?.dealStatus ?? 'UNAVAILABLE'
        }; awaiting broker reconciliation before finalizing P&L`;
        opRecord.updatedAt = new Date().toISOString();
        this.recordPositionOperation(opRecord);
        this.store.state.incidents.unshift({
          incidentId: `INC-${String(this.store.state.incidents.length + 1).padStart(3, '0')}`,
          severity: 'MEDIUM',
          status: 'OPEN',
          environment: pos.environment,
          title: `RECONCILIATION_REQUIRED: Unconfirmed Close ${pos.brokerEpic}`,
          summary: opRecord.reason,
          blocksNewEntries: false,
          owner: actor,
          createdAt: opRecord.updatedAt,
          resolvedAt: null,
        });
        this.store.appendAudit({
          actor,
          domain: 'OMS',
          environment: pos.environment,
          action: 'POSITION_CLOSE_RECONCILIATION_REQUIRED',
          correlationId: pos.dealId,
          summary: opRecord.reason,
        });
        this.store.save();
        return pos;
      }

      // Confirmation ACCEPTED: record confirmed execution price and reconcile against live broker /positions
      if (typeof confirm.level === 'number') {
        pos.pendingClosePrice = confirm.level;
      }

      await this.reconcileBrokerState(pos.environment, {
        fullSubAccountSweep: true,
        preferredAccountId: pos.accountId,
      });

      const reconciled = this.store.state.positions.find(
        (p) => p.positionId === positionId || p.dealId === pos.dealId
      );
      if (reconciled && reconciled.status !== 'CLOSED') {
        // Confirmation ACCEPTED but deal still appears open on broker /positions -> mark RECONCILIATION_REQUIRED
        reconciled.status = 'RECONCILIATION_REQUIRED';
        reconciled.managementStatus = 'RECONCILIATION_REQUIRED';
        opRecord.status = 'RECONCILIATION_REQUIRED';
        opRecord.reason =
          'Close confirmation ACCEPTED but position still visible on Capital.com /positions; awaiting reconciliation';
        opRecord.updatedAt = new Date().toISOString();
        this.recordPositionOperation(opRecord);
        this.store.appendAudit({
          actor,
          domain: 'OMS',
          environment: pos.environment,
          action: 'POSITION_CLOSE_RECONCILIATION_REQUIRED',
          correlationId: pos.dealId,
          summary: opRecord.reason,
        });
        this.store.save();
        return reconciled;
      }

      this.store.save();
      return reconciled ?? pos;
    });
  }

  public async partialClosePosition(
    positionId: string,
    closeSizeInput: number,
    actor: string,
    options?: { idempotencyKey?: string; reason?: string }
  ): Promise<Position> {
    return this.withPositionLock(positionId, async () => {
      const pos = this.store.state.positions.find((p) => p.positionId === positionId);
      if (!pos) throw new Error('Position not found');

      const existingOp = this.findOperationByIdempotencyKey(options?.idempotencyKey);
      if (existingOp) {
        return pos;
      }

      if (pos.status !== 'OPEN') {
        throw new Error(`Cannot partially close position in ${pos.status} state`);
      }
      if (!this.capitalAdapter.hasActiveSession(pos.environment)) {
        throw new Error(`Capital.com ${pos.environment} session inactive — cannot partially close position`);
      }

      const inst = this.store.state.instruments.find((i) => i.brokerEpic === pos.brokerEpic);
      const minDeal = inst?.spec.minDealSize ?? 0.01;
      const step = inst?.spec.sizeIncrement || minDeal;
      const alignedClose = floorToDealStep(closeSizeInput, step, pos.size);

      if (alignedClose < minDeal) {
        throw new Error(
          `Partial close size (${closeSizeInput}) floors to ${alignedClose}, below minimum deal size ${minDeal}`
        );
      }
      const remainingExpected = Number((pos.size - alignedClose).toFixed(8));
      if (remainingExpected <= 0) {
        throw new Error(
          `Partial close size ${alignedClose} >= position size ${pos.size}; use full closePosition() instead`
        );
      }
      if (remainingExpected < minDeal) {
        throw new Error(
          `Remaining position size (${remainingExpected}) would fall below broker minimum ${minDeal}; adjust partial close size or close full position`
        );
      }

      const originalSize = pos.size;
      const originalEntry = pos.entryPrice;
      const nowIso = new Date().toISOString();
      const opStartMs = Date.now();
      const opId = `posop-${crypto.randomBytes(5).toString('hex')}`;
      const opRecord: PositionOperationRecord = {
        operationId: opId,
        idempotencyKey: options?.idempotencyKey,
        positionId: pos.positionId,
        dealId: pos.dealId,
        environment: pos.environment,
        accountId: pos.accountId,
        operationType: 'PARTIAL_CLOSE',
        requestedSize: alignedClose,
        dealReference: null,
        status: 'PENDING',
        reason: options?.reason ?? `Partial close ${alignedClose} of ${originalSize}`,
        actor,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      pos.managementStatus = 'PARTIAL_CLOSE_PENDING';
      pos.pendingOperationId = opId;
      pos.pendingOperationType = 'PARTIAL_CLOSE';
      this.recordPositionOperation(opRecord);
      this.store.save();

      let res: { dealReference?: string; mode?: string };
      try {
        res = await this.capitalAdapter.partialClosePosition(pos.environment, {
          dealId: pos.dealId,
          epic: pos.brokerEpic,
          direction: pos.direction,
          closeSize: alignedClose,
          targetAccountId: pos.accountId,
        });
      } catch (err) {
        pos.managementStatus = 'ACTIVE_SUPERVISION';
        pos.pendingOperationId = null;
        pos.pendingOperationType = null;
        opRecord.status = 'REJECTED';
        opRecord.reason = err instanceof Error ? err.message : 'Partial close failed';
        opRecord.updatedAt = new Date().toISOString();
        this.recordPositionOperation(opRecord);
        this.store.save();
        throw err;
      }

      pos.pendingDealReference = res.dealReference ?? null;
      opRecord.dealReference = res.dealReference ?? null;

      let confirm: {
        dealStatus?: string;
        status?: string;
        reason?: string;
        level?: number;
        size?: number;
      } | null = null;
      if (res.dealReference) {
        try {
          confirm = await this.capitalAdapter.getConfirmation(
            pos.environment,
            res.dealReference
          );
        } catch {
          confirm = null;
        }
      }

      if (confirm?.dealStatus === 'REJECTED') {
        pos.managementStatus = 'ACTIVE_SUPERVISION';
        pos.pendingOperationId = null;
        pos.pendingDealReference = null;
        pos.pendingOperationType = null;
        opRecord.status = 'REJECTED';
        opRecord.reason = confirm.reason ?? confirm.status ?? 'Partial close rejected by Capital.com';
        opRecord.updatedAt = new Date().toISOString();
        this.recordPositionOperation(opRecord);
        this.store.appendAudit({
          actor,
          domain: 'OMS',
          environment: pos.environment,
          action: 'POSITION_PARTIAL_CLOSE_REJECTED',
          correlationId: pos.dealId,
          summary: `Capital.com rejected partial close (${alignedClose} ${pos.brokerEpic}): ${opRecord.reason}`,
        });
        this.store.save();
        throw new Error(`Capital.com rejected partial close: ${opRecord.reason}`);
      }

      if (confirm?.dealStatus !== 'ACCEPTED') {
        pos.status = 'RECONCILIATION_REQUIRED';
        pos.managementStatus = 'RECONCILIATION_REQUIRED';
        opRecord.status = 'RECONCILIATION_REQUIRED';
        opRecord.reason = `Partial close confirmation ${
          confirm?.dealStatus ?? 'UNAVAILABLE'
        }; awaiting broker reconciliation before altering position size or realized P&L`;
        opRecord.updatedAt = new Date().toISOString();
        this.recordPositionOperation(opRecord);
        this.store.state.incidents.unshift({
          incidentId: `INC-${String(this.store.state.incidents.length + 1).padStart(3, '0')}`,
          severity: 'HIGH',
          status: 'OPEN',
          environment: pos.environment,
          title: `RECONCILIATION_REQUIRED: Partial Close ${pos.brokerEpic}`,
          summary: opRecord.reason,
          blocksNewEntries: false,
          owner: actor,
          createdAt: opRecord.updatedAt,
          resolvedAt: null,
        });
        this.store.appendAudit({
          actor,
          domain: 'OMS',
          environment: pos.environment,
          action: 'POSITION_PARTIAL_CLOSE_RECONCILIATION_REQUIRED',
          correlationId: pos.dealId,
          summary: opRecord.reason,
        });
        this.store.save();
        return pos;
      }

      const actualClosedQty =
        typeof confirm.size === 'number' && confirm.size > 0
          ? Math.min(confirm.size, originalSize)
          : alignedClose;
      const execPrice = typeof confirm.level === 'number' ? confirm.level : null;

      // Reconcile broker positions and verify intended netting reduction
      await this.reconcileBrokerState(pos.environment, {
        fullSubAccountSweep: true,
        preferredAccountId: pos.accountId,
      });

      const oppositeDir = pos.direction === 'BUY' ? 'SELL' : 'BUY';
      const unintendedHedge = this.store.state.positions.find(
        (p) =>
          p.environment === pos.environment &&
          p.accountId === pos.accountId &&
          p.brokerEpic === pos.brokerEpic &&
          p.status === 'OPEN' &&
          p.direction === oppositeDir &&
          p.dealId !== pos.dealId &&
          Date.parse(p.openedAt) >= opStartMs - 5_000
      );

      const reconciled = this.store.state.positions.find(
        (p) => p.positionId === positionId || p.dealId === pos.dealId
      );

      if (unintendedHedge) {
        if (reconciled) {
          reconciled.status = 'RECONCILIATION_REQUIRED';
          reconciled.managementStatus = 'RECONCILIATION_REQUIRED';
        }
        opRecord.status = 'RECONCILIATION_REQUIRED';
        opRecord.reason = `Netting check failed: opposing deal ${unintendedHedge.dealId} opened hedged exposure instead of reducing ${pos.dealId}`;
        opRecord.updatedAt = new Date().toISOString();
        this.recordPositionOperation(opRecord);
        this.store.state.incidents.unshift({
          incidentId: `INC-${String(this.store.state.incidents.length + 1).padStart(3, '0')}`,
          severity: 'CRITICAL',
          status: 'OPEN',
          environment: pos.environment,
          title: `RECONCILIATION_REQUIRED: Unintended Hedge on ${pos.brokerEpic}`,
          summary: opRecord.reason,
          blocksNewEntries: false,
          owner: actor,
          createdAt: opRecord.updatedAt,
          resolvedAt: null,
        });
        this.store.save();
        return reconciled ?? pos;
      }

      if (!reconciled || reconciled.status === 'CLOSED') {
        opRecord.status = 'CONFIRMED';
        opRecord.executedSize = originalSize;
        opRecord.executedPrice = execPrice;
        opRecord.updatedAt = new Date().toISOString();
        this.recordPositionOperation(opRecord);
        this.store.save();
        return reconciled ?? pos;
      }

      // Verify broker actually reduced remaining position size and provided execution price
      const reducedSize = Number((originalSize - reconciled.size).toFixed(8));
      if (reducedSize < actualClosedQty - 1e-5 || execPrice === null) {
        reconciled.status = 'RECONCILIATION_REQUIRED';
        reconciled.managementStatus = 'RECONCILIATION_REQUIRED';
        opRecord.status = 'RECONCILIATION_REQUIRED';
        opRecord.reason =
          execPrice === null
            ? 'Partial close confirmation missing execution price; awaiting reconciliation'
            : `Broker position size remains ${reconciled.size} (expected <= ${(originalSize - actualClosedQty).toFixed(4)})`;
        opRecord.updatedAt = new Date().toISOString();
        this.recordPositionOperation(opRecord);
        this.store.save();
        return reconciled;
      }

      const targetAcc = this.resolveTargetAccount(pos.environment, pos.accountId);
      const envQuotes = this.marketFeed.getAllQuotes(pos.environment);
      const rate = getQuoteToAccountRate(
        inst?.quoteCurrency ?? 'USD',
        targetAcc?.currency ?? 'USD',
        envQuotes
      );
      const contractSize = inst?.spec.contractSize ?? 1;
      const partialRealized = Number(
        (
          (pos.direction === 'BUY'
            ? (execPrice - originalEntry) * reducedSize * contractSize
            : (originalEntry - execPrice) * reducedSize * contractSize) * rate
        ).toFixed(2)
      );

      reconciled.status = 'OPEN';
      reconciled.managementStatus = 'ACTIVE_SUPERVISION';
      reconciled.pendingOperationId = null;
      reconciled.pendingDealReference = null;
      reconciled.pendingOperationType = null;
      reconciled.initialSize = pos.initialSize ?? originalSize;
      reconciled.entryPrice = originalEntry; // Preserve independent remaining cost basis
      reconciled.realizedPartialPnl = Number(
        ((pos.realizedPartialPnl ?? 0) + partialRealized).toFixed(2)
      );
      reconciled.partialCloseCount = (pos.partialCloseCount ?? 0) + 1;

      opRecord.status = 'CONFIRMED';
      opRecord.executedSize = reducedSize;
      opRecord.executedPrice = execPrice;
      opRecord.realizedPnl = partialRealized;
      opRecord.updatedAt = new Date().toISOString();
      this.recordPositionOperation(opRecord);

      this.store.appendAudit({
        actor,
        domain: 'OMS',
        environment: pos.environment,
        action: 'POSITION_PARTIALLY_CLOSED',
        correlationId: pos.dealId,
        summary: `Partially closed ${reducedSize} of ${originalSize} ${pos.brokerEpic} @ ${execPrice}; remaining ${reconciled.size} (Realized ${
          partialRealized >= 0 ? '+' : ''
        }$${partialRealized.toFixed(2)})`,
      });
      this.store.pushNotification({
        category: 'POSITION',
        severity: partialRealized >= 0 ? 'INFO' : 'WARNING',
        environment: pos.environment,
        title: `Partial Close: ${pos.brokerEpic}`,
        message: `Closed ${reducedSize} @ ${execPrice} · Remaining ${reconciled.size} · Realized ${
          partialRealized >= 0 ? '+' : ''
        }$${partialRealized.toFixed(2)}`,
      });

      this.refreshAccountMarkToMarket();
      this.store.save();
      return reconciled;
    });
  }

  public async amendPosition(
    positionId: string,
    stopLoss: number | null,
    takeProfit: number | null,
    actor: string,
    options?: { allowLoosenStop?: boolean }
  ): Promise<Position> {
    return this.withPositionLock(positionId, async () => {
      const pos = this.store.state.positions.find((p) => p.positionId === positionId);
      if (!pos) throw new Error('Position not found');
      if (pos.status !== 'OPEN') {
        throw new Error(`Cannot amend position in ${pos.status} state`);
      }

      if (!this.capitalAdapter.hasActiveSession(pos.environment)) {
        throw new Error(`Capital.com ${pos.environment} session inactive — cannot amend position`);
      }

      const inst = this.store.state.instruments.find((i) => i.brokerEpic === pos.brokerEpic);
      const authRes = this.authorizationService.checkExecutionAuthorized({
        environment: pos.environment,
        accountId: pos.accountId,
        origin: pos.origin === 'MANUAL' ? 'MANUAL' : 'STRATEGY',
        orderType: 'MARKET',
        assetClass: inst?.assetClass ?? 'COMMODITY',
        brokerEpic: pos.brokerEpic,
        quantity: pos.size,
        isPositionManagement: true,
      });
      if (!authRes.allowed) {
        throw new Error(authRes.reasons.join('; '));
      }

      const roundedSl = this.roundToTick(stopLoss, inst?.spec.tickSize);
      const roundedTp = this.roundToTick(takeProfit, inst?.spec.tickSize);

      // Enforce protective stop invariants unless explicit manual loosening override is requested
      if (!options?.allowLoosenStop && pos.stopLoss !== null) {
        if (roundedSl === null) {
          throw new Error('Cannot remove an existing protective stop-loss via automated supervision');
        }
        const loosened =
          pos.direction === 'BUY' ? roundedSl < pos.stopLoss - 1e-8 : roundedSl > pos.stopLoss + 1e-8;
        if (loosened) {
          throw new Error(
            `Cannot loosen existing stop-loss from ${pos.stopLoss} to ${roundedSl} for ${pos.direction} ${pos.brokerEpic}`
          );
        }
      }

      const quote = this.marketFeed.getQuote(pos.environment, pos.brokerEpic);
      const mark = pos.direction === 'BUY' ? quote?.bid ?? pos.currentBid : quote?.ask ?? pos.currentAsk;
      if (roundedSl !== null && mark > 0) {
        const minStopDist = mark * ((inst?.spec.minStopDistancePct ?? 0.05) / 100);
        const sideValid = pos.direction === 'BUY' ? roundedSl < mark : roundedSl > mark;
        const dist = Math.abs(mark - roundedSl);
        if (!sideValid || dist < minStopDist * 0.98) {
          throw new Error(
            `Stop-loss ${roundedSl} violates broker minimum stop distance (${minStopDist.toFixed(4)}) from mark ${mark}`
          );
        }
      }

      pos.managementStatus = 'AMEND_PENDING';
      const amendRes = await this.capitalAdapter.amendPosition(
        pos.environment,
        pos.dealId,
        roundedSl,
        roundedTp,
        pos.accountId
      );
      if (amendRes?.dealReference && typeof this.capitalAdapter.getConfirmation === 'function') {
        try {
          const confirm = await this.capitalAdapter.getConfirmation(
            pos.environment,
            amendRes.dealReference,
            2
          );
          if (confirm.dealStatus === 'REJECTED') {
            pos.managementStatus = 'ACTIVE_SUPERVISION';
            throw new Error(confirm.reason ?? confirm.status ?? 'Amendment rejected by Capital.com');
          }
        } catch (err) {
          if (err instanceof Error && err.message.includes('rejected')) {
            throw err;
          }
        }
      }

      await this.reconcileBrokerState(pos.environment, {
        fullSubAccountSweep: true,
        preferredAccountId: pos.accountId,
      });

      const updated = this.store.state.positions.find((p) => p.positionId === positionId) ?? pos;
      if (updated.status === 'OPEN') {
        updated.managementStatus = 'ACTIVE_SUPERVISION';
      }

      this.store.appendAudit({
        actor,
        domain: 'OMS',
        environment: pos.environment,
        action: 'POSITION_AMENDED',
        correlationId: pos.dealId,
        summary: `Amended ${pos.brokerEpic} SL=${roundedSl ?? 'none'} TP=${roundedTp ?? 'none'}`,
      });
      this.store.save();
      return updated;
    });
  }

  public async cancelWorkingOrder(commandId: string, actor: string): Promise<OrderCommand> {
    const cmd = this.store.state.orders.find((o) => o.commandId === commandId);
    if (!cmd) throw new Error('Order not found');
    if (!this.capitalAdapter.hasActiveSession(cmd.environment) || !cmd.dealId) {
      throw new Error(`Capital.com ${cmd.environment} session and dealId required to cancel working order`);
    }

    cmd.state = 'CANCEL_PENDING';
    cmd.updatedAt = new Date().toISOString();
    this.store.save();

    let cancelRes: { dealReference?: string };
    try {
      cancelRes = await this.capitalAdapter.cancelWorkingOrder(
        cmd.environment,
        cmd.dealId,
        cmd.accountId
      );
    } catch (err) {
      cmd.state = 'RECONCILIATION_REQUIRED';
      cmd.brokerResponseSummary =
        err instanceof Error
          ? `Cancel transport ambiguity: ${err.message}`
          : 'Cancel transport ambiguity; reconciliation required';
      cmd.updatedAt = new Date().toISOString();
      this.store.save();
      await this.reconcileBrokerState(cmd.environment).catch(() => {});
      throw err;
    }

    let confirmedCancelled = true;
    if (cancelRes?.dealReference) {
      try {
        const confirm = await this.capitalAdapter.getConfirmation(
          cmd.environment,
          cancelRes.dealReference,
          2
        );
        if (confirm.dealStatus === 'REJECTED') {
          cmd.state = 'CONFIRMED';
          cmd.rejectReason = confirm.reason ?? confirm.status ?? 'Cancel rejected by Capital.com';
          cmd.brokerResponseSummary = `Cancel rejected: ${cmd.rejectReason}`;
          cmd.updatedAt = new Date().toISOString();
          this.store.save();
          throw new Error(cmd.brokerResponseSummary);
        }
        confirmedCancelled = confirm.dealStatus === 'ACCEPTED';
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('Cancel rejected:')) throw err;
        confirmedCancelled = false;
      }
    }

    await this.reconcileBrokerState(cmd.environment, {
      fullSubAccountSweep: true,
      preferredAccountId: cmd.accountId,
    });

    if (cmd.state === 'CANCEL_PENDING') {
      if (confirmedCancelled) {
        cmd.state = 'CANCELLED';
        cmd.brokerResponseSummary = `Working order cancelled on Capital.com ${cmd.environment}`;
      } else {
        cmd.state = 'RECONCILIATION_REQUIRED';
        cmd.brokerResponseSummary = 'Cancel confirmation pending; awaiting broker reconciliation';
      }
      cmd.updatedAt = new Date().toISOString();
    }

    this.store.appendAudit({
      actor,
      domain: 'OMS',
      environment: cmd.environment,
      action:
        cmd.state === 'CANCELLED' ? 'WORKING_ORDER_CANCELLED' : 'WORKING_ORDER_CANCEL_RECONCILIATION_REQUIRED',
      correlationId: cmd.correlationId,
      summary: `Working order ${cmd.commandId} (${cmd.brokerEpic}) -> ${cmd.state}`,
    });
    this.store.save();
    return cmd;
  }
}
