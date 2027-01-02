import {
  DEFAULT_GEMINI_4_MODEL,
  DEFAULT_GEMINI_THINKING_LEVEL,
  formatMoney,
  resolveThinkingLevelForModel,
  type Account,
  type AccountBalanceMergeMode,
  type AccountId,
  type Gemini4Model,
  type GeminiKeyStatus,
  type GeminiModelSettings,
  type GeminiThinkingLevel,
  type MergeAccountsBody,
  type MergeAccountsResult,
  type PendingAccountApproval,
  type ResolvePendingAccountApprovalBody,
  type UpdateGeminiKeyBody,
  type UpdateGeminiModelSettingsBody,
} from '@clairflux/shared';
import {
  memo,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';
import type {
  ConsolidateRevolutActionResult,
  GeminiKeyActionResult,
  GeminiModelSettingsActionResult,
  MergeAccountsActionResult,
  ResolvePendingApprovalActionResult,
  TestGeminiKeyActionResult,
} from '../../offline/useOfflineStore';
import { useBackdropDismiss } from '../../ui/useBackdropDismiss';
import { BANK_LABELS } from '../dashboard/types';
import { GeminiModelSettingsSection } from './GeminiModelSettingsSection';
import { PendingAccountApprovalsList } from './PendingAccountApprovalsList';

export interface SettingsDialogProps {
  readonly open: boolean;
  readonly accounts: readonly Account[];
  readonly pendingApprovals?: readonly PendingAccountApproval[] | undefined;
  readonly isOnline: boolean;
  readonly onClose: () => void;
  readonly onGetGeminiKeyStatus: () => Promise<GeminiKeyActionResult>;
  readonly onUpdateGeminiKey: (payload: UpdateGeminiKeyBody) => Promise<GeminiKeyActionResult>;
  readonly onResetGeminiKey: () => Promise<GeminiKeyActionResult>;
  readonly onTestGeminiKey: () => Promise<TestGeminiKeyActionResult>;
  readonly onGetGeminiModelSettings?: (() => Promise<GeminiModelSettingsActionResult>) | undefined;
  readonly onUpdateGeminiModelSettings?:
    | ((payload: UpdateGeminiModelSettingsBody) => Promise<GeminiModelSettingsActionResult>)
    | undefined;
  readonly onResetGeminiModelSettings?: (() => Promise<GeminiModelSettingsActionResult>) | undefined;
  readonly onConsolidateRevolut: () => Promise<ConsolidateRevolutActionResult>;
  readonly onMergeAccounts?:
    | ((payload: MergeAccountsBody) => Promise<MergeAccountsActionResult>)
    | undefined;
  readonly onResolvePendingAccountApproval?:
    | ((
        approvalId: string,
        payload: ResolvePendingAccountApprovalBody,
      ) => Promise<ResolvePendingApprovalActionResult>)
    | undefined;
}

function formatSourceLabel(status: GeminiKeyStatus | null, isOnline: boolean): string {
  if (status === null) {
    return isOnline ? 'Chargement…' : 'Indisponible hors-ligne';
  }
  if (!status.configured) {
    return 'Aucune clé configurée';
  }
  return status.source === 'database'
    ? 'Clé personnalisée (stockée chiffrée sur le serveur)'
    : 'Configuration serveur par défaut';
}

export const SettingsDialog = memo(function SettingsDialog({
  open,
  accounts,
  pendingApprovals = [],
  isOnline,
  onClose,
  onGetGeminiKeyStatus,
  onUpdateGeminiKey,
  onResetGeminiKey,
  onTestGeminiKey,
  onGetGeminiModelSettings,
  onUpdateGeminiModelSettings,
  onResetGeminiModelSettings,
  onConsolidateRevolut,
  onMergeAccounts,
  onResolvePendingAccountApproval,
}: SettingsDialogProps): ReactElement {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const modelSettingsRef = useRef<GeminiModelSettings | null>(null);
  const titleId = useId();
  const keyInputId = useId();
  const mergeTargetSelectId = useId();
  const mergeNicknameInputId = useId();

  const [keyStatus, setKeyStatus] = useState<GeminiKeyStatus | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState<string>('');
  const [showKey, setShowKey] = useState<boolean>(false);
  const [modelSettings, setModelSettings] = useState<GeminiModelSettings | null>(null);
  const [selectedModel, setSelectedModel] = useState<Gemini4Model>(DEFAULT_GEMINI_4_MODEL);
  const [selectedThinkingLevel, setSelectedThinkingLevel] = useState<GeminiThinkingLevel>(
    DEFAULT_GEMINI_THINKING_LEVEL,
  );
  const [busyAction, setBusyAction] = useState<
    | 'loading'
    | 'testing'
    | 'saving'
    | 'resetting'
    | 'saving_model'
    | 'resetting_model'
    | 'consolidating'
    | 'merging'
    | null
  >(null);
  const [geminiFeedback, setGeminiFeedback] = useState<{
    readonly ok: boolean;
    readonly message: string;
  } | null>(null);
  const [modelFeedback, setModelFeedback] = useState<{
    readonly ok: boolean;
    readonly message: string;
  } | null>(null);
  const [revolutFeedback, setRevolutFeedback] = useState<{
    readonly ok: boolean;
    readonly message: string;
  } | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState<string>('');
  const [mergeSourceIds, setMergeSourceIds] = useState<readonly string[]>([]);
  const [mergeBalanceMode, setMergeBalanceMode] =
    useState<AccountBalanceMergeMode>('latest_statement');
  const [mergeTargetNickname, setMergeTargetNickname] = useState<string>('');
  const [mergePreview, setMergePreview] = useState<MergeAccountsResult | null>(null);
  const [mergeFeedback, setMergeFeedback] = useState<{
    readonly ok: boolean;
    readonly message: string;
  } | null>(null);

  const revolutAccounts = useMemo(
    () => accounts.filter((account) => account.bank === 'revolut'),
    [accounts],
  );

  const activePendingApprovals = useMemo(
    () => pendingApprovals.filter((item) => item.status === 'pending'),
    [pendingApprovals],
  );

  const effectiveMergeTarget = useMemo<Account | null>(() => {
    const chosen = accounts.find((acc) => acc.id === mergeTargetId);
    if (chosen !== undefined) {
      return chosen;
    }
    // Prefer an account from a bank+currency pair that has >= 2 accounts
    const withSibling = accounts.find((candidate) =>
      accounts.some(
        (other) =>
          other.id !== candidate.id &&
          other.bank === candidate.bank &&
          other.currency === candidate.currency,
      ),
    );
    return withSibling ?? accounts[0] ?? null;
  }, [accounts, mergeTargetId]);

  const compatibleSourceAccounts = useMemo(() => {
    if (effectiveMergeTarget === null) {
      return [];
    }
    return accounts.filter(
      (acc) =>
        acc.id !== effectiveMergeTarget.id &&
        acc.bank === effectiveMergeTarget.bank &&
        acc.currency === effectiveMergeTarget.currency,
    );
  }, [accounts, effectiveMergeTarget]);

  const activeMergeSourceIds = useMemo(() => {
    const validIds = new Set<string>(compatibleSourceAccounts.map((acc) => acc.id));
    return mergeSourceIds.filter((id) => validIds.has(id));
  }, [compatibleSourceAccounts, mergeSourceIds]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) {
      return;
    }
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    if (!open) {
      setBusyAction(null);
      setGeminiFeedback(null);
      setModelFeedback(null);
      setRevolutFeedback(null);
      setMergeFeedback(null);
      if (modelSettingsRef.current !== null) {
        setSelectedModel(modelSettingsRef.current.model);
        setSelectedThinkingLevel(modelSettingsRef.current.thinking_level);
      }
      return;
    }
    if (!isOnline) {
      setBusyAction((prev) => (prev === 'loading' ? null : prev));
      return;
    }
    let cancelled = false;
    setGeminiFeedback(null);
    setModelFeedback(null);
    setBusyAction('loading');
    void (async () => {
      try {
        const [keyRes, modelRes] = await Promise.all([
          onGetGeminiKeyStatus(),
          onGetGeminiModelSettings !== undefined
            ? onGetGeminiModelSettings()
            : Promise.resolve(null),
        ]);
        if (cancelled) {
          return;
        }
        if (keyRes.ok) {
          setKeyStatus(keyRes.status);
        } else {
          setGeminiFeedback({ ok: false, message: keyRes.message });
        }
        if (modelRes !== null) {
          if (modelRes.ok) {
            modelSettingsRef.current = modelRes.settings;
            setModelSettings(modelRes.settings);
            setSelectedModel(modelRes.settings.model);
            setSelectedThinkingLevel(modelRes.settings.thinking_level);
          } else {
            setModelFeedback({ ok: false, message: modelRes.message });
          }
        }
      } catch (err) {
        if (!cancelled) {
          const message =
            err instanceof Error
              ? err.message
              : 'Impossible de charger les paramètres serveur.';
          setGeminiFeedback({ ok: false, message });
        }
      } finally {
        if (!cancelled) {
          setBusyAction((prev) => (prev === 'loading' ? null : prev));
        }
      }
    })();
    return () => {
      cancelled = true;
      setBusyAction((prev) => (prev === 'loading' ? null : prev));
    };
  }, [open, isOnline, onGetGeminiKeyStatus, onGetGeminiModelSettings]);

  const backdropDismiss = useBackdropDismiss(dialogRef, onClose);

  const handleTestKey = async (): Promise<void> => {
    setGeminiFeedback(null);
    setBusyAction('testing');
    try {
      const outcome = await onTestGeminiKey();
      if (!outcome.ok) {
        setGeminiFeedback({ ok: false, message: outcome.message });
        return;
      }
      const detail = outcome.result;
      setGeminiFeedback({
        ok: detail.valid,
        message: detail.valid
          ? detail.message
          : `${detail.message}${detail.status_code !== null ? ` (HTTP ${detail.status_code})` : ''}`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSubmitKey = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const trimmed = apiKeyInput.trim();
    if (trimmed.length < 16) {
      setGeminiFeedback({
        ok: false,
        message: 'La clé saisie semble trop courte (minimum 16 caractères).',
      });
      return;
    }
    setGeminiFeedback(null);
    setBusyAction('saving');
    try {
      const outcome = await onUpdateGeminiKey({ api_key: trimmed });
      if (!outcome.ok) {
        setGeminiFeedback({ ok: false, message: outcome.message });
        return;
      }
      setKeyStatus(outcome.status);
      setApiKeyInput('');
      setShowKey(false);
      setGeminiFeedback({ ok: true, message: outcome.message });
    } finally {
      setBusyAction(null);
    }
  };

  const handleResetKey = async (): Promise<void> => {
    setGeminiFeedback(null);
    setBusyAction('resetting');
    try {
      const outcome = await onResetGeminiKey();
      if (!outcome.ok) {
        setGeminiFeedback({ ok: false, message: outcome.message });
        return;
      }
      setKeyStatus(outcome.status);
      setGeminiFeedback({ ok: true, message: outcome.message });
    } finally {
      setBusyAction(null);
    }
  };

  const handleModelChange = (nextModel: Gemini4Model): void => {
    setSelectedModel(nextModel);
    setModelFeedback(null);
    setSelectedThinkingLevel(
      (prev) => resolveThinkingLevelForModel(nextModel, prev) ?? DEFAULT_GEMINI_THINKING_LEVEL,
    );
  };

  const handleThinkingLevelChange = (nextLevel: GeminiThinkingLevel): void => {
    setSelectedThinkingLevel(nextLevel);
    setModelFeedback(null);
  };

  const handleSaveModelSettings = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (onUpdateGeminiModelSettings === undefined) {
      return;
    }
    setModelFeedback(null);
    setBusyAction('saving_model');
    try {
      const outcome = await onUpdateGeminiModelSettings({
        model: selectedModel,
        thinking_level: selectedThinkingLevel,
      });
      if (!outcome.ok) {
        setModelFeedback({ ok: false, message: outcome.message });
        return;
      }
      modelSettingsRef.current = outcome.settings;
      setModelSettings(outcome.settings);
      setSelectedModel(outcome.settings.model);
      setSelectedThinkingLevel(outcome.settings.thinking_level);
      setModelFeedback({ ok: true, message: outcome.message });
    } finally {
      setBusyAction(null);
    }
  };

  const handleResetModelSettings = async (): Promise<void> => {
    if (onResetGeminiModelSettings === undefined) {
      return;
    }
    setModelFeedback(null);
    setBusyAction('resetting_model');
    try {
      const outcome = await onResetGeminiModelSettings();
      if (!outcome.ok) {
        setModelFeedback({ ok: false, message: outcome.message });
        return;
      }
      modelSettingsRef.current = outcome.settings;
      setModelSettings(outcome.settings);
      setSelectedModel(outcome.settings.model);
      setSelectedThinkingLevel(outcome.settings.thinking_level);
      setModelFeedback({ ok: true, message: outcome.message });
    } finally {
      setBusyAction(null);
    }
  };

  const handleConsolidateRevolut = async (): Promise<void> => {
    setRevolutFeedback(null);
    setBusyAction('consolidating');
    try {
      const outcome = await onConsolidateRevolut();
      setRevolutFeedback({ ok: outcome.ok, message: outcome.message });
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleMergeSource = (sourceId: string): void => {
    setMergePreview(null);
    setMergeFeedback(null);
    setMergeSourceIds((prev) =>
      prev.includes(sourceId) ? prev.filter((id) => id !== sourceId) : [...prev, sourceId],
    );
  };

  const handleRunMerge = async (dryRun: boolean): Promise<void> => {
    if (
      onMergeAccounts === undefined ||
      effectiveMergeTarget === null ||
      activeMergeSourceIds.length === 0
    ) {
      return;
    }
    setMergeFeedback(null);
    if (dryRun) {
      setMergePreview(null);
    }
    setBusyAction('merging');
    try {
      const trimmedNickname = mergeTargetNickname.trim();
      const outcome = await onMergeAccounts({
        target_account_id: effectiveMergeTarget.id,
        source_account_ids: activeMergeSourceIds as AccountId[],
        balance_mode: mergeBalanceMode,
        ...(trimmedNickname.length > 0 ? { target_nickname: trimmedNickname } : {}),
        dry_run: dryRun,
      });
      if (!outcome.ok) {
        setMergeFeedback({ ok: false, message: outcome.message });
        return;
      }
      if (dryRun) {
        setMergePreview(outcome.result);
      } else {
        setMergePreview(null);
        setMergeSourceIds([]);
        setMergeTargetNickname('');
      }
      setMergeFeedback({ ok: true, message: outcome.message });
    } finally {
      setBusyAction(null);
    }
  };

  const isBusy = busyAction !== null;

  return (
    <dialog
      ref={dialogRef}
      className="cf-dialog cf-dialog--modal"
      style={{ padding: 0 }}
      aria-labelledby={titleId}
      {...backdropDismiss}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
    >
      <div style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '18px' }}>
        <header
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: '12px',
          }}
        >
          <div>
            <h2 id={titleId} style={{ fontSize: '1.125rem' }}>
              Paramètres IA &amp; Comptes
            </h2>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem', marginTop: '4px' }}>
              Clé API Gemini, choix du modèle Gemini 4 et niveau d’effort, et regroupement des
              comptes en doublon.
            </p>
          </div>
          <button type="button" className="cf-btn" onClick={onClose}>
            Fermer
          </button>
        </header>

        <section
          aria-label="Configuration clé API Gemini"
          style={{
            display: 'grid',
            gap: '12px',
            paddingBlockStart: '14px',
            borderBlockStart: '1px solid var(--border-subtle)',
          }}
        >
          <div style={{ display: 'grid', gap: '4px' }}>
            <h3 style={{ fontSize: '1rem' }}>Clé API Gemini</h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
              Moteur de classement prioritaire : <code>gemini-decision-2</code> (repli automatique{' '}
              <code>gemini-decision-1</code> puis Gemini 4).
            </p>
          </div>

          <div
            style={{
              display: 'grid',
              gap: '4px',
              paddingBlock: '8px',
              borderBlockStart: '1px dashed var(--border-subtle)',
              borderBlockEnd: '1px dashed var(--border-subtle)',
              fontSize: '0.8125rem',
            }}
          >
            <div>
              <strong>Source :</strong> {formatSourceLabel(keyStatus, isOnline)}
            </div>
            {keyStatus?.masked_hint ? (
              <div className="tabular-amount">
                <strong>Clé active :</strong> {keyStatus.masked_hint}
              </div>
            ) : null}
            {keyStatus?.updated_at ? (
              <div style={{ color: 'var(--text-secondary)' }}>
                Dernière modification :{' '}
                {new Date(keyStatus.updated_at).toLocaleString('fr-FR', {
                  dateStyle: 'short',
                  timeStyle: 'short',
                })}
              </div>
            ) : null}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            <button
              type="button"
              className="cf-btn"
              disabled={!isOnline || isBusy}
              onClick={() => void handleTestKey()}
            >
              {busyAction === 'testing' ? 'Test en cours…' : 'Tester la clé active'}
            </button>

            {keyStatus?.source === 'database' ? (
              <button
                type="button"
                className="cf-btn"
                disabled={!isOnline || isBusy}
                onClick={() => void handleResetKey()}
              >
                {busyAction === 'resetting'
                  ? 'Réinitialisation…'
                  : 'Revenir à la clé serveur'}
              </button>
            ) : null}
          </div>

          <form onSubmit={(e) => void handleSubmitKey(e)} style={{ display: 'grid', gap: '10px' }}>
            <div className="cf-field-group">
              <label htmlFor={keyInputId} className="cf-field-label">
                Remplacer par une nouvelle clé Google AI Studio
              </label>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <input
                  id={keyInputId}
                  type={showKey ? 'text' : 'password'}
                  className="cf-field-input tabular-amount"
                  style={{ flex: '1 1 auto' }}
                  placeholder="Collez la nouvelle clé API Google AI Studio"
                  value={apiKeyInput}
                  minLength={16}
                  maxLength={256}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={!isOnline || isBusy}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                />
                <button
                  type="button"
                  className="cf-btn"
                  aria-label="Afficher la clé API en clair"
                  aria-pressed={showKey}
                  disabled={isBusy}
                  onClick={() => setShowKey((prev) => !prev)}
                >
                  {showKey ? 'Masquer' : 'Afficher'}
                </button>
              </div>
            </div>

            {geminiFeedback ? (
              <p
                role={geminiFeedback.ok ? 'status' : 'alert'}
                style={{
                  fontSize: '0.8125rem',
                  fontWeight: 600,
                  color: geminiFeedback.ok ? 'var(--accent)' : 'var(--danger)',
                }}
              >
                {geminiFeedback.message}
              </p>
            ) : null}

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="submit"
                className="cf-btn cf-btn-primary"
                disabled={!isOnline || isBusy || apiKeyInput.trim().length < 16}
              >
                {!isOnline
                  ? 'Connexion requise'
                  : busyAction === 'saving'
                    ? 'Vérification et sauvegarde…'
                    : 'Vérifier et enregistrer la clé'}
              </button>
            </div>
          </form>
        </section>

        {onUpdateGeminiModelSettings !== undefined ? (
          <GeminiModelSettingsSection
            isOnline={isOnline}
            isBusy={isBusy}
            isLoading={busyAction === 'loading'}
            isSaving={busyAction === 'saving_model'}
            isResetting={busyAction === 'resetting_model'}
            canReset={onResetGeminiModelSettings !== undefined}
            modelSettings={modelSettings}
            selectedModel={selectedModel}
            selectedThinkingLevel={selectedThinkingLevel}
            feedback={modelFeedback}
            onChangeModel={handleModelChange}
            onChangeThinkingLevel={handleThinkingLevelChange}
            onSave={(e) => void handleSaveModelSettings(e)}
            onReset={() => void handleResetModelSettings()}
          />
        ) : null}

        <section
          aria-label="Consolidation des comptes Revolut"
          style={{
            display: 'grid',
            gap: '10px',
            paddingBlockStart: '14px',
            borderBlockStart: '1px solid var(--border-subtle)',
          }}
        >
          <div style={{ display: 'grid', gap: '4px' }}>
            <h3 style={{ fontSize: '1rem' }}>
              Comptes Revolut détectés ({revolutAccounts.length})
            </h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
              Si plusieurs relevés Revolut ont créé des comptes redondants, cette action fusionne
              les doublons par type et devise (1 compte courant EUR, 1 compte courant USD, etc.)
              tout en conservant vos opérations, notes et règles sans toucher à BoursoBank.
            </p>
          </div>

          {revolutFeedback ? (
            <p
              role={revolutFeedback.ok ? 'status' : 'alert'}
              style={{
                fontSize: '0.8125rem',
                fontWeight: 600,
                color: revolutFeedback.ok ? 'var(--accent)' : 'var(--danger)',
              }}
            >
              {revolutFeedback.message}
            </p>
          ) : null}

          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="cf-btn"
              disabled={!isOnline || isBusy || revolutAccounts.length <= 1}
              onClick={() => void handleConsolidateRevolut()}
            >
              {busyAction === 'consolidating'
                ? 'Fusion en cours…'
                : 'Fusionner les comptes Revolut en doublon'}
            </button>
          </div>
        </section>

        {activePendingApprovals.length > 0 && onResolvePendingAccountApproval !== undefined ? (
          <section
            aria-label="Comptes en attente de validation"
            style={{
              display: 'grid',
              gap: '10px',
              paddingBlockStart: '14px',
              borderBlockStart: '1px solid var(--border-subtle)',
            }}
          >
            <div style={{ display: 'grid', gap: '4px' }}>
              <h3 style={{ fontSize: '1rem' }}>
                Nouveaux comptes détectés ({activePendingApprovals.length})
              </h3>
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                Validez ou joignez ces comptes détectés dans vos relevés PDF avant leur création.
              </p>
            </div>
            <PendingAccountApprovalsList
              approvals={activePendingApprovals}
              accounts={accounts}
              isOnline={isOnline}
              onResolve={onResolvePendingAccountApproval}
            />
          </section>
        ) : null}

        {onMergeAccounts !== undefined && accounts.length >= 2 ? (
          <section
            aria-label="Regrouper des comptes (même banque, même devise)"
            style={{
              display: 'grid',
              gap: '12px',
              paddingBlockStart: '14px',
              borderBlockStart: '1px solid var(--border-subtle)',
            }}
          >
            <div style={{ display: 'grid', gap: '4px' }}>
              <h3 style={{ fontSize: '1rem' }}>Regrouper des comptes (même banque, même devise)</h3>
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                Fusionne plusieurs comptes d’une même banque et d’une même devise vers un compte
                cible permanent, avec déduplication des opérations et mémorisation automatique des
                alias PDF.
              </p>
            </div>

            {!isOnline ? (
              <p role="note" style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--warning)' }}>
                Fusion indisponible hors-ligne — connexion requise.
              </p>
            ) : null}

            <div className="cf-field-group">
              <label htmlFor={mergeTargetSelectId} className="cf-field-label">
                Compte cible conservé
              </label>
              <select
                id={mergeTargetSelectId}
                className="cf-field-input"
                disabled={!isOnline || isBusy}
                value={effectiveMergeTarget?.id ?? ''}
                onChange={(event) => {
                  setMergeTargetId(event.target.value);
                  setMergeSourceIds([]);
                  setMergePreview(null);
                  setMergeFeedback(null);
                }}
              >
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {BANK_LABELS[acc.bank]} · {acc.nickname} ({acc.currency}) ·{' '}
                    {formatMoney(acc.current_balance_cents, acc.currency)}
                  </option>
                ))}
              </select>
            </div>

            <div className="cf-field-group">
              <label htmlFor={mergeNicknameInputId} className="cf-field-label">
                Nouveau libellé du compte cible (optionnel)
              </label>
              <input
                id={mergeNicknameInputId}
                type="text"
                className="cf-field-input"
                maxLength={80}
                placeholder={effectiveMergeTarget?.nickname ?? 'Conserver le libellé actuel'}
                value={mergeTargetNickname}
                disabled={!isOnline || isBusy}
                onChange={(event) => setMergeTargetNickname(event.target.value)}
              />
            </div>

            <fieldset
              style={{
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-control)',
                padding: '10px 12px',
                display: 'grid',
                gap: '6px',
              }}
            >
              <legend style={{ fontSize: '0.8125rem', fontWeight: 600, paddingInline: '4px' }}>
                Comptes sources à absorber
              </legend>
              {compatibleSourceAccounts.length === 0 ? (
                <p role="note" style={{ fontSize: '0.8125rem', color: 'var(--text-secondary)' }}>
                  Aucun autre compte compatible pour cette banque et cette devise.
                </p>
              ) : (
                compatibleSourceAccounts.map((src) => {
                  const checked = activeMergeSourceIds.includes(src.id);
                  return (
                    <label
                      key={src.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        minBlockSize: '44px',
                        cursor: !isOnline || isBusy ? 'not-allowed' : 'pointer',
                      }}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!isOnline || isBusy}
                          onChange={() => handleToggleMergeSource(src.id)}
                        />
                        <span>
                          {src.nickname} ({src.external_ref_masked})
                        </span>
                      </span>
                      <span className="tabular-amount" style={{ fontSize: '0.8125rem' }}>
                        {formatMoney(src.current_balance_cents, src.currency)}
                      </span>
                    </label>
                  );
                })
              )}
            </fieldset>

            <fieldset
              style={{
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-control)',
                padding: '10px 12px',
                display: 'grid',
                gap: '6px',
              }}
            >
              <legend style={{ fontSize: '0.8125rem', fontWeight: 600, paddingInline: '4px' }}>
                Calcul du solde final
              </legend>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', minBlockSize: '44px' }}>
                <input
                  type="radio"
                  name="cf-merge-balance-mode"
                  value="latest_statement"
                  checked={mergeBalanceMode === 'latest_statement'}
                  disabled={!isOnline || isBusy}
                  onChange={() => {
                    setMergeBalanceMode('latest_statement');
                    setMergePreview(null);
                  }}
                />
                <span>Solde du relevé le plus récent (défaut — recommandé pour doublons)</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', minBlockSize: '44px' }}>
                <input
                  type="radio"
                  name="cf-merge-balance-mode"
                  value="sum_balances"
                  checked={mergeBalanceMode === 'sum_balances'}
                  disabled={!isOnline || isBusy}
                  onChange={() => {
                    setMergeBalanceMode('sum_balances');
                    setMergePreview(null);
                  }}
                />
                <span>Additionner les soldes (si deux vrais sous-comptes séparés)</span>
              </label>
            </fieldset>

            {mergePreview !== null ? (
              <div
                style={{
                  paddingBlock: '10px',
                  borderBlockStart: '1px solid var(--border-control, var(--border-strong))',
                  borderBlockEnd: '1px solid var(--border-control, var(--border-strong))',
                  fontSize: '0.8125rem',
                  display: 'grid',
                  gap: '4px',
                }}
              >
                <strong>Aperçu avant confirmation :</strong>
                <span className="tabular-amount">
                  • Comptes absorbés : {mergePreview.merged_accounts_count} · Alias créés :{' '}
                  {mergePreview.created_aliases_count}
                </span>
                <span className="tabular-amount">
                  • Opérations conservées : {mergePreview.reassigned_transactions_count} · Doublons
                  supprimés : {mergePreview.deduplicated_transactions_count}
                </span>
                <span className="tabular-amount">
                  • Solde cible résultant :{' '}
                  {formatMoney(
                    mergePreview.target_account.current_balance_cents,
                    mergePreview.target_account.currency,
                  )}
                </span>
              </div>
            ) : null}

            {mergeFeedback ? (
              <p
                role={mergeFeedback.ok ? 'status' : 'alert'}
                style={{
                  fontSize: '0.8125rem',
                  fontWeight: 600,
                  color: mergeFeedback.ok ? 'var(--accent)' : 'var(--danger)',
                }}
              >
                {mergeFeedback.message}
              </p>
            ) : null}

            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '8px' }}>
              <button
                type="button"
                className="cf-btn"
                disabled={!isOnline || isBusy || activeMergeSourceIds.length === 0}
                onClick={() => void handleRunMerge(true)}
              >
                {busyAction === 'merging' ? 'Calcul…' : 'Prévisualiser la fusion'}
              </button>
              <button
                type="button"
                className="cf-btn cf-btn-primary"
                disabled={
                  !isOnline || isBusy || mergePreview === null || activeMergeSourceIds.length === 0
                }
                onClick={() => void handleRunMerge(false)}
              >
                Confirmer la fusion
              </button>
            </div>
          </section>
        ) : null}
      </div>
    </dialog>
  );
});
