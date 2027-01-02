import {
  GEMINI_4_MODEL_CATALOG,
  GEMINI_4_MODEL_CATALOG_BY_ID,
  GEMINI_4_MODEL_THINKING_LEVELS,
  GEMINI_THINKING_LEVEL_LABELS,
  Gemini4ModelSchema,
  GeminiThinkingLevelSchema,
  type Gemini4Model,
  type GeminiModelSettings,
  type GeminiThinkingLevel,
} from '@clairflux/shared';
import { memo, useId, type FormEvent, type ReactElement } from 'react';

export interface GeminiModelSettingsSectionProps {
  readonly isOnline: boolean;
  readonly isBusy: boolean;
  readonly isLoading: boolean;
  readonly isSaving: boolean;
  readonly isResetting: boolean;
  readonly canReset: boolean;
  readonly modelSettings: GeminiModelSettings | null;
  readonly selectedModel: Gemini4Model;
  readonly selectedThinkingLevel: GeminiThinkingLevel;
  readonly feedback: { readonly ok: boolean; readonly message: string } | null;
  readonly onChangeModel: (model: Gemini4Model) => void;
  readonly onChangeThinkingLevel: (level: GeminiThinkingLevel) => void;
  readonly onSave: (event: FormEvent<HTMLFormElement>) => void;
  readonly onReset: () => void;
}

export const GeminiModelSettingsSection = memo(function GeminiModelSettingsSection({
  isOnline,
  isBusy,
  isLoading,
  isSaving,
  isResetting,
  canReset,
  modelSettings,
  selectedModel,
  selectedThinkingLevel,
  feedback,
  onChangeModel,
  onChangeThinkingLevel,
  onSave,
  onReset,
}: GeminiModelSettingsSectionProps): ReactElement {
  const modelSelectId = useId();
  const thinkingLevelSelectId = useId();
  const modelDescId = useId();
  const feedbackId = useId();

  const activeModelCatalogEntry = GEMINI_4_MODEL_CATALOG_BY_ID[selectedModel];
  const supportedThinkingLevels = GEMINI_4_MODEL_THINKING_LEVELS[selectedModel];
  const isModelSelectionUnchanged =
    modelSettings !== null &&
    modelSettings.model === selectedModel &&
    modelSettings.thinking_level === selectedThinkingLevel;

  const hasErrorFeedback = feedback !== null && !feedback.ok;
  const modelDescribedBy = hasErrorFeedback ? `${modelDescId} ${feedbackId}` : modelDescId;

  return (
    <section
      aria-label="Modèle Gemini 4 et niveau d’effort"
      style={{
        display: 'grid',
        gap: '12px',
        paddingBlockStart: '14px',
        borderBlockStart: '1px solid var(--border-subtle)',
      }}
    >
      <div style={{ display: 'grid', gap: '4px' }}>
        <h3 style={{ fontSize: '1rem' }}>Modèle Gemini 4 &amp; niveau d’effort</h3>
        <p style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
          Utilisé pour la lecture des relevés PDF Drive, le bilan mensuel IA et en repli si{' '}
          <code>gemini-decision-2</code> / <code>gemini-decision-1</code> sont indisponibles.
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
          <strong>Réglage actif :</strong>{' '}
          {modelSettings !== null ? (
            <>
              <code>{modelSettings.model}</code> · effort{' '}
              <code>{modelSettings.thinking_level}</code> (
              {modelSettings.source === 'database' ? 'personnalisé' : 'par défaut'})
            </>
          ) : !isOnline ? (
            'Indisponible hors-ligne'
          ) : isLoading ? (
            'Chargement…'
          ) : (
            'En attente de chargement serveur'
          )}
        </div>
        {modelSettings?.updated_at ? (
          <div style={{ color: 'var(--text-secondary)' }}>
            Dernière modification :{' '}
            {new Date(modelSettings.updated_at).toLocaleString('fr-FR', {
              dateStyle: 'short',
              timeStyle: 'short',
            })}
          </div>
        ) : null}
      </div>

      <form onSubmit={onSave} style={{ display: 'grid', gap: '10px' }}>
        <div className="cf-field-group">
          <label htmlFor={modelSelectId} className="cf-field-label">
            Modèle Gemini 4
          </label>
          <select
            id={modelSelectId}
            className="cf-field-input"
            aria-describedby={modelDescribedBy}
            aria-invalid={hasErrorFeedback ? true : undefined}
            disabled={!isOnline || isBusy}
            value={selectedModel}
            onChange={(event) => {
              const parsed = Gemini4ModelSchema.safeParse(event.target.value);
              if (parsed.success) {
                onChangeModel(parsed.data);
              }
            }}
          >
            {GEMINI_4_MODEL_CATALOG.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label} ({entry.id})
              </option>
            ))}
          </select>
          <p id={modelDescId} style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
            {activeModelCatalogEntry.description}
          </p>
        </div>

        <div className="cf-field-group">
          <label htmlFor={thinkingLevelSelectId} className="cf-field-label">
            Niveau d’effort (réflexion)
          </label>
          <select
            id={thinkingLevelSelectId}
            className="cf-field-input"
            disabled={!isOnline || isBusy}
            value={selectedThinkingLevel}
            onChange={(event) => {
              const parsed = GeminiThinkingLevelSchema.safeParse(event.target.value);
              if (parsed.success) {
                onChangeThinkingLevel(parsed.data);
              }
            }}
          >
            {supportedThinkingLevels.map((level) => (
              <option key={level} value={level}>
                {GEMINI_THINKING_LEVEL_LABELS[level]}
              </option>
            ))}
          </select>
        </div>

        {feedback ? (
          <p
            id={feedbackId}
            role={feedback.ok ? 'status' : 'alert'}
            style={{
              fontSize: '0.8125rem',
              fontWeight: 600,
              color: feedback.ok ? 'var(--accent)' : 'var(--danger)',
            }}
          >
            {feedback.message}
          </p>
        ) : null}

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'flex-end',
            gap: '8px',
          }}
        >
          {modelSettings?.source === 'database' && canReset ? (
            <button
              type="button"
              className="cf-btn"
              disabled={!isOnline || isBusy}
              onClick={onReset}
            >
              {isResetting ? 'Réinitialisation…' : 'Revenir par défaut (Helium · Moyen)'}
            </button>
          ) : null}
          <button
            type="submit"
            className="cf-btn cf-btn-primary"
            disabled={!isOnline || isBusy || modelSettings === null || isModelSelectionUnchanged}
          >
            {!isOnline
              ? 'Connexion requise'
              : isSaving
                ? 'Enregistrement…'
                : 'Enregistrer le modèle'}
          </button>
        </div>
      </form>
    </section>
  );
});
