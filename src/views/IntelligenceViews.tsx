import React, { useState } from 'react';
import { Play, ShieldAlert, Zap } from 'lucide-react';
import { InfoTip, Tooltip } from '../components/Tooltip.tsx';
import { useTrading } from '../context/TradingContext.tsx';
import { api } from '../services/apiClient.ts';
import type { BacktestResult, CandleResolution } from '../types/trading.ts';

export function StrategiesView() {
  const { snapshot, runAction, setScreen } = useTrading();
  const [selectedId, setSelectedId] = useState('ATP-STRAT-BTC-MOMENTUM');
  const [paramDraft, setParamDraft] = useState<Record<string, string>>({});

  if (!snapshot) return null;

  const env = snapshot.activeEnvironment;
  const strat =
    snapshot.strategies.find((s) => s.strategyId === selectedId) ?? snapshot.strategies[0];
  const eligibilities = snapshot.strategyEligibilities.filter(
    (e) => e.strategyId === strat.strategyId
  );
  const isArmed = strat.armedEnvironments.includes(env);

  const saveParams = async () => {
    const next: Record<string, number> = {};
    for (const [k, v] of Object.entries(strat.parameters)) {
      next[k] = paramDraft[k] !== undefined ? Number(paramDraft[k]) : Number(v);
    }
    const res = await runAction(
      () => api.updateStrategyParams(strat.strategyId, next),
      `Saved ${strat.strategyId} parameters`
    );
    if (res) {
      setParamDraft({});
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold">Strategy Catalog & Compatibility</h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Immutable strategy versions, instrument compatibility gates, and {env} runtime arming.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setScreen('strategy_research')}
          className="px-3.5 py-2 text-xs font-semibold rounded-md bg-[var(--accent-gold)] text-[var(--accent-gold-fg)]"
        >
          Open Backtest Lab
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <div className="lg:col-span-5 space-y-3">
          {snapshot.strategies.map((s) => {
            const active = s.strategyId === strat.strategyId;
            const armed = s.armedEnvironments.includes(env);
            return (
              <div
                key={s.strategyId}
                onClick={() => {
                  setSelectedId(s.strategyId);
                  setParamDraft({});
                }}
                className={`cursor-pointer p-4 rounded-lg border transition-colors ${
                  active
                    ? 'bg-[var(--bg-surface-elevated)] border-[var(--accent-gold)]'
                    : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display font-semibold text-sm">{s.name}</span>
                  <div className="flex items-center gap-2 shrink-0">
                    {s.autoExecute && (
                      <span className="font-mono text-[10px] font-semibold text-[var(--accent-gold)]">
                        AUTO
                      </span>
                    )}
                    <span
                      className={`font-mono text-[11px] font-semibold ${
                        armed ? 'text-[var(--positive)]' : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {armed ? `ARMED · ${env}` : 'DISARMED'}
                    </span>
                  </div>
                </div>
                <div className="mt-1 text-xs font-mono text-[var(--accent-teal)]">
                  {s.strategyId} · v{s.version} · {s.assignedEpics.join(', ')} · {s.resolution}
                </div>
                <p className="mt-2 text-xs text-[var(--text-secondary)] line-clamp-2">
                  {s.hypothesis}
                </p>
              </div>
            );
          })}
        </div>

        <div className="lg:col-span-7 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="font-display text-base font-bold">{strat.name}</h2>
                <InfoTip
                  title="Arm vs Auto-Execute"
                  content="Armed scans live completed bars and alerts in Signals Center. Auto-Execute automatically sizes and submits every risk-approved signal through Capital.com."
                  dismissHint="Click Disarm or Auto-Execute Off anytime to pause automated trading."
                />
              </div>
              <div className="text-xs font-mono text-[var(--text-muted)]">
                {strat.strategyId} · v{strat.version} · Assigned: {strat.assignedEpics.join(', ')}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Tooltip
                title={strat.autoExecute ? 'Disable Auto-Execute' : 'Enable Auto-Execute'}
                content="Routes risk-approved signals for this strategy directly to Capital.com without manual confirmation."
                dismissHint="Click again anytime to switch back to signal-only alerts."
              >
                <button
                  type="button"
                  onClick={() =>
                    runAction(
                      () => api.toggleStrategyAutoExecute(strat.strategyId, !strat.autoExecute),
                      `${strat.autoExecute ? 'Disabled' : 'Enabled'} auto-execution for ${strat.strategyId}`
                    )
                  }
                  className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-md border ${
                    strat.autoExecute
                      ? 'border-[var(--accent-gold)] text-[var(--accent-gold)] bg-[var(--accent-gold)]/10'
                      : 'border-[var(--border-subtle)] text-[var(--text-secondary)] bg-[var(--bg-input)]'
                  }`}
                >
                  <Zap className="w-3.5 h-3.5" />
                  {strat.autoExecute ? 'Auto-Execute: ON' : 'Auto-Execute: OFF'}
                </button>
              </Tooltip>

              <Tooltip
                title={isArmed ? `Disarm in ${env}` : `Arm in ${env}`}
                content="Enables live bar scanning on Capital.com for the selected environment."
                dismissHint="Click Disarm anytime to stop generating signals."
              >
                <button
                  type="button"
                  onClick={() =>
                    runAction(
                      () => api.toggleStrategy(strat.strategyId, env),
                      `${isArmed ? 'Disarmed' : 'Armed'} ${strat.strategyId} in ${env}`
                    )
                  }
                  className={`px-3.5 py-2 text-xs font-semibold rounded-md border ${
                    isArmed
                      ? 'border-[var(--negative)] text-[var(--negative)] bg-[var(--negative)]/10'
                      : 'border-[var(--positive)] text-[var(--positive)] bg-[var(--positive)]/10'
                  }`}
                >
                  {isArmed ? `Disarm in ${env}` : `Arm in ${env}`}
                </button>
              </Tooltip>
            </div>
          </div>

          <p className="text-xs text-[var(--text-secondary)]">{strat.hypothesis}</p>

          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold">Strategy Parameters</span>
              <button
                type="button"
                onClick={saveParams}
                className="px-3 py-1 text-xs font-medium rounded bg-[var(--accent-gold)] text-[var(--accent-gold-fg)]"
              >
                Save Revision
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {Object.entries(strat.parameters).map(([k, v]) => (
                <div key={k}>
                  <label className="block text-[11px] font-mono text-[var(--text-muted)] mb-1">
                    {k}
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    value={paramDraft[k] ?? String(v)}
                    onChange={(e) => setParamDraft((p) => ({ ...p, [k]: e.target.value }))}
                    className="w-full px-2.5 py-1.5 text-xs font-mono rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]"
                  />
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="text-xs font-semibold mb-2">
              Instrument Compatibility Evaluation ({env})
            </div>
            <div className="max-h-56 overflow-y-auto border border-[var(--border-subtle)] rounded-md divide-y divide-[var(--border-subtle)]">
              {eligibilities.length === 0 ? (
                <div className="px-3 py-6 text-center text-xs text-[var(--text-muted)]">
                  Connect Capital.com API credentials in Vault to evaluate real instrument compatibility.
                </div>
              ) : (
                eligibilities.map((e) => (
                  <div key={e.instrumentId} className="flex items-center justify-between px-3 py-2 text-xs">
                    <div>
                      <span className="font-mono font-semibold">{e.brokerEpic}</span>
                      <span className="ml-2 text-[11px] text-[var(--text-muted)]">{e.reasons[0]}</span>
                    </div>
                    <span
                      className={`font-mono text-[11px] font-semibold ${
                        e.result === 'ELIGIBLE'
                          ? 'text-[var(--positive)]'
                          : e.result === 'UNKNOWN'
                          ? 'text-[var(--warning)]'
                          : 'text-[var(--negative)]'
                      }`}
                    >
                      {e.result}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function StrategyResearchView() {
  const { snapshot, notify, setScreen } = useTrading();
  const [strategyId, setStrategyId] = useState('ATP-STRAT-GOLD-TREND');
  const [epic, setEpic] = useState('');
  const [resolution, setResolution] = useState<CandleResolution>('MINUTE_15');
  const [capital, setCapital] = useState('25000');
  const [riskPct, setRiskPct] = useState('1.0');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<BacktestResult | null>(null);

  if (!snapshot) return null;

  const activeEpic =
    snapshot.instruments.some((i) => i.brokerEpic === epic)
      ? epic
      : snapshot.instruments[0]?.brokerEpic ?? '';

  const runTest = async () => {
    if (!activeEpic) {
      notify('WARNING', 'No instrument selected', 'Connect Capital.com API to load instruments.');
      return;
    }
    setRunning(true);
    try {
      const res = await api.runBacktest({
        strategyId,
        epic: activeEpic,
        resolution,
        initialCapital: Number(capital),
        riskPerTradePct: Number(riskPct),
      });
      setResult(res);
      notify('SUCCESS', `Backtest completed (${res.totalTrades} historical trades)`);
    } catch (err) {
      notify('ERROR', 'Backtest failed', err instanceof Error ? err.message : undefined);
    } finally {
      setRunning(false);
    }
  };

  // SVG Equity Curve geometry
  const curveSvg = () => {
    if (!result || result.equityCurve.length < 2) return null;
    const pts = result.equityCurve;
    const w = 720;
    const h = 180;
    const vals = pts.map((p) => p.equity);
    const min = Math.min(...vals) * 0.998;
    const max = Math.max(...vals) * 1.002;
    const span = Math.max(1, max - min);
    const poly = pts
      .map((p, i) => {
        const x = (i / (pts.length - 1)) * w;
        const y = h - 14 - ((p.equity - min) / span) * (h - 28);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
    const splitX = ((result.inSampleBars / result.barsTested) * w).toFixed(1);

    return (
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-44 bg-[var(--bg-input)] rounded border border-[var(--border-subtle)]">
        <line
          x1={splitX}
          y1="0"
          x2={splitX}
          y2={h}
          stroke="var(--accent-gold)"
          strokeDasharray="4 4"
          strokeWidth="1"
        />
        <polyline fill="none" stroke="var(--accent-teal)" strokeWidth="2" points={poly} />
      </svg>
    );
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-display text-xl font-bold">Strategy Research & Walk-Forward Backtesting</h1>
        <p className="text-xs text-[var(--text-secondary)]">
          Historical walk-forward analysis on authentic Capital.com bars using completed-bar semantics, real Bid/Ask spreads, slippage, and overnight financing.
        </p>
      </div>

      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
        <div className="lg:col-span-2">
          <label className="block text-xs text-[var(--text-secondary)] mb-1">Strategy</label>
          <select
            value={strategyId}
            onChange={(e) => setStrategyId(e.target.value)}
            className="w-full px-3 py-2 text-xs rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)]"
          >
            {snapshot.strategies.map((s) => (
              <option key={s.strategyId} value={s.strategyId}>
                {s.name} (v{s.version})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs text-[var(--text-secondary)] mb-1">Instrument</label>
          <select
            value={activeEpic}
            onChange={(e) => setEpic(e.target.value)}
            disabled={snapshot.instruments.length === 0}
            className="w-full px-3 py-2 text-xs font-mono rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)] disabled:opacity-50"
          >
            {snapshot.instruments.length === 0 ? (
              <option value="">Connect Capital.com API</option>
            ) : (
              snapshot.instruments.map((i) => (
                <option key={i.instrumentId} value={i.brokerEpic}>
                  {i.brokerEpic}
                </option>
              ))
            )}
          </select>
        </div>

        <div>
          <label className="block text-xs text-[var(--text-secondary)] mb-1">Timeframe</label>
          <select
            value={resolution}
            onChange={(e) => setResolution(e.target.value as CandleResolution)}
            className="w-full px-3 py-2 text-xs font-mono rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)]"
          >
            <option value="MINUTE_5">5m</option>
            <option value="MINUTE_15">15m</option>
            <option value="HOUR">1h</option>
            <option value="HOUR_4">4h</option>
            <option value="DAY">1D</option>
          </select>
        </div>

        <div>
          <label className="block text-xs text-[var(--text-secondary)] mb-1">Risk / Trade %</label>
          <input
            type="number"
            step="0.25"
            value={riskPct}
            onChange={(e) => setRiskPct(e.target.value)}
            className="w-full px-3 py-2 text-xs font-mono rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)]"
          />
        </div>

        <button
          type="button"
          onClick={runTest}
          disabled={running || !activeEpic}
          className="inline-flex items-center justify-center gap-1.5 py-2 px-4 text-xs font-semibold rounded-md bg-[var(--accent-gold)] text-[var(--accent-gold-fg)] disabled:opacity-40"
        >
          <Play className="w-3.5 h-3.5" />
          {running ? 'Testing...' : 'Run Backtest'}
        </button>
      </div>

      {snapshot.instruments.length === 0 && (
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 flex items-center justify-between gap-3 text-xs">
          <span className="text-[var(--text-secondary)]">
            Authenticate your Capital.com session in API Vault to backtest strategies on authentic historical price bars.
          </span>
          <button
            type="button"
            onClick={() => setScreen('api_credentials')}
            className="px-3.5 py-1.5 rounded-md font-semibold bg-[var(--accent-gold)] text-[var(--accent-gold-fg)] shrink-0"
          >
            Open API Vault
          </button>
        </div>
      )}

      {!result ? (
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-10 text-center text-xs text-[var(--text-muted)]">
          Select a strategy and synced Capital.com instrument above, then click Run Backtest to evaluate chronological in-sample / out-of-sample walk-forward metrics.
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              ['Final Capital (Hypothetical)', `$${result.finalCapital.toLocaleString()}`],
              ['Net Return', `${result.netReturnPct >= 0 ? '+' : ''}${result.netReturnPct}%`],
              ['Profit Factor', String(result.profitFactor)],
              ['Win Rate', `${result.winRatePct}% (${result.totalTrades})`],
              ['Max Drawdown', `${result.maxDrawdownPct}%`],
              ['Total Tx Costs', `$${(result.totalSpreadCost + result.totalSlippageCost + result.totalFinancingCost).toFixed(2)}`],
            ].map(([label, val]) => (
              <div key={label} className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-3">
                <div className="text-[11px] text-[var(--text-muted)]">{label}</div>
                <div className="mt-1 font-mono text-base font-bold tabular-nums">{val}</div>
              </div>
            ))}
          </div>

          <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-display font-semibold">
                Walk-Forward Equity Curve · {result.inSampleBars} In-Sample / {result.outOfSampleBars} Out-of-Sample Bars
              </span>
              <span className="font-mono text-[11px] text-[var(--accent-gold)]">
                Gold line marks In-Sample → Out-of-Sample boundary
              </span>
            </div>
            {curveSvg()}
          </div>

          <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--border-subtle)] font-display text-sm font-semibold">
              Historical Bar Trade Ledger ({result.trades.length} shown)
            </div>
            <div className="overflow-x-auto max-h-72">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-[var(--text-muted)] border-b border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] text-left">
                    <th className="py-2 px-3 font-medium">Split</th>
                    <th className="py-2 px-3 font-medium">Side</th>
                    <th className="py-2 px-3 font-medium text-right">Size</th>
                    <th className="py-2 px-3 font-medium text-right">Entry</th>
                    <th className="py-2 px-3 font-medium text-right">Exit</th>
                    <th className="py-2 px-3 font-medium text-right">Costs</th>
                    <th className="py-2 px-3 font-medium text-right">Net P&L</th>
                  </tr>
                </thead>
                <tbody>
                  {result.trades.map((t, idx) => (
                    <tr key={idx} className="border-b border-[var(--border-subtle)]/50">
                      <td className="py-2 px-3 font-mono text-[11px]">{t.split}</td>
                      <td className={`py-2 px-3 font-mono ${t.direction === 'BUY' ? 'text-[var(--positive)]' : 'text-[var(--negative)]'}`}>
                        {t.direction}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{t.size}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{t.entryPrice}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{t.exitPrice}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-[var(--text-muted)]">
                        ${(t.spreadAndSlippageCost + t.financingCost).toFixed(2)}
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-mono tabular-nums font-semibold ${
                          t.netPnl >= 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
                        }`}
                      >
                        {t.netPnl >= 0 ? '+' : ''}${t.netPnl.toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function SignalsCenterView() {
  const { snapshot, runAction } = useTrading();
  if (!snapshot) return null;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-display text-xl font-bold">Signals Center</h1>
        <p className="text-xs text-[var(--text-secondary)]">
          Algorithmic trade signals generated from completed bars with deterministic conflict detection.
        </p>
      </div>

      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
        {snapshot.signals.length === 0 ? (
          <div className="py-12 text-center text-xs text-[var(--text-muted)]">
            Armed strategies are scanning completed 15m candles. Signals will populate here as triggers fire.
          </div>
        ) : (
          <table className="w-full text-xs">
            <thead>
              <tr className="text-[var(--text-muted)] border-b border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] text-left">
                <th className="py-2.5 px-3 font-medium">Strategy</th>
                <th className="py-2.5 px-3 font-medium">Instrument</th>
                <th className="py-2.5 px-3 font-medium">Direction</th>
                <th className="py-2.5 px-3 font-medium text-right">Trigger / SL / TP</th>
                <th className="py-2.5 px-3 font-medium">Status</th>
                <th className="py-2.5 px-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.signals.map((sig) => (
                <tr key={sig.signalId} className="border-b border-[var(--border-subtle)]/50">
                  <td className="py-2.5 px-3">
                    <div className="font-mono font-semibold">{sig.strategyId}</div>
                    <div className="text-[11px] text-[var(--text-muted)]">{sig.rationale}</div>
                  </td>
                  <td className="py-2.5 px-3 font-semibold">{sig.brokerEpic}</td>
                  <td
                    className={`py-2.5 px-3 font-mono font-semibold ${
                      sig.direction === 'BUY' ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
                    }`}
                  >
                    {sig.direction}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                    {sig.triggerPrice} / {sig.suggestedStop} / {sig.suggestedTarget}
                  </td>
                  <td className="py-2.5 px-3 font-mono text-[11px]">{sig.status}</td>
                  <td className="py-2.5 px-3 text-right space-x-1.5 whitespace-nowrap">
                    {sig.status === 'ACTIVE' && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            runAction(() => api.executeSignal(sig.signalId), `Executed ${sig.brokerEpic} signal`)
                          }
                          className="px-2.5 py-1 rounded bg-[var(--accent-gold)] text-[var(--accent-gold-fg)] font-semibold"
                        >
                          Execute via Risk
                        </button>
                        <button
                          type="button"
                          onClick={() => runAction(() => api.dismissSignal(sig.signalId))}
                          className="px-2 py-1 rounded border border-[var(--border-subtle)]"
                        >
                          Dismiss
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export function RiskCenterView() {
  const { snapshot, setScreen, runAction } = useTrading();
  if (!snapshot) return null;

  const env = snapshot.activeEnvironment;
  const account = snapshot.accounts.find((a) => a.environment === env);
  const policy = snapshot.riskPolicy[env];
  const dailyLossPct =
    account && account.balance > 0
      ? Math.max(0, (-account.realizedPnlToday / account.balance) * 100)
      : 0;
  const drawdownPct =
    account && account.peakEquity > 0
      ? Math.max(0, ((account.peakEquity - account.equity) / account.peakEquity) * 100)
      : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold">Risk Management Center ({env})</h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Central Risk Authority state, exposure caps, and emergency kill controls.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setScreen('settings_risk')}
            className="px-3.5 py-2 text-xs font-medium rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
          >
            Edit Risk Policy
          </button>
          <button
            type="button"
            onClick={() =>
              runAction(
                () =>
                  api.triggerEmergency({
                    action: snapshot.emergency.globalNewEntriesBlocked ? 'RESUME_ALL' : 'SUSPEND_ALL',
                  }),
                snapshot.emergency.globalNewEntriesBlocked ? 'Resumed new entries' : 'Suspended all new entries'
              )
            }
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-[var(--negative)] text-white"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            {snapshot.emergency.globalNewEntriesBlocked ? 'Resume Entries' : 'Suspend New Entries'}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4">
          <div className="text-xs text-[var(--text-secondary)]">Max Risk / Trade</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums">{policy.maxRiskPerTradePct}%</div>
          <div className="text-[11px] text-[var(--text-muted)] mt-1">Policy Rev {policy.revision}</div>
        </div>
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4">
          <div className="text-xs text-[var(--text-secondary)]">Daily Loss vs Cap</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums">
            {dailyLossPct.toFixed(2)}% / {policy.dailyLossCapPct}%
          </div>
        </div>
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4">
          <div className="text-xs text-[var(--text-secondary)]">Drawdown vs Limit</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums">
            {drawdownPct.toFixed(2)}% / {policy.maxDrawdownPct}%
          </div>
        </div>
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4">
          <div className="text-xs text-[var(--text-secondary)]">New Entries Status</div>
          <div
            className={`mt-1 font-mono text-xl font-bold ${
              snapshot.emergency.globalNewEntriesBlocked ? 'text-[var(--negative)]' : 'text-[var(--positive)]'
            }`}
          >
            {snapshot.emergency.globalNewEntriesBlocked ? 'BLOCKED' : 'PERMITTED'}
          </div>
        </div>
      </div>
    </div>
  );
}

export function CalendarNewsView() {
  const { snapshot } = useTrading();
  if (!snapshot) return null;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-display text-xl font-bold">Economic Calendar & Event Risk</h1>
        <p className="text-xs text-[var(--text-secondary)]">
          Scheduled macro & EIA releases with explicit provenance. Consensus is never fabricated when unlicensed.
        </p>
      </div>

      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-[var(--text-muted)] border-b border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] text-left">
              <th className="py-2.5 px-4 font-medium">Scheduled (UTC)</th>
              <th className="py-2.5 px-4 font-medium">Currency</th>
              <th className="py-2.5 px-4 font-medium">Event</th>
              <th className="py-2.5 px-4 font-medium">Impact</th>
              <th className="py-2.5 px-4 font-medium text-right">Previous</th>
              <th className="py-2.5 px-4 font-medium text-right">Actual</th>
              <th className="py-2.5 px-4 font-medium">Affected Epics</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.economicCalendar.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-10 px-4 text-center text-[var(--text-muted)]">
                  No licensed macro calendar feed configured. Capital.com does not expose an economic calendar API, and synthetic calendar events are disabled.
                </td>
              </tr>
            ) : (
              snapshot.economicCalendar.map((ev) => (
                <tr key={ev.eventId} className="border-b border-[var(--border-subtle)]/50">
                  <td className="py-2.5 px-4 font-mono tabular-nums">
                    {new Date(ev.scheduledAt).toUTCString().slice(5, 22)}
                  </td>
                  <td className="py-2.5 px-4 font-mono font-semibold">{ev.currency}</td>
                  <td className="py-2.5 px-4 font-medium">{ev.title}</td>
                  <td
                    className={`py-2.5 px-4 font-mono font-semibold ${
                      ev.impact === 'HIGH' ? 'text-[var(--negative)]' : 'text-[var(--warning)]'
                    }`}
                  >
                    {ev.impact}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums">{ev.previous}</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                    {ev.actual ?? 'Not released'}
                  </td>
                  <td className="py-2.5 px-4 font-mono text-[11px] text-[var(--accent-teal)]">
                    {ev.affectedEpics.join(', ')}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
