# Task Checklist — ClairFlux v1.4.0 Lot 1

Source plan : [`tasks/plan.md`](./plan.md)  
Source spec : [`docs/architecture/design_draft_v1_4_budget_ergonomie_comptes.md`](../docs/architecture/design_draft_v1_4_budget_ergonomie_comptes.md)

---

## Phase 1 : Socle Shared & Schéma Neon

### Task 1 : Contrats Zod partagés & Helpers Budget (`@clairflux/shared`)
**Description:** Ajouter les schémas Zod et types TS pour `AccountAlias`, `PendingAccountApproval`, `MergeAccountsBody/Result`, `BudgetSettings` et l'extension rétrocompatible de `DeltaSyncResponseSchema`, ainsi que les fonctions pures `computeSavingsGoalProrataCents`, `computeMonthProgressPercent` et `buildBudgetAlertsForMonth` avec `referenceDate` injectée.

**Acceptance criteria:**
- [x] Tous les nouveaux contrats Zod valident strictement les champs attendus (`balance_mode`, `sample_transactions_json`, `monthly_savings_goal_cents`, `statement_period_start/end`).
- [x] `computeSavingsGoalProrataCents` calcule `Math.round((goalCents * daysInclusive) / 30)` avec `daysInclusive = diffCalendarDays(dateFrom, dateTo) + 1`.
- [x] `computeMonthProgressPercent(referenceDate)` et `buildBudgetAlertsForMonth({ ..., referenceDate })` n'appellent jamais `new Date()` en interne.

**Verification:**
- [x] Tests pass : `npm test -- packages/shared/src/budgets.test.ts`
- [x] Typecheck passes : `npm --workspace packages/shared run typecheck`

**Dependencies:** None

**Files likely touched:**
- `packages/shared/src/index.ts`
- `packages/shared/src/budgets.ts`
- `packages/shared/src/budgets.test.ts`

**Estimated scope:** Small (3 files)

---

### Task 2 : Schéma Drizzle & Initialisation DDL Additive (`@clairflux/api`)
**Description:** Déclarer `accountAliases`, `pendingAccountApprovals`, `budgetSettings` et la valeur `'awaiting_account_approval'` de `checkpointStatusEnum` dans Drizzle, et ajouter le DDL idempotent correspondant dans `ensureV2Schema` avec des contraintes et index partiels SQL valides (`B1`, `B2`).

**Acceptance criteria:**
- [x] Le DDL de `pending_account_approvals` place toutes les contraintes `CONSTRAINT ... CHECK` à l'intérieur de `CREATE TABLE` et l'index partiel utilise `WHERE status = 'pending'`.
- [x] `ALTER TYPE checkpoint_status_enum ADD VALUE IF NOT EXISTS 'awaiting_account_approval'` s'exécute hors bloc `BEGIN/COMMIT`.
- [x] `ensureV2Schema` est 100 % idempotent (ré-exécutable sans erreur sur Neon existant).

**Verification:**
- [x] Typecheck passes : `npm --workspace apps/api run typecheck`

**Dependencies:** Task 1

**Files likely touched:**
- `apps/api/src/db/schema.ts`
- `apps/api/src/db/ensure-v2-schema.ts`

**Estimated scope:** Small (2 files)

---

### Checkpoint 1 : Socle compilé et validé
- [x] `npm --workspace packages/shared run typecheck` exit 0
- [x] `npm test -- packages/shared` PASS
- [x] `npm --workspace apps/api run typecheck` exit 0

---

## Phase 2 : Backend API & Sync-Worker

### Task 3 : Moteur de fusion manuelle multi-comptes & API `budget_settings`
**Description:** Implémenter `mergeAccountsInTx` (`dry_run`, `latest_statement` avec `NULLS LAST` / `sum_balances`, ré-enracinement `account_aliases`, migration ancres/règles/séries, déduplication et recalcul `dedup_hash` en 2 passes avec hash `DELETED|<id>` des soft-deletées, nettoyage `transfer_group_id` en gardant `is_internal_transfer = true`, incrément `revision` sur comptes sources) ainsi que les routes `POST /api/accounts/merge` et `GET/PUT /api/budgets/settings`.

