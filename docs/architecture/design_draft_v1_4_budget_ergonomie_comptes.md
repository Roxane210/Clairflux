# Dossier de Spécification & Revue EGM — ClairFlux Lot 1 (`v1.4.0`)
**Gouvernance & Fusion des Comptes, Pilotage Budget Fluide, Vue Année & Objectif d'Épargne**

- **Statut** : `PRÊT À IMPLÉMENTER` (*Brainstorm* + *Grilling 7/7* + *Revue EGM Gemini intégrée : `B1–B4`, `M1–M4`, `m1–m3` résolus*)
- **Date** : `2026-12-15`
- **Version cible** : `v1.4.0` *(Lot 1 autonome, strictement dissocié du Lot 2 « Coach IA Rééquilibrage »)*
- **Plan associé** : [`tasks/plan.md`](../../tasks/plan.md) & [`tasks/todo.md`](../../tasks/todo.md)
- **Références normatives du dépôt** :
  - `docs/TECHNICAL_STANDARDS.md`
  - `docs/DATA_MODEL_DRIZZLE_SPEC.md`
  - `docs/API_DELTA_SYNC_CONTRACT.md`
  - `docs/ADR/0001-drive-exclusive-sync-and-deduplication.md` à `0004-ui-baseline-and-recharts-architecture.md`
  - `CHANGELOG.md` (`v1.3.1` active)

---

## 0. Contexte Technique Existant (`v1.3.1`) & Manifeste des Fichiers (`M4`)

ClairFlux est un monorepo (`npm workspaces`) en 4 packages (`@clairflux/shared`, `@clairflux/api`, `@clairflux/sync-worker`, `@clairflux/web`) reposant sur Neon PostgreSQL Serverless + Drizzle ORM, Hono, React 19 + Recharts + Capacitor Android Offline-First (IndexedDB + Outbox), et un audit automatique en 6 points (`scripts/run-audit-bot.mjs`).

### Tableau Manifeste des Fichiers Impactés (`M4`)

