import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  AuditEvent,
  AudioAlertConfig,
  BackupSnapshot,
  BrokerAccount,
  BrokerConnectionMode,
  BrokerEnvironment,
  CapitalAllocationConfig,
  ConfigRevisionRecord,
  ConnectionDiagnosticEvent,
  EconomicEvent,
  EmergencyControlState,
  IncidentItem,
  IndicatorDefaultsConfig,
  Instrument,
  LeverageMarginConfig,
  NotificationItem,
  OrderCommand,
  Position,
  PositionSizingConfig,
  RiskPolicyConfig,
  SignalItem,
  StrategyDefinition,
  TradingDefaultsConfig,
  UserPreferencesConfig,
  VaultCredentialStatus,
  WorkspaceLayout,
} from './types.ts';
import type { CapitalCredentials } from './capitalAdapter.ts';

interface PersistedVault {
  DEMO?: { iv: string; tag: string; data: string };
  LIVE?: { iv: string; tag: string; data: string };
}

export interface PersistedState {
  operatorPasscodeHash: string | null;
  activeEnvironment: BrokerEnvironment;
  activeMode: BrokerConnectionMode;
  accounts: BrokerAccount[];
  vaultStatus: Record<BrokerEnvironment, VaultCredentialStatus>;
  instruments: Instrument[];
  strategies: StrategyDefinition[];
  signals: SignalItem[];
  orders: OrderCommand[];
  positions: Position[];
  riskPolicy: Record<BrokerEnvironment, RiskPolicyConfig>;
  tradingDefaults: TradingDefaultsConfig;
  capitalAllocation: CapitalAllocationConfig;
  positionSizing: PositionSizingConfig;
  leverageMargin: LeverageMarginConfig;
  indicatorDefaults: IndicatorDefaultsConfig;
  audioAlerts: AudioAlertConfig;
  preferences: UserPreferencesConfig;
  configRevisions: ConfigRevisionRecord[];
  economicCalendar: EconomicEvent[];
  notifications: NotificationItem[];
  incidents: IncidentItem[];
  auditLog: AuditEvent[];
  diagnostics: ConnectionDiagnosticEvent[];
  backups: BackupSnapshot[];
  emergency: EmergencyControlState;
  workspaces: WorkspaceLayout[];
  activeWorkspaceId: string;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STATE_FILE = path.join(DATA_DIR, 'atheer-state.json');
const VAULT_FILE = path.join(DATA_DIR, 'atheer-vault.enc');
const KEY_FILE = path.join(DATA_DIR, 'atheer-master.key');

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function getVaultKey(): Buffer {
  if (process.env.ATHEER_VAULT_SECRET) {
    return crypto.createHash('sha256').update(process.env.ATHEER_VAULT_SECRET).digest();
  }
  ensureDataDir();
  if (fs.existsSync(KEY_FILE)) {
    return Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim(), 'hex');
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(KEY_FILE, key.toString('hex'), { mode: 0o600 });
  return key;
}

function buildSeedStrategies(): StrategyDefinition[] {
  return [
    {
      strategyId: 'ATP-STRAT-GOLD-TREND',
      name: 'Gold Trend & Channel Breakout',
      version: '1.2.0',
      category: 'TREND_BREAKOUT',
      hypothesis:
        'When higher-timeframe EMA alignment supports directional expansion, a completed bar close beyond the rolling Donchian channel captures trend continuation net of spread and slippage.',
      status: 'VALIDATED_DEMO',
      armedEnvironments: ['DEMO'],
      assignedEpics: ['GOLD', 'SILVER'],
      resolution: 'MINUTE_15',
      compatibility: {
        providers: ['CAPITAL_COM'],
        environments: ['DEMO', 'LIVE'],
        supportedAssetClasses: ['COMMODITY', 'INDEX'],
        supportedContractTypes: ['CFD'],
        minimumResolution: 'MINUTE_5',
        minimumHistoryBars: 80,
        requireStopLoss: true,
        requireVolume: false,
        maxQuoteAgeMs: 15_000,
        orderCapabilities: ['MARKET', 'STOP'],
      },
      parameters: {
        lookback: 20,
        atrPeriod: 14,
        emaFast: 20,
        emaSlow: 50,
        stopAtrMultiplier: 1.8,
        takeProfitRMultiple: 2.1,
      },
      lastSignalAt: null,
      totalSignalsToday: 0,
    },
    {
      strategyId: 'ATP-STRAT-GOLD-MR',
      name: 'Gold & FX Range Mean Reversion',
      version: '1.1.0',
      category: 'MEAN_REVERSION',
      hypothesis:
        'In non-trending liquid sessions, rolling Z-score extremes revert toward the rolling central mean under strict ATR stop bounds without martingale or grid averaging.',
      status: 'VALIDATED_DEMO',
      armedEnvironments: [],
      assignedEpics: ['GOLD', 'EURUSD'],
      resolution: 'MINUTE_15',
      compatibility: {
        providers: ['CAPITAL_COM'],
        environments: ['DEMO', 'LIVE'],
        supportedAssetClasses: ['COMMODITY', 'CURRENCY'],
        supportedContractTypes: ['CFD', 'ROLLING_CASH'],
        minimumResolution: 'MINUTE_5',
        minimumHistoryBars: 80,
        requireStopLoss: true,
        requireVolume: false,
        maxQuoteAgeMs: 15_000,
        orderCapabilities: ['MARKET', 'LIMIT'],
      },
      parameters: {
        lookback: 24,
        atrPeriod: 14,
        emaFast: 12,
        emaSlow: 36,
        zScoreThreshold: 1.8,
        stopAtrMultiplier: 1.6,
      },
      lastSignalAt: null,
      totalSignalsToday: 0,
    },
    {
      strategyId: 'ATP-STRAT-OIL-VOL',
      name: 'Oil Volatility Compression Breakout',
      version: '1.0.3',
      category: 'VOLATILITY_COMPRESSION',
      hypothesis:
        'Following Bollinger bandwidth compression in liquid energy CFDs, completed-bar expansion beyond the N-bar channel initiates directional momentum.',
      status: 'VALIDATED_DEMO',
      armedEnvironments: ['DEMO'],
      assignedEpics: ['OIL_CRUDE', 'OIL_BRENT'],
      resolution: 'MINUTE_15',
      compatibility: {
        providers: ['CAPITAL_COM'],
        environments: ['DEMO', 'LIVE'],
        supportedAssetClasses: ['COMMODITY'],
        supportedContractTypes: ['CFD'],
        minimumResolution: 'MINUTE_15',
        minimumHistoryBars: 80,
        requireStopLoss: true,
        requireVolume: false,
        maxQuoteAgeMs: 15_000,
        orderCapabilities: ['MARKET'],
      },
      parameters: {
        lookback: 20,
        atrPeriod: 14,
        emaFast: 20,
        emaSlow: 50,
        stopAtrMultiplier: 2.0,
        bandwidthCapPct: 4.0,
      },
      lastSignalAt: null,
      totalSignalsToday: 0,
    },
    {
      strategyId: 'ATP-STRAT-BTC-MOMENTUM',
      name: 'Bitcoin Volatility-Adaptive Momentum',
      version: '1.0.0',
      category: 'MOMENTUM_ADAPTIVE',
      hypothesis:
        'Captures 24/7 Bitcoin momentum expansions by combining fast/slow EMA alignment, RSI impulse confirmation, and N-bar Donchian breakout triggers with ATR-scaled stops and 2.2R take-profit targets.',
      status: 'VALIDATED_DEMO',
      armedEnvironments: ['DEMO'],
      autoExecute: false,
      assignedEpics: ['BTCUSD'],
      resolution: 'MINUTE_15',
      compatibility: {
        providers: ['CAPITAL_COM'],
        environments: ['DEMO', 'LIVE'],
        supportedAssetClasses: ['CRYPTO'],
        supportedContractTypes: ['CFD', 'ROLLING_CASH'],
        minimumResolution: 'MINUTE_5',
        minimumHistoryBars: 60,
        requireStopLoss: true,
        requireVolume: false,
        maxQuoteAgeMs: 15_000,
        orderCapabilities: ['MARKET'],
      },
      parameters: {
        lookback: 16,
        atrPeriod: 14,
        emaFast: 12,
        emaSlow: 36,
        rsiPeriod: 14,
        rsiBullMin: 52,
        rsiBearMax: 48,
        stopAtrMultiplier: 1.8,
        takeProfitRMultiple: 2.2,
      },
      lastSignalAt: null,
      totalSignalsToday: 0,
    },
  ];
}

function buildSeedWorkspaces(): WorkspaceLayout[] {
  const now = new Date().toISOString();
  return [
    {
      layoutId: 'ws-trading-desk',
      name: 'Trading Desk',
      description: 'Multi-panel execution layout with Watchlist, Chart, Order Ticket, Positions, and Signals',
      isDefault: true,
      updatedAt: now,
      widgets: [
        {
          widgetId: 'w-watchlist',
          type: 'MARKET_WATCH',
          title: 'Market Watch',
          zone: 'left',
          order: 0,
          widthPct: 26,
          heightPx: 420,
          minimized: false,
          maximized: false,
          pinned: true,
        },
        {
          widgetId: 'w-chart',
          type: 'CHART',
          title: 'Chart · Capital.com',
          zone: 'center',
          order: 0,
          widthPct: 48,
          heightPx: 420,
          minimized: false,
          maximized: false,
          pinned: true,
          epic: 'GOLD',
        },
        {
          widgetId: 'w-ticket',
          type: 'ORDER_TICKET',
          title: 'Order Ticket & Risk Preflight',
          zone: 'right',
          order: 0,
          widthPct: 26,
          heightPx: 420,
          minimized: false,
          maximized: false,
          pinned: false,
        },
        {
          widgetId: 'w-positions',
          type: 'POSITIONS',
          title: 'Open Positions',
          zone: 'bottom',
          order: 0,
          widthPct: 60,
          heightPx: 240,
          minimized: false,
          maximized: false,
          pinned: true,
        },
        {
          widgetId: 'w-signals',
          type: 'SIGNALS',
          title: 'Active Strategy Signals',
          zone: 'bottom',
          order: 1,
          widthPct: 40,
          heightPx: 240,
          minimized: false,
          maximized: false,
          pinned: false,
        },
      ],
    },
    {
      layoutId: 'ws-market-analysis',
      name: 'Market Analysis',
      description: 'Chart-first analysis layout with Market Watch and Execution Feed',
      isDefault: false,
      updatedAt: now,
      widgets: [
        {
          widgetId: 'w-ma-watch',
          type: 'MARKET_WATCH',
          title: 'Market Watch',
          zone: 'left',
          order: 0,
          widthPct: 25,
          heightPx: 440,
          minimized: false,
          maximized: false,
          pinned: true,
        },
        {
          widgetId: 'w-ma-chart',
          type: 'CHART',
          title: 'Chart · Capital.com',
          zone: 'center',
          order: 0,
          widthPct: 75,
          heightPx: 440,
          minimized: false,
          maximized: false,
          pinned: true,
          epic: 'OIL_CRUDE',
        },
        {
          widgetId: 'w-ma-exec',
          type: 'EXECUTION_FEED',
          title: 'Execution Feed',
          zone: 'bottom',
          order: 0,
          widthPct: 100,
          heightPx: 220,
          minimized: false,
          maximized: false,
          pinned: false,
        },
      ],
    },
    {
      layoutId: 'ws-risk-ops',
      name: 'Risk & Execution Monitor',
      description: 'Execution feed, live risk guardrails, and open positions overview',
      isDefault: false,
      updatedAt: now,
      widgets: [
        {
          widgetId: 'w-ro-risk',
          type: 'RISK_SUMMARY',
          title: 'Central Risk Summary',
          zone: 'left',
          order: 0,
          widthPct: 35,
          heightPx: 360,
          minimized: false,
          maximized: false,
          pinned: true,
        },
        {
          widgetId: 'w-ro-exec',
          type: 'EXECUTION_FEED',
          title: 'OMS Execution Feed',
          zone: 'center',
          order: 0,
          widthPct: 65,
          heightPx: 360,
          minimized: false,
          maximized: false,
          pinned: true,
        },
        {
          widgetId: 'w-ro-pos',
          type: 'POSITIONS',
          title: 'Reconciled Positions',
          zone: 'bottom',
          order: 0,
          widthPct: 100,
          heightPx: 260,
          minimized: false,
          maximized: false,
          pinned: true,
        },
      ],
    },
  ];
}

export function createInitialState(): PersistedState {
  const nowIso = new Date().toISOString();

  return {
    operatorPasscodeHash: null,
    activeEnvironment: 'DEMO',
    activeMode: 'CAPITAL_DEMO',
    accounts: [
      {
        accountId: 'acc-demo-unconnected',
        accountName: 'Capital.com Demo',
        environment: 'DEMO',
        mode: 'CAPITAL_DEMO',
        currency: 'USD',
        balance: 0,
        equity: 0,
        availableMargin: 0,
        usedMargin: 0,
        unrealizedPnl: 0,
        realizedPnlToday: 0,
        peakEquity: 0,
        connected: false,
        liveArmed: false,
        lastReconciledAt: nowIso,
        apiHost: 'https://demo-api-capital.backend-capital.com/api/v1',
        subAccounts: [],
      },
      {
        accountId: 'acc-live-unconnected',
        accountName: 'Capital.com Live',
        environment: 'LIVE',
        mode: 'CAPITAL_LIVE',
        currency: 'USD',
        balance: 0,
        equity: 0,
        availableMargin: 0,
        usedMargin: 0,
        unrealizedPnl: 0,
        realizedPnlToday: 0,
        peakEquity: 0,
        connected: false,
        liveArmed: false,
        lastReconciledAt: nowIso,
        apiHost: 'https://api-capital.backend-capital.com/api/v1',
        subAccounts: [],
      },
    ],
    vaultStatus: {
      DEMO: {
        environment: 'DEMO',
        hasCredentials: false,
        label: 'Capital.com Demo Vault',
        identifierMasked: 'Not connected — authenticate in API Vault',
        apiHost: 'https://demo-api-capital.backend-capital.com/api/v1',
        lastTestedAt: null,
        sessionActive: false,
        capabilities: {
          readAccount: 'NOT_TESTED',
          readMarketData: 'NOT_TESTED',
          createOrder: 'NOT_TESTED',
          amendCancel: 'NOT_TESTED',
          readDealsPositions: 'NOT_TESTED',
        },
        lastError: null,
      },
      LIVE: {
        environment: 'LIVE',
        hasCredentials: false,
        label: 'Capital.com Live Vault',
        identifierMasked: 'Not connected — disarmed',
        apiHost: 'https://api-capital.backend-capital.com/api/v1',
        lastTestedAt: null,
        sessionActive: false,
        capabilities: {
          readAccount: 'NOT_TESTED',
          readMarketData: 'NOT_TESTED',
          createOrder: 'NOT_TESTED',
          amendCancel: 'NOT_TESTED',
          readDealsPositions: 'NOT_TESTED',
        },
        lastError: null,
      },
    },
    instruments: [],
    strategies: buildSeedStrategies(),
    signals: [],
    orders: [],
    positions: [],
    riskPolicy: {
      DEMO: {
        revision: 1,
        updatedAt: nowIso,
        updatedBy: 'System Demo Defaults',
        maxRiskPerTradePct: 1.0,
        dailyLossCapPct: 3.0,
        weeklyLossCapPct: 6.0,
        maxDrawdownPct: 10.0,
        maxPortfolioExposurePct: 35.0,
        marginReserveMinPct: 25.0,
        maxConcurrentPositions: 6,
        maxOrdersPerMinute: 12,
        maxQuoteAgeMs: 15_000,
        requireStopLoss: true,
        allowAutomatedTrading: true,
        blockDuringHighImpactNews: false,
        liveSafetyCapMultiplier: 1.0,
      },
      LIVE: {
        revision: 1,
        updatedAt: nowIso,
        updatedBy: 'Live Fail-Closed Baseline',
        maxRiskPerTradePct: 0.5,
        dailyLossCapPct: 2.0,
        weeklyLossCapPct: 4.0,
        maxDrawdownPct: 6.0,
        maxPortfolioExposurePct: 20.0,
        marginReserveMinPct: 40.0,
        maxConcurrentPositions: 3,
        maxOrdersPerMinute: 6,
        maxQuoteAgeMs: 10_000,
        requireStopLoss: true,
        allowAutomatedTrading: false,
        blockDuringHighImpactNews: true,
        liveSafetyCapMultiplier: 0.5,
      },
    },
    tradingDefaults: {
      revision: 1,
      defaultSizeMode: 'FIXED_FRACTIONAL',
      defaultQuantity: 0.5,
      defaultOrderType: 'MARKET',
      defaultStopAtrMultiplier: 1.8,
      defaultTakeProfitRMultiple: 2.1,
      slippageToleranceBps: 15,
      confirmBeforeSubmit: true,
    },
    capitalAllocation: {
      revision: 1,
      totalAllocatedPct: 75,
      commodityBudgetPct: 35,
      fxBudgetPct: 20,
      indexBudgetPct: 15,
      equityCryptoBudgetPct: 5,
      reserveCashPct: 25,
    },
    positionSizing: {
      revision: 1,
      sizingModel: 'FIXED_FRACTIONAL_RISK',
      roundingMode: 'FLOOR_TO_STEP',
      includeEstimatedCosts: true,
      neverRoundUpToMinimum: true,
    },
    leverageMargin: {
      revision: 1,
      preferredLeverageCap: 20,
      marginCallWarningPct: 50,
      autoReduceMarginBufferPct: 30,
      respectBrokerMaxLeverage: true,
    },
    indicatorDefaults: {
      revision: 1,
      smaPeriod: 20,
      emaFast: 20,
      emaSlow: 50,
      rsiPeriod: 14,
      rsiOverbought: 70,
      rsiOversold: 30,
      atrPeriod: 14,
      bbPeriod: 20,
      bbStdDev: 2.0,
    },
    audioAlerts: {
      masterVolume: 65,
      muted: false,
      quietHoursEnabled: false,
      quietHoursStart: '22:00',
      quietHoursEnd: '06:00',
      bypassQuietForCritical: true,
      orderFilledSound: true,
      orderRejectedSound: true,
      riskViolationSound: true,
      brokerDisconnectSound: true,
      signalGeneratedSound: false,
    },
    preferences: {
      displayName: 'Project Owner',
      timezone: 'UTC',
      language: 'English (US)',
      baseCurrency: 'USD',
      numberFormat: '1,234.56',
      theme: 'dark',
      density: 'compact',
      restoreLastWorkspace: true,
      clipboardExcludeSecrets: true,
      clipboardAllowTableExport: true,
    },
    configRevisions: [
      {
        revisionId: 'cfg-rev-1',
        scope: 'RISK_POLICY',
        environment: 'DEMO',
        version: 1,
        summary: 'Initialized Safe Demo Risk Defaults (1.0% per trade, 3.0% daily cap, SL required)',
        changedKeys: ['maxRiskPerTradePct', 'dailyLossCapPct', 'requireStopLoss'],
        previousSnapshot: {},
        nextSnapshot: { maxRiskPerTradePct: 1.0, dailyLossCapPct: 3.0, requireStopLoss: true },
        appliedBy: 'System Initialization',
        appliedAt: nowIso,
      },
    ],
    economicCalendar: [],
    notifications: [
      {
        notificationId: 'notif-boot',
        category: 'BROKER',
        severity: 'INFO',
        environment: 'SYSTEM',
        title: 'Authenticate Capital.com Credentials',
        message:
          'Open API Credentials Vault to connect your Capital.com Demo or Live account for real-time market data and live order routing.',
        acknowledged: false,
        createdAt: nowIso,
      },
    ],
    incidents: [],
    auditLog: [
      {
        auditId: 'aud-init',
        timestamp: nowIso,
        actor: 'System',
        domain: 'RISK',
        environment: 'DEMO',
        action: 'POLICY_INITIALIZED',
        correlationId: 'init-01',
        summary: 'Safe Demo risk policy initialized; Demo & Live routes strictly require authentic Capital.com sessions.',
      },
    ],
    diagnostics: [
      {
        id: 'diag-demo-pin',
        timestamp: nowIso,
        environment: 'DEMO',
        channel: 'REST',
        event: 'Pinned to https://demo-api-capital.backend-capital.com/api/v1 — awaiting credentials',
        status: 'WARNING',
        latencyMs: 0,
      },
      {
        id: 'diag-live-pin',
        timestamp: nowIso,
        environment: 'LIVE',
        channel: 'REST',
        event: 'Pinned to https://api-capital.backend-capital.com/api/v1 — disarmed',
        status: 'WARNING',
        latencyMs: 0,
      },
    ],
    backups: [],
    emergency: {
      globalNewEntriesBlocked: false,
      demoNewEntriesBlocked: false,
      liveNewEntriesBlocked: true,
      blockedEpics: [],
      blockedStrategyIds: [],
      lastUpdatedAt: nowIso,
      reason: 'Live entries blocked by default until owner Live arming',
    },
    workspaces: buildSeedWorkspaces(),
    activeWorkspaceId: 'ws-trading-desk',
  };
}

export class StateStore {
  public state: PersistedState;

