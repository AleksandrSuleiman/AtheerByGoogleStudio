import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Brain,
  CheckCircle2,
  Cpu,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { InfoTip } from '../components/Tooltip.tsx';
import { useTrading } from '../context/TradingContext.tsx';
import { api } from '../services/apiClient.ts';
import type {
  AtieAnalysisSnapshot,
  CandleResolution,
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

  if (!snapshot) return null;

  const env = snapshot.activeEnvironment;
  const sessionActive = snapshot.vaultStatus[env].sessionActive;
  const activeEpic = snapshot.instruments.some((i) => i.brokerEpic === selectedEpic)
    ? selectedEpic
    : snapshot.instruments[0]?.brokerEpic ?? '';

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
