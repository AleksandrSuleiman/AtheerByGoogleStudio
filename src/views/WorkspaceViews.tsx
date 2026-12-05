import React, { useMemo, useState } from 'react';
import { Copy, ExternalLink, RefreshCw, Search, Star } from 'lucide-react';
import { CandlestickChart } from '../components/CandlestickChart.tsx';
import { useTrading } from '../context/TradingContext.tsx';
import { api } from '../services/apiClient.ts';
import type { AssetClass, ContractType } from '../types/trading.ts';

export function OverviewView() {
  const { snapshot, selectedEpic, setScreen, setSelectedEpic, runAction } = useTrading();
  if (!snapshot) return null;

  const env = snapshot.activeEnvironment;
  const account = snapshot.accounts.find((a) => a.environment === env) ?? snapshot.accounts[0];
  const openPositions = snapshot.positions.filter(
    (p) => p.environment === env && p.status === 'OPEN'
  );
  const policy = snapshot.riskPolicy[env];
  const marginPct =
    account && account.equity > 0
      ? ((account.availableMargin / account.equity) * 100).toFixed(1)
      : '0.0';
  const utilPct =
    account && account.equity > 0
      ? ((account.usedMargin / account.equity) * 100).toFixed(1)
      : '0.0';
  const totalPnlToday = (account?.realizedPnlToday ?? 0) + (account?.unrealizedPnl ?? 0);

  const watchInstruments = snapshot.instruments.filter((i) => i.inWatchlist);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold">Overview Dashboard</h1>
          <p className="text-xs text-[var(--text-secondary)]">
            {env} Environment · {account?.accountName} · Mode {snapshot.activeMode}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setScreen('trading_workspace')}
            className="px-3.5 py-2 text-xs font-medium rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent-teal)]"
          >
            Open Trading Workspace
          </button>
          <button
            type="button"
            onClick={() => setScreen('order_entry')}
            className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-gold)] text-[var(--accent-gold-fg)]"
          >
            New Order Ticket
          </button>
        </div>
      </div>

      {!snapshot.vaultStatus[env].sessionActive && (
        <div className="bg-[var(--bg-surface)] border border-[var(--warning)]/50 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div>
            <div className="font-semibold text-[var(--warning)]">
              Capital.com {env} Session Disconnected
            </div>
            <div className="text-[var(--text-secondary)] mt-0.5">
              All quotes, balances, charts, and orders come directly from Capital.com with zero synthetic data. Authenticate your {env} API credentials to stream live markets.
            </div>
          </div>
          <button
            type="button"
            onClick={() => setScreen('api_credentials')}
            className="px-3.5 py-2 rounded-md font-semibold bg-[var(--accent-gold)] text-[var(--accent-gold-fg)] shrink-0"
          >
            Connect Capital.com Vault
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4">
          <div className="text-xs text-[var(--text-secondary)]">Account Equity</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums">
            ${(account?.equity ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
          </div>
          <div className="mt-1 text-xs text-[var(--text-muted)] font-mono">
            Balance ${(account?.balance ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2 })} · {account?.currency}
          </div>
        </div>

        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4">
          <div className="text-xs text-[var(--text-secondary)]">Today P&L (Realized + Open)</div>
          <div
            className={`mt-1 font-mono text-2xl font-bold tabular-nums ${
              totalPnlToday >= 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
            }`}
          >
            {totalPnlToday >= 0 ? '+' : ''}${totalPnlToday.toFixed(2)}
          </div>
          <div className="mt-1 text-xs text-[var(--text-muted)] font-mono tabular-nums">
            Unrealized {account && account.unrealizedPnl >= 0 ? '+' : ''}$
            {(account?.unrealizedPnl ?? 0).toFixed(2)}
          </div>
        </div>

        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4">
          <div className="text-xs text-[var(--text-secondary)]">Open Positions</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums">
            {String(openPositions.length).padStart(2, '0')}
          </div>
          <div className="mt-1 text-xs text-[var(--text-muted)] font-mono">
            Cap {policy.maxConcurrentPositions} concurrent · {policy.maxRiskPerTradePct}% risk/trade
          </div>
        </div>

        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4">
          <div className="text-xs text-[var(--text-secondary)]">Free Margin & Utilization</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums">{marginPct}%</div>
          <div className="mt-1 text-xs text-[var(--text-muted)] font-mono tabular-nums">
            Used {utilPct}% · Min reserve {policy.marginReserveMinPct}%
          </div>
        </div>
      </div>

      {/* Main Split: Chart Preview + Market Watch */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        <div className="lg:col-span-7 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 flex flex-col">
          <CandlestickChart epic={selectedEpic} height={290} compact />
        </div>

        <div className="lg:col-span-5 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 flex flex-col">
          <div className="flex items-center justify-between pb-3 border-b border-[var(--border-subtle)]">
            <h2 className="font-display text-sm font-semibold">Market Overview</h2>
            <button
              type="button"
              onClick={() => setScreen('market_watch')}
              className="text-xs text-[var(--accent-teal)] hover:underline"
            >
              All Markets
            </button>
          </div>
          <div className="overflow-x-auto flex-1 mt-2">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-[var(--text-muted)] border-b border-[var(--border-subtle)] text-left">
                  <th className="py-2 font-medium">Instrument</th>
                  <th className="py-2 font-medium text-right">Bid</th>
                  <th className="py-2 font-medium text-right">Ask</th>
                  <th className="py-2 font-medium text-right">24h</th>
                </tr>
              </thead>
              <tbody>
                {watchInstruments.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-[var(--text-muted)]">
                      No watchlist instruments loaded yet. Connect Capital.com API or sync the market catalogue.
                    </td>
                  </tr>
                ) : (
                  watchInstruments.map((inst) => {
                    const q = snapshot.quotes[inst.brokerEpic];
                    return (
                      <tr
                        key={inst.instrumentId}
                        onClick={() => setSelectedEpic(inst.brokerEpic)}
                        className="cursor-pointer border-b border-[var(--border-subtle)]/50 hover:bg-[var(--bg-surface-elevated)]"
                      >
                        <td className="py-2.5">
                          <div className="font-medium text-[var(--text-primary)]">{inst.brokerEpic}</div>
                          <div className="text-[11px] text-[var(--text-muted)]">
                            {inst.assetClass} · {inst.contractType}
                          </div>
                        </td>
                        <td className="py-2.5 text-right font-mono tabular-nums">{q?.bid ?? '—'}</td>
                        <td className="py-2.5 text-right font-mono tabular-nums">{q?.ask ?? '—'}</td>
                        <td
                          className={`py-2.5 text-right font-mono tabular-nums ${
                            (q?.changePct24h ?? 0) >= 0
                              ? 'text-[var(--positive)]'
                              : 'text-[var(--negative)]'
                          }`}
                        >
                          {q ? `${q.changePct24h >= 0 ? '+' : ''}${q.changePct24h}%` : '—'}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Bottom Split: Open Positions + Operational Readiness */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4">
          <div className="flex items-center justify-between pb-3 border-b border-[var(--border-subtle)]">
            <h2 className="font-display text-sm font-semibold">Open Positions ({env})</h2>
            <button
              type="button"
              onClick={() => setScreen('positions')}
              className="text-xs text-[var(--accent-teal)] hover:underline"
            >
              Manage Positions
            </button>
          </div>
          {openPositions.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--text-muted)]">
              No open positions in {env}. Open Order Entry to submit a risk-checked trade.
            </div>
          ) : (
            <div className="overflow-x-auto mt-2">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-[var(--text-muted)] border-b border-[var(--border-subtle)] text-left">
                    <th className="py-2 font-medium">Instrument</th>
                    <th className="py-2 font-medium">Side</th>
                    <th className="py-2 font-medium text-right">Size</th>
                    <th className="py-2 font-medium text-right">Entry</th>
                    <th className="py-2 font-medium text-right">Unrealized P&L</th>
                    <th className="py-2 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {openPositions.map((pos) => (
                    <tr key={pos.positionId} className="border-b border-[var(--border-subtle)]/50">
                      <td className="py-2.5 font-medium">{pos.brokerEpic}</td>
                      <td
                        className={`py-2.5 font-mono font-semibold ${
                          pos.direction === 'BUY' ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
                        }`}
                      >
                        {pos.direction}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{pos.size}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{pos.entryPrice}</td>
                      <td
                        className={`py-2.5 text-right font-mono tabular-nums ${
                          pos.unrealizedPnl >= 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
                        }`}
                      >
                        {pos.unrealizedPnl >= 0 ? '+' : ''}${pos.unrealizedPnl.toFixed(2)}
                      </td>
                      <td className="py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => runAction(() => api.closePosition(pos.positionId), `Closed ${pos.brokerEpic}`)}
                          className="px-2.5 py-1 text-[11px] rounded border border-[var(--border-strong)] hover:border-[var(--negative)] hover:text-[var(--negative)]"
                        >
                          Close
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="lg:col-span-5 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4">
          <div className="flex items-center justify-between pb-3 border-b border-[var(--border-subtle)]">
            <h2 className="font-display text-sm font-semibold">Operational Attention</h2>
            <button
              type="button"
              onClick={() => setScreen('system_health')}
              className="text-xs text-[var(--accent-teal)] hover:underline"
            >
              System Health
            </button>
          </div>
          <div className="divide-y divide-[var(--border-subtle)] mt-1">
            {snapshot.serviceHealth.slice(0, 5).map((svc) => (
              <div key={svc.service} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <div className="font-medium truncate">{svc.service}</div>
                  <div className="text-[11px] text-[var(--text-muted)] truncate">{svc.detail}</div>
                </div>
                <span
                  className={`font-mono text-[11px] font-semibold shrink-0 ${
                    svc.status === 'HEALTHY'
                      ? 'text-[var(--positive)]'
                      : svc.status === 'DEGRADED'
                      ? 'text-[var(--negative)]'
                      : 'text-[var(--warning)]'
                  }`}
                >
                  {svc.status}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

type CatalogCategory = 'ALL' | 'CFD' | AssetClass;

const ASSET_CATEGORY_TABS: Array<{ id: CatalogCategory; label: string }> = [
  { id: 'ALL', label: 'All Assets' },
  { id: 'CFD', label: 'CFDs' },
  { id: 'COMMODITY', label: 'Commodities' },
  { id: 'CRYPTO', label: 'Crypto' },
  { id: 'INTEREST_RATE', label: 'Interest Rates' },
  { id: 'CURRENCY', label: 'Currencies' },
  { id: 'INDEX', label: 'Indices' },
  { id: 'EQUITY', label: 'Shares' },
  { id: 'BOND', label: 'Bonds' },
  { id: 'ETF', label: 'ETFs' },
];

function formatAssetClassLabel(assetClass: AssetClass): string {
  switch (assetClass) {
    case 'COMMODITY':
      return 'Commodities';
    case 'CRYPTO':
      return 'Crypto';
    case 'INTEREST_RATE':
      return 'Interest Rates';
    case 'CURRENCY':
      return 'Currencies';
    case 'INDEX':
      return 'Indices';
    case 'EQUITY':
      return 'Shares';
    case 'BOND':
      return 'Bonds';
    case 'ETF':
      return 'ETFs';
  }
}

export function MarketWatchView() {
  const { snapshot, selectedEpic, setSelectedEpic, setScreen, runAction, safeCopyText } = useTrading();
  const [filter, setFilter] = useState<'ALL' | 'WATCHLIST'>('ALL');
  const [category, setCategory] = useState<CatalogCategory>('ALL');
  const [search, setSearch] = useState('');

  const counts = useMemo(() => {
    const instruments = snapshot?.instruments ?? [];
    const map: Record<string, number> = { ALL: instruments.length, CFD: 0 };
    for (const inst of instruments) {
      if (
        inst.contractType === 'CFD' ||
        inst.contractType === 'ROLLING_CASH' ||
        inst.contractType === 'DATED_CFD'
      ) {
        map.CFD = (map.CFD || 0) + 1;
      }
      map[inst.assetClass] = (map[inst.assetClass] || 0) + 1;
    }
    return map;
  }, [snapshot?.instruments]);

  if (!snapshot) return null;

  const rows = snapshot.instruments.filter((inst) => {
    if (filter === 'WATCHLIST' && !inst.inWatchlist) return false;
    if (category === 'CFD') {
      if (
        inst.contractType !== 'CFD' &&
        inst.contractType !== 'ROLLING_CASH' &&
        inst.contractType !== 'DATED_CFD'
      ) {
        return false;
      }
    } else if (category !== 'ALL' && inst.assetClass !== category) {
      return false;
    }
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      inst.brokerEpic.toLowerCase().includes(q) ||
      inst.displayName.toLowerCase().includes(q) ||
      inst.assetClass.toLowerCase().includes(q) ||
      formatAssetClassLabel(inst.assetClass).toLowerCase().includes(q)
    );
  });

  const exportCsv = () => {
    const header = 'Epic,Name,AssetClass,Category,ContractType,Provider,Bid,Ask,Spread,Status';
    const lines = rows.map((i) => {
      const q = snapshot.quotes[i.brokerEpic];
      return `${i.brokerEpic},"${i.displayName}",${i.assetClass},"${formatAssetClassLabel(i.assetClass)}",${i.contractType},Capital.com,${q?.bid ?? ''},${q?.ask ?? ''},${q?.spread ?? ''},${i.marketStatus}`;
    });
    safeCopyText('Market Watch CSV', [header, ...lines].join('\n'));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold">Market Watch</h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Exclusive Capital.com live bid/ask quotes across {rows.length} of {snapshot.instruments.length} markets.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={exportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
          >
            <Copy className="w-3.5 h-3.5" />
            Copy CSV
          </button>
          <button
            type="button"
            onClick={() =>
              runAction(
                () => api.syncInstruments(search.trim() || undefined, category),
                'Refreshed Capital.com market catalogue'
              )
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-[var(--accent-gold)] text-[var(--accent-gold-fg)]"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Sync Catalogue
          </button>
        </div>
      </div>

      <div className="space-y-2 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 bg-[var(--bg-input)] p-1 rounded-md border border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={() => setFilter('ALL')}
              className={`px-3 py-1 text-xs font-medium rounded ${
                filter === 'ALL'
                  ? 'bg-[var(--bg-surface)] text-[var(--accent-gold)]'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              All Markets ({snapshot.instruments.length})
            </button>
            <button
              type="button"
              onClick={() => setFilter('WATCHLIST')}
              className={`px-3 py-1 text-xs font-medium rounded ${
                filter === 'WATCHLIST'
                  ? 'bg-[var(--bg-surface)] text-[var(--accent-gold)]'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              Watchlist ({snapshot.instruments.filter((i) => i.inWatchlist).length})
            </button>
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter epic, name, or asset class..."
              className="w-full pl-8 pr-3 py-1.5 text-xs rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent-teal)]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[var(--border-subtle)]/60">
          {ASSET_CATEGORY_TABS.map((tab) => {
            const count = counts[tab.id] ?? 0;
            const active = category === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCategory(tab.id)}
                className={`px-2.5 py-1 text-[11px] font-medium rounded border transition-colors ${
                  active
                    ? 'bg-[var(--bg-surface-elevated)] border-[var(--accent-teal)] text-[var(--accent-teal)]'
                    : 'bg-[var(--bg-input)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {tab.label} <span className="font-mono opacity-75">({count})</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-[var(--text-muted)] border-b border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] text-left">
                <th className="py-2.5 px-3 font-medium">Watch</th>
                <th className="py-2.5 px-3 font-medium">Epic / Instrument</th>
                <th className="py-2.5 px-3 font-medium">Asset Class / Wrapper</th>
                <th className="py-2.5 px-3 font-medium text-right">Bid</th>
                <th className="py-2.5 px-3 font-medium text-right">Ask</th>
                <th className="py-2.5 px-3 font-medium text-right">Spread</th>
                <th className="py-2.5 px-3 font-medium text-right">Lev / Margin</th>
                <th className="py-2.5 px-3 font-medium text-right">Volume</th>
                <th className="py-2.5 px-3 font-medium text-right">24h</th>
                <th className="py-2.5 px-3 font-medium">Status</th>
                <th className="py-2.5 px-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={11} className="py-10 text-center text-[var(--text-muted)]">
                    No Capital.com markets match the current filter. Connect API Vault and click Sync Catalogue to load real instruments.
                  </td>
                </tr>
              ) : (
                rows.map((inst) => {
                  const q = snapshot.quotes[inst.brokerEpic];
                  return (
                    <tr
                      key={inst.instrumentId}
                      className={`border-b border-[var(--border-subtle)]/60 hover:bg-[var(--bg-surface-elevated)]/60 ${
                        selectedEpic === inst.brokerEpic ? 'bg-[var(--bg-surface-elevated)]' : ''
                      }`}
                    >
                      <td className="py-2.5 px-3">
                        <button
                          type="button"
                          onClick={() => runAction(() => api.toggleWatchlist(inst.instrumentId))}
                          className={inst.inWatchlist ? 'text-[var(--accent-gold)]' : 'text-[var(--text-muted)]'}
                        >
                          <Star className="w-4 h-4" fill={inst.inWatchlist ? 'currentColor' : 'none'} />
                        </button>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-[var(--text-primary)]">{inst.brokerEpic}</div>
                        <div className="text-[11px] text-[var(--text-muted)]">{inst.displayName}</div>
                      </td>
                      <td className="py-2.5 px-3 text-[var(--text-secondary)]">
                        {formatAssetClassLabel(inst.assetClass)} · {inst.contractType}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">{q?.bid ?? '—'}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">{q?.ask ?? '—'}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                        {q?.spread ?? '—'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[11px]">
                        {inst.spec.leverageMax}x ({inst.spec.marginFactorPct.toFixed(1)}%)
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[11px] text-[var(--text-secondary)]">
                        {q?.lastTradedVolume != null ? q.lastTradedVolume : '—'}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-mono tabular-nums ${
                          (q?.changePct24h ?? 0) >= 0 ? 'text-[var(--positive)]' : 'text-[var(--negative)]'
                        }`}
                      >
                        {q ? `${q.changePct24h >= 0 ? '+' : ''}${q.changePct24h}%` : '—'}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px]">
                        <span
                          className={
                            inst.marketStatus === 'TRADEABLE'
                              ? 'text-[var(--positive)]'
                              : 'text-[var(--warning)]'
                          }
                        >
                          {inst.marketStatus}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right space-x-2 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedEpic(inst.brokerEpic);
                            setScreen('charting');
                          }}
                          className="px-2 py-1 rounded border border-[var(--border-subtle)] hover:border-[var(--accent-teal)]"
                        >
                          Chart
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedEpic(inst.brokerEpic);
                            setScreen('order_entry');
                          }}
                          className="px-2.5 py-1 rounded bg-[var(--accent-gold)] text-[var(--accent-gold-fg)] font-medium"
                        >
                          Trade
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function InstrumentExplorerView() {
  const { snapshot, selectedEpic, setSelectedEpic, setScreen, runAction } = useTrading();
  const [assetFilter, setAssetFilter] = useState<CatalogCategory>('ALL');
  const [contractFilter, setContractFilter] = useState<'ALL' | ContractType>('ALL');
  const [query, setQuery] = useState('');

  const counts = useMemo(() => {
    const instruments = snapshot?.instruments ?? [];
    const map: Record<string, number> = { ALL: instruments.length, CFD: 0 };
    for (const inst of instruments) {
      if (
        inst.contractType === 'CFD' ||
        inst.contractType === 'ROLLING_CASH' ||
        inst.contractType === 'DATED_CFD'
      ) {
        map.CFD = (map.CFD || 0) + 1;
      }
      map[inst.assetClass] = (map[inst.assetClass] || 0) + 1;
    }
    return map;
  }, [snapshot?.instruments]);

  if (!snapshot) return null;

  const filtered = snapshot.instruments.filter((inst) => {
    if (assetFilter === 'CFD') {
      if (
        inst.contractType !== 'CFD' &&
        inst.contractType !== 'ROLLING_CASH' &&
        inst.contractType !== 'DATED_CFD'
      ) {
        return false;
      }
    } else if (assetFilter !== 'ALL' && inst.assetClass !== assetFilter) {
      return false;
    }
    if (contractFilter !== 'ALL' && inst.contractType !== contractFilter) return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      inst.brokerEpic.toLowerCase().includes(q) ||
      inst.displayName.toLowerCase().includes(q) ||
      inst.underlyingKind.toLowerCase().includes(q) ||
      formatAssetClassLabel(inst.assetClass).toLowerCase().includes(q) ||
      (inst.brokerCategory ?? '').toLowerCase().includes(q)
    );
  });

  const inspected =
    filtered.find((i) => i.brokerEpic === selectedEpic) ??
    filtered[0] ??
    snapshot.instruments.find((i) => i.brokerEpic === selectedEpic) ??
    snapshot.instruments[0];
  const inspectedQuote = inspected ? snapshot.quotes[inspected.brokerEpic] : undefined;
  const eligibilities = snapshot.strategyEligibilities.filter(
    (e) => e.instrumentId === inspected?.instrumentId
  );

  const triggerSync = (searchOverride?: string) => {
    const term = searchOverride !== undefined ? searchOverride : query.trim();
    runAction(
      () => api.syncInstruments(term || undefined, term ? undefined : assetFilter),
      term ? `Searched Capital.com for "${term}"` : 'Synced multi-asset Capital.com catalogue'
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold">Capital.com Multi-Asset Instrument Catalogue</h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Exclusive Capital.com CFDs across Commodities, Crypto, Interest Rates, Currencies, Indices, Shares, Bonds, and ETFs ({snapshot.instruments.length} live instruments).
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => triggerSync('')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-[var(--accent-gold)] text-[var(--accent-gold-fg)]"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Sync Full Catalogue
          </button>
        </div>
      </div>

      {/* Category Strip covering CFDs, Commodities, Crypto, Interest Rates, Currencies, Indices, Shares, Bonds, ETFs */}
      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-3 space-y-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {ASSET_CATEGORY_TABS.map((tab) => {
            const count = counts[tab.id] ?? 0;
            const active = assetFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setAssetFilter(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded border transition-colors ${
                  active
                    ? 'bg-[var(--bg-surface-elevated)] border-[var(--accent-gold)] text-[var(--accent-gold)]'
                    : 'bg-[var(--bg-input)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {tab.label} <span className="font-mono text-[11px] opacity-75">({count})</span>
              </button>
            );
          })}
        </div>

        {/* Multi-Axis Search & Contract Type Filter */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--border-subtle)]/60">
          <div className="relative flex-1 min-w-56">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && query.trim()) {
                  triggerSync(query.trim());
                }
              }}
              placeholder="Search epic or query Capital.com live (e.g. GOLD, BTCUSD, EURIBOR, TREASURY, US500, AAPL)..."
              className="w-full pl-8 pr-3 py-1.5 text-xs rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent-teal)]"
            />
          </div>
          <button
            type="button"
            disabled={!query.trim()}
            onClick={() => triggerSync(query.trim())}
            className="px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--accent-teal)] text-[var(--accent-teal)] disabled:opacity-40"
          >
            Search Capital.com Live
          </button>
          <select
            value={contractFilter}
            onChange={(e) => setContractFilter(e.target.value as 'ALL' | ContractType)}
            className="px-3 py-1.5 text-xs rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)]"
          >
            <option value="ALL">All Wrappers ({snapshot.instruments.length})</option>
            <option value="CFD">CFD Derivatives</option>
            <option value="ROLLING_CASH">Rolling Cash FX CFDs</option>
            <option value="DATED_CFD">Dated CFDs</option>
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <div className="lg:col-span-7 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
          <div className="max-h-[600px] overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 z-10">
                <tr className="text-[var(--text-muted)] border-b border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] text-left">
                  <th className="py-2.5 px-3 font-medium">Instrument</th>
                  <th className="py-2.5 px-3 font-medium">Category</th>
                  <th className="py-2.5 px-3 font-medium">Wrapper</th>
                  <th className="py-2.5 px-3 font-medium text-right">Bid / Ask</th>
                  <th className="py-2.5 px-3 font-medium">Eligibility</th>
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 px-4 text-center text-[var(--text-muted)] space-y-2">
                      <div>
                        No loaded Capital.com instruments match this filter.
                      </div>
                      <button
                        type="button"
                        onClick={() => triggerSync(query.trim())}
                        className="px-3 py-1.5 text-xs font-medium rounded border border-[var(--accent-gold)] text-[var(--accent-gold)]"
                      >
                        Query Capital.com Catalogue Now
                      </button>
                    </td>
                  </tr>
                ) : (
                  filtered.map((inst) => {
                    const q = snapshot.quotes[inst.brokerEpic];
                    const isSel = inspected?.instrumentId === inst.instrumentId;
                    return (
                      <tr
                        key={inst.instrumentId}
                        onClick={() => setSelectedEpic(inst.brokerEpic)}
                        className={`cursor-pointer border-b border-[var(--border-subtle)]/50 ${
                          isSel
                            ? 'bg-[var(--bg-surface-elevated)]'
                            : 'hover:bg-[var(--bg-surface-elevated)]/60'
                        }`}
                      >
                        <td className="py-2.5 px-3">
                          <div className="font-semibold">{inst.displayName}</div>
                          <div className="text-[11px] font-mono text-[var(--text-muted)]">
                            {inst.brokerEpic} · {inst.underlyingKind}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-[11px]">
                          <span className="font-medium text-[var(--text-primary)]">
                            {formatAssetClassLabel(inst.assetClass)}
                          </span>
                          {inst.brokerCategory && (
                            <div className="text-[10px] text-[var(--text-muted)]">
                              {inst.brokerCategory}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px]">{inst.contractType}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          {q ? `${q.bid} / ${q.ask}` : '—'}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px]">
                          <span
                            className={
                              inst.accountEligibility === 'ELIGIBLE'
                                ? 'text-[var(--positive)]'
                                : 'text-[var(--warning)]'
                            }
                          >
                            {inst.accountEligibility}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {inspected && (
          <div className="lg:col-span-5 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 space-y-4">
            <div className="flex items-start justify-between border-b border-[var(--border-subtle)] pb-3">
              <div>
                <div className="text-xs font-mono text-[var(--accent-teal)]">
                  {inspected.brokerEpic} · Capital.com Exclusive
                </div>
                <h2 className="font-display text-lg font-bold">{inspected.displayName}</h2>
                <div className="text-xs text-[var(--text-muted)]">
                  {formatAssetClassLabel(inspected.assetClass)} ({inspected.assetClass}) · {inspected.contractType}
                </div>
              </div>
              {inspectedQuote && (
                <div className="text-right font-mono tabular-nums">
                  <div className="text-sm font-bold">{inspectedQuote.bid} / {inspectedQuote.ask}</div>
                  <div className="text-[11px] text-[var(--text-muted)]">{inspectedQuote.source}</div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-xs font-mono tabular-nums">
              <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                <div className="text-[11px] text-[var(--text-muted)]">Broker Category / Type</div>
                <div className="mt-0.5 truncate">
                  {inspected.brokerCategory || formatAssetClassLabel(inspected.assetClass)}
                  {inspected.instrumentTypeRaw ? ` (${inspected.instrumentTypeRaw})` : ''}
                </div>
              </div>
              <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                <div className="text-[11px] text-[var(--text-muted)]">Tick / Contract Size</div>
                <div className="mt-0.5">
                  {inspected.spec.tickSize} / {inspected.spec.contractSize}
                </div>
              </div>
              <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                <div className="text-[11px] text-[var(--text-muted)]">Min / Max Size</div>
                <div className="mt-0.5">
                  {inspected.spec.minDealSize} – {inspected.spec.maxDealSize}
                </div>
              </div>
              <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                <div className="text-[11px] text-[var(--text-muted)]">Max Leverage / Margin</div>
                <div className="mt-0.5">
                  {inspected.spec.leverageMax}x ({inspected.spec.marginFactorPct}%)
                </div>
              </div>
              <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                <div className="text-[11px] text-[var(--text-muted)]">Overnight Fee (L / S)</div>
                <div className="mt-0.5">
                  {inspected.spec.overnightFeeLongPct}% / {inspected.spec.overnightFeeShortPct}%
                </div>
              </div>
              <div className="p-2.5 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]">
                <div className="text-[11px] text-[var(--text-muted)]">Min Stop / Volume</div>
                <div className="mt-0.5">
                  {inspected.spec.minStopDistancePct}% ·{' '}
                  {inspectedQuote?.lastTradedVolume != null
                    ? `${inspectedQuote.lastTradedVolume} (${inspectedQuote.volumeSemantics})`
                    : inspectedQuote?.volumeSemantics ?? 'UNAVAILABLE'}
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold">Strategy Compatibility Matrix</div>
                <button
                  type="button"
                  onClick={() =>
                    runAction(
                      () => api.getInstrumentDetails(inspected.brokerEpic),
                      `Verified live Capital.com dealing rules for ${inspected.brokerEpic}`
                    )
                  }
                  className="text-[11px] text-[var(--accent-teal)] hover:underline"
                >
                  Verify Live Spec
                </button>
              </div>
              {eligibilities.map((el) => (
                <div
                  key={el.strategyId}
                  className="flex items-center justify-between text-xs p-2 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]"
                >
                  <div>
                    <div className="font-mono text-[11px]">{el.strategyId}</div>
                    <div className="text-[11px] text-[var(--text-muted)]">{el.reasons[0]}</div>
                  </div>
                  <span
                    className={`font-mono text-[11px] font-semibold ${
                      el.result === 'ELIGIBLE'
                        ? 'text-[var(--positive)]'
                        : el.result === 'UNKNOWN'
                        ? 'text-[var(--warning)]'
                        : 'text-[var(--negative)]'
                    }`}
                  >
                    {el.result}
                  </span>
                </div>
              ))}
            </div>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => runAction(() => api.toggleWatchlist(inspected.instrumentId), 'Updated watchlist')}
                className="flex-1 py-2 text-xs font-medium rounded-md border border-[var(--border-subtle)] hover:border-[var(--accent-gold)]"
              >
                {inspected.inWatchlist ? 'Remove Watchlist' : 'Add to Watchlist'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedEpic(inspected.brokerEpic);
                  setScreen('order_entry');
                }}
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 text-xs font-semibold rounded-md bg-[var(--accent-gold)] text-[var(--accent-gold-fg)]"
              >
                Trade {inspected.brokerEpic}
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function AdvancedChartingView() {
  const { snapshot, selectedEpic, setSelectedEpic, setScreen } = useTrading();
  if (!snapshot) return null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold">Advanced Charting</h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Side-explicit Bid/Ask candlesticks, indicator studies, and broker position overlays.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {snapshot.instruments.length > 0 ? (
            <select
              value={selectedEpic}
              onChange={(e) => setSelectedEpic(e.target.value)}
              className="px-3 py-1.5 text-xs font-mono rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)]"
            >
              {snapshot.instruments.map((i) => (
                <option key={i.instrumentId} value={i.brokerEpic}>
                  {i.brokerEpic} — {i.displayName}
                </option>
              ))}
            </select>
          ) : (
            <button
              type="button"
              onClick={() => setScreen('api_credentials')}
              className="px-3.5 py-1.5 text-xs font-semibold rounded-md border border-[var(--accent-teal)] text-[var(--accent-teal)]"
            >
              Connect API Vault
            </button>
          )}
          <button
            type="button"
            disabled={snapshot.instruments.length === 0}
            onClick={() => setScreen('order_entry')}
            className="px-4 py-1.5 text-xs font-semibold rounded-md bg-[var(--accent-gold)] text-[var(--accent-gold-fg)] disabled:opacity-40"
          >
            Trade {selectedEpic}
          </button>
        </div>
      </div>

      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4">
        <CandlestickChart epic={snapshot.instruments.length > 0 ? selectedEpic : ''} height={500} />
      </div>

      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
        <span>
          Chart Data Provenance: Source {snapshot.quotes[selectedEpic]?.source ?? snapshot.activeMode} · Volume labeled VOLUME_UNCLASSIFIED unless exchange-verified · No synthetic Level II depth displayed.
        </span>
        <span className="font-mono text-[var(--text-muted)]">
          Drag plot to pan 2D · Wheel or drag bottom axis to zoom X · Drag price scale (or Shift+Wheel) to zoom Y · Double-click to reset
        </span>
      </div>
    </div>
  );
}

export function WorkspaceManagerView() {
  const { snapshot, setScreen, runAction } = useTrading();
  const [newName, setNewName] = useState('');

  if (!snapshot) return null;

  const createPreset = async () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    const base = snapshot.workspaces[0];
    const layoutId = `ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const res = await runAction(
      () =>
        api.saveWorkspace({
          ...base,
          layoutId,
          name: trimmed,
          description: 'Custom operator workspace preset',
          isDefault: false,
          updatedAt: new Date().toISOString(),
        }),
      `Created workspace "${trimmed}"`
    );
    if (res) {
      setNewName('');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold">Workspace Manager</h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Manage, activate, and customize saved multi-panel workstation layouts.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="New workspace name..."
            className="px-3 py-1.5 text-xs rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] outline-none"
          />
          <button
            type="button"
            onClick={createPreset}
            className="px-3.5 py-1.5 text-xs font-semibold rounded-md bg-[var(--accent-gold)] text-[var(--accent-gold-fg)]"
          >
            Create Layout
          </button>
        </div>
      </div>

      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-[var(--text-muted)] border-b border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] text-left">
              <th className="py-2.5 px-4 font-medium">Workspace Name</th>
              <th className="py-2.5 px-4 font-medium">Description</th>
              <th className="py-2.5 px-4 font-medium text-right">Widgets</th>
              <th className="py-2.5 px-4 font-medium">Updated</th>
              <th className="py-2.5 px-4 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.workspaces.map((ws) => {
              const active = ws.layoutId === snapshot.activeWorkspaceId;
              return (
                <tr key={ws.layoutId} className="border-b border-[var(--border-subtle)]/50">
                  <td className="py-3 px-4 font-semibold">
                    {ws.name}
                    {active && (
                      <span className="ml-2 font-mono text-[10px] text-[var(--accent-gold)]">ACTIVE</span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-[var(--text-secondary)]">{ws.description}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums">{ws.widgets.length}</td>
                  <td className="py-3 px-4 font-mono text-[var(--text-muted)]">
                    {new Date(ws.updatedAt).toLocaleString()}
                  </td>
                  <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => {
                        runAction(() => api.activateWorkspace(ws.layoutId), `Activated "${ws.name}"`);
                        setScreen('trading_workspace');
                      }}
                      className="px-2.5 py-1 rounded border border-[var(--border-subtle)] hover:border-[var(--accent-teal)]"
                    >
                      Open
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        runAction(() => api.activateWorkspace(ws.layoutId));
                        setScreen('workspace_editor');
                      }}
                      className="px-2.5 py-1 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]"
                    >
                      Edit Drag & Dock
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