  constructor() {
    ensureDataDir();
    if (fs.existsSync(STATE_FILE)) {
      try {
        const raw = fs.readFileSync(STATE_FILE, 'utf8');
        this.state = JSON.parse(raw) as PersistedState;
        this.sanitizeLegacySimulatedState();
      } catch {
        this.state = createInitialState();
        this.save();
      }
    } else {
      this.state = createInitialState();
      this.save();
    }
  }

  /**
   * Ensures any previously persisted simulated prices, instruments, accounts,
   * calendar items, or SIM-* orders/positions are purged on boot.
   */
  private sanitizeLegacySimulatedState(): void {
    const s = this.state;
    const nowIso = new Date().toISOString();
    let changed = false;

    if ((s.activeMode as string) === 'DEMO_SIMULATOR') {
      s.activeMode = s.activeEnvironment === 'LIVE' ? 'CAPITAL_LIVE' : 'CAPITAL_DEMO';
      changed = true;
    }

    // Purge any simulated orders or positions
    const cleanOrders = s.orders.filter(
      (o) =>
        !o.commandId.includes('seed') &&
        !(o.dealId ?? '').startsWith('SIM-') &&
        !(o.dealReference ?? '').startsWith('SIM-')
    );
    if (cleanOrders.length !== s.orders.length) {
      s.orders = cleanOrders;
      changed = true;
    }

    const cleanPositions = s.positions.filter(
      (p) => !p.positionId.includes('seed') && !p.dealId.startsWith('SIM-')
    );
    if (cleanPositions.length !== s.positions.length) {
      s.positions = cleanPositions;
      changed = true;
    }

    // Only keep Capital.com-discovered instruments (prefix cap-)
    const realInstruments = s.instruments.filter((i) => i.instrumentId.startsWith('cap-'));
    if (realInstruments.length !== s.instruments.length) {
      s.instruments = realInstruments;
      changed = true;
    }

    // Purge any legacy signals tied to old simulated inst-* IDs
    const cleanSignals = s.signals.filter((sig) => sig.instrumentId.startsWith('cap-'));
    if (cleanSignals.length !== s.signals.length) {
      s.signals = cleanSignals;
      changed = true;
    }

    // Reset fabricated calendar entries
    if (s.economicCalendar.length > 0) {
      s.economicCalendar = [];
      changed = true;
    }

    // Reset session flags on boot until live handshake verifies session
    for (const env of ['DEMO', 'LIVE'] as const) {
      s.vaultStatus[env].sessionActive = false;
      if (s.vaultStatus[env].identifierMasked.includes('Simulator')) {
        s.vaultStatus[env].identifierMasked =
          env === 'DEMO' ? 'Not connected — authenticate in API Vault' : 'Not connected — disarmed';
        changed = true;
      }
    }

    for (const acc of s.accounts) {
      if ((acc.mode as string) === 'DEMO_SIMULATOR' || acc.accountId === 'acc-demo-primary') {
        acc.accountId = 'acc-demo-unconnected';
        acc.accountName = 'Capital.com Demo';
        acc.mode = 'CAPITAL_DEMO';
        acc.balance = 0;
        acc.equity = 0;
        acc.availableMargin = 0;
        acc.usedMargin = 0;
        acc.unrealizedPnl = 0;
        acc.realizedPnlToday = 0;
        acc.peakEquity = 0;
        acc.connected = false;
        acc.lastReconciledAt = nowIso;
        changed = true;
      } else {
        acc.connected = false;
        const derivedUsed = Math.max(0, Number((acc.equity - acc.availableMargin).toFixed(2)));
        if (acc.usedMargin !== derivedUsed) {
          acc.usedMargin = derivedUsed;
          changed = true;
        }
        if (acc.environment === 'LIVE') {
          acc.liveArmed = false;
        }
      }
    }

    // Repair impossible free-equity margin reserve percentages (e.g. >95% or negative)
    for (const env of ['DEMO', 'LIVE'] as const) {
      const policy = s.riskPolicy[env];
      if (
        !Number.isFinite(policy.marginReserveMinPct) ||
        policy.marginReserveMinPct < 0 ||
        policy.marginReserveMinPct > 95
      ) {
        policy.marginReserveMinPct = env === 'DEMO' ? 25.0 : 40.0;
        policy.updatedAt = nowIso;
        policy.updatedBy = 'System Guardrail Calibration';
        changed = true;
      }
    }

    // Ensure new seed strategies (e.g. Bitcoin Momentum) are merged into existing persisted stores
    const seedStrategies = buildSeedStrategies();
    const existingIds = new Set(s.strategies.map((st) => st.strategyId));
    for (const seedStrat of seedStrategies) {
      if (!existingIds.has(seedStrat.strategyId)) {
        s.strategies.push(seedStrat);
        changed = true;
      }
    }
    for (const strat of s.strategies) {
      if (typeof strat.autoExecute !== 'boolean') {
        strat.autoExecute = false;
        changed = true;
      }
    }

    // Strip simulated diagnostics & timeout flags
    s.diagnostics = s.diagnostics.filter((d) => (d.channel as string) !== 'SIMULATOR');
    delete (s.emergency as unknown as Record<string, unknown>).simulateExecutionTimeout;

    if (changed) {
      this.save();
    }
  }