**Acceptance criteria:**
- [x] `POST /api/accounts/merge` rejette `422` si `bank` ou `currency` diffère entre source et cible, et ne mute rien si `dry_run: true`.
- [x] Les comptes sources passés en `deleted_at = now()` reçoivent une nouvelle `revision`, libèrent leur `external_ref_masked` et créent un alias dans `account_aliases`.
- [x] Aucune collision `UNIQUE (dedup_hash)` ni auto-virement actif avec `transfer_group_id` ne subsiste après fusion ; `GET/PUT /api/budgets/settings` persiste `monthly_savings_goal_cents` avec incrément `revision`.

**Verification:**
- [x] Typecheck passes : `npm --workspace apps/api run typecheck`
- [x] Existing tests pass : `npm test -- apps/api`

**Dependencies:** Task 2

**Files likely touched:**
- `apps/api/src/db/merge-accounts.ts`
- `apps/api/src/routes/contracts.ts`
- `apps/api/src/routes/register-routes.ts`
- `apps/api/src/server.ts`

**Estimated scope:** Medium (4 files)

---

### Task 4 : API approbations de comptes en attente, Delta Sync v2 & Tests `@clairflux/api`
**Description:** Ajouter `GET /api/accounts/pending-approvals` et `POST /api/accounts/pending-approvals/:id/resolve` (avec verrou `SELECT ... FOR UPDATE` sur `pdf_ingestion_checkpoints`, `reject` isolé à `:id`, appel worker `resume-commit` tolérant au `502`), étendre `getDelta` (`pending_account_approvals` sur `revision > since_revision` tous statuts + `budget_settings`), et écrire la suite de tests API complète.

**Acceptance criteria:**
- [x] `resolve` verrouille `pdf_ingestion_checkpoints` via `FOR UPDATE`, applique strictement `reject` sur `:id` uniquement, et propage `merge_existing`/`create_new` sur l'identité `(bank, external_ref_masked, currency)` avec mise à jour `revision`.
- [x] Si le worker est injoignable (`502`/timeout), la décision SQL reste acquise et la réponse indique `worker_resume_pending: true`.
- [x] `GET /api/sync/delta` renvoie comptes soft-deletés, `budget_settings` et toutes les lignes `pending_account_approvals` modifiées depuis `since`.

**Verification:**
- [x] Tests pass : `npm test -- apps/api/src/accounts-governance-and-settings.test.ts` et `npm test -- apps/api`
- [x] Typecheck passes : `npm --workspace apps/api run typecheck`

**Dependencies:** Task 3

**Files likely touched:**
- `apps/api/src/routes/contracts.ts`
- `apps/api/src/routes/register-routes.ts`
- `apps/api/src/server.ts`
- `apps/api/src/accounts-governance-and-settings.test.ts`

**Estimated scope:** Medium (4 files)

---

### Task 5 : Pré-résolution alias, Pause `awaiting_account_approval` & Reprise idempotente (`@clairflux/sync-worker`)
**Description:** Mettre à jour `gemini-pipeline.ts` pour résoudre les comptes détectés via `accounts` puis `account_aliases`, mettre en pause le checkpoint (`awaiting_account_approval`) sur tout compte inconnu (y compris au tout premier compte) sans perdre `parsed_payload_json` ni archiver le PDF, empêcher la résurrection d'un compte `'rejected'` au scan suivant, et exposer `POST /internal/checkpoints/:checkpointId/resume-commit` verrouillé par `FOR UPDATE`.

**Acceptance criteria:**
- [x] Tout compte inconnu extrait d'un PDF crée une ligne `pending_account_approvals` avec dates début/fin, solde, nb d'opérations et 3 aperçus sans insérer dans `accounts`.
- [x] Lors de la reprise (`resume-commit` ou scan Drive suivant), zéro appel Gemini d'extraction PDF n'est exécuté ; une ligne `'rejected'` n'est jamais remise en `'pending'` et un PDF dont tous les comptes sont `'rejected'` passe en `'skipped'`.
- [x] `POST /internal/checkpoints/:checkpointId/resume-commit` est protégé par `INTERNAL_WORKER_TOKEN` et idempotent si déjà `'committed'` ou `'skipped'`.

