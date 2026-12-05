import React, { useEffect, useState } from 'react';
import { KeyRound, Lock, X } from 'lucide-react';
import { useTrading } from '../context/TradingContext.tsx';
import { api } from '../services/apiClient.ts';

export function AuthModal() {
  const { authModalOpen, setAuthModalOpen, notify, refreshSnapshot } = useTrading();
  const [passcodeClaimed, setPasscodeClaimed] = useState(true);
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!authModalOpen) {
      setPasscode('');
      setConfirmPasscode('');
      setError(null);
      return;
    }
    setError(null);
    api
      .getAuthStatus()
      .then((res) => setPasscodeClaimed(res.passcodeClaimed))
      .catch(() => {});

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAuthModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [authModalOpen, setAuthModalOpen]);

  if (!authModalOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!passcodeClaimed && passcode !== confirmPasscode) {
      setError('Passcodes do not match');
      return;
    }
    setSubmitting(true);
    try {
      if (passcodeClaimed) {
        await api.login(passcode);
        notify('SUCCESS', 'Operator session unlocked', 'Authorized for trade and config mutations.');
      } else {
        await api.claimPasscode(passcode);
        notify('SUCCESS', 'Operator passcode claimed', 'Control plane secured.');
      }
      setPasscode('');
      setConfirmPasscode('');
      setAuthModalOpen(false);
      await refreshSnapshot();
      // Trigger context auth flag via reload of snapshot; user can click action again or auto-retry fires
      window.dispatchEvent(new Event('atheer-auth-unlocked'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center px-4">
      <div className="w-full max-w-md bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-lg p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)] text-[var(--accent-gold)]">
              {passcodeClaimed ? <Lock className="w-4 h-4" /> : <KeyRound className="w-4 h-4" />}
            </div>
            <div>
              <h2 className="font-display text-base font-bold">
                {passcodeClaimed ? 'Unlock Operator Session' : 'Set Initial Operator Passcode'}
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                {passcodeClaimed
                  ? 'Required for order submission, credential vault access, and config revisions.'
                  : 'First-run setup: claim your operator passcode to protect trading and configuration mutations.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setAuthModalOpen(false)}
            className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Operator Passcode
            </label>
            <input
              type="password"
              required
              minLength={6}
              autoFocus
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              placeholder="Minimum 6 characters"
              className="w-full px-3 py-2 text-sm rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)] text-[var(--text-primary)] outline-none focus:border-[var(--accent-gold)]"
            />
          </div>

          {!passcodeClaimed && (
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Confirm Passcode
              </label>
              <input
                type="password"
                required
                minLength={6}
                value={confirmPasscode}
                onChange={(e) => setConfirmPasscode(e.target.value)}
                placeholder="Repeat operator passcode"
                className="w-full px-3 py-2 text-sm rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)] text-[var(--text-primary)] outline-none focus:border-[var(--accent-gold)]"
              />
            </div>
          )}

          {error && (
            <div className="text-xs text-[var(--negative)] bg-[var(--negative)]/10 border border-[var(--negative)]/30 rounded px-3 py-2">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setAuthModalOpen(false)}
              className="px-3.5 py-2 text-xs font-medium rounded-md border border-[var(--border-subtle)] text-[var(--text-secondary)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-gold)] text-[var(--accent-gold-fg)] disabled:opacity-60"
            >
              {submitting ? 'Verifying...' : passcodeClaimed ? 'Unlock Session' : 'Claim & Unlock'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
