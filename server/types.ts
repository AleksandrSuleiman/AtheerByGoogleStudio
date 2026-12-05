export type BrokerEnvironment = 'DEMO' | 'LIVE';
export type BrokerConnectionMode = 'CAPITAL_DEMO' | 'CAPITAL_LIVE';

export type AssetClass =
  | 'CURRENCY'
  | 'COMMODITY'
  | 'INDEX'
  | 'EQUITY'
  | 'ETF'
  | 'CRYPTO'
  | 'BOND'
  | 'INTEREST_RATE';

export type ContractType = 'CFD' | 'ROLLING_CASH' | 'DATED_CFD';

export type MarketStatus = 'TRADEABLE' | 'CLOSE_ONLY' | 'CLOSED' | 'SUSPENDED' | 'UNKNOWN';
export type DataQualityState = 'VALID' | 'STALE' | 'GAP' | 'UNKNOWN';
export type EligibilityState = 'ELIGIBLE' | 'RESTRICTED' | 'INELIGIBLE' | 'UNKNOWN';
export type VolumeSemantics = 'VOLUME_UNCLASSIFIED' | 'EXCHANGE_VERIFIED' | 'UNAVAILABLE';

export type OrderDirection = 'BUY' | 'SELL';
export type OrderType = 'MARKET' | 'LIMIT' | 'STOP';

export type OrderLifecycleState =
  | 'DRAFT'
  | 'RISK_PENDING'
  | 'RISK_REJECTED'
  | 'RISK_APPROVED'
  | 'SUBMISSION_PENDING'
  | 'SUBMITTED'
  | 'CONFIRMED'
  | 'PARTIALLY_FILLED'
  | 'REJECTED'
  | 'CANCEL_PENDING'
  | 'AMEND_PENDING'
  | 'CLOSE_PENDING'
  | 'UNKNOWN'
  | 'RECONCILED'
  | 'CLOSED';

export interface InstrumentSpec {
  specVersion: string;
  tickSize: number;
  lotSize: number;
  contractSize: number;
  minDealSize: number;
  maxDealSize: number;
  sizeIncrement: number;
  minStopDistancePct: number;
  leverageMax: number;
  marginFactorPct: number;
  supportsMarket: boolean;
  supportsLimit: boolean;
  supportsStop: boolean;
  supportsStopLoss: boolean;
  supportsTakeProfit: boolean;
  supportsPartialClose: boolean;
  supportsGuaranteedStop: boolean;
  sessionHours: string;
  timezone: string;
  overnightFeeLongPct: number;
  overnightFeeShortPct: number;
  commissionPerLot: number;
  verifiedAt: string;
}

export interface Instrument {
  instrumentId: string;
  provider: 'CAPITAL_COM';
  brokerEpic: string;
  displayName: string;
  normalizedSymbol: string;
  assetClass: AssetClass;
  underlyingKind: string;
  contractType: ContractType;
  brokerCategory?: string;
  instrumentTypeRaw?: string;
  marketRegion: string;
  baseCurrency: string;
  quoteCurrency: string;
  marketStatus: MarketStatus;
  accountEligibility: EligibilityState;
  eligibilityReason: string;
  inWatchlist: boolean;
  spec: InstrumentSpec;
}

export interface MarketQuote {
  quoteId: string;
  instrumentId: string;
  brokerEpic: string;
  bid: number;
  ask: number;
  bidQty?: number | null;
  askQty?: number | null;
  spread: number;
  changePct24h: number;
  high24h: number;
  low24h: number;
  source: BrokerConnectionMode;
  quality: DataQualityState;
  volumeSemantics: VolumeSemantics;
  lastTradedVolume: number | null;
  timestamp: string;
  ingestedAt: string;
}

export type CandleResolution =
  | 'MINUTE'
  | 'MINUTE_5'
  | 'MINUTE_15'
  | 'HOUR'
  | 'HOUR_4'
  | 'DAY';

export interface Candle {
  timestamp: string;
  openBid: number;
  highBid: number;
  lowBid: number;
  closeBid: number;
  openAsk: number;
  highAsk: number;
  lowAsk: number;
  closeAsk: number;
  lastTradedVolume: number | null;
  volumeSemantics: VolumeSemantics;
  source: BrokerConnectionMode;
  gapFlag?: boolean;
}