| Package / Dossier | Fichier | Nature | Rôle exact dans Lot 1 (`v1.4.0`) |
| :--- | :--- | :--- | :--- |
| **`packages/shared`** | `src/index.ts` | Modifié | Contrats Zod `AccountAlias*`, `PendingAccountApproval*`, `MergeAccounts*`, `BudgetSettings*`, extension `DeltaSyncResponseSchema` |
| **`packages/shared`** | `src/budgets.ts` | Modifié | Prorata objectif d'épargne (`computeSavingsGoalProrataCents`), `computeMonthProgressPercent(referenceDate)`, `buildBudgetAlertsForMonth({ ..., referenceDate })` |
| **`packages/shared`** | `src/budgets.test.ts` | Modifié | Tests unitaires déterministes (prorata, rythme du mois, alertes avec exceptions) |
| **`apps/api`** | `src/db/schema.ts` | Modifié | Tables Drizzle `accountAliases`, `pendingAccountApprovals`, `budgetSettings`, valeur enum `awaiting_account_approval` |
| **`apps/api`** | `src/db/ensure-v2-schema.ts` | Modifié | Initialisation DDL idempotente Expand au démarrage API |
| **`apps/api`** | `src/db/merge-accounts.ts` | Nouveau | Moteur transactionnel `mergeAccountsInTx` (`dry_run`, `latest_statement`/`sum_balances`, `dedup_hash` 2 passes, nettoyage `transfer_group_id`, révisions Delta) |
| **`apps/api`** | `src/routes/contracts.ts` | Modifié | Interfaces `AccountsRepository` (`mergeAccounts`, `listPendingApprovals`, `resolvePendingApproval`), `BudgetSettingsRepository`, `WorkerResumeClient` |
| **`apps/api`** | `src/routes/register-routes.ts` | Modifié | Routes `POST /api/accounts/merge`, `GET /api/accounts/pending-approvals`, `POST /api/accounts/pending-approvals/:id/resolve`, `GET/PUT /api/budgets/settings` |
| **`apps/api`** | `src/server.ts` | Modifié | Câblage Drizzle Neon + verrouillage `FOR UPDATE` + delta sync (`pending_account_approvals`, `budget_settings`) + appel worker `resume-commit` |
| **`apps/api`** | `src/accounts-governance-and-settings.test.ts` | Nouveau | Tests routes/logique fusion, concurrence approbations, `reject` sans résurrection, `budget_settings`, Delta Sync |
| **`apps/sync-worker`** | `src/gemini-pipeline.ts` | Modifié | Résolution `accounts` + `account_aliases`, pause `awaiting_account_approval` sans ré-appel Gemini, anti-résurrection `rejected`, `POST /internal/checkpoints/:checkpointId/resume-commit` |
| **`apps/sync-worker`** | `src/pipeline.test.ts` | Modifié | Tests unitaires pré-résolution alias, pause PDF multi-comptes, reprise commit `approved_new`/`merged_existing`/`rejected` |
| **`apps/web`** | `src/features/dashboard/types.ts` | Modifié | Ajout `budgetSettings` et `pendingAccountApprovals` sur `ClairFluxDataset` + état `LedgerCrossNavigationFilter` |
| **`apps/web`** | `src/offline/deltaSyncEngine.ts` | Modifié | Upsert incrémental par `id` sur `pending_account_approvals` + persistance `budgetSettings` dans snapshot IndexedDB |
| **`apps/web`** | `src/offline/useOfflineStore.ts` | Modifié | Actions online-only `mergeAccounts`, `resolvePendingAccountApproval`, `updateBudgetSettings` (zéro passage par l'outbox) |
| **`apps/web`** | `src/features/settings/SettingsDialog.tsx` | Modifié | UI fusion manuelle multi-comptes (aperçu `dry_run`, choix mode solde) + file d'approbation comptes en attente |
| **`apps/web`** | `src/features/dashboard/DashboardChrome.tsx` | Modifié | Bannière approbations en attente dans `Synchro`, vrai rythme du mois et lignes cliquables dans `BudgetAlertsPanel` |
| **`apps/web`** | `src/features/budget/BudgetSection.tsx` | Modifié | Objectif d'épargne (Mois/Année/Custom + prorata), Vue Année Desktop cliquable par cellule, Vue Année Mobile `<details>` (`aria-label`), bascule catégorie → `Transactions` |
| **`apps/web`** | `src/features/budget/BudgetCategoryTable.tsx` | Modifié | Noms de catégories/sous-catégories cliquables pour ouvrir `Transactions` filtré |
| **`apps/web`** | `src/features/ledger/TransactionsSection.tsx` | Modifié | Bandeau « Filtré depuis Budget / Synthèse », bouton retour, filtrage multi-sous-catégories quand catégorie parente |
| **`apps/web`** | `src/main.tsx` | Modifié | Orchestration navigation croisée, nettoyage `localStorage` après fusion, bannière approbation en attente, alimentation `BudgetAlertsPanel` |
| **`apps/web`** | `index.html` | Modifié | Styles `.cf-budget-year-cell-btn`, `.cf-budget-year-mobile-list`, `.cf-approval-card`, `@container budget-year` (`< 768 px` / `>= 768 px`) |
| **`apps/web`** | `src/features/budget/budget-v14.test.ts` | Nouveau | Tests composants/helpers Lot 1 (objectif d'épargne, Vue Année mobile/desktop, navigation croisée, accessibilité) |
| **`docs/`** | `DATA_MODEL_DRIZZLE_SPEC.md`, `API_DELTA_SYNC_CONTRACT.md`, `USER_GUIDE.md`, `CHANGELOG.md` | Modifiés | Mise à jour documentaire finale v1.4.0 |

---

## 1. Décisions Produit Verrouillées (*Brainstorm* + *Grilling 7/7*)

| # | Sujet | Décision verrouillée PO | Raison / Impact |
| :--- | :--- | :--- | :--- |
| **1** | **Périmètre de fusion manuelle des comptes** | **Même banque ET même devise uniquement** (`source.bank === target.bank && source.currency === target.currency`). | Préserve l'exactitude des soldes de clôture, des taux de change et de la provenance bancaire. |
| **2** | **Mise en attente PDF si compte inconnu** | **Atomique par PDF** (`awaiting_account_approval`) ; les autres PDF déjà reconnus du même scan Drive s'importent normalement. | Évite tout PDF importé à moitié ; `parsed_payload_json` étant persisté, la reprise ne fait **aucun nouvel appel Gemini**. |
| **3** | **Interface de décision sur compte inconnu** | Carte détaillée (**nom PDF, banque, dates `début → fin`, devise, nom détecté, référence masquée, type détecté, nb opérations, solde de clôture, 3 premières opérations**) avec **3 actions simultanées** : **Joindre**, **Créer** et **Ignorer**. | Clarté maximale avant décision ; *Ignorer* ne porte que sur ce compte et évite toute boucle au scan suivant. |
| **4** | **Validation au tout premier compte** | **Toujours demander validation**, même à `0` compte existant pour cette banque/devise (avec texte d'aide visible expliquant pourquoi *Joindre* est désactivé). | Zéro création silencieuse ou nom générique subi dès le premier relevé. |
| **5** | **Solde après fusion manuelle** | Choix explicite `balance_mode: 'latest_statement' | 'sum_balances'` (*Solde le plus récent* par défaut, avec `NULLS LAST` ; ou *Additionner les soldes*), conservation des ancres `account_balance_anchors`. | Couvre aussi bien la fusion de doublons que le regroupement de sous-comptes distincts. |
| **6** | **Objectif d'épargne mensuel** | Montant mensuel fixe en `€` (Neon + Delta Sync) : comparaison officielle en **Vue Mois (`×1`)** et **Vue Année (`×12`)** ; sur **Période personnalisée**, rappel + **prorata indicatif sur `N` jours** (`Math.round((goalCents * daysInclusive) / 30)`). | Évite les faux verdicts sur périodes partielles tout en affichant le repère proportionnel. |
| **7** | **Navigation croisée & Alertes `Synthèse`** | `BudgetAlertsPanel` : vrai rythme du mois (date injectée), alignement sur le plan mensuel réel, bouton **« Piloter dans Budget »** + **clic sur une alerte → `Transactions` filtré** (mois en cours) ; dans `Budget` : **clic catégorie → `Transactions` filtré** (+ bandeau retour). | Enchaînement fluide alerte → diagnostic → action même 100 % hors-ligne. |

---

## 2. Hors Périmètre Explicite (`Not Doing` — Lot 1)

- **Coach IA « Faire le point & rééquilibrer »** et saisonnalité IA : reportés dans le **Lot 2 dissocié**.
- **Création d'une 3e banque / nouveau dossier Google Drive** : verrouillé sur `boursobank` et `revolut` par ADR 0001, contraintes SQL et Audit-Bot.
- **Fusion manuelle inter-banques ou inter-devises** (EUR ↔ USD).
- **Édition tableur inline 12×N façon Excel** (remplacée par l'ouverture directe de `BudgetOverrideDialog` au clic cellule).
- **Suppression SQL physique (`DELETE`) des comptes fusionnés** ou exécution hors-ligne de la fusion / validation de comptes (`online-only`).

---

## 3. Spécification Base de Données SQL / Drizzle (Migrations Additives)

### 3.1 Extension de l'enum `checkpoint_status_enum`
```sql
ALTER TYPE checkpoint_status_enum ADD VALUE IF NOT EXISTS 'awaiting_account_approval';
```
*(Exécutée hors bloc `BEGIN/COMMIT` au démarrage avant utilisation transactionnelle.)*

### 3.2 Nouvelle table `account_aliases`
```sql
CREATE TABLE IF NOT EXISTS account_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bank bank_enum NOT NULL,
  external_ref_masked varchar(64) NOT NULL,
  currency currency_enum NOT NULL,
  target_account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  detected_name_sample varchar(120),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_account_aliases_identity UNIQUE (bank, external_ref_masked, currency),
  CONSTRAINT chk_account_aliases_ref_non_empty CHECK (char_length(trim(external_ref_masked)) > 0)
);
CREATE INDEX IF NOT EXISTS idx_account_aliases_target ON account_aliases(target_account_id);
```
**Invariant de ré-enracinement** : lors d'une fusion `source -> target`, tout alias pointant vers `source` est ré-enraciné vers `target` (`UPDATE account_aliases SET target_account_id = target WHERE target_account_id = source`).

### 3.3 Nouvelle table `pending_account_approvals` *(DDL corrigé `B1`, `B2`)*
```sql
CREATE TABLE IF NOT EXISTS pending_account_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bank bank_enum NOT NULL,
  external_ref_masked varchar(64) NOT NULL,
  currency currency_enum NOT NULL,
  detected_name varchar(120) NOT NULL,
  account_type account_type_enum NOT NULL,
  closing_balance_cents bigint NOT NULL DEFAULT 0,
  statement_period_start date,
  statement_period_end date,
  drive_file_record_id uuid NOT NULL REFERENCES drive_files(id) ON DELETE CASCADE,
  checkpoint_id uuid NOT NULL REFERENCES pdf_ingestion_checkpoints(id) ON DELETE CASCADE,
  transaction_count integer NOT NULL DEFAULT 0,
  sample_transactions_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  status varchar(24) NOT NULL DEFAULT 'pending',
  resolved_account_id uuid REFERENCES accounts(id) ON DELETE SET NULL,
  revision bigint NOT NULL DEFAULT nextval('sync_revision_seq'),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  CONSTRAINT uq_pending_approval_checkpoint_acct UNIQUE (checkpoint_id, bank, external_ref_masked, currency),
  CONSTRAINT chk_pending_approval_status CHECK (status IN ('pending', 'approved_new', 'merged_existing', 'rejected')),
  CONSTRAINT chk_pending_approval_tx_count CHECK (transaction_count >= 0)
);
CREATE INDEX IF NOT EXISTS idx_pending_approvals_status_rev ON pending_account_approvals (status, revision);
CREATE INDEX IF NOT EXISTS idx_pending_approvals_identity ON pending_account_approvals (bank, external_ref_masked, currency) WHERE status = 'pending';
```
- `sample_transactions_json` : au maximum **3 éléments** `{ booking_date, clean_label, amount_cents, currency }`.
- **Règle révision (`B2`)** : toute insertion ou transition de `status` met obligatoirement à jour `revision = nextval('sync_revision_seq')` (et `resolved_at = now()` à la résolution).

### 3.4 Nouvelle table `budget_settings`
```sql
CREATE TABLE IF NOT EXISTS budget_settings (
  id varchar(32) PRIMARY KEY DEFAULT 'default',
  monthly_savings_goal_cents bigint,
  revision bigint NOT NULL DEFAULT nextval('sync_revision_seq'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_budget_settings_goal_non_negative CHECK (monthly_savings_goal_cents IS NULL OR monthly_savings_goal_cents >= 0)
);
```

---

## 4. Contrats Zod, API, Worker, Concurrence & Delta Sync v2

### 4.1 Fusion Manuelle (`POST /api/accounts/merge`) — *Précisions `B2`, `M1`, `M3`, `m1`*

- **Politique Offline (`M3`)** : **strictement online-only** (jamais dans l'outbox IndexedDB ; contrôle désactivé hors-ligne avec message explicite).
- **Requête (`MergeAccountsBodySchema`)** :
  ```ts
  {
    target_account_id: AccountId,
    source_account_ids: AccountId[] (min 1, max 50, uniques, sans target_account_id),
    balance_mode: 'latest_statement' | 'sum_balances' (défaut: 'latest_statement'),
    target_nickname?: string (trim, 1..80),
    dry_run?: boolean (défaut: false)
  }
  ```
- **Contrôles** : `404` si un compte manque ou `deleted_at IS NOT NULL` ; `422` si `source.bank !== target.bank` ou `source.currency !== target.currency`.
- **Mode de calcul du solde (`m1`)** :
  - `'latest_statement'` : trie `{ target, ...sources }` par `last_statement_closing_date DESC NULLS LAST` ; en cas d'égalité (ou toutes `NULL`), le compte `target` est prioritaire. Copie `current_balance_cents`, `balance_updated_at`, `last_statement_closing_date` du gagnant.
  - `'sum_balances'` : `BigInt(target.current_balance_cents) + sum(sources.current_balance_cents)` (vérifié `Number.isSafeInteger`).
- **Transaction atomique (`mergeAccountsInTx`, `B2` & `M1`)** :
  1. Verrouiller les comptes concernés (`SELECT ... FOR UPDATE`).
  2. Ré-enraciner les `account_aliases` pointant vers `source_ids` → `target_account_id`, et insérer/mettre à jour un alias par compte source `(bank, external_ref_masked, currency) → target_account_id`.
  3. Migrer `account_balance_anchors` (collision `(target_account_id, anchor_date)` : garder l'ancre déjà présente sur `target` ou la plus récente, soft-delete/supprimer les excédentaires, incrémenter `revision`).
  4. Migrer `categorization_rules.account_id_filter` et `recurring_series.account_id` vers `target_account_id` en incrémentant leur `revision = nextval('sync_revision_seq')`.
  5. **Déduplication & recalcul `dedup_hash` en 2 passes (`M1`)** :
     - Regrouper les transactions actives (`deleted_at IS NULL`) de `{ target, ...sources }` par `(currency, booking_date, amount_cents, normalizeLabel(raw_label))` avec compteur d'occurrence intra-compte d'origine ; si doublon entre comptes fusionnés, élire la gagnante selon : `hasNote (+1000) > isManualCategory (+500) > ai_validated (+300) > rule (+200) > ai_auto (+100) > transferGroupId (+50) > plus ancienne (createdAtMs)`.
     - Transférer la note d'une transaction doublon supprimée vers la gagnante si celle-ci n'en a pas (avec `revision = nextval('sync_revision_seq')`).
     - **Passe 1 (libération des hash)** : mettre temporairement `dedup_hash = 'tmp_' || id` sur toutes les transactions actives concernées ET réécrire immédiatement `dedup_hash = sha256('DELETED|' || tx.id)` sur **toutes les transactions `deleted_at IS NOT NULL`** (y compris celles déjà soft-deletées auparavant sur `target` et les nouveaux doublons écartés, qui reçoivent aussi `deleted_at = now(), revision = nextval('sync_revision_seq')`).
     - **Passe 2 (hash canonique final)** : calculer pour chaque transaction active survivante (triée par `account_id`, `booking_date`, `created_at`, `id` pour `occurrenceIndex` 0-based déterministe) :
       `computeMergedDedupHash = sha256("${targetAccountId}|${currency}|${bookingDate}|${amountCents}|${normalizeLabel(rawLabel)}|${occurrenceIndex}")`
       et mettre à jour `account_id = target_account_id`, `dedup_hash`, `revision = nextval('sync_revision_seq'), updated_at = now()`.
  6. **Nettoyage des auto-virements internes (`M1`)** :
     - Pour tout `transfer_group_id` non nul touché dont **toutes** les transactions actives appartiennent désormais à `target_account_id` :
       `UPDATE transactions SET transfer_group_id = NULL, revision = nextval('sync_revision_seq'), updated_at = now() WHERE transfer_group_id = :gid AND deleted_at IS NULL`
       *(On conserve volontairement `is_internal_transfer = true` pour qu'aucun mouvement interne historique entre les ex-comptes ne devienne une fausse dépense/revenu.)*
  7. **Soft-delete des comptes sources avec révision Delta (`B2`)** :
     `UPDATE accounts SET deleted_at = now(), external_ref_masked = left('MERGED_' || replace(id::text, '-', '') || '_' || external_ref_masked, 64), revision = nextval('sync_revision_seq'), updated_at = now() WHERE id = ANY(source_account_ids)`.
  8. Mettre à jour `target_account` (`nickname` optionnel, solde calculé, `revision = nextval('sync_revision_seq'), updated_at = now()`).

### 4.2 Approbation de Compte à l'Import PDF — *Concurrence & Anti-Résurrection `B2`, `B3`, `B4`, `M3`*

- **Politique Offline (`M3`)** : `POST /api/accounts/pending-approvals/:id/resolve` est **strictement online-only** (jamais dans l'outbox IndexedDB ; boutons désactivés hors-ligne).
1. **Dans `sync-worker` (`gemini-pipeline.ts`)** :
   - Avant `commitParsedStatement`, pour chaque `acct` de `statement.accounts`, vérifier :
     1. un compte actif (`deleted_at IS NULL`) sur `(bank, external_ref_masked, currency)` ;
     2. sinon un alias `account_aliases` pointant vers un compte actif.
   - Si le checkpoint est déjà `awaiting_account_approval` (`B4`) : **ne jamais relancer Gemini** ; lire d'abord les lignes existantes de `pending_account_approvals` pour ce `checkpoint_id` sous verrou `FOR UPDATE`.
     - Ne **jamais** remettre en `'pending'` une ligne déjà `'rejected'`, `'approved_new'` ou `'merged_existing'`.
     - Pour un éventuel compte inconnu sans ligne existante, insérer en `'pending'` avec `revision = nextval('sync_revision_seq')`.
   - S'il reste `>= 1` compte inconnu en `'pending'` → laisser le checkpoint à `awaiting_account_approval` (`parsed_payload_json` conservé), ne pas archiver le PDF dans `Archives`.
   - S'il ne reste **aucune** ligne `'pending'` (`B4`) → exécuter la même routine idempotente de finalisation que `resume-commit` (si tous les comptes du PDF sont `'rejected'` et aucun connu non-rejeté à commiter → passer `checkpoint.status = 'skipped'` ; sinon commiter uniquement les comptes non rejetés depuis `parsed_payload_json` + archiver sur Drive + lancer `gemini-decision-1`).
2. **Dans `POST /api/accounts/pending-approvals/:id/resolve` (`apps/api`, `B2`, `B3`, `B4`)** :
   - **Transaction SQL avec verrouillage strict (`B3`)** :
     1. Lire la demande `:id` (`404` si absente ; `409` ou retour idempotent si déjà résolue).
     2. Identifier tous les `checkpoint_id` concernés (pour `merge_existing` ou `create_new` : tous ceux ayant une demande `'pending'` sur le même `(bank, external_ref_masked, currency)` ; pour `reject` : **uniquement** le `checkpoint_id` de la demande `:id`).
     3. Acquérir le verrou `SELECT id FROM pdf_ingestion_checkpoints WHERE id = ANY(:checkpointIds) ORDER BY id FOR UPDATE` **avant** toute mise à jour ou comptage (`B3` : élimine la condition de course en validation concurrente sur PDF multi-comptes).
     4. Appliquer l'action :
        - **`merge_existing`** (`target_account_id` vérifié actif et même `bank` + `currency`) : upsert `account_aliases`, puis `UPDATE pending_account_approvals SET status = 'merged_existing', resolved_account_id = :targetId, resolved_at = now(), revision = nextval('sync_revision_seq') WHERE bank = :bank AND external_ref_masked = :ref AND currency = :cur AND status = 'pending'`.
        - **`create_new`** (`nickname`, `account_type`) : créer le nouveau compte dans `accounts` (avec `revision = nextval('sync_revision_seq')`), puis `UPDATE pending_account_approvals SET status = 'approved_new', resolved_account_id = :newAccountId, resolved_at = now(), revision = nextval('sync_revision_seq') WHERE bank = :bank AND external_ref_masked = :ref AND currency = :cur AND status = 'pending'`.
        - **`reject`** (`B3`) : `UPDATE pending_account_approvals SET status = 'rejected', resolved_at = now(), revision = nextval('sync_revision_seq') WHERE id = :id AND status = 'pending'` (**strictement cette ligne uniquement**).
     5. Après commit SQL, pour chaque `checkpoint_id` verrouillé n'ayant plus **aucune** ligne `status = 'pending'`, appeler `POST /internal/checkpoints/:checkpointId/resume-commit` (protégé par `SELECT ... FOR UPDATE` côté worker, strictement idempotent si déjà `committed` ou `skipped`).
     6. **Panne worker temporaire (`502` / timeout, `B4`)** : la décision SQL (`approved_new`/`merged_existing`/`rejected` + révision) reste enregistrée. L'API retourne `200` avec `{ ..., worker_resume_pending: true }` (et un message invitant à relancer une synchro ou cliquer *Finaliser*), sans jamais annuler ni ressusciter la ligne `'rejected'`.

### 4.3 Delta Sync v2 & Objectif d'Épargne (`B2`, `M2`, `M3`, `m2`)
- **`GET /api/sync/delta` (`B2`)** :
  - Retourne `budget_settings` si `revision > since_revision` (ou `since_revision === 0`).
  - Retourne **`pending_account_approvals`** : **toutes** les lignes ayant `revision > since_revision` **quel que soit leur `status`** (`pending`, `approved_new`, `merged_existing`, `rejected`) afin que les clients Android suppriment proprement de leur bannière toute demande résolue sur PC (ou vice-versa).
  - Côté client `@clairflux/web` (`applyDeltaToDataset`), fusion par `id` (upsert), puis l'UI filtre `status === 'pending'`.
- **Calculs purs (`@clairflux/shared/src/budgets.ts`, `M2`, `m2`)** :
  - **`computeSavingsGoalProrataCents(goalCents: Cents, dateFrom: string, dateTo: string): Cents`** :
    - `daysInclusive = diffCalendarDaysUtc(dateFrom, dateTo) + 1` (minimum `1`).
    - Calcul exact : `toCents(Math.round((goalCents * daysInclusive) / 30))` (zéro troncature BigInt vs `Math.round` ambiguë).
  - **`computeMonthProgressPercent(referenceDate: Date): number`** & **`buildBudgetAlertsForMonth({ ..., referenceDate: Date })`** :
    - `referenceDate` passé explicitement en argument (aucun `new Date()` caché dans les fonctions pures) pour tests 100 % déterministes.

---

## 5. Spécification Frontend, Baseline & Accessibilité (`m3`)

1. **Approbation & Fusion (`SettingsDialog.tsx`, `DashboardChrome.tsx`, `main.tsx`)** :
   - Sur chaque fiche d'approbation en attente : affichage lisible de **PDF, Banque, Période (`début → fin`), Devise, Nom & Réf détectés, Type suggéré, Nb opérations, Solde clôture, Aperçu 3 opérations** + les **3 boutons simultanés** (`Joindre`, `Créer`, `Ignorer`, `>= 44×44 px`).
   - **Accessibilité (`m3`)** : si aucun compte compatible n'existe pour *Joindre*, le `<select>` et le bouton *Joindre* sont désactivés et accompagnés d'un **texte d'aide visible** (*« Aucun compte existant compatible (même banque et même devise) : utilisez “Créer ce compte”. »*), et non d'un simple `title`.
   - Section **Regrouper plusieurs comptes en un seul** dans `SettingsDialog.tsx` : bouton aperçu (`dry_run: true`), choix radio *Solde le plus récent* (défaut) / *Additionner les soldes*, confirmation finale + purge automatique des IDs fusionnés dans `localStorage` (`clairflux_overview_excluded_accounts_v1`).
   - Contrôles fusion + validation désactivés hors-ligne avec message clair (`M3`).
2. **Budget : Objectif d'épargne, Vue Année Desktop/Mobile (`BudgetSection.tsx`, `index.html`)** :
   - Objectif d'épargne dans l'en-tête Budget (comparaison officielle en Vue Mois `×1` et Vue Année `×12`, rappel + prorata indicatif sur `N` jours inclusifs en Période personnalisée ; édition verrouillée hors-ligne).
   - Vue Année Desktop (`>= 768 px`) : chaque cellule `(catégorie × mois)` est un `<button type="button" className="cf-budget-year-cell-btn">` (`min-block-size: 44px`) ouvrant `BudgetOverrideDialog`.
   - Vue Année Mobile (`< 768 px` via `@container budget-year`) : fiches `<details className="cf-cat-group-details">` dépliables ; chacun des 12 boutons de la grille porte un `aria-label` explicite : `` `${row.category_name} — ${MONTH_LABELS[idx]} ${selectedYear} : modifier l'exception mensuelle` `` (`m3`).
3. **Navigation croisée (`BudgetSection.tsx`, `BudgetCategoryTable.tsx`, `DashboardChrome.tsx`, `TransactionsSection.tsx`, `main.tsx`)** :
   - Clic catégorie/sous-catégorie dans `Budget` → bascule vers `Transactions > Opérations` filtré (catégorie ou arbre parent+enfants, période active) avec bandeau contextuel + `[Effacer]` + `[← Retour Budget]`.
   - `BudgetAlertsPanel` sur `Synthèse` : rythme du mois calculé depuis `referenceDate` (`new Date()` côté conteneur UI), données unifiées depuis `computeBudgetMonthPlan` (incluant exceptions), bouton **« Piloter dans Budget »**, et chaque alerte cliquable ouvrant `Transactions` filtré sur le mois en cours avec `[← Retour Synthèse]`.

---

## 6. Critères d'Acceptation & Audit-Bot (6 Points)

- Aucune erreur SQL / concurrence sur validation concurrente multi-comptes (`FOR UPDATE`) ni résurrection de compte `'rejected'` après 502 worker.
- Zéro appel Gemini lors de la reprise d'un PDF en attente d'approbation de compte.
- Delta Sync Android supprime proprement les comptes sources fusionnés et ferme les approbations résolues sans re-sync complet.
- `npm run typecheck`, `npm test`, `npm run build` et `npm run audit` passent à **PASS (100 %)** (zéro `any`, zéro fuite de secret, `<dialog>`, `@container`, `<details>`, WCAG 2.1 AA, cibles `>= 44 px`).
