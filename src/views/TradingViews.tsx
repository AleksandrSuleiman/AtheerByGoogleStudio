import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { InfoTip, Tooltip } from '../components/Tooltip.tsx';
import { useTrading } from '../context/TradingContext.tsx';
import { api } from '../services/apiClient.ts';
import type {
  OrderDirection,
  OrderType,
  RiskPreflightResult,
} from '../types/trading.ts';
import { computeOrderPreview, stepDecimals } from '../utils/sizing.ts';

type SizingInputMode = 'UNITS' | 'MARGIN' | 'RISK' | 'NOTIONAL';

export function OrderEntryView() {
  const {
    snapshot,
    selectedEpic,
    setSelectedEpic,
    setCommandPaletteOpen,
    refreshSnapshot,
    runAction,
    setScreen,
    notify,
  } = useTrading();
  const [direction, setDirection] = useState<OrderDirection>('BUY');
  const [orderType, setOrderType] = useState<OrderType>('MARKET');
  const [size, setSize] = useState<string>(String(snapshot?.tradingDefaults?.defaultQuantity ?? 0.1));
  const [sizingMode, setSizingMode] = useState<SizingInputMode>('UNITS');
  const [sizingAmount, setSizingAmount] = useState<string>('50');
  const [limitPrice, setLimitPrice] = useState<string>('');
  const [stopLoss, setStopLoss] = useState<string>('');
  const [takeProfit, setTakeProfit] = useState<string>('');
  const [preflight, setPreflight] = useState<RiskPreflightResult | null>(null);
  const [checking, setChecking] = useState(false);
  const lastSyncedKeyRef = useRef<string>('');
  const fetchedDetailsRef = useRef<Set<string>>(new Set());

  const env = snapshot?.activeEnvironment ?? 'DEMO';
  const account = snapshot?.accounts.find((a) => a.environment === env);
  const subAccounts = account?.subAccounts ?? [];
  const [targetAccountId, setTargetAccountId] = useState<string>(account?.accountId ?? '');

  useEffect(() => {
    if (!account) return;
    const stillValid = subAccounts.some((s) => s.accountId === targetAccountId);
    if (!targetAccountId || !stillValid) {
      setTargetAccountId(account.accountId);
    }
  }, [env, account?.accountId, subAccounts, targetAccountId, account]);

  const effectiveAccount = useMemo(() => {
    if (!account) return undefined;
    const sub = subAccounts.find((s) => s.accountId === targetAccountId);
    if (!sub || sub.accountId === account.accountId) return account;
    const equity = sub.equity ?? Number((sub.balance + sub.profitLoss).toFixed(2));
    return {
      ...account,
      accountId: sub.accountId,
      accountName: sub.accountName,
      currency: sub.currency,
      balance: sub.balance,
      equity,
      availableMargin: sub.available,
      usedMargin: sub.usedMargin ?? Math.max(0, Number((equity - sub.available).toFixed(2))),
      unrealizedPnl: sub.profitLoss,
    };
  }, [account, subAccounts, targetAccountId]);

  const inst = snapshot?.instruments.find((i) => i.brokerEpic === selectedEpic);
  const quote = snapshot?.quotes[selectedEpic];
  const sessionActive = Boolean(snapshot?.vaultStatus[env]?.sessionActive);

  // Hydrate authentic Capital.com dealing bounds (minDealSize e.g. 0.0001 BTC, leverageMax, quoteCurrency)
  useEffect(() => {
    if (!sessionActive || !inst) return;
    const key = `${env}:${inst.brokerEpic}`;
    if (
      (inst.eligibilityReason || '').includes('Verified dealing rules') ||
      fetchedDetailsRef.current.has(key)
    ) {
      return;
    }
    fetchedDetailsRef.current.add(key);
    void api
      .getInstrumentDetails(inst.brokerEpic)
      .then(() => refreshSnapshot())
      .catch(() => {});
  }, [env, inst, sessionActive, refreshSnapshot]);

  // Auto-populate safe Stop-Loss & Take-Profit suggestions when switching instrument or direction
  useEffect(() => {
    const targetKey = `${selectedEpic}:${direction}`;
    if (!quote) {
      if (lastSyncedKeyRef.current !== `${targetKey}:empty`) {
        lastSyncedKeyRef.current = `${targetKey}:empty`;
        setLimitPrice('');
        setStopLoss('');
        setTakeProfit('');
        setPreflight(null);
      }
      return;
    }
    const populatedKey = `${targetKey}:ready`;
    if (lastSyncedKeyRef.current === populatedKey) return;
    lastSyncedKeyRef.current = populatedKey;
    const entry = direction === 'BUY' ? quote.ask : quote.bid;
    const dist = entry * 0.006;
    const abs = Math.abs(entry);
    const decimals = abs < 0.05 ? 7 : abs < 5 ? 4 : abs < 200 ? 2 : 1;
    setLimitPrice(entry.toFixed(decimals));
    setStopLoss((direction === 'BUY' ? entry - dist : entry + dist).toFixed(decimals));
    setTakeProfit((direction === 'BUY' ? entry + dist * 2 : entry - dist * 2).toFixed(decimals));
    setPreflight(null);
  }, [selectedEpic, direction, quote]);

  const preview = useMemo(() => {
    if (!inst || !effectiveAccount || !snapshot) return null;
    return computeOrderPreview({
      inst,
      quote,
      direction,
      orderType,
      limitPrice: limitPrice ? Number(limitPrice) : undefined,
      stopLoss: stopLoss ? Number(stopLoss) : undefined,
      size: Number(size),
      accountCurrency: effectiveAccount.currency,
      equity: effectiveAccount.equity,
      leverageCfg: snapshot.leverageMargin,
      quotes: snapshot.quotes,
    });
  }, [inst, effectiveAccount, snapshot, quote, direction, orderType, limitPrice, stopLoss, size]);

  // Align order size safely to the selected instrument's dealing bounds when switching instruments
  useEffect(() => {
    if (!inst) return;
    const minSz = inst.spec.minDealSize || 0.01;
    const step = inst.spec.sizeIncrement || minSz;
    const current = Number(size);
    const stepDec = stepDecimals(step);
    const safeDefault = Number(Math.max(minSz, step).toFixed(stepDec));
    const estMargin = preview ? preview.requiredMargin : 0;
    if (
      !Number.isFinite(current) ||
      current < minSz ||
      current > inst.spec.maxDealSize ||
      (quote && estMargin > Math.max(50, (effectiveAccount?.equity ?? 1000) * 0.5))
    ) {
      setSize(String(safeDefault));
      setSizingMode('UNITS');
      setPreflight(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEpic, inst?.instrumentId, inst?.spec.minDealSize, inst?.spec.sizeIncrement]);

  // Recalculate Units dynamically whenever user types in Margin / Risk / Notional mode
  const applySizingModeAmount = (mode: SizingInputMode, rawVal: string) => {
    setSizingAmount(rawVal);
    setPreflight(null);
    if (!preview || !inst) return;
    const amt = Number(rawVal);
    if (!Number.isFinite(amt) || amt <= 0) return;
    let computed = 0;
    if (mode === 'MARGIN') computed = preview.unitsFromMargin(amt);
    else if (mode === 'RISK') computed = preview.unitsFromRiskCash(amt);
    else if (mode === 'NOTIONAL') computed = preview.unitsFromNotional(amt);
    if (computed > 0) {
      setSize(String(Math.max(inst.spec.minDealSize, computed)));
    }
  };

  if (!snapshot || !account || !effectiveAccount) return null;

  if (!inst) {
    return (
      <div className="space-y-4">
        <div>
          <h1 className="font-display text-xl font-bold">Order Proposal & Risk Preflight Ticket</h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Both Demo and Live order routing require an authenticated Capital.com broker session and synced instruments.
          </p>
        </div>
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-8 text-center space-y-3">
          <div className="font-display text-base font-semibold">
            No Capital.com Instruments Available ({env})
          </div>
          <p className="text-xs text-[var(--text-secondary)] max-w-lg mx-auto">
            Authenticate your Capital.com {env} credentials in the API Credentials Vault to sync real instruments, live Bid/Ask quotes, and route real buy/sell orders.
          </p>
          <div className="flex items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => setScreen('api_credentials')}
              className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-gold)] text-[var(--accent-gold-fg)]"
            >
              Open API Vault
            </button>
            <button
              type="button"
              onClick={() => runAction(() => api.syncInstruments(), 'Synced Capital.com CFDs')}
              className="px-4 py-2 text-xs font-medium rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)]"
            >
              Sync Capital.com CFDs
            </button>
          </div>
        </div>
      </div>
    );
  }

  const runPreflight = async () => {
    setChecking(true);
    try {
      const res = await api.evaluateRisk({
        environment: env,
        accountId: effectiveAccount.accountId,
        instrumentId: inst.instrumentId,
        origin: 'MANUAL',
        direction,
        orderType,
        requestedSize: Number(size),
        limitOrStopPrice: orderType === 'MARKET' ? undefined : Number(limitPrice),
        stopLoss: stopLoss ? Number(stopLoss) : undefined,
        takeProfit: takeProfit ? Number(takeProfit) : undefined,
      });
      setPreflight(res);
    } catch (err) {
      setPreflight(null);
      notify(
        'ERROR',
        'Risk preflight failed',
        err instanceof Error ? err.message : 'Unable to evaluate Central Risk Authority.'
      );
    } finally {
      setChecking(false);
    }
  };

  const handleSubmit = async () => {
    if (!preflight?.approvalId) return;
    const res = await runAction(
      () => api.submitOrder(preflight.approvalId!),
      `Submitted ${direction} ${size} ${inst.brokerEpic}`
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
            <h1 className="font-display text-xl font-bold">Order Proposal & Risk Preflight Ticket</h1>
            <InfoTip
              title="Two-Step Protected Order Entry"
              content="1. Run Risk Preflight checks real Capital.com dealing rules, margin reserve, and max risk per trade. 2. Confirm & Submit routes the approved order once."
              dismissHint="Switch instrument or reset values anytime before clicking Confirm & Submit."
            />
          </div>
          <p className="text-xs text-[var(--text-secondary)]">
            Every manual order passes Central Risk Authority validation before OMS broker submission.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {subAccounts.length > 1 && (
            <select
              aria-label="Order Target Sub-Account"
              value={effectiveAccount.accountId}
              onChange={(e) => {
                setTargetAccountId(e.target.value);
                setPreflight(null);
              }}
              className="px-3 py-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs font-mono"
            >
              {subAccounts.map((sa) => (
                <option key={sa.accountId} value={sa.accountId}>
                  Route to: {sa.accountName} (${(sa.equity ?? sa.balance).toFixed(2)} {sa.currency})
                </option>
              ))}
            </select>
          )}
          <div
            className={`px-3 py-1.5 rounded-md border text-xs font-mono font-semibold ${
              env === 'LIVE'
                ? account.liveArmed
                  ? 'border-[var(--live-crimson)] text-[var(--live-crimson)] bg-[var(--live-crimson)]/10'
                  : 'border-[var(--warning)] text-[var(--warning)] bg-[var(--warning)]/10'
                : 'border-[var(--demo-blue)] text-[var(--demo-blue)] bg-[var(--demo-blue)]/10'
            }`}
          >
            {env} · {effectiveAccount.accountName} · Equity ${effectiveAccount.equity.toFixed(2)}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Order Proposal Form */}
        <div className="lg:col-span-6 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  Instrument (Spec {inst.spec.specVersion})
                </label>
                <button
                  type="button"
                  onClick={() => setCommandPaletteOpen(true)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent-teal)] hover:underline"
                >
                  <Search className="w-3 h-3" />
                  Search All CFDs
                </button>
              </div>
              <select
                value={selectedEpic}
                onChange={(e) => {
                  setSelectedEpic(e.target.value);
                  setPreflight(null);
                }}
                className="w-full px-3 py-2 text-xs font-mono rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)]"
              >
                {snapshot.instruments.map((i) => (
                  <option key={i.instrumentId} value={i.brokerEpic}>
                    {i.brokerEpic} — {i.displayName} ({i.spec.leverageMax}:1)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Order Type
              </label>
              <div className="grid grid-cols-3 gap-1 p-1 rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                {(['MARKET', 'LIMIT', 'STOP'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => {
                      setOrderType(t);
                      setPreflight(null);
                    }}
                    className={`py-1.5 text-xs font-mono rounded ${
                      orderType === t
                        ? 'bg-[var(--bg-surface)] text-[var(--accent-gold)] font-semibold'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => {
                setDirection('SELL');
                setPreflight(null);
              }}
              className={`p-3 rounded-md border text-left transition-colors ${
                direction === 'SELL'
                  ? 'border-[var(--negative)] bg-[var(--negative)]/10'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-input)]'
              }`}
            >
              <div className="text-[11px] font-mono text-[var(--text-muted)]">SELL (Bid)</div>
              <div className="text-lg font-mono font-bold tabular-nums text-[var(--negative)]">
                {quote?.bid ?? '—'}
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                setDirection('BUY');
                setPreflight(null);
              }}
              className={`p-3 rounded-md border text-left transition-colors ${
                direction === 'BUY'
                  ? 'border-[var(--positive)] bg-[var(--positive)]/10'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-input)]'
              }`}
            >
              <div className="text-[11px] font-mono text-[var(--text-muted)]">BUY (Ask)</div>
              <div className="text-lg font-mono font-bold tabular-nums text-[var(--positive)]">
                {quote?.ask ?? '—'}
              </div>
            </button>
          </div>

          {/* Capital.com Trade Size & Margin Calculator */}
          <div className="space-y-2.5 p-3 rounded-md bg-[var(--bg-surface-elevated)] border border-[var(--border-subtle)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                Capital.com Size Mode (Step {inst.spec.sizeIncrement} · Min {inst.spec.minDealSize})
              </span>
              <div className="flex items-center gap-1 bg-[var(--bg-input)] p-0.5 rounded border border-[var(--border-subtle)]">
                {(
                  [
                    { id: 'UNITS', label: 'Units' },
                    { id: 'MARGIN', label: 'Margin $' },
                    { id: 'RISK', label: 'Risk $' },
                    { id: 'NOTIONAL', label: 'Notional $' },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setSizingMode(m.id);
                      if (m.id === 'MARGIN' && preview) {
                        setSizingAmount(preview.requiredMargin.toFixed(2));
                      } else if (m.id === 'RISK' && preview) {
                        setSizingAmount(Math.max(1, preview.worstCaseRiskCash).toFixed(2));
                      } else if (m.id === 'NOTIONAL' && preview) {
                        setSizingAmount(preview.notional.toFixed(2));
                      }
                    }}
                    className={`px-2 py-0.5 text-[11px] font-mono rounded whitespace-nowrap ${
                      sizingMode === m.id
                        ? 'bg-[var(--bg-surface)] text-[var(--accent-gold)] font-semibold'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {sizingMode === 'UNITS' ? (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">
                      Quantity (Units)
                    </label>
                    <div className="flex items-center gap-1 text-[10px] font-mono">
                      <button
                        type="button"
                        onClick={() => {
                          setSize(String(inst.spec.minDealSize));
                          setPreflight(null);
                        }}
                        className="px-1.5 py-0.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)] hover:border-[var(--accent-teal)]"
                      >
                        Min
                      </button>
                      {preview && preview.stopDist > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            const rUnits = preview.unitsFromRiskCash(account.equity * 0.005);
                            setSize(String(Math.max(inst.spec.minDealSize, rUnits)));
                            setPreflight(null);
                          }}
                          className="px-1.5 py-0.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)] hover:border-[var(--accent-teal)]"
                        >
                          0.5% Risk
                        </button>
                      )}
                      {preview && preview.stopDist > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            const rUnits = preview.unitsFromRiskCash(account.equity * 0.01);
                            setSize(String(Math.max(inst.spec.minDealSize, rUnits)));
                            setPreflight(null);
                          }}
                          className="px-1.5 py-0.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)] hover:border-[var(--accent-teal)]"
                        >
                          1% Risk
                        </button>
                      )}
                    </div>
                  </div>
                  <input
                    type="number"
                    step={inst.spec.sizeIncrement}
                    min={inst.spec.minDealSize}
                    value={size}
                    onChange={(e) => {
                      setSize(e.target.value);
                      setPreflight(null);
                    }}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent-gold)]"
                  />
                </div>
              ) : (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-medium text-[var(--text-secondary)]">
                      Target {sizingMode === 'MARGIN' ? 'Margin' : sizingMode === 'RISK' ? 'Stop-Loss Risk' : 'Notional'} ({account.currency})
                    </label>
                    <span className="text-[11px] font-mono text-[var(--accent-teal)]">
                      → {size} units
                    </span>
                  </div>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={sizingAmount}
                    onChange={(e) => applySizingModeAmount(sizingMode, e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent-gold)]"
                  />
                </div>
              )}

              {orderType !== 'MARKET' ? (
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    Trigger Level ({orderType})
                  </label>
                  <input
                    type="number"
                    step={inst.spec.tickSize}
                    value={limitPrice}
                    onChange={(e) => {
                      setLimitPrice(e.target.value);
                      setPreflight(null);
                    }}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)] outline-none"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    Quote Provenance &amp; Volume
                  </label>
                  <div className="px-3 py-2 text-xs font-mono rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                    {quote?.source ?? '—'} · Spread {quote?.spread ?? '—'} · Quote {inst.quoteCurrency}
                    {quote?.lastTradedVolume != null ? ` · Vol ${quote.lastTradedVolume}` : ''}
                  </div>
                </div>
              )}
            </div>

            {preview && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 text-[11px] font-mono tabular-nums">
                <div className="px-2.5 py-1.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                  <div className="text-[10px] text-[var(--text-muted)]">Leverage</div>
                  <div className="font-semibold text-[var(--accent-teal)]">
                    {preview.leverage.effectiveLeverage}:1{' '}
                    <span className="text-[var(--text-muted)] font-normal">
                      (Max {preview.leverage.brokerLeverageMax}:1)
                    </span>
                  </div>
                </div>
                <div className="px-2.5 py-1.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                  <div className="text-[10px] text-[var(--text-muted)]">Est. Margin</div>
                  <div className="font-semibold">
                    ${preview.requiredMargin.toFixed(2)}{' '}
                    <span className="text-[var(--text-muted)] font-normal">
                      ({(preview.leverage.effectiveMarginFactor * 100).toFixed(2)}%)
                    </span>
                  </div>
                </div>
                <div className="px-2.5 py-1.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                  <div className="text-[10px] text-[var(--text-muted)]">Notional ({account.currency})</div>
                  <div className="font-semibold">${preview.notional.toFixed(2)}</div>
                </div>
                <div className="px-2.5 py-1.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                  <div className="text-[10px] text-[var(--text-muted)]">
                    {preview.fxRate !== 1 ? `SL Risk · FX ${preview.fxRate.toFixed(4)}` : 'Est. SL Risk'}
                  </div>
                  <div className="font-semibold">
                    ${preview.worstCaseRiskCash.toFixed(2)} ({preview.worstCaseRiskPct.toFixed(2)}%)
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Stop-Loss (Required by Risk Policy)
              </label>
              <input
                type="number"
                step={inst.spec.tickSize}
                value={stopLoss}
                onChange={(e) => {
                  setStopLoss(e.target.value);
                  setPreflight(null);
                }}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)] outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Take-Profit (Optional)
              </label>
              <input
                type="number"
                step={inst.spec.tickSize}
                value={takeProfit}
                onChange={(e) => {
                  setTakeProfit(e.target.value);
                  setPreflight(null);
                }}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)] outline-none"
              />
            </div>
          </div>

          <div className="pt-2 flex items-center gap-3">
            <Tooltip
              className="flex-1"
              title="Run Risk Preflight"
              content="Validates margin, drawdown, exposure, and stop distance, issuing a 45-second single-use Risk Approval Token."
            >
              <button
                type="button"
                onClick={runPreflight}
                disabled={checking}
                className="w-full py-2.5 px-4 text-xs font-semibold rounded-md border border-[var(--accent-teal)] text-[var(--accent-teal)] hover:bg-[var(--accent-teal)]/10"
              >
                {checking ? 'Evaluating Risk Authority...' : '1. Run Risk Preflight'}
              </button>
            </Tooltip>
            <Tooltip
              className="flex-1"
              title="Confirm & Submit Order"
              content="Sends the risk-approved order once to Capital.com with duplicate-submission protection."
            >
              <button
                type="button"
                disabled={!preflight || preflight.decision !== 'APPROVE'}
                onClick={handleSubmit}
                className="w-full py-2.5 px-4 text-xs font-semibold rounded-md bg-[var(--accent-gold)] text-[var(--accent-gold-fg)] disabled:opacity-40"
              >
                2. Confirm & Submit Order
              </button>
            </Tooltip>
          </div>
        </div>

        {/* Right: Central Risk Preflight & Impact Breakdown */}
        <div className="lg:col-span-6 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-[var(--border-subtle)]">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[var(--accent-teal)]" />
              <h2 className="font-display text-sm font-semibold">Preflight & Exposure Impact</h2>
            </div>
            <span
              className={`font-mono text-xs font-bold ${
                !preflight
                  ? 'text-[var(--text-muted)]'
                  : preflight.decision === 'APPROVE'
                  ? 'text-[var(--positive)]'
                  : 'text-[var(--negative)]'
              }`}
            >
              {preflight ? preflight.decision : 'PREFLIGHT REQUIRED'}
            </span>
          </div>

          {!preflight ? (
            <div className="py-10 text-center text-xs text-[var(--text-muted)]">
              Click "Run Risk Preflight" to compute margin impact, worst-case stop risk, and obtain a time-limited Risk Approval Token.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs font-mono tabular-nums">
                <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                  <div className="text-[11px] text-[var(--text-muted)]">Executable Price</div>
                  <div className="font-semibold mt-0.5">{preflight.executablePrice}</div>
                </div>
                <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Policy Margin {preflight.brokerEstimatedMargin !== undefined ? `(Broker $${preflight.brokerEstimatedMargin.toFixed(2)})` : ''}
                  </div>
                  <div className="font-semibold mt-0.5">${preflight.estimatedMargin.toFixed(2)}</div>
                </div>
                <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                  <div className="text-[11px] text-[var(--text-muted)]">Effective / Broker Max Lev</div>
                  <div className="font-semibold mt-0.5 text-[var(--accent-teal)]">
                    {preflight.effectiveLeverage ?? '—'}:1 / {preflight.brokerLeverageMax ?? inst.spec.leverageMax}:1
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Estimated Notional{preflight.quoteToAccountRate && preflight.quoteToAccountRate !== 1 ? ` (FX ${preflight.quoteToAccountRate.toFixed(4)})` : ''}
                  </div>
                  <div className="font-semibold mt-0.5">${preflight.estimatedNotional.toFixed(2)}</div>
                </div>
                <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                  <div className="text-[11px] text-[var(--text-muted)]">Worst-Case Risk</div>
                  <div className="font-semibold mt-0.5">
                    ${preflight.worstCaseRiskCash.toFixed(2)} ({preflight.worstCaseRiskPct}%)
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                  <div className="text-[11px] text-[var(--text-muted)]">Est. Spread Cost</div>
                  <div className="font-semibold mt-0.5">${preflight.estimatedSpreadCost.toFixed(2)}</div>
                </div>
              </div>

              {preflight.recommendedSize !== Number(size) && preflight.recommendedSize > 0 && (
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)] text-xs">
                  <span>
                    Risk-bounded recommended size:{' '}
                    <strong className="font-mono">{preflight.recommendedSize}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setSize(String(preflight.recommendedSize));
                      setPreflight(null);
                    }}
                    className="px-2.5 py-1 rounded bg-[var(--accent-teal)] text-[var(--accent-gold-fg)] font-semibold"
                  >
                    Apply Size
                  </button>
                </div>
              )}

              <div className="space-y-1.5 max-h-72 overflow-y-auto">
                {preflight.checks.map((c) => (
                  <div
                    key={c.code}
                    className="flex items-start justify-between gap-3 p-2 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)] text-xs"
                  >
                    <div className="flex items-start gap-2">
                      {c.status === 'PASS' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-[var(--positive)] mt-0.5 shrink-0" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 text-[var(--negative)] mt-0.5 shrink-0" />
                      )}
                      <div>
                        <div className="font-medium">{c.label}</div>
                        <div className="text-[11px] text-[var(--text-secondary)]">{c.detail}</div>
                      </div>
                    </div>
                    <span
                      className={`font-mono text-[11px] font-semibold ${
                        c.status === 'PASS' ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
                      }`}
                    >
                      {c.status}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function OrdersExecutionView() {
  const { snapshot, runAction, setScreen } = useTrading();
  const [subFilter, setSubFilter] = useState<string>('ALL');
  if (!snapshot) return null;

  const env = snapshot.activeEnvironment;
  const activeAcc = snapshot.accounts.find((a) => a.environment === env);
  const subAccounts = activeAcc?.subAccounts ?? [];
  const subNameMap = new Map(
    snapshot.accounts.flatMap((a) => [
      [a.accountId, a.accountName] as const,
      ...(a.subAccounts ?? []).map((sa) => [sa.accountId, sa.accountName] as const),
    ])
  );
  const visibleOrders =
    subFilter === 'ALL'
      ? snapshot.orders
      : snapshot.orders.filter((o) => o.accountId === subFilter);
  const hasUnknown = snapshot.orders.some((o) => o.state === 'UNKNOWN');

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold">Orders & Execution Lifecycle</h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Broker-confirmed OMS states across primary and all linked Capital.com sub-accounts.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {subAccounts.length > 1 && (
            <select
              value={subFilter}
              onChange={(e) => setSubFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
            >
              <option value="ALL">All Sub-Accounts ({snapshot.orders.length})</option>
              {subAccounts.map((sa) => (
                <option key={sa.accountId} value={sa.accountId}>
                  {sa.accountName}
                </option>
              ))}
            </select>
          )}
          <Tooltip
            title="Sync Broker & Reconcile"
            content="Queries Capital.com primary and all sub-accounts, open positions, working orders, and deal confirmations."
          >
            <button
              type="button"
              onClick={() =>
                runAction(() => api.reconcileBrokerNow(), 'Synced Capital.com broker state')
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent-teal)]"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Sync &amp; Reconcile Broker
            </button>
          </Tooltip>
          <button
            type="button"
            onClick={() => setScreen('order_entry')}
            className="px-3.5 py-1.5 text-xs font-semibold rounded-md bg-[var(--accent-gold)] text-[var(--accent-gold-fg)]"
          >
            New Order
          </button>
        </div>
      </div>

      {hasUnknown && (
        <div className="p-3 rounded-lg border border-[var(--negative)] bg-[var(--negative)]/10 text-xs flex flex-wrap items-center justify-between gap-3">
          <div>
            <strong>UNKNOWN — RECONCILIATION REQUIRED:</strong> One or more orders experienced a transport timeout. No blind retry is allowed until broker confirmation is queried.
          </div>
          <button
            type="button"
            onClick={() =>
              runAction(() => api.reconcileBrokerNow(), 'Queried Capital.com broker confirmations')
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[var(--accent-teal)] text-[var(--accent-gold-fg)] font-semibold"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Query Broker Now
          </button>
        </div>
      )}

      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-[var(--text-muted)] border-b border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] text-left">
                <th className="py-2.5 px-3 font-medium">Command / Time</th>
                <th className="py-2.5 px-3 font-medium">Env / Account</th>
                <th className="py-2.5 px-3 font-medium">Instrument</th>
                <th className="py-2.5 px-3 font-medium">Side / Type</th>
                <th className="py-2.5 px-3 font-medium text-right">Size</th>
                <th className="py-2.5 px-3 font-medium text-right">Price</th>
                <th className="py-2.5 px-3 font-medium">Broker Ref</th>
                <th className="py-2.5 px-3 font-medium">OMS State</th>
                <th className="py-2.5 px-3 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {visibleOrders.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-[var(--text-muted)]">
                    No Capital.com order commands recorded yet.
                  </td>
                </tr>
              ) : (
                visibleOrders.map((ord) => (
                  <tr key={ord.commandId} className="border-b border-[var(--border-subtle)]/50">
                    <td className="py-2.5 px-3">
                      <div className="font-mono font-semibold">{ord.commandId}</div>
                      <div className="text-[11px] font-mono text-[var(--text-muted)]">
                        {new Date(ord.createdAt).toLocaleTimeString()} · {ord.origin}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px]">
                      <div>{ord.environment}</div>
                      <div className="text-[10px] text-[var(--text-muted)]">
                        {ord.accountName ?? subNameMap.get(ord.accountId) ?? ord.accountId}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 font-semibold">{ord.brokerEpic}</td>
                    <td className="py-2.5 px-3 font-mono">
                      <span
                        className={
                          ord.direction === 'BUY' ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
                        }
                      >
                        {ord.direction}
                      </span>{' '}
                      · {ord.orderType}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">{ord.size}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      {ord.executedPrice ?? ord.requestedPrice}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-[var(--text-secondary)]">
                      {ord.dealId ?? ord.dealReference ?? '—'}
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`font-mono text-[11px] font-semibold ${
                          ord.state === 'RECONCILED' || ord.state === 'CONFIRMED'
                            ? 'text-[var(--positive)]'
                            : ord.state === 'UNKNOWN' || ord.state === 'REJECTED'
                            ? 'text-[var(--negative)]'
                            : 'text-[var(--warning)]'
                        }`}
                      >
                        {ord.state}
                      </span>
                      {(ord.rejectReason || ord.brokerResponseSummary) && (
                        <div className="text-[10px] text-[var(--text-muted)] max-w-[240px] truncate" title={ord.rejectReason || ord.brokerResponseSummary}>
                          {ord.rejectReason || ord.brokerResponseSummary}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      {ord.state === 'UNKNOWN' && (
                        <button
                          type="button"
                          onClick={() =>
                            runAction(() => api.reconcileOrder(ord.commandId), `Reconciled ${ord.commandId}`)
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[var(--accent-teal)] text-[var(--accent-gold-fg)] font-semibold"
                        >
                          <RefreshCw className="w-3 h-3" />
                          Reconcile
                        </button>
                      )}
                      {ord.orderType !== 'MARKET' && ord.state === 'CONFIRMED' && (
                        <button
                          type="button"
                          onClick={() =>
                            runAction(() => api.cancelOrder(ord.commandId), `Cancelled ${ord.commandId}`)
                          }
                          className="px-2.5 py-1 rounded border border-[var(--border-strong)] hover:text-[var(--negative)]"
                        >
                          Cancel
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function PositionsView() {
  const { snapshot, runAction } = useTrading();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editSl, setEditSl] = useState('');
  const [editTp, setEditTp] = useState('');
  const [partialId, setPartialId] = useState<string | null>(null);
  const [partialSizeInput, setPartialSizeInput] = useState('');
  const [subFilter, setSubFilter] = useState<string>('ALL');

  if (!snapshot) return null;

  const env = snapshot.activeEnvironment;
  const activeAcc = snapshot.accounts.find((a) => a.environment === env);
  const subAccounts = activeAcc?.subAccounts ?? [];
  const subNameMap = new Map(subAccounts.map((sa) => [sa.accountId, sa.accountName]));

  const allOpen = snapshot.positions.filter((p) => p.environment === env && p.status !== 'CLOSED');
  const allClosed = snapshot.positions.filter((p) => p.environment === env && p.status === 'CLOSED');
  const open = subFilter === 'ALL' ? allOpen : allOpen.filter((p) => p.accountId === subFilter);
  const closed =
    subFilter === 'ALL' ? allClosed : allClosed.filter((p) => p.accountId === subFilter);
  const totalUnrealized = open.reduce((acc, p) => acc + p.unrealizedPnl, 0);
  const totalPartialRealized = open.reduce((acc, p) => acc + (p.realizedPartialPnl ?? 0), 0);
  const portfolioAnalysis = snapshot.portfolioPositionAnalysis;

  const decisionColor = (action?: string) => {
    switch (action) {
      case 'PROTECT_PROFIT':
      case 'TRAIL_STOP':
        return 'text-[var(--positive)]';
      case 'PARTIAL_CLOSE':
        return 'text-[var(--accent-gold)]';
      case 'EARLY_EXIT':
      case 'OPPORTUNITY_ROTATION':
        return 'text-[var(--warning)]';
      case 'STRUCTURAL_EXIT':
      case 'EMERGENCY_EXIT':
        return 'text-[var(--negative)]';
      default:
        return 'text-[var(--accent-teal)]';
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold">Active Positions Intelligence ({env})</h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Continuous adaptive position supervision, broker-reconciled closures &amp; partial exits across all linked sub-accounts.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {subAccounts.length > 1 && (
            <select
              value={subFilter}
              onChange={(e) => setSubFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
            >
              <option value="ALL">All Sub-Accounts ({allOpen.length} active)</option>
              {subAccounts.map((sa) => (
                <option key={sa.accountId} value={sa.accountId}>
                  {sa.accountName} ({allOpen.filter((p) => p.accountId === sa.accountId).length})
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() =>
              runAction(
                () => api.reconcileBrokerNow(),
                `Synchronized all ${env} sub-accounts`
              )
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent-teal)]"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Sync All Sub-Accounts
          </button>
          <div className="font-mono text-xs font-semibold tabular-nums flex items-center gap-3">
            <span>
              Unrealized:{' '}
              <span className={totalUnrealized >= 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]'}>
                {totalUnrealized >= 0 ? '+' : ''}${totalUnrealized.toFixed(2)}
              </span>
            </span>
            {totalPartialRealized !== 0 && (
              <span>
                Partial Realized:{' '}
                <span className={totalPartialRealized >= 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]'}>
                  {totalPartialRealized >= 0 ? '+' : ''}${totalPartialRealized.toFixed(2)}
                </span>
              </span>
            )}
          </div>
        </div>
      </div>

      {portfolioAnalysis?.topAlternative && (
        <div className="px-4 py-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="font-mono">
            <span className="text-[var(--text-muted)]">Top Eligible Rotation Benchmark:</span>{' '}
            <strong className="text-[var(--accent-gold)]">
              {portfolioAnalysis.topAlternative.epic} ({portfolioAnalysis.topAlternative.direction})
            </strong>{' '}
            · Est. Net {portfolioAnalysis.topAlternative.expectedNetReturnR.toFixed(2)}R
            {' · '}Req. Margin ${portfolioAnalysis.topAlternative.marginRequired.toFixed(2)}
          </div>
          <span className="text-[11px] text-[var(--text-secondary)]">
            {portfolioAnalysis.topAlternative.rationale}
          </span>
        </div>
      )}

      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2">
          <span className="font-display text-sm font-semibold">
            Active &amp; Pending Positions ({open.length})
          </span>
          <span className="text-[11px] font-mono text-[var(--text-muted)]">
            Expected holding values shown as unverified heuristic state estimates alongside MFE/MAE &amp; R-multiple
          </span>
        </div>
        {open.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--text-muted)]">No open or pending positions.</div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {open.map((p) => {
              const isEdit = editingId === p.positionId;
              const isPartial = partialId === p.positionId;
              const posInst = snapshot.instruments.find((i) => i.brokerEpic === p.brokerEpic);
              const posLev = p.leverageUsed ?? posInst?.spec.leverageMax ?? 200;
              const acctLabel =
                p.accountName ?? subNameMap.get(p.accountId) ?? activeAcc?.accountName ?? p.accountId;
              const execPrice = p.direction === 'BUY' ? p.currentBid : p.currentAsk;
              const evl = p.lastEvaluation;
              const mgmtStatus = p.managementStatus ?? (p.status === 'OPEN' ? 'ACTIVE_SUPERVISION' : p.status);
              const step = posInst?.spec.sizeIncrement || posInst?.spec.minDealSize || 0.01;
              const halfSize = Number((Math.floor((p.size * 0.5) / step) * step).toFixed(6));

              return (
                <div key={p.positionId} className="p-4 space-y-2.5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
                        <span className="font-display text-sm font-bold text-[var(--text-primary)]">
                          {p.brokerEpic}
                        </span>
                        <span
                          className={`font-semibold ${
                            p.direction === 'BUY' ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
                          }`}
                        >
                          {p.direction} {p.size}
                          {p.initialSize && p.initialSize > p.size ? ` (of ${p.initialSize})` : ''}
                        </span>
                        <span className="text-[var(--text-muted)]">·</span>
                        <span className="text-[var(--accent-teal)]">{posLev}:1</span>
                        <span className="text-[var(--text-muted)]">·</span>
                        <span className="text-[var(--text-secondary)]">{acctLabel}</span>
                        <span className="text-[var(--text-muted)]">·</span>
                        <span
                          className={`font-semibold ${
                            mgmtStatus === 'RECONCILIATION_REQUIRED' || mgmtStatus === 'SUSPENDED_DEGRADED'
                              ? 'text-[var(--negative)]'
                              : mgmtStatus === 'CLOSE_PENDING' || mgmtStatus === 'PARTIAL_CLOSE_PENDING'
                              ? 'text-[var(--warning)]'
                              : 'text-[var(--positive)]'
                          }`}
                        >
                          {mgmtStatus}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono text-[var(--text-muted)]">
                        Deal {p.dealId} · Entry {p.entryPrice} → Exec {execPrice} · Margin ${p.marginUsed.toFixed(2)}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-4">
                      <div className="text-right font-mono tabular-nums text-xs">
                        <div
                          className={`text-sm font-bold ${
                            p.unrealizedPnl >= 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
                          }`}
                        >
                          {p.unrealizedPnl >= 0 ? '+' : ''}${p.unrealizedPnl.toFixed(2)}
                        </div>
                        <div className="text-[11px] text-[var(--text-secondary)]">
                          {evl ? `${evl.performance.currentRMultiple >= 0 ? '+' : ''}${evl.performance.currentRMultiple}R` : '—'}
                          {(p.realizedPartialPnl ?? 0) !== 0
                            ? ` · Partial ${(p.realizedPartialPnl ?? 0) >= 0 ? '+' : ''}$${(p.realizedPartialPnl ?? 0).toFixed(2)}`
                            : ''}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        {isEdit ? (
                          <div className="inline-flex items-center gap-1">
                            <input
                              type="number"
                              value={editSl}
                              onChange={(e) => setEditSl(e.target.value)}
                              placeholder="SL"
                              className="w-20 px-1.5 py-1 bg-[var(--bg-input)] border border-[var(--border-strong)] rounded font-mono"
                            />
                            <input
                              type="number"
                              value={editTp}
                              onChange={(e) => setEditTp(e.target.value)}
                              placeholder="TP"
                              className="w-20 px-1.5 py-1 bg-[var(--bg-input)] border border-[var(--border-strong)] rounded font-mono"
                            />
                            <button
                              type="button"
                              onClick={async () => {
                                const res = await runAction(
                                  () =>
                                    api.amendPosition(
                                      p.positionId,
                                      editSl ? Number(editSl) : null,
                                      editTp ? Number(editTp) : null
                                    ),
                                  `Amended ${p.brokerEpic} levels`
                                );
                                if (res) setEditingId(null);
                              }}
                              className="px-2 py-1 rounded bg-[var(--accent-teal)] text-[var(--accent-gold-fg)] font-semibold"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="px-2 py-1 rounded border border-[var(--border-subtle)]"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={p.status !== 'OPEN'}
                            onClick={() => {
                              setEditingId(p.positionId);
                              setEditSl(p.stopLoss ? String(p.stopLoss) : '');
                              setEditTp(p.takeProfit ? String(p.takeProfit) : '');
                            }}
                            className="px-2.5 py-1 rounded border border-[var(--border-subtle)] disabled:opacity-40"
                          >
                            Amend SL/TP
                          </button>
                        )}

                        {isPartial ? (
                          <div className="inline-flex items-center gap-1">
                            <input
                              type="number"
                              step={step}
                              value={partialSizeInput}
                              onChange={(e) => setPartialSizeInput(e.target.value)}
                              placeholder="Qty"
                              className="w-20 px-1.5 py-1 bg-[var(--bg-input)] border border-[var(--border-strong)] rounded font-mono"
                            />
                            <button
                              type="button"
                              onClick={async () => {
                                const qty = Number(partialSizeInput);
                                if (!Number.isFinite(qty) || qty <= 0) return;
                                const res = await runAction(
                                  () =>
                                    api.partialClosePosition(
                                      p.positionId,
                                      qty,
                                      undefined,
                                      `Manual partial close ${qty} ${p.brokerEpic}`
                                    ),
                                  `Partially closed ${qty} ${p.brokerEpic}`
                                );
                                if (res) setPartialId(null);
                              }}
                              className="px-2 py-1 rounded bg-[var(--accent-gold)] text-[var(--accent-gold-fg)] font-semibold"
                            >
                              Confirm Partial
                            </button>
                            <button
                              type="button"
                              onClick={() => setPartialId(null)}
                              className="px-2 py-1 rounded border border-[var(--border-subtle)]"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={p.status !== 'OPEN' || halfSize < (posInst?.spec.minDealSize ?? 0.01)}
                            onClick={() => {
                              setPartialId(p.positionId);
                              setPartialSizeInput(String(halfSize));
                            }}
                            className="px-2.5 py-1 rounded border border-[var(--accent-gold)]/50 text-[var(--accent-gold)] hover:bg-[var(--accent-gold)]/10 disabled:opacity-40"
                          >
                            Partial Close
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => runAction(() => api.closePosition(p.positionId), `Close requested for ${p.brokerEpic}`)}
                          className="px-2.5 py-1 rounded border border-[var(--negative)]/50 text-[var(--negative)] hover:bg-[var(--negative)]/10"
                        >
                          Close
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Multi-Dimensional Intelligence Row */}
                  <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-[11px] font-mono tabular-nums bg-[var(--bg-input)] border border-[var(--border-subtle)] rounded p-2.5">
                    <div>
                      <div className="text-[10px] text-[var(--text-muted)]">Stop / Target</div>
                      <div className="font-semibold">
                        {p.stopLoss ?? '—'} / {p.takeProfit ?? '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[var(--text-muted)]">Rem. Reward / MFE</div>
                      <div className="font-semibold">
                        {evl?.performance.remainingRewardR !== null && evl?.performance.remainingRewardR !== undefined
                          ? `${evl.performance.remainingRewardR}R`
                          : '—'}{' '}
                        · MFE +{p.mfeR ?? 0}R / MAE -{p.maeR ?? 0}R
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[var(--text-muted)]">Market Regime</div>
                      <div className="font-semibold text-[var(--accent-teal)]">
                        {evl?.priceAction.regime ?? 'MONITORING'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[var(--text-muted)]">ATIE Decision</div>
                      <div className={`font-semibold ${decisionColor(evl?.action)}`}>
                        {evl?.action ?? 'PENDING_SWEEP'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[var(--text-muted)]">EV_hold (Est.)</div>
                      <div className="font-semibold">
                        {evl ? `${evl.expectedValue.evHoldR >= 0 ? '+' : ''}${evl.expectedValue.evHoldR}R` : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[var(--text-muted)]">Next Protective Action</div>
                      <div className="truncate" title={evl?.nextProtectiveAction ?? 'Run supervision scan'}>
                        {evl?.nextProtectiveAction ?? 'Run supervision scan'}
                      </div>
                    </div>
                  </div>
                  {evl?.rationale && (
                    <div className="text-[11px] text-[var(--text-secondary)]">
                      <span className="font-mono text-[var(--text-muted)]">ATIE Rationale:</span> {evl.rationale}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {closed.length > 0 && (
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--border-subtle)] font-display text-sm font-semibold">
            Recently Closed ({closed.length})
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-[var(--text-muted)] border-b border-[var(--border-subtle)] text-left">
                  <th className="py-2 px-3 font-medium">Instrument</th>
                  <th className="py-2 px-3 font-medium">Account</th>
                  <th className="py-2 px-3 font-medium">Side</th>
                  <th className="py-2 px-3 font-medium text-right">Size</th>
                  <th className="py-2 px-3 font-medium text-right">Entry</th>
                  <th className="py-2 px-3 font-medium text-right">Close</th>
                  <th className="py-2 px-3 font-medium text-right">Realized P&amp;L</th>
                </tr>
              </thead>
              <tbody>
                {closed.slice(0, 15).map((p) => (
                  <tr key={p.positionId} className="border-b border-[var(--border-subtle)]/50">
                    <td className="py-2 px-3 font-semibold">{p.brokerEpic}</td>
                    <td className="py-2 px-3 font-mono text-[11px] text-[var(--text-secondary)]">
                      {p.accountName ?? subNameMap.get(p.accountId) ?? activeAcc?.accountName ?? p.accountId}
                    </td>
                    <td className="py-2 px-3 font-mono">{p.direction}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{p.size}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{p.entryPrice}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{p.closePrice}</td>
                    <td
                      className={`py-2 px-3 text-right font-mono tabular-nums font-semibold ${
                        (p.realizedPnl ?? 0) >= 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
                      }`}
                    >
                      {(p.realizedPnl ?? 0) >= 0 ? '+' : ''}${(p.realizedPnl ?? 0).toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {snapshot.positionSupervisionConfig && (
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-display text-sm font-semibold">
                Adaptive Position Supervision Engine
              </div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                Remains active even when new entries are disabled. Enforces monotonic SL ratchets, early exits, partial exits, structural invalidation &amp; opportunity rotation.
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <button
                type="button"
                onClick={() =>
                  runAction(
                    () =>
                      api.updateSupervisionConfig({
                        enabled: !snapshot.positionSupervisionConfig!.enabled,
                      }),
                    `Position Supervision ${snapshot.positionSupervisionConfig!.enabled ? 'paused' : 'enabled'}`
                  )
                }
                className={`px-2.5 py-1.5 rounded border font-mono font-semibold ${
                  snapshot.positionSupervisionConfig.enabled
                    ? 'border-[var(--positive)] text-[var(--positive)] bg-[var(--positive)]/10'
                    : 'border-[var(--border-subtle)] text-[var(--text-muted)]'
                }`}
              >
                {snapshot.positionSupervisionConfig.enabled ? 'Supervision: ON' : 'Supervision: OFF'}
              </button>
              <button
                type="button"
                onClick={() =>
                  runAction(
                    () =>
                      api.updateSupervisionConfig({
                        autoAdjustProtection: !snapshot.positionSupervisionConfig!.autoAdjustProtection,
                      }),
                    `Auto-SL Protection ${snapshot.positionSupervisionConfig!.autoAdjustProtection ? 'disabled' : 'enabled'}`
                  )
                }
                className={`px-2.5 py-1.5 rounded border font-mono font-semibold ${
                  snapshot.positionSupervisionConfig.autoAdjustProtection
                    ? 'border-[var(--accent-gold)] text-[var(--accent-gold)] bg-[var(--accent-gold)]/10'
                    : 'border-[var(--border-subtle)] text-[var(--text-muted)]'
                }`}
              >
                {snapshot.positionSupervisionConfig.autoAdjustProtection ? 'Auto-SL: ON' : 'Auto-SL: OFF'}
              </button>
              <button
                type="button"
                onClick={() =>
                  runAction(
                    () =>
                      api.updateSupervisionConfig({
                        autoExecuteAdaptiveExits: !(snapshot.positionSupervisionConfig!.autoExecuteAdaptiveExits ?? true),
                      }),
                    `Auto Adaptive Exits ${snapshot.positionSupervisionConfig!.autoExecuteAdaptiveExits !== false ? 'disabled' : 'enabled'}`
                  )
                }
                className={`px-2.5 py-1.5 rounded border font-mono font-semibold ${
                  snapshot.positionSupervisionConfig.autoExecuteAdaptiveExits !== false
                    ? 'border-[var(--accent-teal)] text-[var(--accent-teal)] bg-[var(--accent-teal)]/10'
                    : 'border-[var(--border-subtle)] text-[var(--text-muted)]'
                }`}
              >
                {snapshot.positionSupervisionConfig.autoExecuteAdaptiveExits !== false ? 'Auto-Exits: ON' : 'Auto-Exits: OFF'}
              </button>
              <button
                type="button"
                onClick={() =>
                  runAction(() => api.runSupervisionSweep(), 'Ran active position supervision scan')
                }
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-[var(--accent-teal)] text-[var(--accent-gold-fg)] font-semibold"
              >
                <RefreshCw className="w-3 h-3" />
                Run Supervision Scan Now
              </button>
            </div>
          </div>

          <div className="px-4 py-2.5 bg-[var(--bg-surface-elevated)] border-b border-[var(--border-subtle)] flex flex-wrap gap-4 text-[11px] font-mono text-[var(--text-secondary)]">
            <span>Breakeven: {snapshot.positionSupervisionConfig.breakevenTriggerR}R</span>
            <span>Trailing: {snapshot.positionSupervisionConfig.trailingTriggerR}R</span>
            <span>Trail Dist: {snapshot.positionSupervisionConfig.trailingDistanceR}R</span>
            <span>Partial Trigger: {snapshot.positionSupervisionConfig.partialCloseTriggerR ?? 1.1}R ({((snapshot.positionSupervisionConfig.partialCloseFraction ?? 0.5) * 100).toFixed(0)}%)</span>
            <span>Spread/ATR Warn: {snapshot.positionSupervisionConfig.maxSpreadToAtrWarningPct}%</span>
            <span>Vol Spike: {snapshot.positionSupervisionConfig.volatilitySpikeMultiplier}x</span>
          </div>

          <div className="overflow-x-auto max-h-64">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-[var(--text-muted)] border-b border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] text-left">
                  <th className="py-2 px-3 font-medium">Time</th>
                  <th className="py-2 px-3 font-medium">Instrument</th>
                  <th className="py-2 px-3 font-medium">Action / Status</th>
                  <th className="py-2 px-3 font-medium text-right">SL Transition</th>
                  <th className="py-2 px-3 font-medium text-right">R / EV_est / Vol</th>
                  <th className="py-2 px-3 font-medium">Rationale</th>
                </tr>
              </thead>
              <tbody>
                {(snapshot.positionSupervisionEvents ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-[var(--text-muted)]">
                      No supervision events logged yet. Click &quot;Run Supervision Scan Now&quot; or stream open positions.
                    </td>
                  </tr>
                ) : (
                  (snapshot.positionSupervisionEvents ?? []).slice(0, 25).map((ev) => (
                    <tr key={ev.eventId} className="border-b border-[var(--border-subtle)]/50">
                      <td className="py-2 px-3 font-mono text-[11px] whitespace-nowrap">
                        {new Date(ev.timestamp).toLocaleTimeString()}
                      </td>
                      <td className="py-2 px-3 font-semibold">{ev.brokerEpic}</td>
                      <td className="py-2 px-3 font-mono text-[11px]">
                        <span
                          className={
                            ev.executed
                              ? 'text-[var(--positive)] font-semibold'
                              : ev.action.startsWith('ALERT_')
                              ? 'text-[var(--warning)] font-semibold'
                              : 'text-[var(--text-secondary)]'
                          }
                        >
                          {ev.action}
                        </span>{' '}
                        {ev.executed ? '· APPLIED' : ''}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">
                        {ev.previousStopLoss ?? '—'} → {ev.newStopLoss ?? '—'}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-[11px]">
                        {ev.currentRMultiple}R · {ev.evHoldR !== undefined ? `${ev.evHoldR}R` : '—'} · {ev.volatilityRatio}x
                      </td>
                      <td className="py-2 px-3 text-[var(--text-secondary)]">{ev.rationale}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export function PortfolioView() {
  const { snapshot, setScreen, runAction } = useTrading();
  if (!snapshot) return null;

  const env = snapshot.activeEnvironment;
  const activeAcc = snapshot.accounts.find((a) => a.environment === env);
  const subAccounts = activeAcc?.subAccounts ?? [];
  const alloc = snapshot.capitalAllocation;
  const cap = snapshot.capitalIntelligence;
  const ledger = snapshot.financialLedger ?? [];
  const totalSubEquity =
    subAccounts.length > 0
      ? subAccounts.reduce((sum, sa) => sum + (sa.equity ?? sa.balance + sa.profitLoss), 0)
      : activeAcc?.equity ?? 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold">
            Portfolio, Capital &amp; Daily Performance Intelligence
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Broker-authoritative equity across {env} primary &amp; linked Capital.com sub-accounts (combined:{' '}
            <span className="font-mono font-semibold text-[var(--text-primary)]">
              ${totalSubEquity.toLocaleString('en-US', { minimumFractionDigits: 2 })}
            </span>
            ){cap ? ` · Reporting TZ: ${cap.reportingTimezone} (${cap.todayDateKey})` : ''}.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {subAccounts.length > 1 && (
            <select
              value={activeAcc?.accountId ?? ''}
              onChange={(e) =>
                runAction(
                  () => api.switchSubAccount(env, e.target.value),
                  `Switched ${env} sub-account`
                )
              }
              className="px-3 py-1.5 text-xs font-mono rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)]"
            >
              {subAccounts.map((sa) => (
                <option key={sa.accountId} value={sa.accountId}>
                  {sa.accountName} ({sa.currency})
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() =>
              runAction(
                () => api.reconcileBrokerNow(),
                'Synchronized primary and all linked Capital.com sub-accounts'
              )
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent-teal)]"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Sync All Sub-Accounts
          </button>
          <button
            type="button"
            onClick={() => setScreen('settings_risk')}
            className="px-3.5 py-1.5 text-xs font-medium rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
          >
            Configure Allocation
          </button>
        </div>
      </div>

      {/* Primary Account & Capital KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-3.5">
          <div className="text-[11px] text-[var(--text-secondary)]">
            Balance ({activeAcc?.accountName ?? env})
          </div>
          <div className="mt-1 font-mono text-xl font-bold tabular-nums">
            ${(cap?.balance ?? activeAcc?.balance ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
          </div>
        </div>
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-3.5">
          <div className="text-[11px] text-[var(--text-secondary)]">
            Equity {subAccounts.length > 1 ? `· ${subAccounts.length} Linked` : ''}
          </div>
          <div className="mt-1 font-mono text-xl font-bold tabular-nums">
            ${(cap?.equity ?? activeAcc?.equity ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
          </div>
        </div>
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-3.5">
          <div className="text-[11px] text-[var(--text-secondary)]">Available Funds / Free</div>
          <div className="mt-1 font-mono text-xl font-bold tabular-nums text-[var(--positive)]">
            ${(cap?.availableFunds ?? activeAcc?.availableMargin ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
          </div>
        </div>
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-3.5">
          <div className="text-[11px] text-[var(--text-secondary)]">Used Margin / Util</div>
          <div className="mt-1 font-mono text-xl font-bold tabular-nums">
            ${(cap?.usedMargin ?? activeAcc?.usedMargin ?? 0).toFixed(2)}
            <span className="text-xs font-normal text-[var(--text-muted)] ml-1.5">
              ({cap?.marginUtilizationPct ?? 0}%)
            </span>
          </div>
        </div>
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-3.5">
          <div className="text-[11px] text-[var(--text-secondary)]">Unrealized P&amp;L</div>
          <div
            className={`mt-1 font-mono text-xl font-bold tabular-nums ${
              (cap?.unrealizedPnl ?? activeAcc?.unrealizedPnl ?? 0) >= 0
                ? 'text-[var(--positive)]'
                : 'text-[var(--negative)]'
            }`}
          >
            {(cap?.unrealizedPnl ?? 0) >= 0 ? '+' : ''}${(cap?.unrealizedPnl ?? 0).toFixed(2)}
          </div>
        </div>
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-3.5">
          <div className="text-[11px] text-[var(--text-secondary)]">Peak / Drawdown</div>
          <div className="mt-1 font-mono text-xl font-bold tabular-nums text-[var(--warning)]">
            -{cap?.currentDrawdownPct ?? 0}%
            <span className="text-xs font-normal text-[var(--text-muted)] ml-1.5">
              (Pk ${(cap?.peakEquity ?? 0).toFixed(2)})
            </span>
          </div>
        </div>
      </div>

      {/* Daily Performance vs Cumulative & Adaptive Capital Intelligence */}
      {cap && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-6 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-[var(--border-subtle)]">
              <h2 className="font-display text-sm font-semibold">
                Daily Performance ({cap.todayDateKey} · {cap.reportingTimezone})
              </h2>
              <span
                className={`font-mono text-xs font-bold ${
                  cap.daily.netRealizedPnl >= 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
                }`}
              >
                Net: {cap.daily.netRealizedPnl >= 0 ? '+' : ''}${cap.daily.netRealizedPnl.toFixed(2)} (
                {cap.daily.dailyProfitPct > 0
                  ? `+${cap.daily.dailyProfitPct}%`
                  : cap.daily.dailyLossPct > 0
                  ? `-${cap.daily.dailyLossPct}%`
                  : '0.00%'}
                )
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono tabular-nums">
              <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">Realized Profit</div>
                <div className="font-semibold text-[var(--positive)] mt-0.5">
                  +${cap.daily.realizedProfit.toFixed(2)}
                </div>
              </div>
              <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">Realized Losses</div>
                <div className="font-semibold text-[var(--negative)] mt-0.5">
                  -${Math.abs(cap.daily.realizedLoss).toFixed(2)}
                </div>
              </div>
              <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">Comm / Financing</div>
                <div className="font-semibold mt-0.5">
                  ${(cap.daily.commissions + cap.daily.financingFees).toFixed(2)}
                </div>
              </div>
              <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">Intraday High / DD</div>
                <div className="font-semibold mt-0.5">
                  ${cap.daily.highestEquityToday.toFixed(2)} / -{cap.daily.intradayDrawdownPct}%
                </div>
              </div>
            </div>
            <div className="text-[11px] font-mono text-[var(--text-secondary)] flex flex-wrap justify-between gap-2 pt-1">
              <span>Opened today: {cap.daily.positionsOpened}</span>
              <span>Closed legs: {cap.daily.positionsClosed}</span>
              <span>
                Wins / Losses: <strong className="text-[var(--positive)]">{cap.daily.winningCloses}</strong> /{' '}
                <strong className="text-[var(--negative)]">{cap.daily.losingCloses}</strong>
              </span>
            </div>
          </div>

          <div className="lg:col-span-6 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-[var(--border-subtle)]">
              <h2 className="font-display text-sm font-semibold">
                Cumulative Return &amp; Adaptive Compounding
              </h2>
              <span
                className={`px-2 py-0.5 rounded font-mono text-[11px] font-bold ${
                  cap.allocationAdvice.posture === 'EXPAND_WITHIN_CEILING' ||
                  cap.allocationAdvice.posture === 'BALANCED_COMPOUNDING'
                    ? 'bg-[var(--positive)]/15 text-[var(--positive)]'
                    : 'bg-[var(--warning)]/15 text-[var(--warning)]'
                }`}
              >
                {cap.allocationAdvice.posture}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono tabular-nums">
              <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">Cumulative Net P&amp;L</div>
                <div
                  className={`font-semibold mt-0.5 ${
                    cap.cumulative.totalNetRealizedPnl >= 0
                      ? 'text-[var(--positive)]'
                      : 'text-[var(--negative)]'
                  }`}
                >
                  {cap.cumulative.totalNetRealizedPnl >= 0 ? '+' : ''}$
                  {cap.cumulative.totalNetRealizedPnl.toFixed(2)}
                </div>
              </div>
              <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">Time-Weighted (TWR)</div>
                <div className="font-semibold mt-0.5 text-[var(--accent-teal)]">
                  {cap.cumulative.timeWeightedReturnPct >= 0 ? '+' : ''}
                  {cap.cumulative.timeWeightedReturnPct}%
                </div>
              </div>
              <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">Monthly / Quarterly</div>
                <div className="font-semibold mt-0.5">
                  ${cap.cumulative.monthlyNetRealizedPnl.toFixed(2)} / $
                  {cap.cumulative.quarterlyNetRealizedPnl.toFixed(2)}
                </div>
              </div>
              <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                <div className="text-[10px] text-[var(--text-muted)]">Deposits / Withdrawals</div>
                <div className="font-semibold mt-0.5">
                  +${cap.cumulative.totalDeposits.toFixed(0)} / -$
                  {cap.cumulative.totalWithdrawals.toFixed(0)}
                </div>
              </div>
            </div>
            <div className="text-[11px] text-[var(--text-secondary)]">
              <strong className="text-[var(--text-primary)]">
                {cap.allocationAdvice.recommendedAction}
              </strong>{' '}
              (Risk cap {cap.allocationAdvice.effectiveRiskPerTradeCeilingPct}%):{' '}
              {cap.allocationAdvice.rationale}
            </div>
          </div>
        </div>
      )}

      {cap?.portfolioRisk && cap.portfolioRisk.positionCount > 0 && (
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
            <h2 className="font-display text-sm font-semibold">
              Timestamp-Aligned Portfolio VaR &amp; Expected Shortfall (CVaR)
            </h2>
            <span className="font-mono text-[11px] text-[var(--text-muted)]">
              Aligned bars: {cap.portfolioRisk.alignedTimestampsCount} ·{' '}
              {cap.portfolioRisk.fallbackAssumptionUsed ? 'Fallback Proxy Volatility' : 'Empirical Covariance'}
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs font-mono tabular-nums">
            <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
              <div className="text-[10px] text-[var(--text-muted)]">Hist. VaR (95%)</div>
              <div className="font-semibold text-[var(--warning)] mt-0.5">
                ${cap.portfolioRisk.historicalVar95.toFixed(2)}
              </div>
            </div>
            <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
              <div className="text-[10px] text-[var(--text-muted)]">Parametric VaR (95%)</div>
              <div className="font-semibold mt-0.5">
                ${cap.portfolioRisk.parametricVar95.toFixed(2)}
              </div>
            </div>
            <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
              <div className="text-[10px] text-[var(--text-muted)]">Expected Shortfall (95%)</div>
              <div className="font-semibold text-[var(--negative)] mt-0.5">
                ${cap.portfolioRisk.expectedShortfall95.toFixed(2)}
              </div>
            </div>
            <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
              <div className="text-[10px] text-[var(--text-muted)]">Expected Shortfall (99%)</div>
              <div className="font-semibold text-[var(--negative)] mt-0.5">
                ${cap.portfolioRisk.expectedShortfall99.toFixed(2)}
              </div>
            </div>
            <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
              <div className="text-[10px] text-[var(--text-muted)]">Diversification Benefit</div>
              <div className="font-semibold text-[var(--positive)] mt-0.5">
                ${cap.portfolioRisk.diversificationBenefitCash.toFixed(2)}
              </div>
            </div>
          </div>
          <div className="text-[11px] text-[var(--text-secondary)]">
            {cap.portfolioRisk.disclosure}
          </div>
        </div>
      )}

      {/* Attribution & Small-Account Feasibility */}
      {cap && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-6 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 space-y-3 overflow-x-auto">
            <div className="flex items-center justify-between pb-2 border-b border-[var(--border-subtle)]">
              <h2 className="font-display text-sm font-semibold">
                Performance Attribution (Manual vs Automated &amp; Instruments)
              </h2>
              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                Manual: ${cap.byOrigin.manual.netRealizedPnl.toFixed(2)} · Auto: $
                {cap.byOrigin.automated.netRealizedPnl.toFixed(2)}
              </span>
            </div>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-[var(--text-muted)] border-b border-[var(--border-subtle)] text-left">
                  <th className="py-1.5 pr-2 font-medium">Instrument</th>
                  <th className="py-1.5 px-2 font-medium text-right">Legs</th>
                  <th className="py-1.5 px-2 font-medium text-right">Win/Loss</th>
                  <th className="py-1.5 px-2 font-medium text-right">Net Realized</th>
                  <th className="py-1.5 pl-2 font-medium text-right">Open UPL</th>
                </tr>
              </thead>
              <tbody>
                {cap.byInstrument.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-4 text-center text-[var(--text-muted)]">
                      No reconciled instrument cash-flows recorded yet.
                    </td>
                  </tr>
                ) : (
                  cap.byInstrument.slice(0, 10).map((row) => (
                    <tr key={row.instrument} className="border-b border-[var(--border-subtle)]/50">
                      <td className="py-1.5 pr-2 font-mono font-semibold">{row.instrument}</td>
                      <td className="py-1.5 px-2 text-right font-mono">{row.trades}</td>
                      <td className="py-1.5 px-2 text-right font-mono">
                        {row.wins}/{row.losses}
                      </td>
                      <td
                        className={`py-1.5 px-2 text-right font-mono font-semibold ${
                          row.netRealizedPnl >= 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
                        }`}
                      >
                        {row.netRealizedPnl >= 0 ? '+' : ''}${row.netRealizedPnl.toFixed(2)}
                      </td>
                      <td className="py-1.5 pl-2 text-right font-mono">
                        ${row.openUnrealizedPnl.toFixed(2)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="lg:col-span-6 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 space-y-3 overflow-x-auto">
            <div className="flex items-center justify-between pb-2 border-b border-[var(--border-subtle)]">
              <h2 className="font-display text-sm font-semibold">
                Small-Account (~$1+) Broker Dealing Feasibility
              </h2>
              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                Avail: ${cap.availableFunds.toFixed(2)} · Never rounds risk up
              </span>
            </div>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-[var(--text-muted)] border-b border-[var(--border-subtle)] text-left">
                  <th className="py-1.5 pr-2 font-medium">CFD</th>
                  <th className="py-1.5 px-2 font-medium text-right">Min Deal</th>
                  <th className="py-1.5 px-2 font-medium text-right">Min Margin</th>
                  <th className="py-1.5 px-2 font-medium text-right">Min Cap Req</th>
                  <th className="py-1.5 pl-2 font-medium text-right">Feasible</th>
                </tr>
              </thead>
              <tbody>
                {cap.smallAccountFeasibility.slice(0, 8).map((item) => (
                  <tr key={item.epic} className="border-b border-[var(--border-subtle)]/50" title={item.reason}>
                    <td className="py-1.5 pr-2 font-mono font-semibold">{item.epic}</td>
                    <td className="py-1.5 px-2 text-right font-mono">{item.minDealSize}</td>
                    <td className="py-1.5 px-2 text-right font-mono">${item.minMarginRequired.toFixed(2)}</td>
                    <td className="py-1.5 px-2 text-right font-mono">${item.minAccountCapitalRequired.toFixed(2)}</td>
                    <td className="py-1.5 pl-2 text-right font-mono font-bold">
                      <span
                        className={
                          item.feasibleForAvailableMargin
                            ? 'text-[var(--positive)]'
                            : 'text-[var(--warning)]'
                        }
                      >
                        {item.feasibleForAvailableMargin ? 'YES' : 'NO'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 overflow-x-auto">
          <h2 className="font-display text-sm font-semibold pb-3 border-b border-[var(--border-subtle)]">
            Synchronized Primary &amp; Linked Sub-Accounts (Capital.com)
          </h2>
          <table className="w-full text-xs mt-2">
            <thead>
              <tr className="text-[var(--text-muted)] border-b border-[var(--border-subtle)] text-left">
                <th className="py-2 pr-2 font-medium">Env</th>
                <th className="py-2 px-2 font-medium">Account</th>
                <th className="py-2 px-2 font-medium text-right">Pos / Ord</th>
                <th className="py-2 px-2 font-medium text-right">Equity</th>
                <th className="py-2 px-2 font-medium text-right">Available</th>
                <th className="py-2 pl-2 font-medium text-right">Status / Action</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.accounts.flatMap((a) => {
                const subs =
                  a.subAccounts && a.subAccounts.length > 0
                    ? a.subAccounts
                    : [
                        {
                          accountId: a.accountId,
                          accountName: a.accountName,
                          currency: a.currency,
                          balance: a.balance,
                          deposit: a.balance,
                          profitLoss: a.unrealizedPnl,
                          available: a.availableMargin,
                          preferred: true,
                          equity: a.equity,
                          openPositionCount: snapshot.positions.filter(
                            (p) => p.environment === a.environment && p.accountId === a.accountId && p.status === 'OPEN'
                          ).length,
                          workingOrderCount: snapshot.orders.filter(
                            (o) =>
                              o.environment === a.environment &&
                              o.accountId === a.accountId &&
                              o.orderType !== 'MARKET' &&
                              o.state === 'CONFIRMED'
                          ).length,
                        },
                      ];
                return subs.map((sa) => {
                  const isActiveSub = sa.accountId === a.accountId;
                  const subEq = sa.equity ?? sa.balance + sa.profitLoss;
                  return (
                    <tr
                      key={`${a.environment}-${sa.accountId}`}
                      className={`border-b border-[var(--border-subtle)]/50 ${
                        isActiveSub ? 'bg-[var(--accent-teal)]/5' : ''
                      }`}
                    >
                      <td className="py-2.5 pr-2 font-mono font-semibold">{a.environment}</td>
                      <td className="py-2.5 px-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold">{sa.accountName}</span>
                          {sa.preferred && (
                            <span className="px-1 py-0.5 rounded text-[9px] font-mono bg-[var(--bg-surface-elevated)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
                              PRIMARY
                            </span>
                          )}
                          {isActiveSub && (
                            <span className="px-1 py-0.5 rounded text-[9px] font-mono bg-[var(--accent-teal)]/15 text-[var(--accent-teal)] font-semibold">
                              ACTIVE
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] font-mono text-[var(--text-muted)]">
                          {sa.currency} · {sa.accountId}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                        {sa.openPositionCount ?? 0} / {sa.workingOrderCount ?? 0}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums font-semibold">
                        ${subEq.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                        ${sa.available.toFixed(2)}
                      </td>
                      <td className="py-2.5 pl-2 text-right font-mono text-[11px] whitespace-nowrap">
                        {a.connected && !isActiveSub ? (
                          <button
                            type="button"
                            onClick={() =>
                              runAction(
                                () => api.switchSubAccount(a.environment, sa.accountId),
                                `Switched ${a.environment} active sub-account to ${sa.accountName}`
                              )
                            }
                            className="px-2 py-0.5 rounded border border-[var(--border-subtle)] hover:border-[var(--accent-teal)] text-[10px]"
                          >
                            Select Active
                          </button>
                        ) : a.environment === 'LIVE' ? (
                          <span className={a.liveArmed ? 'text-[var(--negative)] font-semibold' : 'text-[var(--warning)]'}>
                            {a.liveArmed ? 'ARMED' : a.connected ? 'DISARMED' : 'OFFLINE'}
                          </span>
                        ) : (
                          <span className={a.connected ? 'text-[var(--positive)]' : 'text-[var(--text-muted)]'}>
                            {a.connected ? 'CONNECTED' : 'OFFLINE'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                });
              })}
            </tbody>
          </table>
        </div>

        <div className="lg:col-span-5 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 space-y-3">
          <h2 className="font-display text-sm font-semibold pb-2 border-b border-[var(--border-subtle)]">
            Target Capital Allocation Budgets
          </h2>
          {[
            ['Commodities (Gold / Oil)', alloc.commodityBudgetPct],
            ['FX Currencies', alloc.fxBudgetPct],
            ['Equity Indices', alloc.indexBudgetPct],
            ['Equities / ETFs / Crypto', alloc.equityCryptoBudgetPct],
            ['Unallocated Cash Reserve', alloc.reserveCashPct],
          ].map(([label, pct]) => (
            <div key={String(label)} className="space-y-1 text-xs">
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">{label}</span>
                <span className="font-mono tabular-nums font-semibold">{pct}%</span>
              </div>
              <div className="h-1.5 rounded-full bg-[var(--bg-input)] overflow-hidden">
                <div
                  className="h-full bg-[var(--accent-teal)]"
                  style={{ width: `${Math.min(100, Number(pct))}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Persistent Idempotent Financial Ledger */}
      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold">
            Idempotent Broker Financial Ledger ({ledger.length} entries)
          </h2>
          <span className="font-mono text-[11px] text-[var(--text-muted)]">
            Deduplicated by broker deal + event type
          </span>
        </div>
        <div className="overflow-x-auto max-h-60">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-[var(--text-muted)] border-b border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] text-left">
                <th className="py-2 px-3 font-medium">Time</th>
                <th className="py-2 px-3 font-medium">Type</th>
                <th className="py-2 px-3 font-medium">Instrument / Deal</th>
                <th className="py-2 px-3 font-medium text-right">Qty</th>
                <th className="py-2 px-3 font-medium text-right">Net Cash Impact</th>
                <th className="py-2 px-3 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {ledger.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-5 text-center text-[var(--text-muted)]">
                    No ledger cash-flow events yet. Reconciled partial closes, closed trades, deposits, and financing fees appear here automatically.
                  </td>
                </tr>
              ) : (
                ledger.slice(0, 25).map((ev) => (
                  <tr key={ev.entryId} className="border-b border-[var(--border-subtle)]/50">
                    <td className="py-2 px-3 font-mono text-[11px] whitespace-nowrap">
                      {new Date(ev.executionTimestamp).toLocaleString()}
                    </td>
                    <td className="py-2 px-3 font-mono text-[11px] font-semibold">
                      {ev.cashFlowType}
                    </td>
                    <td className="py-2 px-3 font-mono text-[11px]">
                      {ev.instrument} · {ev.brokerDealId}
                    </td>
                    <td className="py-2 px-3 text-right font-mono">{ev.executedQty}</td>
                    <td
                      className={`py-2 px-3 text-right font-mono font-semibold ${
                        ev.realizedPnl >= 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
                      }`}
                    >
                      {ev.realizedPnl >= 0 ? '+' : ''}${ev.realizedPnl.toFixed(2)}
                    </td>
                    <td className="py-2 px-3 font-mono text-[10px] text-[var(--text-muted)]">
                      {ev.accountingStatus}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