export interface BrokerSubAccount {
  accountId: string;
  accountName: string;
  currency: string;
  balance: number;
  deposit: number;
  profitLoss: number;
  available: number;
  preferred?: boolean;
}

export interface BrokerAccount {
  accountId: string;
  accountName: string;
  environment: BrokerEnvironment;
  mode: BrokerConnectionMode;
  currency: string;
  balance: number;
  equity: number;
  availableMargin: number;
  usedMargin: number;
  unrealizedPnl: number;
  realizedPnlToday: number;
  peakEquity: number;
  connected: boolean;
  liveArmed: boolean;
  lastReconciledAt: string;
  apiHost: string;
  subAccounts?: BrokerSubAccount[];
}

export interface VaultCredentialStatus {
  environment: BrokerEnvironment;
  hasCredentials: boolean;
  label: string;
  identifierMasked: string;
  apiHost: string;
  lastTestedAt: string | null;
  sessionActive: boolean;
  capabilities: {
    readAccount: 'ENABLED' | 'DISABLED' | 'NOT_TESTED';
    readMarketData: 'ENABLED' | 'DISABLED' | 'NOT_TESTED';
    createOrder: 'ENABLED' | 'DISABLED' | 'NOT_TESTED';
    amendCancel: 'ENABLED' | 'DISABLED' | 'NOT_TESTED';
    readDealsPositions: 'ENABLED' | 'DISABLED' | 'NOT_TESTED';
  };
  lastError: string | null;
}

export interface RiskPolicyConfig {
  revision: number;
  updatedAt: string;
  updatedBy: string;
  maxRiskPerTradePct: number;
  dailyLossCapPct: number;
  weeklyLossCapPct: number;
  maxDrawdownPct: number;
  maxPortfolioExposurePct: number;
  marginReserveMinPct: number;
  maxConcurrentPositions: number;
  maxOrdersPerMinute: number;
  maxQuoteAgeMs: number;
  requireStopLoss: boolean;
  allowAutomatedTrading: boolean;
  blockDuringHighImpactNews: boolean;
  liveSafetyCapMultiplier: number;
}

export interface TradingDefaultsConfig {
  revision: number;
  defaultSizeMode: 'FIXED_FRACTIONAL' | 'FIXED_LOT';
  defaultQuantity: number;
  defaultOrderType: OrderType;
  defaultStopAtrMultiplier: number;
  defaultTakeProfitRMultiple: number;
  slippageToleranceBps: number;
  confirmBeforeSubmit: boolean;
}

export interface CapitalAllocationConfig {
  revision: number;
  totalAllocatedPct: number;
  commodityBudgetPct: number;
  fxBudgetPct: number;
  indexBudgetPct: number;
  equityCryptoBudgetPct: number;
  reserveCashPct: number;
}

export interface PositionSizingConfig {
  revision: number;
  sizingModel: 'FIXED_FRACTIONAL_RISK' | 'VOLATILITY_ATR' | 'FIXED_UNITS';
  roundingMode: 'FLOOR_TO_STEP';
  includeEstimatedCosts: boolean;
  neverRoundUpToMinimum: boolean;
}

export interface LeverageMarginConfig {
  revision: number;
  preferredLeverageCap: number;
  marginCallWarningPct: number;
  autoReduceMarginBufferPct: number;
  respectBrokerMaxLeverage: boolean;
}

export interface IndicatorDefaultsConfig {
  revision: number;
  smaPeriod: number;
  emaFast: number;
  emaSlow: number;
  rsiPeriod: number;
  rsiOverbought: number;
  rsiOversold: number;
  atrPeriod: number;
  bbPeriod: number;
  bbStdDev: number;
}

export interface AudioAlertConfig {
  masterVolume: number;
  muted: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  bypassQuietForCritical: boolean;
  orderFilledSound: boolean;
  orderRejectedSound: boolean;
  riskViolationSound: boolean;
  brokerDisconnectSound: boolean;
  signalGeneratedSound: boolean;
}

export interface UserPreferencesConfig {
  displayName: string;
  timezone: string;
  language: string;
  baseCurrency: string;
  numberFormat: '1,234.56' | '1 234.56';
  theme: 'dark' | 'light';
  density: 'compact' | 'comfortable';
  restoreLastWorkspace: boolean;
  clipboardExcludeSecrets: boolean;
  clipboardAllowTableExport: boolean;
}

