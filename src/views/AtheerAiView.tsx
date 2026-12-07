import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Brain,
  CheckCircle2,
  Cpu,
  Filter,
  Play,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  XCircle,
  Zap,
} from 'lucide-react';
import { InfoTip } from '../components/Tooltip.tsx';
import { useTrading } from '../context/TradingContext.tsx';
import { api } from '../services/apiClient.ts';
import type {
  AtieAnalysisSnapshot,
  BrokerEnvironment,
  CandleResolution,
  Instrument,
  MarketQuote,
  MarketRegime,
  RiskPreflightResult,
} from '../types/trading.ts';

function regimeColor(regime: MarketRegime): string {
  switch (regime) {
    case 'TRENDING_UP':
    case 'BREAKOUT':
      return 'text-[var(--positive)] border-[var(--positive)]/40 bg-[var(--positive)]/10';
    case 'TRENDING_DOWN':
      return 'text-[var(--negative)] border-[var(--negative)]/40 bg-[var(--negative)]/10';
    case 'HIGH_VOLATILITY':
    case 'EVENT_DRIVEN':
    case 'TRANSITIONAL_UNCERTAIN':
      return 'text-[var(--warning)] border-[var(--warning)]/40 bg-[var(--warning)]/10';
    default:
      return 'text-[var(--accent-teal)] border-[var(--accent-teal)]/40 bg-[var(--accent-teal)]/10';
  }
}

