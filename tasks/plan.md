# Implementation Plan: ClairFlux v1.4.0 Lot 1 — Gouvernance & Fusion des Comptes, Vue Année, Objectif d'Épargne & Navigation Croisée

Source spec: [`docs/architecture/design_draft_v1_4_budget_ergonomie_comptes.md`](../docs/architecture/design_draft_v1_4_budget_ergonomie_comptes.md)
Task list: [`tasks/todo.md`](./todo.md)

## Overview
Le Lot 1 (`v1.4.0`) introduit quatre capacités complémentaires dans le respect de l'architecture Offline-First et des 6 points d'audit EGM :
1. **Gouvernance des comptes** : fusion manuelle multi-comptes (`même banque + même devise`), table permanente `account_aliases` et mise en attente obligatoire avant toute création de compte à l'import PDF (`pending_account_approvals` + reprise worker sur `parsed_payload_json` sans rappeler Gemini).
2. **Objectif d'épargne mensuel** : table `budget_settings`, synchronisation Delta Sync v2, comparaison Mois (`×1`) / Année (`×12`) / Personnalisé (prorata indicatif exact).
3. **Vue Année (12 mois) éditable & Mobile-First** : édition directe par cellule Desktop via `BudgetOverrideDialog` et fiches `<details>` tactiles sur smartphone (`@container < 768 px`).
4. **Navigation croisée & Alertes réelles** : bascule `Budget → Transactions` et `Synthèse > Alertes → Transactions / Budget` avec vrai rythme du mois.

## Architecture Decisions (Verrouillées après Grilling & Revue Gemini)
- **Delta Sync incrémental strict (`B2`)** : toute suppression logique de compte (`merge`), création de compte, mise à jour de `budget_settings` ou transition de `pending_account_approvals` incrémente `revision = nextval('sync_revision_seq')`. `GET /api/sync/delta` renvoie toutes les lignes `pending_account_approvals` modifiées quel que soit leur statut (`pending`, `approved_new`, `merged_existing`, `rejected`).
- **Concurrence & Anti-résurrection (`B3`, `B4`)** : `SELECT ... FOR UPDATE` sur `pdf_ingestion_checkpoints` côté API (lors du `resolve`) et côté worker (`resume-commit` et reprise au scan Drive). L'action `reject` cible uniquement `:id`, et le worker ne ré-upserte jamais une approbation déjà résolue ; si toutes les approbations d'un checkpoint sans autre compte valide sont `'rejected'`, le checkpoint passe à `'skipped'`.
- **Intégrité `dedup_hash` & auto-virements lors d'une fusion (`M1`, `m1`)** : passe 1 met `dedup_hash` des lignes soft-deletées à `sha256('DELETED|' || id)` et libère les actives (`tmp_<id>`), passe 2 écrit `sha256("${targetAccountId}|${currency}|${bookingDate}|${amountCents}|${normalizeLabel(rawLabel)}|${occurrenceIndex}")`. Tout `transfer_group_id` devenu interne au seul `target_account_id` voit `transfer_group_id` mis à `NULL` tout en conservant `is_internal_transfer = true`. Mode `'latest_statement'` trie `last_statement_closing_date DESC NULLS LAST` (égalité → `target`).
- **Online-Only strict (`M3`)** : fusion de comptes, résolution d'approbation et modification d'objectif d'épargne sont bloquées hors-ligne (jamais en outbox IndexedDB).

## Dependency Graph

```
Task 1 (@clairflux/shared: Zod + prorata + alertes)
  │
  ├── Task 2 (Drizzle schema + ensure-v2-schema DDL)
  │     │
  │     ├── Task 3 (API: merge-accounts + budget_settings)
  │     │     └── Task 4 (API: pending-approvals + Delta Sync + tests API)
  │     │           └── Task 5 (Sync-worker: aliases + awaiting_account_approval + resume-commit)
  │     │
  │     └── Task 6 (Web Offline Store & Delta Sync v2)
  │           ├── Task 7 (Web UI: Approbations + Fusion manuelle Settings)
  │           ├── Task 8 (Web UI: Objectif épargne + Vue Année Desktop/Mobile)
  │           └── Task 9 (Web UI: Navigation croisée + Alertes Synthèse + Docs & Audit)
```

## Task List

### Phase 1 : Socle Shared & Schéma Neon
- [x] **Task 1** (S, 3 files) : Contrats Zod (`MergeAccounts*`, `PendingAccountApproval*`, `BudgetSettings*`, Delta v2) et helpers purs (`computeSavingsGoalProrataCents`, `computeMonthProgressPercent`, `buildBudgetAlertsForMonth`) dans `@clairflux/shared`.
- [x] **Task 2** (S, 2 files) : Schéma Drizzle et DDL idempotent (`account_aliases`, `pending_account_approvals`, `budget_settings`, `awaiting_account_approval`) dans `apps/api/src/db/`.

### Checkpoint 1 : Socle compilé et validé
- [x] `npm --workspace packages/shared run typecheck && npm test -- packages/shared` vert
- [x] `npm --workspace apps/api run typecheck` vert