export interface ConfigRevisionRecord {
  revisionId: string;
  scope:
    | 'RISK_POLICY'
    | 'TRADING_DEFAULTS'
    | 'CAPITAL_ALLOCATION'
    | 'POSITION_SIZING'
    | 'LEVERAGE_MARGIN'
    | 'INDICATORS'
    | 'STRATEGY_PARAMS'
    | 'AUDIO_ALERTS'
    | 'USER_PREFS';
  environment: BrokerEnvironment | 'GLOBAL';
  version: number;
  summary: string;
  changedKeys: string[];
  previousSnapshot: Record<string, unknown>;
  nextSnapshot: Record<string, unknown>;
  appliedBy: string;
  appliedAt: string;
}

export interface RiskPreflightRequest {
  environment: BrokerEnvironment;
  accountId: string;
  instrumentId: string;
  origin: 'MANUAL' | 'STRATEGY';
  strategyId?: string;
  direction: OrderDirection;
  orderType: OrderType;
  requestedSize: number;
  limitOrStopPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
}

export interface RiskCheckItem {
  code: string;
  label: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  detail: string;
}

export interface RiskPreflightResult {
  approvalId: string | null;
  decision: 'APPROVE' | 'REJECT' | 'UNKNOWN';
  expiresAt: string | null;
  environment: BrokerEnvironment;
  accountId: string;
  instrumentId: string;
  specVersion: string;
  quoteId: string;
  quoteAgeMs: number;
  executablePrice: number;
  estimatedNotional: number;
  estimatedMargin: number;
  brokerEstimatedMargin?: number;
  brokerLeverageMax?: number;
  policyLeverageCap?: number;
  effectiveLeverage?: number;
  estimatedSpreadCost: number;
  worstCaseRiskCash: number;
  worstCaseRiskPct: number;
  recommendedSize: number;
  quoteToAccountRate?: number;
  checks: RiskCheckItem[];
  reasons: string[];
}

export interface OrderCommand {
  commandId: string;
  correlationId: string;
  dealReference: string | null;
  dealId: string | null;
  environment: BrokerEnvironment;
  accountId: string;
  instrumentId: string;
  brokerEpic: string;
  specVersion: string;
  origin: 'MANUAL' | 'STRATEGY';
  strategyId: string | null;
  strategyVersion: string | null;
  direction: OrderDirection;
  orderType: OrderType;
  size: number;
  requestedPrice: number;
  executedPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  riskApprovalId: string | null;
  riskPolicyRevision: number;
  state: OrderLifecycleState;
  rejectReason: string | null;
  brokerResponseSummary: string;
  createdAt: string;
  updatedAt: string;
}

export interface Position {
  positionId: string;
  dealId: string;
  environment: BrokerEnvironment;
  accountId: string;
  instrumentId: string;
  brokerEpic: string;
  direction: OrderDirection;
  size: number;
  entryPrice: number;
  currentBid: number;
  currentAsk: number;
  stopLoss: number | null;
  takeProfit: number | null;
  marginUsed: number;
  leverageUsed?: number;
  unrealizedPnl: number;
  financingCost: number;
  origin: 'MANUAL' | 'STRATEGY';
  strategyId: string | null;
  openedAt: string;
  lastReconciledAt: string;
  status: 'OPEN' | 'CLOSED';
  closedAt?: string;
  closePrice?: number;
  realizedPnl?: number;
}

export type MarketRegime =
  | 'TRENDING_UP'
  | 'TRENDING_DOWN'
  | 'RANGE_BOUND'
  | 'HIGH_VOLATILITY'
  | 'LOW_VOLATILITY'
  | 'BREAKOUT'
  | 'TRANSITIONAL_UNCERTAIN'
  | 'EVENT_DRIVEN';

export type StrategyCategory =
  | 'TREND_BREAKOUT'
  | 'MEAN_REVERSION'
  | 'VOLATILITY_COMPRESSION'
  | 'MOMENTUM_ADAPTIVE'
  | 'AI_ALPHA_PREDICTOR'
  | 'SCALPING_IMBALANCE'
  | 'BREAKOUT_MOMENTUM'
  | 'REVERSAL_HUNTER'
  | 'GRID_BOUNDED'
  | 'ARBITRAGE_GATED';