export function AtheerAiView() {
  const { snapshot, selectedEpic, setSelectedEpic, setScreen, notify, runAction } = useTrading();
  const [resolution, setResolution] = useState<CandleResolution>('MINUTE_15');
  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<AtieAnalysisSnapshot | null>(null);
  const [geminiBrief, setGeminiBrief] = useState<string | null>(null);
  const [briefLoading, setBriefLoading] = useState(false);
  const [briefError, setBriefError] = useState<string | null>(null);
  const [preflight, setPreflight] = useState<RiskPreflightResult | null>(null);
  const [checkingPreflight, setCheckingPreflight] = useState(false);

  // Phase 2: Owner-Defined Automated Trading Universe state
  const [universeEnvTab, setUniverseEnvTab] = useState<BrokerEnvironment>('DEMO');
  const [universeSearch, setUniverseSearch] = useState('');
  const [searchingMarkets, setSearchingMarkets] = useState(false);
  const [searchResults, setSearchResults] = useState<Instrument[]>([]);
  const [searchQuotes, setSearchQuotes] = useState<Record<string, MarketQuote | undefined>>({});
  const [multiSelectEpics, setMultiSelectEpics] = useState<string[]>([]);

  if (!snapshot) return null;

  const env = snapshot.activeEnvironment;
  const sessionActive = snapshot.vaultStatus[env].sessionActive;
  const activeAccount = snapshot.accounts.find((a) => a.environment === env);
  const liveNeedsArming = env === 'LIVE' && !activeAccount?.liveArmed;
  const atieCfg = snapshot.atieConfig;
  const universeMap = snapshot.automatedTradingUniverse ?? {
    DEMO: { enabled: true, epics: [], disabledEpics: [], updatedAt: '' },
    LIVE: { enabled: true, epics: [], disabledEpics: [], updatedAt: '' },
  };
  const selectedUniverse = universeMap[universeEnvTab];
  const authorizedUniverseEpics = selectedUniverse.enabled
    ? selectedUniverse.epics.filter((e) => !(selectedUniverse.disabledEpics ?? []).includes(e))
    : [];
  const activeEpic = snapshot.instruments.some((i) => i.brokerEpic === selectedEpic)
    ? selectedEpic
    : snapshot.instruments[0]?.brokerEpic ?? '';

  const handleUniverseSearch = async () => {
    setSearchingMarkets(true);
    try {
      const res = await api.searchMarkets(universeSearch.trim(), 'ALL');
      setSearchResults(res.instruments);
      setSearchQuotes(res.quotes);
      setMultiSelectEpics([]);
    } catch (err) {
      notify('ERROR', 'Market search failed', err instanceof Error ? err.message : undefined);
    } finally {
      setSearchingMarkets(false);
    }
  };

  const saveUniverseChanges = async (next: {
    enabled?: boolean;
    epics?: string[];
    disabledEpics?: string[];
  }, summaryMsg: string) => {
    await runAction(
      () =>
        api.updateAutomatedUniverse({
          environment: universeEnvTab,
          ...next,
        }),
      summaryMsg
    );
  };

  const toggleUniverseEpicPaused = async (epic: string) => {
    const disabled = new Set(selectedUniverse.disabledEpics ?? []);
    if (disabled.has(epic)) {
      disabled.delete(epic);
    } else {
      disabled.add(epic);
    }
    await saveUniverseChanges(
      { disabledEpics: Array.from(disabled) },
      `${disabled.has(epic) ? 'Paused' : 'Enabled'} automated entries for ${epic} (${universeEnvTab})`
    );
  };

  const addEpicsToUniverse = async (epicsToAdd: string[]) => {
    const cleaned = epicsToAdd.map((e) => e.trim().toUpperCase()).filter(Boolean);
    if (cleaned.length === 0) return;
    const merged = Array.from(new Set([...selectedUniverse.epics, ...cleaned]));
    await saveUniverseChanges(
      { epics: merged },
      `Authorized ${cleaned.join(', ')} for ${universeEnvTab} automated trading`
    );
    setMultiSelectEpics([]);
  };

  const removeEpicFromUniverse = async (epic: string) => {
    const remaining = selectedUniverse.epics.filter((e) => e !== epic);
    const remainingDisabled = (selectedUniverse.disabledEpics ?? []).filter((e) => e !== epic);
    await saveUniverseChanges(
      { epics: remaining, disabledEpics: remainingDisabled },
      `Removed ${epic} from ${universeEnvTab} automated universe (existing open positions remain supervised)`
    );
  };

  const runAnalysis = async () => {
    if (!activeEpic) {
      notify('WARNING', 'No instrument selected', 'Connect Capital.com API in Vault to analyze live markets.');
      return;
    }
    setAnalyzing(true);
    setPreflight(null);
    setBriefError(null);
    try {
      const res = await api.analyzeAtie(activeEpic, resolution);
      setAnalysis(res);
      setGeminiBrief(null);
      notify(
        'SUCCESS',
        `ATIE evaluated ${res.epic} (${res.regime})`,
        res.verdict === 'ACTIONABLE_PROPOSAL'
          ? 'Actionable risk-bounded trade proposal generated.'
          : 'Explicit NO_TRADE_WAIT discipline recommended.'
      );
    } catch (err) {
      notify('ERROR', 'ATIE analysis failed', err instanceof Error ? err.message : undefined);
    } finally {
      setAnalyzing(false);
    }
  };

  const requestGeminiBrief = async () => {
    if (!activeEpic) return;
    setBriefLoading(true);
    setBriefError(null);
    try {
      const res = await runAction(
        () => api.generateGeminiBrief(activeEpic, resolution),
        `Generated AI executive brief for ${activeEpic}`
      );
      if (res) {
        setGeminiBrief(res.brief);
      }
    } catch (err) {
      setBriefError(err instanceof Error ? err.message : 'Unable to generate Gemini brief');
    } finally {
      setBriefLoading(false);
    }
  };

  const runCentralPreflight = async () => {
    if (!analysis?.proposal) return;
    setCheckingPreflight(true);
    try {
      const res = await runAction(
        () =>
          api.proposeAtieOrder({
            epic: analysis.epic,
            direction: analysis.proposal!.direction,
            size: analysis.proposal!.suggestedSize,
            stopLoss: analysis.proposal!.stopLoss,
            takeProfit: analysis.proposal!.takeProfit,
          }),
        `Evaluated ATIE ${analysis.proposal.direction} proposal via Central Risk Authority`
      );
      if (res) {
        setPreflight(res.preflight);
      }
    } finally {
      setCheckingPreflight(false);
    }
  };

  const confirmExecuteOrder = async () => {
    if (!preflight?.approvalId || !analysis?.proposal) return;
    const res = await runAction(
      () => api.submitOrder(preflight.approvalId!),
      `Submitted risk-approved ATIE order (${analysis.proposal!.direction} ${analysis.proposal!.suggestedSize} ${analysis.epic})`
    );
    if (res) {
      setPreflight(null);
      setScreen('orders_execution');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Brain className="w-5 h-5 text-[var(--accent-gold)]" />
            <h1 className="font-display text-xl font-bold">
              Atheer AI Adaptive Trading Intelligence Engine (ATIE)
            </h1>
            <InfoTip
              title="9-Agent Institutional Decision Engine"
              content="ATIE evaluates live Capital.com price bars, market regime, 12-point institutional criteria, and adaptive strategy drift across 9 specialist agents. Every actionable proposal still passes Central Risk Authority preflight before any broker order is submitted."
              dismissHint="Switch instrument or timeframe anytime to re-evaluate."
            />
          </div>
          <p className="text-xs text-[var(--text-secondary)]">
            Quantitative multi-agent analysis grounded strictly in authentic Capital.com {env} market data. Zero bypass of Central Risk Authority.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={activeEpic}
            onChange={(e) => {
              setSelectedEpic(e.target.value);
              setPreflight(null);
            }}
            disabled={snapshot.instruments.length === 0}
            className="px-3 py-2 text-xs font-mono rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] disabled:opacity-50"
          >
            {snapshot.instruments.length === 0 ? (
              <option value="">No synced instruments</option>
            ) : (
              snapshot.instruments.map((inst) => (
                <option key={inst.instrumentId} value={inst.brokerEpic}>
                  {inst.brokerEpic} — {inst.displayName}
                </option>
              ))
            )}
          </select>

          <select
            value={resolution}
            onChange={(e) => setResolution(e.target.value as CandleResolution)}
            className="px-3 py-2 text-xs font-mono rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)]"
          >
            <option value="MINUTE">1m</option>
            <option value="MINUTE_5">5m</option>
            <option value="MINUTE_15">15m</option>
            <option value="HOUR">1h</option>
            <option value="HOUR_4">4h</option>
            <option value="DAY">1D</option>
          </select>

          <button
            type="button"
            disabled={analyzing || !sessionActive || !activeEpic}
            onClick={runAnalysis}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-gold)] text-[var(--accent-gold-fg)] disabled:opacity-40"
          >
            <Cpu className="w-3.5 h-3.5" />
            {analyzing ? 'Evaluating 9 Agents...' : 'Run ATIE Analysis'}
          </button>

          <button
            type="button"
            disabled={briefLoading || !sessionActive || !activeEpic}
            onClick={requestGeminiBrief}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md border border-[var(--accent-teal)] text-[var(--accent-teal)] hover:bg-[var(--accent-teal)]/10 disabled:opacity-40"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {briefLoading ? 'Drafting Brief...' : 'Gemini Executive Brief'}
          </button>
        </div>
      </div>

      {/* ATIE Autonomous Trading Engine Control Panel */}
      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-2.5 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2">
            <Zap className="w-4 h-4 text-[var(--accent-gold)]" />
            <div>
              <div className="font-display text-sm font-semibold">
                ATIE Autonomous Trading Engine ({env})
              </div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                Scans Capital.com CFDs every 25s across all 9 agents and routes every ACTIONABLE_PROPOSAL through Central Risk Authority preflight & OMS.
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`px-2.5 py-1 rounded font-mono text-[11px] font-bold border ${
                !atieCfg.enabled
                  ? 'border-[var(--border-subtle)] text-[var(--text-muted)] bg-[var(--bg-input)]'
                  : liveNeedsArming
                  ? 'border-[var(--warning)]/40 text-[var(--warning)] bg-[var(--warning)]/10'
                  : atieCfg.autoExecute
                  ? 'border-[var(--positive)]/40 text-[var(--positive)] bg-[var(--positive)]/10'
                  : 'border-[var(--accent-teal)]/40 text-[var(--accent-teal)] bg-[var(--accent-teal)]/10'
              }`}
            >
              {!atieCfg.enabled
                ? 'PAUSED'
                : liveNeedsArming
                ? 'LIVE DISARMED (OWNER ARM REQUIRED)'
                : atieCfg.autoExecute
                ? `ACTIVE · AUTO-TRADING (${env})`
                : 'ACTIVE · SIGNAL-ONLY'}
            </span>

            <button
              type="button"
              onClick={() =>
                runAction(
                  () => api.updateAtieConfig({ enabled: !atieCfg.enabled }),
                  atieCfg.enabled ? 'Paused ATIE autonomous scanner' : 'Enabled ATIE autonomous scanner'
                )
              }
              className={`px-3 py-1.5 text-xs font-semibold rounded-md border ${
                atieCfg.enabled
                  ? 'border-[var(--positive)] text-[var(--positive)] bg-[var(--positive)]/10'
                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)] bg-[var(--bg-input)]'
              }`}
            >
              Scanner: {atieCfg.enabled ? 'ON' : 'OFF'}
            </button>

            <button
              type="button"
              onClick={() =>
                runAction(
                  () => api.updateAtieConfig({ autoExecute: !atieCfg.autoExecute }),
                  atieCfg.autoExecute ? 'Switched ATIE to signal-only mode' : 'Enabled ATIE policy-gated auto-execution'
                )
              }
              className={`px-3 py-1.5 text-xs font-semibold rounded-md border ${
                atieCfg.autoExecute
                  ? 'border-[var(--accent-gold)] text-[var(--accent-gold)] bg-[var(--accent-gold)]/10'
                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)] bg-[var(--bg-input)]'
              }`}
            >
              Auto-Trade: {atieCfg.autoExecute ? 'ON' : 'OFF'}
            </button>

            <button
              type="button"
              disabled={!sessionActive}
              onClick={async () => {
                const res = await runAction(() => api.runAtieAutoCycle(), 'Completed ATIE autonomous trading cycle');
                if (res) {
                  notify(
                    res.executed > 0 ? 'SUCCESS' : 'INFO',
                    `ATIE Cycle: ${res.evaluated} CFD(s) evaluated, ${res.executed} order(s) executed`,
                    res.skipped
                  );
                }
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md bg-[var(--accent-gold)] text-[var(--accent-gold-fg)] disabled:opacity-40"
            >
              <Play className="w-3.5 h-3.5" />
              Run Autonomous Cycle Now
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-[var(--text-secondary)]">
            <label className="flex items-center gap-1.5">
              <span>Timeframe:</span>
              <select
                value={atieCfg.resolution}
                onChange={(e) =>
                  runAction(
                    () => api.updateAtieConfig({ resolution: e.target.value as CandleResolution }),
                    `Updated ATIE autonomous timeframe to ${e.target.value}`
                  )
                }
                className="px-2 py-1 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]"
              >
                <option value="MINUTE_5">5m</option>
                <option value="MINUTE_15">15m</option>
                <option value="HOUR">1h</option>
                <option value="HOUR_4">4h</option>
              </select>
            </label>
            <label className="flex items-center gap-1.5">
              <span>Max ATIE Positions:</span>
              <select
                value={atieCfg.maxConcurrentPositions}
                onChange={(e) =>
                  runAction(
                    () => api.updateAtieConfig({ maxConcurrentPositions: Number(e.target.value) }),
                    'Updated ATIE max concurrent positions'
                  )
                }
                className="px-2 py-1 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]"
              >
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <span>Cooldown: {atieCfg.cooldownMinutes}m/epic</span>
          </div>

          <div className="font-mono text-[11px] text-[var(--text-muted)]">
            Authorized in {env}:{' '}
            {universeMap[env].epics.length === 0
              ? 'NONE (0 auto entries)'
              : `${universeMap[env].epics
                  .filter((e) => !(universeMap[env].disabledEpics ?? []).includes(e))
                  .join(', ') || 'ALL PAUSED'}`}{' '}
            · Last scan:{' '}
            {atieCfg.lastScanAt ? new Date(atieCfg.lastScanAt).toLocaleTimeString() : 'Awaiting active Capital.com session'}
          </div>
        </div>

        {liveNeedsArming && (
          <div className="p-2.5 rounded bg-[var(--warning)]/10 border border-[var(--warning)]/40 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-[var(--warning)]">
              LIVE account is currently DISARMED. Click Arm LIVE Execution in Demo / Live Selector to activate live broker order routing.
            </span>
            <button
              type="button"
              onClick={() => setScreen('environment_selector')}
              className="px-3 py-1 rounded bg-[var(--live-crimson)] text-white font-semibold"
            >
              Arm LIVE Execution
            </button>
          </div>
        )}
      </div>

      {/* Owner-Defined Automated Trading Universe (Section 3 & 9B) */}
      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-2.5 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2">
            <Filter className="w-4 h-4 text-[var(--accent-teal)]" />
            <div>
              <div className="font-display text-sm font-semibold">
                Owner Automated Trading Universe Allowlist ({universeEnvTab})
              </div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                Authoritative allowlist for ATIE, strategy scanning, and opportunity rotation. Empty selection = zero automated new entries. Manual tickets and active position supervision remain independent.
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border border-[var(--border-subtle)] overflow-hidden text-xs font-mono">
              {(['DEMO', 'LIVE'] as BrokerEnvironment[]).map((envOpt) => (
                <button
                  key={envOpt}
                  type="button"
                  onClick={() => setUniverseEnvTab(envOpt)}
                  className={`px-3 py-1.5 font-semibold ${
                    universeEnvTab === envOpt
                      ? envOpt === 'LIVE'
                        ? 'bg-[var(--live-crimson)] text-white'
                        : 'bg-[var(--accent-gold)] text-[var(--accent-gold-fg)]'
                      : 'bg-[var(--bg-input)] text-[var(--text-secondary)]'
                  }`}
                >
                  {envOpt} ({universeMap[envOpt].epics.length})
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() =>
                saveUniverseChanges(
                  { enabled: !selectedUniverse.enabled },
                  `${selectedUniverse.enabled ? 'Disabled' : 'Enabled'} ${universeEnvTab} Automated Trading Universe`
                )
              }
              className={`px-3 py-1.5 text-xs font-semibold rounded-md border ${
                selectedUniverse.enabled
                  ? 'border-[var(--positive)] text-[var(--positive)] bg-[var(--positive)]/10'
                  : 'border-[var(--negative)] text-[var(--negative)] bg-[var(--negative)]/10'
              }`}
            >
              Universe: {selectedUniverse.enabled ? 'ENABLED' : 'DISABLED'}
            </button>

            <span
              className={`px-2.5 py-1 rounded font-mono text-[11px] font-bold border ${
                authorizedUniverseEpics.length === 0
                  ? 'border-[var(--warning)]/40 text-[var(--warning)] bg-[var(--warning)]/10'
                  : 'border-[var(--positive)]/40 text-[var(--positive)] bg-[var(--positive)]/10'
              }`}
            >
              {selectedUniverse.epics.length === 0
                ? 'EMPTY · 0 AUTO ENTRIES PERMITTED'
                : `${authorizedUniverseEpics.length}/${selectedUniverse.epics.length} ACTIVE FOR AUTO ENTRIES`}
            </span>
          </div>
        </div>

        {/* Capital.com Instrument Search & Multi-Select */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[240px]">
            <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={universeSearch}
              onChange={(e) => setUniverseSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleUniverseSearch();
              }}
              placeholder="Search Capital.com CFDs (e.g. GOLD, OIL_CRUDE, OIL_BRENT, US500, EURUSD)..."
              className="w-full pl-8 pr-3 py-1.5 text-xs rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)]"
            />
          </div>
          <button
            type="button"
            disabled={searchingMarkets}
            onClick={handleUniverseSearch}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)] hover:border-[var(--accent-teal)]"
          >
            <Search className="w-3.5 h-3.5" />
            {searchingMarkets ? 'Searching...' : 'Search Capital.com Markets'}
          </button>
          {multiSelectEpics.length > 0 && (
            <button
              type="button"
              onClick={() => addEpicsToUniverse(multiSelectEpics)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-[var(--accent-gold)] text-[var(--accent-gold-fg)]"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Selected ({multiSelectEpics.length})
            </button>
          )}
          {selectedUniverse.epics.length > 0 && (
            <button
              type="button"
              onClick={() =>
                saveUniverseChanges(
                  { epics: [], disabledEpics: [] },
                  `Cleared ${universeEnvTab} Automated Trading Universe (0 automated entries allowed)`
                )
              }
              className="px-3 py-1.5 text-xs font-semibold rounded-md border border-[var(--negative)]/50 text-[var(--negative)] hover:bg-[var(--negative)]/10"
            >
              Clear All
            </button>
          )}
        </div>

        {/* Search Results Multi-Select Table */}
        {searchResults.length > 0 && (
          <div className="border border-[var(--border-subtle)] rounded-md overflow-hidden">
            <div className="px-3 py-1.5 bg-[var(--bg-surface-elevated)] text-[11px] font-mono text-[var(--text-muted)] flex items-center justify-between">
              <span>Search Results ({searchResults.length} Capital.com CFDs)</span>
              <button
                type="button"
                onClick={() => setSearchResults([])}
                className="hover:text-[var(--text-primary)]"
              >
                Hide Results
              </button>
            </div>
            <div className="max-h-52 overflow-y-auto divide-y divide-[var(--border-subtle)]/50 text-xs">
              {searchResults.slice(0, 20).map((inst) => {
                const alreadyAdded = selectedUniverse.epics.includes(inst.brokerEpic);
                const checked = multiSelectEpics.includes(inst.brokerEpic);
                const q = searchQuotes[inst.brokerEpic] ?? snapshot.quotes[inst.brokerEpic];
                return (
                  <div
                    key={inst.instrumentId}
                    className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 hover:bg-[var(--bg-input)]/60"
                  >
                    <label className="flex items-center gap-2 cursor-pointer min-w-[200px]">
                      <input
                        type="checkbox"
                        disabled={alreadyAdded}
                        checked={alreadyAdded || checked}
                        onChange={() => {
                          setMultiSelectEpics((prev) =>
                            prev.includes(inst.brokerEpic)
                              ? prev.filter((e) => e !== inst.brokerEpic)
                              : [...prev, inst.brokerEpic]
                          );
                        }}
                      />
                      <span className="font-mono font-bold">{inst.brokerEpic}</span>
                      <span className="text-[var(--text-secondary)] truncate max-w-[180px]">
                        {inst.displayName}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-[var(--bg-input)] font-mono text-[10px]">
                        {inst.assetClass}
                      </span>
                    </label>
                    <div className="flex items-center gap-3 font-mono text-[11px]">
                      <span
                        className={
                          inst.marketStatus === 'TRADEABLE'
                            ? 'text-[var(--positive)]'
                            : 'text-[var(--warning)]'
                        }
                      >
                        {inst.marketStatus}
                      </span>
                      <span className="text-[var(--text-muted)]">
                        Spread: {q ? q.spread.toFixed(3) : '—'} ({q?.quality ?? 'UNAVAILABLE'})
                      </span>
                      {alreadyAdded ? (
                        <span className="text-[var(--positive)] font-semibold">Selected</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => addEpicsToUniverse([inst.brokerEpic])}
                          className="px-2 py-0.5 rounded border border-[var(--accent-teal)] text-[var(--accent-teal)] hover:bg-[var(--accent-teal)]/10"
                        >
                          + Add
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Currently Selected Instruments Table */}
        <div className="overflow-x-auto border border-[var(--border-subtle)] rounded-md">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-[var(--text-muted)] border-b border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] text-left">
                <th className="py-2 px-3 font-medium">Instrument</th>
                <th className="py-2 px-3 font-medium">Eligibility & Status</th>
                <th className="py-2 px-3 font-medium text-right">Bid / Ask · Spread</th>
                <th className="py-2 px-3 font-medium">Quote Quality</th>
                <th className="py-2 px-3 font-medium">Auto-Entry State</th>
                <th className="py-2 px-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {selectedUniverse.epics.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-5 px-3 text-center text-[var(--text-muted)]">
                    No instruments selected for {universeEnvTab} automated trading. Search Capital.com CFDs above (e.g. GOLD, OIL_CRUDE, OIL_BRENT) to authorize specific assets.
                  </td>
                </tr>
              ) : (
                selectedUniverse.epics.map((epic) => {
                  const inst = snapshot.instruments.find((i) => i.brokerEpic === epic);
                  const q = snapshot.quotes[epic] ?? searchQuotes[epic];
                  const isPaused = (selectedUniverse.disabledEpics ?? []).includes(epic);
                  const isActiveForAuto = selectedUniverse.enabled && !isPaused;
                  return (
                    <tr key={epic} className="border-b border-[var(--border-subtle)]/50">
                      <td className="py-2 px-3">
                        <div className="font-mono font-bold">{epic}</div>
                        <div className="text-[11px] text-[var(--text-secondary)]">
                          {inst ? `${inst.displayName} · ${inst.assetClass}` : 'Synced on next broker poll'}
                        </div>
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px]">
                        <span
                          className={
                            inst?.marketStatus === 'TRADEABLE' && inst?.accountEligibility === 'ELIGIBLE'
                              ? 'text-[var(--positive)]'
                              : 'text-[var(--warning)]'
                          }
                        >
                          {inst?.marketStatus ?? 'UNKNOWN'} / {inst?.accountEligibility ?? 'PENDING'}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-[11px]">
                        {q ? `${q.bid} / ${q.ask} · sp ${q.spread.toFixed(3)}` : 'Awaiting quote'}
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px]">
                        <span
                          className={
                            q?.quality === 'VALID'
                              ? 'text-[var(--positive)]'
                              : 'text-[var(--warning)]'
                          }
                        >
                          {q?.quality ?? 'UNAVAILABLE'}
                        </span>
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] font-bold">
                        <span
                          className={
                            isActiveForAuto
                              ? 'text-[var(--positive)]'
                              : 'text-[var(--warning)]'
                          }
                        >
                          {isActiveForAuto ? 'AUTHORIZED' : isPaused ? 'PAUSED' : 'UNIVERSE OFF'}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => toggleUniverseEpicPaused(epic)}
                            className="px-2 py-1 rounded border border-[var(--border-subtle)] text-[11px] font-semibold hover:border-[var(--accent-teal)]"
                          >
                            {isPaused ? 'Enable' : 'Pause'}
                          </button>
                          <button
                            type="button"
                            onClick={() => removeEpicFromUniverse(epic)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--negative)]/40 text-[11px] text-[var(--negative)] hover:bg-[var(--negative)]/10"
                          >
                            <Trash2 className="w-3 h-3" />
                            Remove
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {!sessionActive && (
        <div className="bg-[var(--bg-surface)] border border-[var(--warning)]/50 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div>
            <div className="font-semibold text-[var(--warning)]">
              Capital.com {env} Session Inactive
            </div>
            <div className="text-[var(--text-secondary)]">
              Authenticate your Capital.com {env} credentials in the API Vault so ATIE can ingest authentic live market candles and Bid/Ask quotes.
            </div>
          </div>
          <button
            type="button"
            onClick={() => setScreen('api_credentials')}
            className="px-3.5 py-2 rounded-md font-semibold bg-[var(--accent-gold)] text-[var(--accent-gold-fg)]"
          >
            Open API Vault
          </button>
        </div>
      )}

      {briefError && (
        <div className="bg-[var(--bg-surface)] border border-[var(--warning)]/50 rounded-lg p-3 text-xs text-[var(--warning)]">
          Gemini Executive Brief unavailable: {briefError}
        </div>
      )}

      {geminiBrief && (
        <div className="bg-[var(--bg-surface)] border border-[var(--accent-teal)]/40 rounded-lg p-4 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-display font-semibold text-[var(--accent-teal)]">
              <Sparkles className="w-4 h-4" />
              Executive Desk Brief ({activeEpic} · {resolution})
            </div>
            <button
              type="button"
              onClick={() => setGeminiBrief(null)}
              className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              Dismiss
            </button>
          </div>
          <div className="text-xs text-[var(--text-secondary)] whitespace-pre-wrap leading-relaxed">
            {geminiBrief}
          </div>
        </div>
      )}

      {!analysis ? (
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-10 text-center space-y-2">
          <div className="font-display text-sm font-semibold">
            Ready to Evaluate {activeEpic || 'Market'} Across All 9 Specialist Agents
          </div>
          <p className="text-xs text-[var(--text-muted)] max-w-xl mx-auto">
            Click "Run ATIE Analysis" above to classify the quantitative Market Regime, score the 12-Point Institutional Opportunity Checklist, verify adaptive strategy drift, and produce either an invalidated Trade Proposal or explicit NO_TRADE_WAIT discipline.
          </p>
        </div>
      ) : (
        <>
          {/* Top Row: Market Regime & Verdict / Trade Proposal */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Market Regime & Uncertainty Panel */}
            <div className="lg:col-span-5 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between pb-2 border-b border-[var(--border-subtle)]">
                <div className="font-display text-sm font-semibold">
                  Market Regime & Uncertainty
                </div>
                <span
                  className={`px-2.5 py-0.5 rounded border font-mono text-[11px] font-bold ${regimeColor(
                    analysis.regime
                  )}`}
                >
                  {analysis.regime} · {analysis.regimeConfidencePct}%
                </span>
              </div>

              <p className="text-xs text-[var(--text-secondary)]">{analysis.regimeRationale}</p>

              <div className="grid grid-cols-3 gap-2 text-xs font-mono tabular-nums">
                <div className="p-2 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                  <div className="text-[10px] text-[var(--text-muted)]">Primary / HTF</div>
                  <div className="font-semibold mt-0.5">
                    {analysis.multiTimeframeSummary.primaryBias} / {analysis.multiTimeframeSummary.higherTfTrend}
                  </div>
                </div>
                <div className="p-2 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                  <div className="text-[10px] text-[var(--text-muted)]">ADX / RSI</div>
                  <div className="font-semibold mt-0.5">
                    {analysis.multiTimeframeSummary.adxProxy} / {analysis.multiTimeframeSummary.rsi}
                  </div>
                </div>
                <div className="p-2 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                  <div className="text-[10px] text-[var(--text-muted)]">ATR% / Spread%</div>
                  <div className="font-semibold mt-0.5">
                    {analysis.multiTimeframeSummary.atrPct}% / {analysis.multiTimeframeSummary.spreadToAtrPct}%
                  </div>
                </div>
              </div>

              {analysis.uncertaintyNotes.length > 0 && (
                <div className="p-2.5 rounded bg-[var(--warning)]/10 border border-[var(--warning)]/30 space-y-1">
                  <div className="text-[11px] font-semibold text-[var(--warning)] flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Explicit Uncertainty & Limitations
                  </div>
                  <ul className="list-disc list-inside text-[11px] text-[var(--text-secondary)] space-y-0.5">
                    {analysis.uncertaintyNotes.map((u, idx) => (
                      <li key={idx}>{u}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="text-[11px] font-mono text-[var(--text-muted)] pt-1 border-t border-[var(--border-subtle)]/60">
                Provenance: {analysis.dataProvenance.join(' · ')}
              </div>
            </div>

            {/* Verdict & Risk-Gated Execution Card */}
            <div className="lg:col-span-7 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[var(--accent-teal)]" />
                  <h2 className="font-display text-sm font-semibold">
                    ATIE Decision Verdict ({analysis.epic})
                  </h2>
                </div>
                <span
                  className={`px-2.5 py-1 rounded font-mono text-xs font-bold ${
                    analysis.verdict === 'ACTIONABLE_PROPOSAL'
                      ? 'bg-[var(--positive)]/15 text-[var(--positive)] border border-[var(--positive)]/40'
                      : 'bg-[var(--warning)]/15 text-[var(--warning)] border border-[var(--warning)]/40'
                  }`}
                >
                  {analysis.verdict === 'ACTIONABLE_PROPOSAL' ? 'ACTIONABLE PROPOSAL' : 'NO TRADE — WAIT'}
                </span>
              </div>

              <p className="text-xs text-[var(--text-secondary)]">{analysis.verdictReason}</p>

              {analysis.proposal ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs font-mono tabular-nums">
                    <div className="p-2 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                      <div className="text-[10px] text-[var(--text-muted)]">Side</div>
                      <div
                        className={`font-bold mt-0.5 ${
                          analysis.proposal.direction === 'BUY'
                            ? 'text-[var(--positive)]'
                            : 'text-[var(--negative)]'
                        }`}
                      >
                        {analysis.proposal.direction}
                      </div>
                    </div>
                    <div className="p-2 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                      <div className="text-[10px] text-[var(--text-muted)]">Entry</div>
                      <div className="font-semibold mt-0.5">{analysis.proposal.entryPrice}</div>
                    </div>
                    <div className="p-2 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                      <div className="text-[10px] text-[var(--text-muted)]">Stop-Loss</div>
                      <div className="font-semibold mt-0.5 text-[var(--negative)]">
                        {analysis.proposal.stopLoss}
                      </div>
                    </div>
                    <div className="p-2 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                      <div className="text-[10px] text-[var(--text-muted)]">Take-Profit</div>
                      <div className="font-semibold mt-0.5 text-[var(--positive)]">
                        {analysis.proposal.takeProfit}
                      </div>
                    </div>
                    <div className="p-2 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                      <div className="text-[10px] text-[var(--text-muted)]">R:R / Net EV</div>
                      <div className="font-semibold mt-0.5">
                        {analysis.proposal.rewardRiskRatio}R / {analysis.proposal.expectedValueNetCostR}R
                      </div>
                    </div>
                    <div className="p-2 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                      <div className="text-[10px] text-[var(--text-muted)]">Suggested Size</div>
                      <div className="font-semibold mt-0.5">{analysis.proposal.suggestedSize}</div>
                    </div>
                  </div>

                  <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)] text-[11px] space-y-1">
                    <div className="font-semibold text-[var(--text-primary)]">
                      Trade Invalidation Conditions
                    </div>
                    <ul className="list-disc list-inside text-[var(--text-secondary)] space-y-0.5">
                      {analysis.proposal.invalidationConditions.map((cond, idx) => (
                        <li key={idx}>{cond}</li>
                      ))}
                    </ul>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={checkingPreflight}
                      onClick={runCentralPreflight}
                      className="px-4 py-2 text-xs font-semibold rounded-md border border-[var(--accent-teal)] text-[var(--accent-teal)] hover:bg-[var(--accent-teal)]/10 disabled:opacity-40"
                    >
                      {checkingPreflight ? 'Checking Risk Engine...' : '1. Run Central Risk Preflight'}
                    </button>
                    {preflight && preflight.decision === 'APPROVE' && (
                      <button
                        type="button"
                        onClick={confirmExecuteOrder}
                        className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-gold)] text-[var(--accent-gold-fg)]"
                      >
                        2. Confirm & Execute Approved Order
                      </button>
                    )}
                  </div>

                  {preflight && (
                    <div className="p-3 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)] space-y-2 text-xs">
                      <div className="flex items-center justify-between font-mono">
                        <span>
                          Central Risk Authority:{' '}
                          <strong
                            className={
                              preflight.decision === 'APPROVE'
                                ? 'text-[var(--positive)]'
                                : 'text-[var(--negative)]'
                            }
                          >
                            {preflight.decision}
                          </strong>
                        </span>
                        <span>
                          Eff. Leverage {preflight.effectiveLeverage ?? '—'}x · Margin $
                          {preflight.estimatedMargin.toFixed(2)} · Risk $
                          {preflight.worstCaseRiskCash.toFixed(2)} ({preflight.worstCaseRiskPct}%)
                        </span>
                      </div>
                      {preflight.reasons.length > 0 && (
                        <div className="text-[11px] text-[var(--negative)]">
                          {preflight.reasons.join(' · ')}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="p-4 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)] flex items-start gap-2.5 text-xs">
                  <ShieldAlert className="w-4 h-4 text-[var(--warning)] shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">Capital Preservation Discipline Active</div>
                    <div className="text-[var(--text-secondary)] mt-0.5">
                      ATIE does not force trades when edge, regime clarity, spread efficiency, or portfolio risk alignment fails the 12-point institutional threshold.
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 12-Point Institutional Opportunity Checklist */}
          <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold">
                12-Point Institutional Opportunity Checklist
              </h2>
              <span className="font-mono text-xs text-[var(--text-muted)]">
                {analysis.twelvePointChecklist.filter((c) => c.status === 'PASS').length}/12 Passed
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {analysis.twelvePointChecklist.map((chk) => (
                <div
                  key={chk.step}
                  className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)] text-xs flex items-start gap-2"
                >
                  {chk.status === 'PASS' ? (
                    <CheckCircle2 className="w-4 h-4 text-[var(--positive)] shrink-0 mt-0.5" />
                  ) : chk.status === 'WARN' ? (
                    <AlertTriangle className="w-4 h-4 text-[var(--warning)] shrink-0 mt-0.5" />
                  ) : (
                    <XCircle className="w-4 h-4 text-[var(--negative)] shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0">
                    <div className="font-semibold truncate">
                      {chk.step}. {chk.name}
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">{chk.detail}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* 9-Agent Distributed Architecture Grid */}
          <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold">
                9-Agent Distributed Intelligence Architecture
              </h2>
              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                Analysis {analysis.analysisId}
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {analysis.agentReports.map((rep) => (
                <div
                  key={rep.agent}
                  className="p-3 rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)] space-y-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-display font-semibold">{rep.agent}</span>
                    <span
                      className={`font-mono text-[11px] font-bold ${
                        rep.status === 'READY'
                          ? 'text-[var(--positive)]'
                          : rep.status === 'CAUTION'
                          ? 'text-[var(--warning)]'
                          : 'text-[var(--negative)]'
                      }`}
                    >
                      {rep.status} · {rep.confidencePct}%
                    </span>
                  </div>
                  <div className="font-medium text-[var(--text-primary)]">{rep.headline}</div>
                  <ul className="space-y-1 text-[11px] text-[var(--text-secondary)]">
                    {rep.findings.map((f, i) => (
                      <li key={i}>• {f}</li>
                    ))}
                  </ul>
                  <div className="text-[10px] font-mono text-[var(--text-muted)] pt-1 border-t border-[var(--border-subtle)]/50">
                    Sources: {rep.dataSources.join(', ')}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {/* Portfolio Supervision & Opportunity Rotation Intelligence (Section 9D) */}
      {snapshot.portfolioPositionAnalysis && (
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
            <div>
              <h2 className="font-display text-sm font-semibold">
                ATIE Active Position Supervision & Opportunity Rotation ({snapshot.portfolioPositionAnalysis.environment})
              </h2>
              <p className="text-[11px] text-[var(--text-secondary)]">
                {snapshot.portfolioPositionAnalysis.openCount} active position(s) evaluated · Unrealized{' '}
                {snapshot.portfolioPositionAnalysis.totalUnrealizedPnl >= 0 ? '+' : ''}
                ${snapshot.portfolioPositionAnalysis.totalUnrealizedPnl.toFixed(2)} · Realized Partial{' '}
                {snapshot.portfolioPositionAnalysis.totalRealizedPartialPnl >= 0 ? '+' : ''}
                ${snapshot.portfolioPositionAnalysis.totalRealizedPartialPnl.toFixed(2)}
              </p>
            </div>
            {snapshot.portfolioPositionAnalysis.topAlternative && (
              <div className="px-2.5 py-1 rounded bg-[var(--accent-teal)]/10 border border-[var(--accent-teal)]/40 font-mono text-[11px] text-[var(--accent-teal)]">
                Top Universe Alternative: {snapshot.portfolioPositionAnalysis.topAlternative.epic}{' '}
                {snapshot.portfolioPositionAnalysis.topAlternative.direction} (+
                {snapshot.portfolioPositionAnalysis.topAlternative.expectedNetReturnR}R net est.)
              </div>
            )}
          </div>
          {snapshot.portfolioPositionAnalysis.decisions.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
              {snapshot.portfolioPositionAnalysis.decisions.map((dec) => (
                <div
                  key={dec.positionId}
                  className="p-3 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)] space-y-1"
                >
                  <div className="flex items-center justify-between font-mono">
                    <span className="font-bold">
                      {dec.brokerEpic} · {dec.performance.currentRMultiple}R
                    </span>
                    <span className="font-semibold text-[var(--accent-gold)]">
                      {dec.action} ({dec.expectedValue.evHoldR >= 0 ? '+' : ''}
                      {dec.expectedValue.evHoldR}R est.)
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)]">{dec.rationale}</div>
                  <div className="text-[10px] font-mono text-[var(--text-muted)]">
                    Next: {dec.nextProtectiveAction}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ATIE Autonomous Decision & Execution Ledger */}
      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Zap className="w-4 h-4 text-[var(--accent-gold)]" />
            <h2 className="font-display text-sm font-semibold">
              ATIE Autonomous Decision & Execution Log
            </h2>
          </div>
          <span className="text-[11px] text-[var(--text-muted)] font-mono">
            {atieCfg.recentDecisions.length} recent cycle event(s)
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-[var(--text-muted)] border-b border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] text-left">
                <th className="py-2.5 px-3 font-medium">Time</th>
                <th className="py-2.5 px-3 font-medium">Env / Epic</th>
                <th className="py-2.5 px-3 font-medium">Regime</th>
                <th className="py-2.5 px-3 font-medium">Verdict</th>
                <th className="py-2.5 px-3 font-medium">Action / Status</th>
                <th className="py-2.5 px-3 font-medium">Risk & OMS Summary</th>
              </tr>
            </thead>
            <tbody>
              {atieCfg.recentDecisions.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-[var(--text-muted)]">
                    No autonomous ATIE evaluations recorded yet. Connect Capital.com session or click "Run Autonomous Cycle Now".
                  </td>
                </tr>
              ) : (
                atieCfg.recentDecisions.slice(0, 15).map((dec) => (
                  <tr key={dec.decisionId} className="border-b border-[var(--border-subtle)]/50">
                    <td className="py-2.5 px-3 font-mono text-[11px] whitespace-nowrap">
                      {new Date(dec.timestamp).toLocaleTimeString()}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-semibold whitespace-nowrap">
                      {dec.environment} · {dec.epic}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px]">{dec.regime}</td>
                    <td className="py-2.5 px-3 font-mono text-[11px]">
                      {dec.verdict === 'ACTIONABLE_PROPOSAL'
                        ? `${dec.direction} ${dec.size ?? ''}`
                        : 'NO_TRADE_WAIT'}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] font-bold">
                      <span
                        className={
                          dec.executionStatus === 'EXECUTED'
                            ? 'text-[var(--positive)]'
                            : dec.executionStatus === 'RISK_BLOCKED'
                            ? 'text-[var(--negative)]'
                            : 'text-[var(--warning)]'
                        }
                      >
                        {dec.executionStatus}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-[var(--text-secondary)]">{dec.summary}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Adaptive Strategy Drift & Health Monitoring */}
      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-[var(--accent-teal)]" />
            <h2 className="font-display text-sm font-semibold">
              Adaptive Strategy Drift & Performance Decay Monitor
            </h2>
          </div>
          <span className="text-[11px] text-[var(--text-muted)] font-mono">
            Rolling live trade & signal telemetry
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-[var(--text-muted)] border-b border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] text-left">
                <th className="py-2.5 px-3 font-medium">Strategy</th>
                <th className="py-2.5 px-3 font-medium">Drift Status</th>
                <th className="py-2.5 px-3 font-medium text-right">Rolling Win Rate</th>
                <th className="py-2.5 px-3 font-medium text-right">Expectancy (R)</th>
                <th className="py-2.5 px-3 font-medium text-right">Consec. Losses</th>
                <th className="py-2.5 px-3 font-medium">Diagnostic Note</th>
              </tr>
            </thead>
            <tbody>
              {(analysis?.strategyHealth ?? snapshot.strategyHealth ?? []).map((h) => (
                <tr key={h.strategyId} className="border-b border-[var(--border-subtle)]/50">
                  <td className="py-2.5 px-3 font-mono font-semibold">{h.strategyId}</td>
                  <td className="py-2.5 px-3 font-mono text-[11px] font-bold">
                    <span
                      className={
                        h.driftStatus === 'NOMINAL'
                          ? 'text-[var(--positive)]'
                          : h.driftStatus === 'WARNING'
                          ? 'text-[var(--warning)]'
                          : 'text-[var(--negative)]'
                      }
                    >
                      {h.driftStatus}
                    </span>
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {h.rollingWinRatePct}%
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {h.rollingExpectancyR}R
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {h.consecutiveLosses}
                  </td>
                  <td className="py-2.5 px-3 text-[var(--text-secondary)]">{h.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
