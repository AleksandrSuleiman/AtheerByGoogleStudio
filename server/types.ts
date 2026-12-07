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
  | 'FILLED'
  | 'REJECTED'
  | 'CANCEL_PENDING'
  | 'CANCELLED'
  | 'AMEND_PENDING'
  | 'CLOSE_PENDING'
  | 'UNKNOWN'
  | 'RECONCILIATION_REQUIRED'
  | 'RECONCILED'
  | 'CLOSED';

export type ExecutionOrigin = 'MANUAL' | 'STRATEGY' | 'ATIE_AUTONOMOUS' | 'AI_AGENT';

export type AuthorizationStatus = 'PENDING' | 'ACTIVE' | 'SUSPENDED' | 'REVOKED';

export type RevocationPolicy =
  | 'BLOCK_NEW_AND_KEEP_EXISTING'
  | 'BLOCK_NEW_AND_CANCEL_PENDING'
  | 'HALT_ALL';

export interface OwnerAuthorizationScope {
  enabledEnvironments: BrokerEnvironment[];
  authorizedAccountIds: string[];
  allowedAssetClasses: AssetClass[];
  allowedEpics: string[]; // empty array = all Capital.com broker-eligible CFD epics
  allowManualTrading: boolean;
  allowAutomatedTrading: boolean;
  allowAiAutonomousExecution: boolean;
  allowedOrderTypes: OrderType[];
  allowPositionManagement: boolean;
  allowStopLossTakeProfitAdjustments: boolean;
  allowOrderModificationCancellation: boolean;
  maxOrderQuantity: number;
  maxDailyTrades: number;
  revocationPolicy: RevocationPolicy;
}

export interface AuthorizationHistoryEvent {
  eventId: string;
  timestamp: string;
  action: 'CREATED' | 'ACCEPTED' | 'SCOPE_MODIFIED' | 'SUSPENDED' | 'REVOKED' | 'REINSTATED';
  actor: string;
  policyRevision: number;
  summary: string;
  scopeSnapshot: OwnerAuthorizationScope;
}

export interface OwnerAuthorizationAgreement {
  agreementId: string;
  agreementVersion: string;
  title: string;
  ownerIdentity: string;
  status: AuthorizationStatus;
  acceptedAt: string | null;
  revokedAt: string | null;
  suspendedAt: string | null;
  lastModifiedAt: string;
  applicableRiskPolicyRevision: Record<BrokerEnvironment, number>;
  maskedAccountRefs: { environment: BrokerEnvironment; accountRefMasked: string }[];
  scope: OwnerAuthorizationScope;
  legalDisclosuresAcknowledged: boolean;
  disclosureText: string;
  history: AuthorizationHistoryEvent[];
}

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
  sourceTimestamp?: string;
  processedAt?: string;
  lastValidUpdateAt?: string;
  sourceAgeMs?: number;
  ingestedAgeMs?: number;
  networkLatencyMs?: number;
  abnormalMoveDetected?: boolean;
  qualityReason?: string;
}

export interface MarketFeedHealthStatus {
  environment: BrokerEnvironment;
  streamConnected: boolean;
  lastStreamTickAt: string | null;
  restFallbackActive: boolean;
  lastRestFallbackAt: string | null;
  reconnectCount: number;
  validQuoteCount: number;
  staleQuoteCount: number;
  rejectedInvalidBidAskCount: number;
  rejectedOutOfOrderCount: number;
  abnormalMoveCount: number;
  candleValidationFailures: number;
  status: 'HEALTHY' | 'REST_FALLBACK' | 'DEGRADED' | 'DISCONNECTED';
  detail: string;
}

export interface PortfolioRiskMatrixEntry {
  epicA: string;
  epicB: string;
  covariance: number;
  correlation: number;
}