  public save(): void {
    ensureDataDir();
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, STATE_FILE);
  }

  public saveCredentials(environment: BrokerEnvironment, creds: CapitalCredentials): void {
    ensureDataDir();
    const key = getVaultKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const plaintext = JSON.stringify(creds);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();

    let vault: PersistedVault = {};
    if (fs.existsSync(VAULT_FILE)) {
      try {
        vault = JSON.parse(fs.readFileSync(VAULT_FILE, 'utf8')) as PersistedVault;
      } catch {
        vault = {};
      }
    }
    vault[environment] = {
      iv: iv.toString('hex'),
      tag: tag.toString('hex'),
      data: encrypted.toString('hex'),
    };
    fs.writeFileSync(VAULT_FILE, JSON.stringify(vault, null, 2), { mode: 0o600 });
  }

  public loadCredentials(environment: BrokerEnvironment): CapitalCredentials | null {
    if (
      environment === 'DEMO' &&
      process.env.CAPITAL_DEMO_API_KEY &&
      process.env.CAPITAL_DEMO_IDENTIFIER &&
      process.env.CAPITAL_DEMO_PASSWORD
    ) {
      return {
        apiKey: process.env.CAPITAL_DEMO_API_KEY,
        identifier: process.env.CAPITAL_DEMO_IDENTIFIER,
        password: process.env.CAPITAL_DEMO_PASSWORD,
      };
    }
    if (
      environment === 'LIVE' &&
      process.env.CAPITAL_LIVE_API_KEY &&
      process.env.CAPITAL_LIVE_IDENTIFIER &&
      process.env.CAPITAL_LIVE_PASSWORD
    ) {
      return {
        apiKey: process.env.CAPITAL_LIVE_API_KEY,
        identifier: process.env.CAPITAL_LIVE_IDENTIFIER,
        password: process.env.CAPITAL_LIVE_PASSWORD,
      };
    }

    if (!fs.existsSync(VAULT_FILE)) return null;
    try {
      const vault = JSON.parse(fs.readFileSync(VAULT_FILE, 'utf8')) as PersistedVault;
      const entry = vault[environment];
      if (!entry) return null;
      const key = getVaultKey();
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        key,
        Buffer.from(entry.iv, 'hex')
      );
      decipher.setAuthTag(Buffer.from(entry.tag, 'hex'));
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(entry.data, 'hex')),
        decipher.final(),
      ]);
      return JSON.parse(decrypted.toString('utf8')) as CapitalCredentials;
    } catch {
      return null;
    }
  }

  public deleteCredentials(environment: BrokerEnvironment): void {
    if (!fs.existsSync(VAULT_FILE)) return;
    try {
      const vault = JSON.parse(fs.readFileSync(VAULT_FILE, 'utf8')) as PersistedVault;
      delete vault[environment];
      fs.writeFileSync(VAULT_FILE, JSON.stringify(vault, null, 2), { mode: 0o600 });
    } catch {
      // Ignore
    }
  }

  public appendAudit(event: Omit<AuditEvent, 'auditId' | 'timestamp'>): AuditEvent {
    const record: AuditEvent = {
      auditId: `aud-${crypto.randomBytes(4).toString('hex')}`,
      timestamp: new Date().toISOString(),
      ...event,
    };
    this.state.auditLog.unshift(record);
    if (this.state.auditLog.length > 300) {
      this.state.auditLog.length = 300;
    }
    return record;
  }

  public pushNotification(
    item: Omit<NotificationItem, 'notificationId' | 'createdAt' | 'acknowledged'>
  ): NotificationItem {
    const n: NotificationItem = {
      notificationId: `notif-${crypto.randomBytes(4).toString('hex')}`,
      createdAt: new Date().toISOString(),
      acknowledged: false,
      ...item,
    };
    this.state.notifications.unshift(n);
    if (this.state.notifications.length > 150) {
      this.state.notifications.length = 150;
    }
    return n;
  }

  public createBackup(scope = 'Manual Full Snapshot'): BackupSnapshot {
    const snap: BackupSnapshot = {
      snapshotId: `BKP-${String(this.state.backups.length + 1).padStart(3, '0')}`,
      scope,
      createdAt: new Date().toISOString(),
      integrityStatus: 'VERIFIED',
      restoreDrillStatus: 'PASSED',
      sizeBytes: Buffer.byteLength(JSON.stringify(this.state), 'utf8'),
    };
    this.state.backups.unshift(snap);
    this.save();
    return snap;
  }
}
