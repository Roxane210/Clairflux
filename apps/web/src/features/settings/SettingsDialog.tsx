import type { Account, GeminiKeyStatus, UpdateGeminiKeyBody } from '@clairflux/shared';
import {
  memo,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
  type ReactElement,
} from 'react';
import type {
  ConsolidateRevolutActionResult,
  GeminiKeyActionResult,
  TestGeminiKeyActionResult,
} from '../../offline/useOfflineStore';
import { isDialogBackdropClickOutside } from '../ledger/CategorySelectors';

export interface SettingsDialogProps {
  readonly open: boolean;
  readonly accounts: readonly Account[];
  readonly isOnline: boolean;
  readonly onClose: () => void;
  readonly onGetGeminiKeyStatus: () => Promise<GeminiKeyActionResult>;
  readonly onUpdateGeminiKey: (payload: UpdateGeminiKeyBody) => Promise<GeminiKeyActionResult>;
  readonly onResetGeminiKey: () => Promise<GeminiKeyActionResult>;
  readonly onTestGeminiKey: () => Promise<TestGeminiKeyActionResult>;
  readonly onConsolidateRevolut: () => Promise<ConsolidateRevolutActionResult>;
}

function formatSourceLabel(status: GeminiKeyStatus | null): string {
  if (status === null) {
    return 'Chargement…';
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
  isOnline,
  onClose,
  onGetGeminiKeyStatus,
  onUpdateGeminiKey,
  onResetGeminiKey,
  onTestGeminiKey,
  onConsolidateRevolut,
}: SettingsDialogProps): ReactElement {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const keyInputId = useId();

  const [keyStatus, setKeyStatus] = useState<GeminiKeyStatus | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState<string>('');
  const [showKey, setShowKey] = useState<boolean>(false);
  const [busyAction, setBusyAction] = useState<
    'loading' | 'testing' | 'saving' | 'resetting' | 'consolidating' | null
  >(null);
  const [geminiFeedback, setGeminiFeedback] = useState<{
    readonly ok: boolean;
    readonly message: string;
  } | null>(null);
  const [revolutFeedback, setRevolutFeedback] = useState<{
    readonly ok: boolean;
    readonly message: string;
  } | null>(null);

  const revolutAccounts = useMemo(
    () => accounts.filter((account) => account.bank === 'revolut'),
    [accounts],
  );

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
    if (!open || !isOnline) {
      return;
    }
    let cancelled = false;
    setBusyAction('loading');
    void onGetGeminiKeyStatus().then((res) => {
      if (cancelled) {
        return;
      }
      setBusyAction(null);
      if (res.ok) {
        setKeyStatus(res.status);
      } else {
        setGeminiFeedback({ ok: false, message: res.message });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, isOnline, onGetGeminiKeyStatus]);

  const handleBackdropClick = (event: MouseEvent<HTMLDialogElement>): void => {
    if (isDialogBackdropClickOutside(event, dialogRef.current)) {
      onClose();
    }
  };

  const handleTestKey = async (): Promise<void> => {
    setGeminiFeedback(null);
    setBusyAction('testing');
    const outcome = await onTestGeminiKey();
    setBusyAction(null);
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
    const outcome = await onUpdateGeminiKey({ api_key: trimmed });
    setBusyAction(null);
    if (!outcome.ok) {
      setGeminiFeedback({ ok: false, message: outcome.message });
      return;
    }
    setKeyStatus(outcome.status);
    setApiKeyInput('');
    setShowKey(false);
    setGeminiFeedback({ ok: true, message: outcome.message });
  };

  const handleResetKey = async (): Promise<void> => {
    setGeminiFeedback(null);
    setBusyAction('resetting');
    const outcome = await onResetGeminiKey();
    setBusyAction(null);
    if (!outcome.ok) {
      setGeminiFeedback({ ok: false, message: outcome.message });
      return;
    }
    setKeyStatus(outcome.status);
    setGeminiFeedback({ ok: true, message: outcome.message });
  };

  const handleConsolidateRevolut = async (): Promise<void> => {
    setRevolutFeedback(null);
    setBusyAction('consolidating');
    const outcome = await onConsolidateRevolut();
    setBusyAction(null);
    setRevolutFeedback({ ok: outcome.ok, message: outcome.message });
  };

  const isBusy = busyAction !== null;

  return (
    <dialog
      ref={dialogRef}
      className="cf-dialog cf-dialog--modal"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={handleBackdropClick}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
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
              Gestion sécurisée de la clé Gemini et regroupement des comptes Revolut en doublon.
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
            padding: '14px',
            borderRadius: 'var(--radius-control)',
            border: '1px solid var(--border-subtle)',
            background: 'var(--bg-canvas)',
          }}
        >
          <div style={{ display: 'grid', gap: '4px' }}>
            <h3 style={{ fontSize: '1rem' }}>Clé API Gemini</h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
              Moteur de classement prioritaire : <code>gemini-decision-1</code> (avec repli
              automatique si indisponible).
            </p>
          </div>

          <div
            style={{
              display: 'grid',
              gap: '4px',
              padding: '10px 12px',
              borderRadius: 'var(--radius-control)',
              border: '1px solid var(--border-subtle)',
              background: 'var(--bg-surface)',
              fontSize: '0.8125rem',
            }}
          >
            <div>
              <strong>Source :</strong> {formatSourceLabel(keyStatus)}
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

        <section
          aria-label="Consolidation des comptes Revolut"
          style={{
            display: 'grid',
            gap: '10px',
            padding: '14px',
            borderRadius: 'var(--radius-control)',
            border: '1px solid var(--border-subtle)',
            background: 'var(--bg-canvas)',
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
      </div>
    </dialog>
  );
});