export interface StrategyParameterBound {
  min: number;
  max: number;
  step: number;
  label: string;
  description: string;
}

export interface StrategyCertificationGate {
  gate: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface StrategyCertificationRecord {
  certified: boolean;
  certifiedAt: string;
  instrumentEpic: string;
  resolution: CandleResolution;
  backtestId: string;
  score: number;
  gates: StrategyCertificationGate[];
  summary: string;
}

export interface StrategyHealthRecord {
  strategyId: string;
  rollingWinRatePct: number;
  rollingExpectancyR: number;
  consecutiveLosses: number;
  driftStatus: 'NOMINAL' | 'WARNING' | 'THROTTLED' | 'PAUSED';
  note: string;
  updatedAt: string;
}

export interface StrategyCompatibilityManifest {
  providers: ['CAPITAL_COM'];
  environments: BrokerEnvironment[];
  supportedAssetClasses: AssetClass[];
  supportedContractTypes: ContractType[];
  minimumResolution: CandleResolution;
  minimumHistoryBars: number;
  requireStopLoss: boolean;
  requireVolume: boolean;
  maxQuoteAgeMs: number;
  orderCapabilities: OrderType[];
}

export interface StrategyDefinition {
  strategyId: string;
  name: string;
  version: string;
  category: StrategyCategory;
  hypothesis: string;
  status: 'VALIDATED_DEMO' | 'RESEARCH' | 'ARCHIVED';
  armedEnvironments: BrokerEnvironment[];
  autoExecute?: boolean;
  assignedEpics: string[];
  resolution: CandleResolution;
  supportedRegimes?: MarketRegime[];
  requiresMultiVenue?: boolean;
  compatibility: StrategyCompatibilityManifest;
  parameters: Record<string, number | string | boolean>;
  defaultParameters?: Record<string, number | string | boolean>;
  parameterBounds?: Record<string, StrategyParameterBound>;
  certification?: StrategyCertificationRecord | null;
  lastSignalAt: string | null;
  totalSignalsToday: number;
}

export interface StrategyEligibilityResult {
  strategyId: string;
  strategyVersion: string;
  instrumentId: string;
  brokerEpic: string;
  specVersion: string;
  result: EligibilityState;
  reasons: string[];
  evaluatedAt: string;
}

export interface SignalItem {
  signalId: string;
  strategyId: string;
  strategyVersion: string;
  environment: BrokerEnvironment;
  instrumentId: string;
  brokerEpic: string;
  direction: OrderDirection;
  triggerPrice: number;
  suggestedStop: number;
  suggestedTarget: number;
  rationale: string;
  status: 'ACTIVE' | 'EXECUTED' | 'RISK_BLOCKED' | 'EXPIRED' | 'DISMISSED' | 'CONFLICT_NETTED';
  createdAt: string;
  expiresAt: string;
  linkedCommandId: string | null;
}

export interface BacktestTrade {
  entryTime: string;
  exitTime: string;
  direction: OrderDirection;
  entryPrice: number;
  exitPrice: number;
  size: number;
  grossPnl: number;
  spreadAndSlippageCost: number;
  financingCost: number;
  netPnl: number;
  rMultiple: number;
  barsHeld?: number;
  regime?: MarketRegime;
  split: 'IN_SAMPLE' | 'OUT_OF_SAMPLE';
}

export interface WalkForwardWindowMetric {
  windowIndex: number;
  splitLabel: string;
  bars: number;
  trades: number;
  netReturnPct: number;
  profitFactor: number;
  maxDrawdownPct: number;
}

export interface MonteCarloSummary {
  runs: number;
  p5ReturnPct: number;
  medianReturnPct: number;
  p95ReturnPct: number;
  p95MaxDrawdownPct: number;
  ruinProbabilityPct: number;
  profitableProbabilityPct: number;
}

export interface RegimePerformanceSlice {
  regime: MarketRegime;
  trades: number;
  winRatePct: number;
  netPnl: number;
  expectancyR: number;
}

export interface BacktestResult {
  backtestId: string;
  strategyId: string;
  strategyVersion: string;
  instrumentId: string;
  brokerEpic: string;
  resolution: CandleResolution;
  barsTested: number;
  inSampleBars: number;
  outOfSampleBars: number;
  initialCapital: number;
  finalCapital: number;
  netReturnPct: number;
  inSampleReturnPct: number;
  outOfSampleReturnPct: number;
  profitFactor: number;
  winRatePct: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
  sortinoRatio: number;
  expectancyCash: number;
  expectancyR: number;
  avgWinCash: number;
  avgLossCash: number;
  maxConsecutiveLosses: number;
  avgTradeDurationBars: number;
  exposurePct: number;
  turnoverNotional: number;
  riskOfRuinPct: number;
  totalTrades: number;
  totalSpreadCost: number;
  totalSlippageCost: number;
  totalFinancingCost: number;
  walkForwardWindows: WalkForwardWindowMetric[];
  monteCarlo: MonteCarloSummary;
  regimeBreakdown: RegimePerformanceSlice[];
  certification?: StrategyCertificationRecord;
  equityCurve: { timestamp: string; equity: number; split: 'IN_SAMPLE' | 'OUT_OF_SAMPLE' }[];
  trades: BacktestTrade[];
  runAt: string;
}

export type AtieAgentName =
  | 'MarketAnalysis'
  | 'QuantResearch'
  | 'StrategyEvaluation'
  | 'TradingDecisionSupport'
  | 'PortfolioAnalysis'
  | 'RiskAnalysis'
  | 'ExecutionAnalysis'
  | 'ModelMonitoring'
  | 'CriticalReview';

export interface AtieAgentReport {
  agent: AtieAgentName;
  status: 'READY' | 'CAUTION' | 'VETO' | 'DEGRADED';
  confidencePct: number;
  headline: string;
  findings: string[];
  dataSources: string[];
}

export interface AtieOpportunityCheck {
  step: number;
  name: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  detail: string;
}

export interface AtieAnalysisSnapshot {
  analysisId: string;
  generatedAt: string;
  environment: BrokerEnvironment;
  epic: string;
  instrumentId: string;
  resolution: CandleResolution;
  regime: MarketRegime;
  regimeConfidencePct: number;
  regimeRationale: string;
  uncertaintyNotes: string[];
  multiTimeframeSummary: {
    primaryBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    higherTfTrend: 'UP' | 'DOWN' | 'FLAT' | 'UNAVAILABLE';
    atrPct: number;
    rsi: number;
    spreadToAtrPct: number;
    adxProxy: number;
  };
  verdict: 'ACTIONABLE_PROPOSAL' | 'NO_TRADE_WAIT';
  verdictReason: string;
  proposal: {
    direction: OrderDirection;
    orderType: OrderType;
    entryPrice: number;
    stopLoss: number;
    takeProfit: number;
    rewardRiskRatio: number;
    expectedValueNetCostR: number;
    suggestedSize: number;
    invalidationConditions: string[];
  } | null;
  twelvePointChecklist: AtieOpportunityCheck[];
  agentReports: AtieAgentReport[];
  strategyHealth: StrategyHealthRecord[];
  dataProvenance: string[];
}

export interface AtieAutonomousDecision {
  decisionId: string;
  timestamp: string;
  environment: BrokerEnvironment;
  epic: string;
  resolution: CandleResolution;
  regime: MarketRegime;
  verdict: 'ACTIONABLE_PROPOSAL' | 'NO_TRADE_WAIT';
  executionStatus: 'EXECUTED' | 'RISK_BLOCKED' | 'DISARMED_WAIT' | 'SKIPPED' | 'SIGNAL_ONLY';
  direction: OrderDirection | null;
  size: number | null;
  linkedCommandId: string | null;
  summary: string;
}

export interface AtieAutonomousConfig {
  enabled: boolean;
  autoExecute: boolean;
  resolution: CandleResolution;
  maxConcurrentPositions: number;
  cooldownMinutes: number;
  monitoredEpics: string[];
  lastScanAt: string | null;
  recentDecisions: AtieAutonomousDecision[];
}

export interface EconomicEvent {
  eventId: string;
  scheduledAt: string;
  currency: string;
  title: string;
  impact: 'HIGH' | 'MEDIUM' | 'LOW';
  status: 'SCHEDULED' | 'RELEASED';
  previous: string;
  consensus: string | null;
  actual: string | null;
  source: string;
  affectedEpics: string[];
}

export interface NotificationItem {
  notificationId: string;
  category: 'ORDER' | 'POSITION' | 'RISK' | 'STRATEGY' | 'BROKER' | 'SYSTEM';
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  environment: BrokerEnvironment | 'SYSTEM';
  title: string;
  message: string;
  acknowledged: boolean;
  createdAt: string;
}

export interface IncidentItem {
  incidentId: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  status: 'OPEN' | 'MITIGATED' | 'RESOLVED';
  environment: BrokerEnvironment | 'SYSTEM';
  title: string;
  summary: string;
  blocksNewEntries: boolean;
  owner: string;
  createdAt: string;
  resolvedAt: string | null;
}

export interface AuditEvent {
  auditId: string;
  timestamp: string;
  actor: string;
  domain: 'AUTH' | 'BROKER' | 'RISK' | 'OMS' | 'STRATEGY' | 'CONFIG' | 'EMERGENCY' | 'BACKUP';
  environment: BrokerEnvironment | 'GLOBAL';
  action: string;
  correlationId: string;
  summary: string;
}

export interface ConnectionDiagnosticEvent {
  id: string;
  timestamp: string;
  environment: BrokerEnvironment;
  channel: 'REST' | 'WEBSOCKET';
  event: string;
  status: 'CONNECTED' | 'WARNING' | 'DEGRADED';
  latencyMs: number;
}

export interface BackupSnapshot {
  snapshotId: string;
  scope: string;
  createdAt: string;
  integrityStatus: 'VERIFIED' | 'PENDING';
  restoreDrillStatus: 'PASSED' | 'NOT_RUN';
  sizeBytes: number;
}

export interface EmergencyControlState {
  globalNewEntriesBlocked: boolean;
  demoNewEntriesBlocked: boolean;
  liveNewEntriesBlocked: boolean;
  blockedEpics: string[];
  blockedStrategyIds: string[];
  lastUpdatedAt: string;
  reason: string | null;
}

export interface WorkspaceWidgetConfig {
  widgetId: string;
  type:
    | 'MARKET_WATCH'
    | 'CHART'
    | 'ORDER_TICKET'
    | 'POSITIONS'
    | 'SIGNALS'
    | 'RISK_SUMMARY'
    | 'EXECUTION_FEED'
    | 'CALENDAR';
  title: string;
  zone: 'left' | 'center' | 'right' | 'bottom' | 'floating';
  order: number;
  widthPct: number;
  heightPx: number;
  minimized: boolean;
  maximized: boolean;
  pinned: boolean;
  epic?: string;
}

export interface WorkspaceLayout {
  layoutId: string;
  name: string;
  description: string;
  isDefault: boolean;
  updatedAt: string;
  widgets: WorkspaceWidgetConfig[];
}

export interface ServiceHealthItem {
  service: string;
  status: 'HEALTHY' | 'DEGRADED' | 'DISARMED' | 'UNKNOWN';
  latencyMs: number | null;
  detail: string;
  lastCheckedAt: string;
}

export interface BrokerLeverageOption {
  current: number;
  available: number[];
}

export interface BrokerAccountPreferences {
  hedgingMode: boolean;
  leverages: Partial<Record<string, BrokerLeverageOption>>;
  fetchedAt: string;
}

export interface WorkstationSnapshot {
  authRequired: boolean;
  passcodeClaimed: boolean;
  activeEnvironment: BrokerEnvironment;
  activeMode: BrokerConnectionMode;
  accounts: BrokerAccount[];
  brokerPreferences?: Record<BrokerEnvironment, BrokerAccountPreferences | null>;
  vaultStatus: Record<BrokerEnvironment, VaultCredentialStatus>;
  instruments: Instrument[];
  quotes: Record<string, MarketQuote>;
  strategies: StrategyDefinition[];
  strategyEligibilities: StrategyEligibilityResult[];
  strategyHealth?: StrategyHealthRecord[];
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
  atieConfig: AtieAutonomousConfig;
  serviceHealth: ServiceHealthItem[];
}
