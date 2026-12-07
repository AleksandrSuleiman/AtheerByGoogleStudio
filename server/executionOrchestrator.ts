import crypto from 'crypto';
import type { RiskAndOmsEngine } from './riskAndOms.ts';
import type { StateStore } from './store.ts';
import type {
  BrokerEnvironment,
  ExecutionOrigin,
  OrderCommand,
  OrderDirection,
  OrderType,
  RiskPreflightRequest,
  RiskPreflightResult,
} from './types.ts';

export interface TradeExecutionIntent {
  environment: BrokerEnvironment;
  accountId: string;
  instrumentId: string;
  origin: ExecutionOrigin;
  strategyId?: string;
  direction: OrderDirection;
  orderType: OrderType;
  requestedSize: number;
  limitOrStopPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
  idempotencyKey?: string;
  actor: string;
  autoResizeToRecommended?: boolean;
}

export interface ExecutionOutcome {
  approved: boolean;
  preflight: RiskPreflightResult;
  finalSize: number;
  command: OrderCommand | null;
  rejectedReasons: string[];
}

/**
 * Single Unified Execution Pipeline for ALL trading origins:
 * MANUAL, STRATEGY (automated rules), ATIE_AUTONOMOUS, and AI_AGENT.
 * Every order intent passes through Central Risk Preflight, optional safe downsizing
 * (never rounding up above risk ceiling or below broker minDealSize),
 * TOCTOU Execution Authorization Gate, and Capital.com OMS lifecycle tracking.
 */
export class ExecutionOrchestrator {
  private intentLocks: Map<string, Promise<void>> = new Map();

  constructor(
    private store: StateStore,
    private riskEngine: RiskAndOmsEngine
  ) {}

  private async withIntentLock<T>(key: string | undefined, fn: () => Promise<T>): Promise<T> {
    if (!key) return fn();
    const prev = this.intentLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => current, () => current);
    this.intentLocks.set(key, chained);
    await prev.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (this.intentLocks.get(key) === chained) {
        this.intentLocks.delete(key);
      }
    }
  }

  public async submitIntent(intent: TradeExecutionIntent): Promise<ExecutionOutcome> {
    return this.withIntentLock(intent.idempotencyKey, async () => {
      if (intent.idempotencyKey) {
        const prior = this.store.state.orders.find(
          (o) => o.idempotencyKey === intent.idempotencyKey
        );
        if (prior) {
          const dummyPreflight: RiskPreflightResult = {
            approvalId: prior.riskApprovalId ?? null,
            decision: prior.state === 'REJECTED' || prior.state === 'RISK_REJECTED' ? 'REJECT' : 'APPROVE',
            expiresAt: prior.updatedAt,
            environment: prior.environment,
            accountId: prior.accountId,
            instrumentId: prior.instrumentId,
            specVersion: prior.specVersion,
            quoteId: `replay-${prior.commandId}`,
            quoteAgeMs: 0,
            executablePrice: prior.executedPrice ?? prior.requestedPrice,
            estimatedNotional: 0,
            estimatedMargin: 0,
            estimatedSpreadCost: 0,
            worstCaseRiskCash: 0,
            worstCaseRiskPct: 0,
            recommendedSize: prior.size,
            checks: [],
            reasons: ['Idempotent replay returned existing persisted OrderCommand'],
          };
          return {
            approved: prior.state !== 'REJECTED' && prior.state !== 'RISK_REJECTED',
            preflight: dummyPreflight,
            finalSize: prior.size,
            command: prior,
            rejectedReasons: prior.rejectReason ? [prior.rejectReason] : [],
          };
        }
      }

      const inst = this.store.state.instruments.find(
        (i) => i.instrumentId === intent.instrumentId || i.brokerEpic === intent.instrumentId
      );
      const baseIdempotency =
        intent.idempotencyKey ??
        `exec-${intent.origin.toLowerCase()}-${crypto.randomBytes(5).toString('hex')}`;

    const initialReq: RiskPreflightRequest = {
      environment: intent.environment,
      accountId: intent.accountId,
      instrumentId: inst?.instrumentId ?? intent.instrumentId,
      origin: intent.origin,
      strategyId: intent.strategyId,
      direction: intent.direction,
      orderType: intent.orderType,
      requestedSize: intent.requestedSize,
      limitOrStopPrice: intent.limitOrStopPrice,
      stopLoss: intent.stopLoss,
      takeProfit: intent.takeProfit,
      idempotencyKey: baseIdempotency,
    };

    let preflight = await this.riskEngine.evaluatePreflight(initialReq);
    let finalSize = intent.requestedSize;

    // If automated sizing overshoots risk cap and caller opted into safe auto-downsizing,
    // resize strictly DOWN to recommendedSize ONLY if it still satisfies minDealSize.
    // Never silently round up above risk limits.
    if (
      preflight.decision !== 'APPROVE' &&
      intent.autoResizeToRecommended &&
      inst &&
      preflight.recommendedSize >= 0 &&
      preflight.recommendedSize < intent.requestedSize
    ) {
      if (preflight.recommendedSize < inst.spec.minDealSize) {
        const minSizeMsg = `Risk-capped size (${preflight.recommendedSize}) is below Capital.com minimum deal size (${inst.spec.minDealSize}) — rejected without unsafe rounding up`;
        return {
          approved: false,
          preflight: {
            ...preflight,
            reasons: [...preflight.reasons, minSizeMsg],
          },
          finalSize: preflight.recommendedSize,
          command: null,
          rejectedReasons: [...preflight.reasons, minSizeMsg],
        };
      }

      finalSize = preflight.recommendedSize;
      preflight = await this.riskEngine.evaluatePreflight({
        ...initialReq,
        requestedSize: finalSize,
      });
    }

    if (preflight.decision !== 'APPROVE' || !preflight.approvalId) {
      return {
        approved: false,
        preflight,
        finalSize,
        command: null,
        rejectedReasons: preflight.reasons,
      };
    }

    const command = await this.riskEngine.executeApprovedOrder(
      preflight.approvalId,
      intent.actor,
      baseIdempotency
    );

    return {
      approved: command.state !== 'REJECTED' && command.state !== 'RISK_REJECTED',
      preflight,
      finalSize,
      command,
      rejectedReasons: command.rejectReason ? [command.rejectReason] : [],
    };
    });
  }

  public async executePreapproved(
    approvalId: string,
    actor: string,
    idempotencyKey?: string
  ): Promise<OrderCommand> {
    return this.riskEngine.executeApprovedOrder(approvalId, actor, idempotencyKey);
  }
}