export interface PortfolioRiskAnalytics {
  computedAt: string;
  environment: BrokerEnvironment;
  confidenceLevelPct: number;
  alignedTimestampsCount: number;
  overlapSufficient: boolean;
  fallbackAssumptionUsed: boolean;
  disclosure: string;
  positionCount: number;
  portfolioNotional: number;
  historicalVar95: number;
  historicalVar99: number;
  parametricVar95: number;
  parametricVar99: number;
  expectedShortfall95: number;
  expectedShortfall99: number;
  undiversifiedVar95: number;
  diversificationBenefitCash: number;
  covarianceMatrix: PortfolioRiskMatrixEntry[];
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
  equity?: number;
  usedMargin?: number;
  openPositionCount?: number;
  workingOrderCount?: number;
  lastReconciledAt?: string;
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
  origin: ExecutionOrigin;
  strategyId?: string;
  direction: OrderDirection;
  orderType: OrderType;
  requestedSize: number;
  limitOrStopPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
  idempotencyKey?: string;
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
  idempotencyKey?: string;
  dealReference: string | null;
  dealId: string | null;
  environment: BrokerEnvironment;
  accountId: string;
  accountName?: string;
  instrumentId: string;
  brokerEpic: string;
  specVersion: string;
  origin: ExecutionOrigin;
  strategyId: string | null;
  strategyVersion: string | null;
  direction: OrderDirection;
  orderType: OrderType;
  size: number;
  filledSize?: number;
  remainingSize?: number;
  requestedPrice: number;
  executedPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  riskApprovalId: string | null;
  riskPolicyRevision: number;
  authorizationId?: string | null;
  state: OrderLifecycleState;
  rejectReason: string | null;
  brokerResponseSummary: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExecutionAuthorizationGateResult {
  authorized: boolean;
  checkedAt: string;
  checks: RiskCheckItem[];
  reasons: string[];
}

export type PositionAdaptiveAction =
  | 'HOLD'
  | 'PROTECT_PROFIT'
  | 'TRAIL_STOP'
  | 'PARTIAL_CLOSE'
  | 'EARLY_EXIT'
  | 'STRUCTURAL_EXIT'
  | 'OPPORTUNITY_ROTATION'
  | 'EMERGENCY_EXIT';

export type PositionManagementStatus =
  | 'ACTIVE_SUPERVISION'
  | 'AMEND_PENDING'
  | 'PARTIAL_CLOSE_PENDING'
  | 'CLOSE_PENDING'
  | 'RECONCILIATION_REQUIRED'
  | 'SUSPENDED_DEGRADED'
  | 'CLOSED';

export interface PositionPriceActionMetrics {
  bid: number;
  ask: number;
  spread: number;
  spreadToAtrPct: number;
  velocityPctPerBar: number;
  accelerationPctPerBar: number;
  momentumDeterioration: boolean;
  trendAligned: boolean;
  failedBreakoutDetected: boolean;
  rejectionCandleDetected: boolean;
  volatilityRatio: number;
  regime: MarketRegime;
  higherTfAligned: 'ALIGNED' | 'NEUTRAL' | 'COUNTER' | 'UNAVAILABLE';
}

export interface PositionPerformanceMetrics {
  unrealizedPnl: number;
  realizedPartialPnl: number;
  currentRMultiple: number;
  mfePrice: number;
  maePrice: number;
  mfeR: number;
  maeR: number;
  stopDistance: number;
  remainingTargetDistance: number | null;
  remainingRewardR: number | null;
  estimatedCostCash: number;
  timeInPositionMs: number;
  marginCommitted: number;
  notionalCommitted: number;
}

export interface PositionExpectedValueEstimate {
  probabilityTargetEstimate: number;
  probabilityStopEstimate: number;
  remainingRewardR: number;
  remainingRiskR: number;
  estimatedRemainingCostR: number;
  evHoldR: number;
  calibrationStatus: 'ESTIMATE_UNVERIFIED' | 'PARTIAL_CALIBRATION' | 'CALIBRATED';
  disclosure: string;
}

export interface OpportunityRotationCandidate {
  epic: string;
  instrumentId: string;
  direction: OrderDirection;
  expectedNetReturnR: number;
  estimatedCostR: number;
  spreadToAtrPct: number;
  correlationPenalty: number;
  marginRequired: number;
  minDealFeasible: boolean;
  rationale: string;
}

export interface PositionDecisionEvaluation {
  evaluatedAt: string;
  positionId: string;
  dealId: string;
  brokerEpic: string;
  action: PositionAdaptiveAction;
  urgency: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  confidencePct: number;
  proposedStopLoss: number | null;
  proposedTakeProfit: number | null;
  partialCloseRatio: number | null;
  priceAction: PositionPriceActionMetrics;
  performance: PositionPerformanceMetrics;
  expectedValue: PositionExpectedValueEstimate;
  alternativeOpportunity: OpportunityRotationCandidate | null;
  netOpportunityAdvantageR: number | null;
  nextProtectiveAction: string;
  rationale: string;
  executed: boolean;
  executionNote?: string;
}

export interface PortfolioPositionAnalysis {
  evaluatedAt: string;
  environment: BrokerEnvironment;
  openCount: number;
  totalUnrealizedPnl: number;
  totalRealizedPartialPnl: number;
  totalMarginCommitted: number;
  decisions: PositionDecisionEvaluation[];
  topAlternative: OpportunityRotationCandidate | null;
}

export interface PositionOperationRecord {
  operationId: string;
  idempotencyKey?: string;
  positionId: string;
  dealId: string;
  environment: BrokerEnvironment;
  accountId: string;
  operationType: 'CLOSE' | 'PARTIAL_CLOSE' | 'AMEND';
  requestedSize?: number;
  executedSize?: number;
  executedPrice?: number | null;
  realizedPnl?: number | null;
  dealReference: string | null;
  status: 'PENDING' | 'CONFIRMED' | 'REJECTED' | 'RECONCILIATION_REQUIRED';
  reason: string;
  actor: string;
  createdAt: string;
  updatedAt: string;
}

export interface Position {
  positionId: string;
  dealId: string;
  environment: BrokerEnvironment;
  accountId: string;
  accountName?: string;
  instrumentId: string;
  brokerEpic: string;
  direction: OrderDirection;
  size: number;
  initialSize?: number;
  entryPrice: number;
  currentBid: number;
  currentAsk: number;
  stopLoss: number | null;
  takeProfit: number | null;
  marginUsed: number;
  leverageUsed?: number;
  unrealizedPnl: number;
  realizedPartialPnl?: number;
  partialCloseCount?: number;
  financingCost: number;
  origin: 'MANUAL' | 'STRATEGY';
  strategyId: string | null;
  openedAt: string;
  lastReconciledAt: string;
  status: 'OPEN' | 'CLOSE_PENDING' | 'RECONCILIATION_REQUIRED' | 'CLOSED';
  managementStatus?: PositionManagementStatus;
  pendingOperationId?: string | null;
  pendingDealReference?: string | null;
  pendingOperationType?: 'CLOSE' | 'PARTIAL_CLOSE' | 'AMEND' | null;
  pendingClosePrice?: number | null;
  mfePrice?: number;
  maePrice?: number;
  mfeR?: number;
  maeR?: number;
  lastEvaluation?: PositionDecisionEvaluation | null;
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

export type StrategyLifecycleStage =
  | 'RESEARCH'
  | 'BACKTESTED'
  | 'DEMO_QUALIFIED'
  | 'LIVE_QUALIFIED'
  | 'ACTIVE'
  | 'SUSPENDED'
  | 'REJECTED'
  | 'RETIRED';

export interface StrategyParameterAuditEntry {
  auditId: string;
  timestamp: string;
  actor: string;
  strategyVersion: string;
  reason: string;
  approvalPolicy: string;
  previousParameters: Record<string, number | string | boolean>;
  newParameters: Record<string, number | string | boolean>;
  supportingData: string;
  resultingExpectancyR?: number | null;
}

export interface StrategyQualificationRecord {
  stage: StrategyLifecycleStage;
  demoQualified: boolean;
  demoQualifiedAt: string | null;
  liveQualified: boolean;
  liveQualifiedAt: string | null;
  liveApprovedByOwner: boolean;
  lastTransitionReason: string;
  updatedAt: string;
}

export interface CalibrationBucket {
  bucketLabel: string;
  predictedMeanProb: number;
  empiricalWinRate: number;
  sampleCount: number;
}

export interface ProbabilityCalibrationMetrics {
  brierScore: number;
  expectedCalibrationError: number;
  sampleSize: number;
  outOfSampleWinRatePct: number;
  buckets: CalibrationBucket[];
  calibrationQuality: 'GOOD' | 'MODERATE' | 'POOR' | 'INSUFFICIENT_SAMPLE';
  disclosure?: string;
}

export interface ParameterSensitivityPoint {
  parameterKey: string;
  variantLabel: string;
  parameterValue: number;
  netReturnPct: number;
  profitFactor: number;
  maxDrawdownPct: number;
}

export interface SpreadSlippageStressResult {
  scenarioName: string;
  spreadMultiplier: number;
  slippageMultiplier: number;
  netReturnPct: number;
  profitFactor: number;
  maxDrawdownPct: number;
  survived: boolean;
}

export interface StrategyDefinition {
  strategyId: string;
  name: string;
  version: string;
  category: StrategyCategory;
  hypothesis: string;
  status: 'VALIDATED_DEMO' | 'RESEARCH' | 'ARCHIVED';
  lifecycleStage?: StrategyLifecycleStage;
  qualification?: StrategyQualificationRecord;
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
  parameterAuditHistory?: StrategyParameterAuditEntry[];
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
  calibration?: ProbabilityCalibrationMetrics;
  stressTests?: SpreadSlippageStressResult[];
  parameterSensitivity?: ParameterSensitivityPoint[];
  certification?: StrategyCertificationRecord;
  equityCurve: { timestamp: string; equity: number; split: 'IN_SAMPLE' | 'OUT_OF_SAMPLE' }[];
  trades: BacktestTrade[];
  runAt: string;
}

export interface PositionSupervisionConfig {
  enabled: boolean;
  autoAdjustProtection: boolean;
  autoExecuteAdaptiveExits?: boolean;
  breakevenTriggerR: number;
  trailingTriggerR: number;
  trailingDistanceR: number;
  partialCloseTriggerR?: number;
  partialCloseFraction?: number;
  maxSpreadToAtrWarningPct: number;
  volatilitySpikeMultiplier: number;
}

export interface PositionSupervisionEvent {
  eventId: string;
  timestamp: string;
  environment: BrokerEnvironment;
  positionId: string;
  dealId: string;
  brokerEpic: string;
  action:
    | 'HOLD'
    | 'MOVE_SL_BREAKEVEN'
    | 'TRAIL_STOP_LOSS'
    | 'PROTECT_PROFIT'
    | 'TRAIL_STOP'
    | 'PARTIAL_CLOSE'
    | 'EARLY_EXIT'
    | 'STRUCTURAL_EXIT'
    | 'OPPORTUNITY_ROTATION'
    | 'EMERGENCY_EXIT'
    | 'ALERT_VOLATILITY_SPIKE'
    | 'ALERT_SPREAD_EXPANSION'
    | 'ALERT_STALE_QUOTE'
    | 'ALERT_MARGIN_PRESSURE'
    | 'ALERT_STRATEGY_DRIFT';
  executed: boolean;
  previousStopLoss: number | null;
  newStopLoss: number | null;
  currentRMultiple: number;
  spreadToAtrPct: number;
  volatilityRatio: number;
  evHoldR?: number;
  rationale: string;
}

export interface AIProviderStatus {
  activeProviderId: string;
  modelName: string;
  configured: boolean;
  availableProviders: { providerId: string; label: string; configured: boolean }[];
}

export interface PersistedSessionRecord {
  sessionId: string;
  actor: string;
  role: 'OWNER' | 'OPERATOR';
  device: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAtMs: number;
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

export interface AutomatedTradingUniverseEnvironmentConfig {
  enabled: boolean;
  epics: string[];
  disabledEpics: string[];
  updatedAt: string;
  updatedBy?: string;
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
  sequence?: number;
  timestamp: string;
  actor: string;
  domain:
    | 'AUTH'
    | 'AUTHORIZATION'
    | 'BROKER'
    | 'RISK'
    | 'OMS'
    | 'POSITION_SUPERVISION'
    | 'STRATEGY'
    | 'CONFIG'
    | 'EMERGENCY'
    | 'BACKUP';
  environment: BrokerEnvironment | 'GLOBAL';
  action: string;
  correlationId: string;
  summary: string;
  prevHash?: string;
  hash?: string;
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

export type FinancialCashFlowType =
  | 'TRADE_PNL'
  | 'PARTIAL_CLOSE_PNL'
  | 'COMMISSION'
  | 'OVERNIGHT_FINANCING'
  | 'DEPOSIT'
  | 'WITHDRAWAL';

export interface FinancialLedgerEntry {
  entryId: string;
  dedupeKey: string;
  brokerDealId: string;
  orderId: string | null;
  accountId: string;
  environment: BrokerEnvironment;
  instrument: string;
  executedQty: number;
  executionPrice: number | null;
  realizedPnl: number;
  feesAndFinancing: number;
  cashFlowType: FinancialCashFlowType;
  origin: 'MANUAL' | 'STRATEGY' | 'ATIE_AUTONOMOUS' | 'BROKER_EXTERNAL';
  strategyId: string | null;
  executionTimestamp: string;
  reconciliationTimestamp: string;
  accountingStatus: 'BROKER_CONFIRMED' | 'RECONCILED_FROM_POSITION' | 'PENDING_RECONCILIATION';
  note?: string;
}

export interface DailyPerformanceRecord {
  dateKey: string;
  startingEquity: number;
  endingEquity: number;
  peakEquityIntraday: number;
  intradayDrawdownPct: number;
  externalCashFlows: number;
  realizedProfit: number;
  realizedLoss: number;
  netRealizedPnl: number;
  commissions: number;
  financingFees: number;
  dailyReturnPct: number;
  tradesOpened: number;
  tradesClosed: number;
  winningCloses: number;
  losingCloses: number;
}

export interface InstrumentPerformanceAttribution {
  instrument: string;
  trades: number;
  wins: number;
  losses: number;
  grossRealizedPnl: number;
  feesAndFinancing: number;
  netRealizedPnl: number;
  openUnrealizedPnl: number;
}

export interface StrategyPerformanceAttribution {
  strategyKey: string;
  category: 'MANUAL' | 'AUTOMATED';
  trades: number;
  wins: number;
  winRatePct: number;
  netRealizedPnl: number;
  openUnrealizedPnl: number;
}

export interface SmallAccountInstrumentFeasibility {
  epic: string;
  displayName: string;
  minDealSize: number;
  sizeIncrement: number;
  supportsFractional: boolean;
  effectiveLeverage: number;
  executablePrice: number;
  minMarginRequired: number;
  recommendedStopDistance: number;
  minRiskAt1UnitOrMinDeal: number;
  minAccountCapitalRequired: number;
  feasibleForAvailableMargin: boolean;
  reason: string;
}

export interface AdaptiveCapitalAllocationAdvice {
  posture: 'EXPAND_WITHIN_CEILING' | 'BALANCED_COMPOUNDING' | 'DEFENSIVE_THROTTLE' | 'PRESERVE_CASH';
  recommendedAction: 'DEPLOY_NEW_OPPORTUNITY' | 'MAINTAIN_EXISTING' | 'REDUCE_EXPOSURE' | 'REMAIN_IN_CASH';
  effectiveRiskPerTradeCeilingPct: number;
  deployableCapital: number;
  marginHeadroomPct: number;
  rationale: string;
}

export interface AccountCapitalIntelligence {
  computedAt: string;
  environment: BrokerEnvironment;
  accountId: string;
  accountCurrency: string;
  reportingTimezone: string;
  todayDateKey: string;
  balance: number;
  equity: number;
  availableFunds: number;
  usedMargin: number;
  freeMargin: number;
  marginUtilizationPct: number;
  openExposureNotional: number;
  totalRealizedPnl: number;
  unrealizedPnl: number;
  netAccountPerformance: number;
  peakEquity: number;
  currentDrawdownCash: number;
  currentDrawdownPct: number;
  daily: {
    realizedProfit: number;
    realizedLoss: number;
    netRealizedPnl: number;
    unrealizedPnl: number;
    commissions: number;
    financingFees: number;
    otherCosts: number;
    dailyProfitPct: number;
    dailyLossPct: number;
    highestEquityToday: number;
    intradayDrawdownPct: number;
    positionsOpened: number;
    positionsClosed: number;
    winningCloses: number;
    losingCloses: number;
  };
  cumulative: {
    totalRealizedProfit: number;
    totalRealizedLoss: number;
    totalNetRealizedPnl: number;
    totalDeposits: number;
    totalWithdrawals: number;
    netExternalCashFlows: number;
    cumulativeReturnPct: number;
    timeWeightedReturnPct: number;
    historicalMaxDrawdownPct: number;
    monthlyNetRealizedPnl: number;
    monthlyReturnPct: number;
    quarterlyNetRealizedPnl: number;
    quarterlyReturnPct: number;
  };
  byInstrument: InstrumentPerformanceAttribution[];
  byStrategy: StrategyPerformanceAttribution[];
  byOrigin: {
    manual: StrategyPerformanceAttribution;
    automated: StrategyPerformanceAttribution;
  };
  growthHistory: DailyPerformanceRecord[];
  allocationAdvice: AdaptiveCapitalAllocationAdvice;
  smallAccountFeasibility: SmallAccountInstrumentFeasibility[];
  portfolioRisk?: PortfolioRiskAnalytics | null;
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
  automatedTradingUniverse?: Record<BrokerEnvironment, AutomatedTradingUniverseEnvironmentConfig>;
  authorizationAgreement?: OwnerAuthorizationAgreement;
  positionSupervisionConfig?: PositionSupervisionConfig;
  positionSupervisionEvents?: PositionSupervisionEvent[];
  portfolioPositionAnalysis?: PortfolioPositionAnalysis | null;
  positionOperations?: PositionOperationRecord[];
  financialLedger?: FinancialLedgerEntry[];
  capitalIntelligence?: AccountCapitalIntelligence | null;
  marketFeedHealth?: MarketFeedHealthStatus;
  aiProviderStatus?: AIProviderStatus;
  serviceHealth: ServiceHealthItem[];
}

export interface GeminiExecutiveBrief {
  generatedAt: string;
  model: string;
  executiveSummary: string;
  regimeInterpretation: string;
  keyRisks: string[];
  suggestedAction: 'PROCEED_WITH_RISK_PREFLIGHT' | 'WAIT_AND_OBSERVE' | 'STAND_DOWN';
  disclaimer: string;
}