**Verification:**
- [x] Tests pass : `npm test -- apps/sync-worker`
- [x] Typecheck passes : `npm --workspace apps/sync-worker run typecheck`

**Dependencies:** Task 4

**Files likely touched:**
- `apps/sync-worker/src/gemini-pipeline.ts`
- `apps/sync-worker/src/pipeline.test.ts`

**Estimated scope:** Small (2 files)

---

### Checkpoint 2 : Backend & Sync-Worker complets et vérifiés
- [x] `npm --workspace packages/shared run typecheck && npm --workspace apps/api run typecheck && npm --workspace apps/sync-worker run typecheck` exit 0
- [x] `npm test -- packages/shared apps/api apps/sync-worker` 100 % PASS

---

## Phase 3 : Frontend Offline-First, Budget, Navigation & Clôture

### Task 6 : Store Offline & Delta Sync Frontend (`@clairflux/web`)
**Description:** Étendre `ClairFluxDataset` (`budgetSettings`, `pendingAccountApprovals`), mettre à jour `deltaSyncEngine.ts` pour fusionner incrémentalement `pending_account_approvals` par `id` et stocker `budgetSettings` en IndexedDB, et exposer dans `useOfflineStore.ts` les actions online-only `previewMergeAccounts`, `mergeAccounts`, `resolvePendingAccountApproval` et `updateBudgetSettings` (hors outbox).

**Acceptance criteria:**
- [x] `applyDeltaToDataset` met à jour ou résout proprement les approbations dans IndexedDB sans laisser de demande résolue bloquée dans le cache.
- [x] Hors-ligne (`isOnline === false`), aucune de ces actions ne s'ajoute à l'outbox ; toutes retournent un message explicite `"Connexion requise"`.

**Verification:**
- [x] Tests pass : `npm test -- apps/web/src/offline/offline.test.ts`
- [x] Typecheck passes : `npm --workspace apps/web run typecheck`

**Dependencies:** Task 1, Task 4

**Files likely touched:**
- `apps/web/src/features/dashboard/types.ts`
- `apps/web/src/offline/deltaSyncEngine.ts`
- `apps/web/src/offline/useOfflineStore.ts`

**Estimated scope:** Medium (3 files)

---

