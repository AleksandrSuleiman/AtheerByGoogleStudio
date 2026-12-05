import React, { useEffect, useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
import { useTrading } from '../context/TradingContext.tsx';
import { NAV_ITEMS } from '../types/trading.ts';

export function CommandPalette() {
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    snapshot,
    setScreen,
    setSelectedEpic,
  } = useTrading();
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!commandPaletteOpen) {
      setQuery('');
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCommandPaletteOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [commandPaletteOpen, setCommandPaletteOpen]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const screens = NAV_ITEMS.filter(
      (n) =>
        !q ||
        n.label.toLowerCase().includes(q) ||
        n.specRef.toLowerCase().includes(q) ||
        n.keywords.some((k) => k.includes(q))
    ).slice(0, 7);

    const instruments = (snapshot?.instruments ?? [])
      .filter(
        (i) =>
          !q ||
          i.brokerEpic.toLowerCase().includes(q) ||
          i.displayName.toLowerCase().includes(q) ||
          i.assetClass.toLowerCase().includes(q)
      )
      .slice(0, 6);

    return { screens, instruments };
  }, [query, snapshot?.instruments]);

  if (!commandPaletteOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-start justify-center pt-20 px-4"
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div
        className="w-full max-w-xl bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-lg shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-[var(--border-subtle)]">
          <Search className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search instruments, epics, or workstation screens..."
            className="flex-1 bg-transparent text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
          />
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(false)}
            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-96 overflow-y-auto divide-y divide-[var(--border-subtle)]">
          {results.instruments.length > 0 && (
            <div className="p-2">
              <div className="px-2 py-1 text-[11px] font-medium text-[var(--text-muted)]">
                Instruments
              </div>
              {results.instruments.map((inst) => {
                const quote = snapshot?.quotes[inst.brokerEpic];
                return (
                  <button
                    key={inst.instrumentId}
                    type="button"
                    onClick={() => {
                      setSelectedEpic(inst.brokerEpic);
                      setScreen('charting');
                      setCommandPaletteOpen(false);
                    }}
                    className="w-full flex items-center justify-between px-3 py-2 rounded text-left text-xs hover:bg-[var(--bg-surface-elevated)]"
                  >
                    <div>
                      <span className="font-semibold text-[var(--text-primary)]">{inst.brokerEpic}</span>
                      <span className="ml-2 text-[var(--text-secondary)]">{inst.displayName}</span>
                      <span className="ml-2 text-[var(--text-muted)]">
                        {inst.assetClass} · {inst.contractType}
                      </span>
                    </div>
                    <span className="font-mono tabular-nums text-[var(--accent-teal)]">
                      {quote ? `${quote.bid} / ${quote.ask}` : '—'}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {results.screens.length > 0 && (
            <div className="p-2">
              <div className="px-2 py-1 text-[11px] font-medium text-[var(--text-muted)]">
                Workstation Screens
              </div>
              {results.screens.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setScreen(item.id);
                    setCommandPaletteOpen(false);
                  }}
                  className="w-full flex items-center justify-between px-3 py-2 rounded text-left text-xs hover:bg-[var(--bg-surface-elevated)]"
                >
                  <span className="font-medium text-[var(--text-primary)]">{item.label}</span>
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">
                    {item.group} · {item.specRef}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
