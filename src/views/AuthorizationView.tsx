import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  FileSignature,
  PauseCircle,
  ShieldCheck,
  XOctagon,
} from 'lucide-react';
import { useTrading } from '../context/TradingContext.tsx';
import { api } from '../services/apiClient.ts';
import type {
  AssetClass,
  BrokerEnvironment,
  OrderType,
  OwnerAuthorizationScope,
  RevocationPolicy,
} from '../types/trading.ts';

const ALL_ASSET_CLASSES: AssetClass[] = [
  'CURRENCY',
  'COMMODITY',
  'INDEX',
  'EQUITY',
  'ETF',
  'CRYPTO',
  'BOND',
  'INTEREST_RATE',
];

const ALL_ORDER_TYPES: OrderType[] = ['MARKET', 'LIMIT', 'STOP'];

export function AuthorizationView() {
  const { snapshot, runAction, notify } = useTrading();
  const agreement = snapshot?.authorizationAgreement;

  const [ownerIdentity, setOwnerIdentity] = useState(
    agreement?.ownerIdentity || snapshot?.preferences.displayName || 'Account Owner'
  );
  const [ackDisclosure, setAckDisclosure] = useState(
    Boolean(agreement?.legalDisclosuresAcknowledged)
  );
  const [scopeDraft, setScopeDraft] = useState<OwnerAuthorizationScope | null>(
    agreement?.scope ?? null
  );
  const [epicsInput, setEpicsInput] = useState(
    agreement?.scope.allowedEpics.join(', ') ?? ''
  );
  const [suspendReason, setSuspendReason] = useState('');
  const [auditVerification, setAuditVerification] = useState<{
    valid: boolean;
    checkedCount: number;
    brokenAtAuditId?: string;
    reason?: string;
    totalAuditEntries: number;
    verifiedAt: string;
  } | null>(null);

  useEffect(() => {
    if (!agreement) return;
    setOwnerIdentity(agreement.ownerIdentity);
    setAckDisclosure(agreement.legalDisclosuresAcknowledged);
    setScopeDraft(agreement.scope);
    setEpicsInput(agreement.scope.allowedEpics.join(', '));
  }, [agreement]);

  if (!snapshot || !agreement || !scopeDraft) return null;

  const toggleEnv = (env: BrokerEnvironment) => {
    const exists = scopeDraft.enabledEnvironments.includes(env);
    const next = exists
      ? scopeDraft.enabledEnvironments.filter((e) => e !== env)
      : [...scopeDraft.enabledEnvironments, env];
    if (next.length === 0) return;
    setScopeDraft({ ...scopeDraft, enabledEnvironments: next });
  };

  const toggleAssetClass = (ac: AssetClass) => {
    const exists = scopeDraft.allowedAssetClasses.includes(ac);
    const next = exists
      ? scopeDraft.allowedAssetClasses.filter((a) => a !== ac)
      : [...scopeDraft.allowedAssetClasses, ac];
    if (next.length === 0) return;
    setScopeDraft({ ...scopeDraft, allowedAssetClasses: next });
  };

  const toggleOrderType = (ot: OrderType) => {
    const exists = scopeDraft.allowedOrderTypes.includes(ot);
    const next = exists
      ? scopeDraft.allowedOrderTypes.filter((o) => o !== ot)
      : [...scopeDraft.allowedOrderTypes, ot];
    if (next.length === 0) return;
    setScopeDraft({ ...scopeDraft, allowedOrderTypes: next });
  };

  const buildCleanedScope = (): OwnerAuthorizationScope => ({
    ...scopeDraft,
    allowedEpics: epicsInput
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean),
    maxOrderQuantity: Math.max(0.0001, Number(scopeDraft.maxOrderQuantity) || 25),
    maxDailyTrades: Math.max(1, Math.round(Number(scopeDraft.maxDailyTrades) || 120)),
  });

  const handleAccept = async () => {
    if (!ackDisclosure) {
      notify(
        'WARNING',
        'Disclosure acknowledgment required',
        'Confirm legal and broker authority disclosures before activating.'
      );
      return;
    }
    await runAction(
      () =>
        api.acceptAuthorization({
          ownerIdentity: ownerIdentity.trim() || 'Account Owner',
          legalDisclosuresAcknowledged: true,
          scope: buildCleanedScope(),
        }),
      'Owner Trading Authorization activated'
    );
  };

  const handleSaveScope = async () => {
    await runAction(
      () => api.updateAuthorizationScope(buildCleanedScope()),
      'Updated Owner Authorization scope'
    );
  };

  const handleVerifyAudit = async () => {
    try {
      const res = await api.verifyAuditChain();
      setAuditVerification(res);
      notify(
        res.valid ? 'SUCCESS' : 'ERROR',
        res.valid ? 'Audit SHA-256 chain verified' : 'Audit hash-chain integrity failure',
        res.valid ? `${res.checkedCount} immutable audit records verified.` : res.reason
      );
    } catch (err) {
      notify('ERROR', 'Verification failed', err instanceof Error ? err.message : undefined);
    }
  };

  const statusTone =
    agreement.status === 'ACTIVE'
      ? 'text-[var(--positive)] border-[var(--positive)]/40 bg-[var(--positive)]/10'
      : agreement.status === 'SUSPENDED'
      ? 'text-[var(--warning)] border-[var(--warning)]/40 bg-[var(--warning)]/10'
      : 'text-[var(--negative)] border-[var(--negative)]/40 bg-[var(--negative)]/10';

  const aiStatus = snapshot.aiProviderStatus;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-bold">
            Owner Trading Authorization &amp; AI Execution Consent
          </h1>
          <p className="text-xs text-[var(--text-secondary)]">
            Binding execution authority contract enforced on every manual, strategy, and Atheer AI order before OMS submission.
          </p>
        </div>
        <div className={`px-3 py-1.5 rounded-md border font-mono text-xs font-bold ${statusTone}`}>
          {agreement.agreementId} · v{agreement.agreementVersion} · {agreement.status}
        </div>
      </div>

      {/* Top Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-3.5">
          <div className="text-[var(--text-muted)]">Authorized Owner</div>
          <div className="mt-1 font-semibold">{agreement.ownerIdentity}</div>
          <div className="mt-0.5 text-[11px] font-mono text-[var(--text-muted)]">
            Accepted:{' '}
            {agreement.acceptedAt ? new Date(agreement.acceptedAt).toLocaleString() : 'Pending'}
          </div>
        </div>
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-3.5">
          <div className="text-[var(--text-muted)]">Applicable Risk Revisions</div>
          <div className="mt-1 font-mono font-semibold">
            DEMO Rev {agreement.applicableRiskPolicyRevision.DEMO} · LIVE Rev{' '}
            {agreement.applicableRiskPolicyRevision.LIVE}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
            Updated {new Date(agreement.lastModifiedAt).toLocaleTimeString()}
          </div>
        </div>
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-3.5">
          <div className="text-[var(--text-muted)]">Masked Broker Accounts</div>
          <div className="mt-1 font-mono font-semibold">
            {agreement.maskedAccountRefs
              .map((r) => `${r.environment}: ${r.accountRefMasked}`)
              .join(' · ')}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
            Environments: {scopeDraft.enabledEnvironments.join(', ')}
          </div>
        </div>
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-3.5">
          <div className="text-[var(--text-muted)]">Revocation Policy</div>
          <div className="mt-1 font-mono font-semibold text-[var(--accent-gold)]">
            {scopeDraft.revocationPolicy}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
            Open positions remain protected unless HALT_ALL
          </div>
        </div>
      </div>

      {/* Agreement Disclosure & Authority Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-7 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-5 space-y-4">
          <div className="flex items-center gap-2 pb-2 border-b border-[var(--border-subtle)]">
            <FileSignature className="w-4 h-4 text-[var(--accent-gold)]" />
            <h2 className="font-display text-sm font-semibold">{agreement.title}</h2>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Owner Legal / Desk Identity
            </label>
            <input
              type="text"
              value={ownerIdentity}
              onChange={(e) => setOwnerIdentity(e.target.value)}
              className="w-full px-3 py-2 text-xs rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)]"
            />
          </div>

          <div className="p-3.5 rounded-md bg-[var(--bg-input)] border border-[var(--border-subtle)] text-xs leading-relaxed text-[var(--text-secondary)]">
            {agreement.disclosureText}
          </div>

          <label className="flex items-start gap-2.5 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={ackDisclosure}
              onChange={(e) => setAckDisclosure(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              I acknowledge the legal disclosures, broker CFD leverage risks, automated/AI autonomous execution authority, and central risk policy limits defined above.
            </span>
          </label>

          {/* Authorization Scope Matrix */}
          <div className="space-y-3 pt-2 border-t border-[var(--border-subtle)]">
            <div className="text-xs font-semibold">Permitted Execution Scope</div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <div className="text-[11px] text-[var(--text-muted)] mb-1">
                  Authorized Environments
                </div>
                <div className="flex gap-2">
                  {(['DEMO', 'LIVE'] as const).map((env) => (
                    <button
                      key={env}
                      type="button"
                      onClick={() => toggleEnv(env)}
                      className={`px-3 py-1.5 rounded border font-mono text-xs font-semibold ${
                        scopeDraft.enabledEnvironments.includes(env)
                          ? 'border-[var(--accent-teal)] text-[var(--accent-teal)] bg-[var(--accent-teal)]/10'
                          : 'border-[var(--border-subtle)] text-[var(--text-muted)] bg-[var(--bg-input)]'
                      }`}
                    >
                      {env}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-[11px] text-[var(--text-muted)] mb-1">Allowed Order Types</div>
                <div className="flex gap-1.5">
                  {ALL_ORDER_TYPES.map((ot) => (
                    <button
                      key={ot}
                      type="button"
                      onClick={() => toggleOrderType(ot)}
                      className={`px-2.5 py-1.5 rounded border font-mono text-xs ${
                        scopeDraft.allowedOrderTypes.includes(ot)
                          ? 'border-[var(--accent-gold)] text-[var(--accent-gold)] bg-[var(--accent-gold)]/10'
                          : 'border-[var(--border-subtle)] text-[var(--text-muted)] bg-[var(--bg-input)]'
                      }`}
                    >
                      {ot}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div>
              <div className="text-[11px] text-[var(--text-muted)] mb-1">
                Authorized Capital.com Asset Classes
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ALL_ASSET_CLASSES.map((ac) => (
                  <button
                    key={ac}
                    type="button"
                    onClick={() => toggleAssetClass(ac)}
                    className={`px-2 py-1 rounded border font-mono text-[11px] ${
                      scopeDraft.allowedAssetClasses.includes(ac)
                        ? 'border-[var(--accent-teal)] text-[var(--accent-teal)] bg-[var(--accent-teal)]/10'
                        : 'border-[var(--border-subtle)] text-[var(--text-muted)] bg-[var(--bg-input)]'
                    }`}
                  >
                    {ac}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs pt-1">
              {[
                ['allowManualTrading', 'Manual Operator Orders'],
                ['allowAutomatedTrading', 'Automated Strategy Execution'],
                ['allowAiAutonomousExecution', 'Atheer AI (ATIE) Autonomous Execution'],
                ['allowPositionManagement', 'Active Position Management (Close/Amend)'],
                ['allowStopLossTakeProfitAdjustments', 'Supervision SL/TP Adjustments'],
                ['allowOrderModificationCancellation', 'Order Modification / Cancellation'],
              ].map(([key, label]) => {
                const k = key as keyof OwnerAuthorizationScope;
                return (
                  <label
                    key={key}
                    className="flex items-center justify-between p-2 rounded bg-[var(--bg-input)] border border-[var(--border-subtle)] cursor-pointer"
                  >
                    <span>{label}</span>
                    <input
                      type="checkbox"
                      checked={Boolean(scopeDraft[k])}
                      onChange={(e) =>
                        setScopeDraft({ ...scopeDraft, [k]: e.target.checked })
                      }
                    />
                  </label>
                );
              })}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                  Max Order Qty
                </label>
                <input
                  type="number"
                  min={0.01}
                  step={0.1}
                  value={scopeDraft.maxOrderQuantity}
                  onChange={(e) =>
                    setScopeDraft({
                      ...scopeDraft,
                      maxOrderQuantity: Number(e.target.value),
                    })
                  }
                  className="w-full px-2.5 py-1.5 font-mono rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                  Max Daily Trades
                </label>
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={scopeDraft.maxDailyTrades}
                  onChange={(e) =>
                    setScopeDraft({
                      ...scopeDraft,
                      maxDailyTrades: Number(e.target.value),
                    })
                  }
                  className="w-full px-2.5 py-1.5 font-mono rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                  Revocation Policy
                </label>
                <select
                  value={scopeDraft.revocationPolicy}
                  onChange={(e) =>
                    setScopeDraft({
                      ...scopeDraft,
                      revocationPolicy: e.target.value as RevocationPolicy,
                    })
                  }
                  className="w-full px-2.5 py-1.5 font-mono rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]"
                >
                  <option value="BLOCK_NEW_AND_CANCEL_PENDING">
                    Block New &amp; Cancel Pending
                  </option>
                  <option value="BLOCK_NEW_AND_KEEP_EXISTING">
                    Block New &amp; Keep Existing
                  </option>
                  <option value="HALT_ALL">Halt All Execution</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                Allowed Epics Whitelist (leave blank for all eligible Capital.com CFD epics)
              </label>
              <input
                type="text"
                value={epicsInput}
                onChange={(e) => setEpicsInput(e.target.value)}
                placeholder="e.g. GOLD, EURUSD, US500, BTCUSD (empty = all CFDs)"
                className="w-full px-3 py-1.5 text-xs font-mono rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-2">
              <button
                type="button"
                onClick={handleAccept}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md bg-[var(--accent-gold)] text-[var(--accent-gold-fg)]"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                {agreement.status === 'ACTIVE'
                  ? 'Re-Sign & Save Agreement'
                  : 'Accept & Activate Authorization'}
              </button>
              <button
                type="button"
                onClick={handleSaveScope}
                className="px-3.5 py-2 text-xs font-semibold rounded-md border border-[var(--accent-teal)] text-[var(--accent-teal)]"
              >
                Save Scope Changes
              </button>
            </div>
          </div>
        </div>

        {/* Right Column: Suspend/Revoke, AI Provider, Audit Verification */}
        <div className="lg:col-span-5 space-y-4">
          <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 space-y-3">
            <h2 className="font-display text-sm font-semibold">
              Immediate Authority Controls
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              Suspending or revoking blocks all new manual, strategy, and AI entries immediately while preserving open position supervision unless HALT_ALL is active.
            </p>
            <input
              type="text"
              value={suspendReason}
              onChange={(e) => setSuspendReason(e.target.value)}
              placeholder="Optional reason (e.g. Macro event halt / Owner review)"
              className="w-full px-3 py-1.5 text-xs rounded bg-[var(--bg-input)] border border-[var(--border-subtle)]"
            />
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() =>
                  runAction(
                    () => api.suspendAuthorization(suspendReason || undefined),
                    'Authorization suspended'
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded border border-[var(--warning)] text-[var(--warning)] bg-[var(--warning)]/10"
              >
                <PauseCircle className="w-3.5 h-3.5" />
                Suspend Agreement
              </button>
              <button
                type="button"
                onClick={() =>
                  runAction(
                    () =>
                      api.revokeAuthorization({
                        reason: suspendReason || undefined,
                        revocationPolicy: scopeDraft.revocationPolicy,
                      }),
                    'Authorization revoked'
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded bg-[var(--negative)] text-white"
              >
                <XOctagon className="w-3.5 h-3.5" />
                Revoke Authorization
              </button>
            </div>
          </div>

          {aiStatus && (
            <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Bot className="w-4 h-4 text-[var(--accent-teal)]" />
                  <h2 className="font-display text-sm font-semibold">
                    Provider-Independent AI Engine
                  </h2>
                </div>
                <span className="font-mono text-[11px] text-[var(--accent-teal)]">
                  {aiStatus.modelName}
                </span>
              </div>
              <div className="space-y-2">
                {aiStatus.availableProviders.map((prov) => {
                  const active = prov.providerId === aiStatus.activeProviderId;
                  return (
                    <button
                      key={prov.providerId}
                      type="button"
                      onClick={() =>
                        runAction(
                          () => api.setAiProvider(prov.providerId),
                          `Switched AI provider to ${prov.label}`
                        )
                      }
                      className={`w-full flex items-center justify-between px-3 py-2 rounded border text-xs ${
                        active
                          ? 'border-[var(--accent-gold)] bg-[var(--accent-gold)]/10 font-semibold'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-input)]'
                      }`}
                    >
                      <span>{prov.label}</span>
                      <span className="font-mono text-[11px]">
                        {active ? 'ACTIVE' : prov.configured ? 'READY' : 'NEEDS KEY'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[var(--positive)]" />
                <h2 className="font-display text-sm font-semibold">
                  Tamper-Evident Audit Hash Chain
                </h2>
              </div>
              <button
                type="button"
                onClick={handleVerifyAudit}
                className="px-3 py-1.5 text-xs font-semibold rounded border border-[var(--accent-teal)] text-[var(--accent-teal)]"
              >
                Verify SHA-256 Chain
              </button>
            </div>
            {auditVerification && (
              <div
                className={`p-3 rounded border text-xs ${
                  auditVerification.valid
                    ? 'border-[var(--positive)]/40 bg-[var(--positive)]/10 text-[var(--positive)]'
                    : 'border-[var(--negative)]/40 bg-[var(--negative)]/10 text-[var(--negative)]'
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  {auditVerification.valid ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5" />
                  )}
                  {auditVerification.valid
                    ? `INTACT (${auditVerification.checkedCount} SHA-256 linked entries)`
                    : `CHAIN BROKEN at ${auditVerification.brokenAtAuditId}: ${auditVerification.reason}`}
                </div>
                <div className="mt-1 text-[11px] font-mono opacity-80">
                  Verified: {new Date(auditVerification.verifiedAt).toLocaleString()}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Revision History Table */}
      <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] font-display text-sm font-semibold">
          Authorization Agreement Audit History ({agreement.history.length})
        </div>
        <div className="overflow-x-auto max-h-64">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-[var(--text-muted)] border-b border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] text-left">
                <th className="py-2 px-3 font-medium">Timestamp</th>
                <th className="py-2 px-3 font-medium">Action</th>
                <th className="py-2 px-3 font-medium">Actor</th>
                <th className="py-2 px-3 font-medium">Summary</th>
              </tr>
            </thead>
            <tbody>
              {agreement.history.map((h) => (
                <tr key={h.eventId} className="border-b border-[var(--border-subtle)]/50">
                  <td className="py-2 px-3 font-mono text-[11px] whitespace-nowrap">
                    {new Date(h.timestamp).toLocaleString()}
                  </td>
                  <td className="py-2 px-3 font-mono font-semibold text-[var(--accent-teal)]">
                    {h.action}
                  </td>
                  <td className="py-2 px-3">{h.actor}</td>
                  <td className="py-2 px-3 text-[var(--text-secondary)]">{h.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