### Task 7 : UI Approbation des Comptes & Fusion Manuelle Multi-Comptes (`@clairflux/web`)
**Description:** Ajouter dans `SettingsDialog.tsx` et `DashboardChrome.tsx` (`SyncDrivePanel`) l'encart des comptes en attente d'approbation (PDF, banque, dates `début → fin`, devise, type, nb ops, solde, 3 aperçus + 3 boutons simultanés *Joindre* / *Créer* / *Ignorer* avec texte d'aide visible si liste désactivée) ainsi que l'outil de fusion manuelle multi-comptes (`dry_run`, choix mode solde) + nettoyage `localStorage` dans `main.tsx`.

**Acceptance criteria:**
- [x] Les 3 boutons *Joindre*, *Créer* et *Ignorer* (`>= 44×44 px`) sont utilisables en ligne et explicitement désactivés hors-ligne ; si aucun compte compatible n'existe, un texte visible explique pourquoi *Joindre* est désactivé (`m3`).
- [x] La fusion manuelle affiche d'abord l'aperçu `dry_run`, permet de choisir `'latest_statement'` (défaut) ou `'sum_balances'`, et purge les IDs fusionnés de `clairflux_overview_excluded_accounts_v1`.

**Verification:**
- [x] Typecheck passes : `npm --workspace apps/web run typecheck`
- [x] Audit secret/DOM check : `npm run build`

**Dependencies:** Task 6

**Files likely touched:**
- `apps/web/src/features/settings/SettingsDialog.tsx`
- `apps/web/src/features/dashboard/DashboardChrome.tsx`
- `apps/web/index.html`
- `apps/web/src/main.tsx`

**Estimated scope:** Medium (4 files)

---

### Task 8 : Objectif d'Épargne & Vue Année Éditable Desktop/Mobile (`@clairflux/web`)
**Description:** Intégrer l'objectif d'épargne mensuel dans `BudgetSection.tsx` (comparaison Vue Mois `×1`, Vue Année `×12`, Période personnalisée avec prorata indicatif sur `N` jours inclusifs), transformer les cellules Vue Année Desktop en boutons ouvrant `BudgetOverrideDialog` sans quitter la vue, et ajouter la Vue Année Mobile `<details>` (`@container budget-year < 768 px`, `aria-label` explicite sur les 12 mois).

**Acceptance criteria:**
- [x] Cliquer sur une cellule `(catégorie × mois)` en Vue Année Desktop ou toucher un mois dans `<details>` Mobile ouvre `BudgetOverrideDialog` sur ce mois précis et met à jour la matrice après sauvegarde.
- [x] Chaque bouton de la grille `<details>` mobile respecte `>= 44×44 px` et porte `aria-label="<Catégorie> — <Mois> <Année> : modifier l'exception mensuelle"`.
- [x] L'objectif d'épargne reste consultable hors-ligne et son édition est bloquée hors-ligne.

**Verification:**
- [x] Tests pass : `npm test -- apps/web/src/features/budget/`
- [x] Typecheck passes : `npm --workspace apps/web run typecheck`

**Dependencies:** Task 6

**Files likely touched:**
- `apps/web/src/features/budget/BudgetSection.tsx`
- `apps/web/src/features/budget/BudgetCategoryTable.tsx`
- `apps/web/index.html`
- `apps/web/src/features/budget/budget-v14.test.ts`

**Estimated scope:** Medium (4 files)

---

### Task 9 : Navigation Croisée, Alertes Synthèse Réelles, Documentation & Revue Qualité
**Description:** Câbler dans `main.tsx`, `DashboardChrome.tsx` et `TransactionsSection.tsx` le vrai rythme du mois dans `BudgetAlertsPanel`, l'alimentation depuis les plans budgétaires réels, le bouton « Piloter dans Budget », le saut `Budget → Transactions` et `Synthèse Alertes → Transactions` (support catégorie parente + sous-catégories, bandeau retour), compléter `budget-v14.test.ts`, mettre à jour la documentation normative et produit, puis exécuter la passe `code-review-and-quality` + Audit-Bot 6 points.

**Acceptance criteria:**
- [x] Cliquer sur une catégorie (ou parente) dans `Budget` ou sur une alerte dans `Synthèse` ouvre `Transactions` filtré sur la bonne catégorie/période (100 % fonctionnel hors-ligne) avec bandeau retour vers l'onglet source.
- [x] `BudgetAlertsPanel` affiche le vrai pourcentage d'avancement du mois et les seuils calculés sur `budgetConfigs` + `budgetMonthlyOverrides`.
- [x] `CHANGELOG.md`, `docs/USER_GUIDE.md`, `docs/DATA_MODEL_DRIZZLE_SPEC.md`, `docs/API_DELTA_SYNC_CONTRACT.md` sont à jour et la revue `code-review-and-quality` est validée.

**Verification:**
- [x] Full suite : `npm run typecheck` && `npm test` && `npm run build` && `npm run audit` (`Verdict global : PASS (100 %)`)

**Dependencies:** Task 7, Task 8

**Files likely touched:**
- `apps/web/src/features/dashboard/DashboardChrome.tsx`
- `apps/web/src/features/ledger/TransactionsSection.tsx`
- `apps/web/src/main.tsx`
- `apps/web/src/features/budget/budget-v14.test.ts`
- *(docs finales en clôture : `CHANGELOG.md`, `docs/USER_GUIDE.md`, `docs/DATA_MODEL_DRIZZLE_SPEC.md`, `docs/API_DELTA_SYNC_CONTRACT.md`)*

**Estimated scope:** Medium (4 code files + docs)

---

### Checkpoint 3 : Final & Audit-Bot 100 %
- [x] `npm run typecheck` exit 0
- [x] `npm test` 100 % PASS
- [x] `npm run build` exit 0
- [x] `npm run audit` → `Verdict global : PASS (100 %)`
- [x] Revue `code-review-and-quality` terminée sans bloquant