### Phase 2 : Backend API & Sync-Worker (Gouvernance Comptes & Budget Settings)
- [x] **Task 3** (M, 4 files) : Moteur transactionnel `mergeAccountsInTx` + routes `POST /api/accounts/merge` et `GET/PUT /api/budgets/settings`.
- [x] **Task 4** (M, 4 files) : API approbations en attente (`GET /api/accounts/pending-approvals`, `POST /api/accounts/pending-approvals/:id/resolve`), Delta Sync v2 et suite de tests dédiée `@clairflux/api`.
- [x] **Task 5** (S, 2 files) : Pré-résolution `account_aliases`, pause `awaiting_account_approval`, anti-résurrection `rejected` et endpoint interne idempotent `POST /internal/checkpoints/:checkpointId/resume-commit` dans `@clairflux/sync-worker` + tests.

### Checkpoint 2 : Backend & Worker complets et testés
- [x] `npm run typecheck` (api + sync-worker + shared) vert
- [x] `npm test -- apps/api apps/sync-worker` 100 % vert

### Phase 3 : Frontend Offline-First, Budget, Navigation & Clôture
- [x] **Task 6** (M, 3 files) : Extension `ClairFluxDataset`, upsert `pending_account_approvals` / `budgetSettings` dans `deltaSyncEngine.ts`, actions online-only dans `useOfflineStore.ts`.
- [x] **Task 7** (M, 4 files) : Interface d'approbation des comptes (bannière / `Synchro` / `SettingsDialog`) et fusion manuelle multi-comptes (`dry_run`, mode solde, purge `localStorage`).
- [x] **Task 8** (M, 4 files) : Objectif d'épargne (Mois/Année/Custom + prorata), Vue Année Desktop éditable au clic cellule + Vue Année Mobile `<details>` accessible (`@container < 768 px`) + tests.
- [x] **Task 9** (M, 4 files + docs) : Navigation croisée `Synthèse ↔ Budget ↔ Transactions`, vrai rythme du mois dans `BudgetAlertsPanel`, tests finaux, mise à jour documentaire (`CHANGELOG.md`, `USER_GUIDE.md`, `DATA_MODEL_DRIZZLE_SPEC.md`, `API_DELTA_SYNC_CONTRACT.md`) et passe **`code-review-and-quality`**.

### Checkpoint 3 : Livraison & Audit-Bot Final
- [x] `npm run typecheck` exit 0
- [x] `npm test` 100 % PASS
- [x] `npm run build` exit 0
- [x] `npm run audit` → `Verdict global : PASS (100 %)`
- [x] Revue finale `code-review-and-quality` sans réserve bloquante

## Risks and Mitigations
| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| Concurrence sur approbation PDF multi-comptes | High | Verrou `SELECT ... FOR UPDATE` sur `pdf_ingestion_checkpoints` avant comptage côté API et avant commit côté worker (`B3`). |
| Collision `UNIQUE (dedup_hash)` lors d'une fusion | High | Hachage préalable des lignes soft-deletées vers `DELETED\|<id>` et passe 1 `tmp_<id>` sur actives (`M1`). |
| Désynchronisation cache Android IndexedDB | High | Révisions monotones sur comptes supprimés, approbations résolues et `budget_settings` + upsert par `id` dans Delta Sync (`B2`). |
| Résurrection d'un compte rejeté après 502 worker | Med | Vérification des statuts existants dans `pending_account_approvals` avant création + passage automatique en `'skipped'` (`B4`). |
| Régression taille/accessibilité mobile ou fuite secret | High | Validation systématique via `npm run audit` (6 points), `<dialog>`, `@container`, `<details>`, `>= 44 px`. |

## Parallelization Notes
Conformément à la règle de gouvernance globale PO (*Orchestrateur seul, exécution séquentielle, max 5 fichiers par lot*), les tâches **1 à 9** s'exécutent séquentiellement dans l'ordre du graphe de dépendances. Seuls des sous-agents de lecture/revue finale (`code-review-and-quality`) seront sollicités en fin de chantier.

---

## Ticket de Lancement Antigravity (Prêt à exécuter dès validation PO)

> **Objectif** : Implémenter le Lot 1 (`v1.4.0`) selon [`docs/architecture/design_draft_v1_4_budget_ergonomie_comptes.md`](../docs/architecture/design_draft_v1_4_budget_ergonomie_comptes.md) en suivant strictement l'ordre des tâches dans [`tasks/todo.md`](./todo.md).  
> **Règles d'exécution** :  
> - Respecter `<= 5` fichiers par tâche et valider chaque Checkpoint avant de passer au suivant.  
> - TypeScript strict absolu (zéro `any`, Zod aux frontières, centimes entiers / BigInt).  
> - Ne jamais modifier la base Neon de production en direct (les migrations DDL s'exécutent de manière idempotente au démarrage).  
> - Terminer par `code-review-and-quality` et vérifier `npm run typecheck`, `npm test`, `npm run build` et `npm run audit` (`Verdict global : PASS (100 %)`).
