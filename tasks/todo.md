# Task Checklist — Remédiation Audit ClairFlux (`v1.5.0` : P0 + P1 + P2 + P3)

Source plan : [`tasks/plan.md`](./plan.md)

---

## Phase 0 — Planning
- [x] **Tâche 0** : Créer `tasks/plan.md` et `tasks/todo.md` avec critères d'acceptation et checkpoints (2 fichiers).

---

## Phase 1 — Lot P0

### Tâche P0.1 : Delta Sync pagination, merge `driveFiles` & fix test date-bomb
- [x] Corriger `batch_end_revision` paginé et court-circuit `effectiveSince === latestRevision` dans `apps/api/src/server.ts`.
- [x] Fusionner `driveFiles` par `drive_file_id`, stocker `batch_end_revision` quand `has_more`, et tri lexicographique ISO dans `apps/web/src/offline/deltaSyncEngine.ts`.
- [x] Étendre la garde `maxPages` dans `apps/web/src/offline/useOfflineStore.ts`.
- [x] Fixer la date de référence dans `apps/web/src/features/analytics/analytics-lot4.test.ts`.
- **Verification:** `npx vitest run apps/web/src/features/analytics/analytics-lot4.test.ts apps/web/src/offline/offline.test.ts apps/api/src/routes.test.ts`

### Tâche P0.2 : Persistance API des règles & « Valider + Règle » (`pending_review`)
- [x] Brancher `saveRule`, `reorderRule`, `toggleRule`, `reapplyRules` sur `/api/rules/*` dans `apps/web/src/offline/useOfflineStore.ts`.
- [x] Sortir les opérations récatégorisées du statut `pending_review` dans `runRuleRecalcInTx` (`apps/api/src/server.ts`).
- [x] Ajouter « Appliquer + Règle » en mode Corriger dans `apps/web/src/features/ledger/AiReviewTab.tsx`.
- [x] Ajouter tests de non-régression dans `apps/api/src/routes.test.ts` et `apps/web/src/offline/offline.test.ts`.
- **Verification:** `npx vitest run apps/api/src/routes.test.ts apps/api/src/ai-categorization.test.ts apps/web/src/features/ledger/ai-review.test.ts apps/web/src/offline/offline.test.ts`

### Tâche P0.3 : Démarrage API DDL bloquant, logs 500, worker exit & migration SQL `0006`
- [x] Attendre `ensure*Schema()` avant `/readyz` ready dans `apps/api/src/server.ts`.
- [x] Logger les erreurs 500 dans `apps/api/src/app.ts` (`app.onError`).
- [x] Sortir proprement (`process.exit(1)`) sur `uncaughtException` et aligner `ensureArchiveSchema` dans `apps/sync-worker/src/gemini-pipeline.ts`.
- [x] Créer `apps/api/src/db/migrations/0006_v13_v14_anchors_secrets_governance_expand.sql` et `apps/api/src/db/migrations/meta/_journal.json`.
- **Verification:** `npm --workspace apps/api run typecheck ; npm --workspace apps/sync-worker run typecheck ; npx vitest run apps/api/src/app.test.ts`

### Tâche P0.4 : Sécurité critique Auth, Argon2id async, logout & Nginx
- [x] Durcir `extractClientIp` (`X-Real-IP` / dernier saut), `isHttpsTransport` et rate-limit global dans `apps/api/src/routes/auth-routes.ts` et `apps/api/src/auth/rate-limit.ts`.
- [x] Ajouter `verifyAccessSecretAsync` (worker thread / scrypt async, concurrence max 2) dans `apps/api/src/auth/password.ts` et rejeter SHA-256 non salé en prod.
- [x] Vider `IndexedDB` + `localStorage` au `handleLogout` dans `apps/web/src/main.tsx`.
- [x] Ajouter propagation `X-Forwarded-Proto`, `CSP`, `Permissions-Policy`, `gzip_proxied any` dans `apps/web/Dockerfile`.
- **Verification:** `npx vitest run apps/api/src/auth/password.test.ts apps/api/src/app.test.ts apps/web/src/features/auth/authClient.test.ts`

### Tâche P0.5 : CI GitHub Actions (`push`/`PR`) & durcissement `build-apk.yml`
- [x] Créer `.github/workflows/ci.yml`.
- [x] Mettre à jour `.github/workflows/build-apk.yml` (`--ignore-scripts`, `npm run audit`, `1.5.0-ci`).

### Checkpoint 1 (Fin P0)
- [x] `npm run typecheck ; npm test ; npm run build ; npm run audit` → 100 % PASS

---

## Phase 2 — Lot P1

### Tâche P1.1 : Confidentialité & Anti-Prompt-Injection Gemini + `drive-pdf.ts`
- [x] Masquer IBAN/BIC/cartes/suites >= 8 chiffres dans `packages/shared/src/ai.ts`.
- [x] Durcir `apps/sync-worker/src/drive-pdf.ts` (`stripBankingBoilerplate`, `page.cleanup()`, max 25 Mo, allowlist `token_uri`, cache invalidation 404).
- [x] Extraire `apps/sync-worker/src/extraction-prompt.ts` (`systemInstruction` + contrôle cohérence soldes) et brancher dans `apps/sync-worker/src/gemini-pipeline.ts` avec opt-in `ALLOW_RAW_PDF_GEMINI_OCR`.
- **Verification:** `npx vitest run packages/shared/src/ai.test.ts apps/sync-worker/src/pipeline.test.ts apps/sync-worker/src/ai-categorizer.test.ts`

### Tâche P1.2 : Intégrité Comptes, Revolut, Merge & Transferts Worker
- [x] Créer `packages/shared/src/revolut.ts` et exporter depuis `packages/shared/src/index.ts`.
- [x] Déléguer `apps/api/src/db/consolidate-revolut.ts` à `mergeAccountsInTx`.
- [x] Fixer `isManualTransferOverride: true` + bulk `dedup_hash` dans `apps/api/src/db/merge-accounts.ts`.
- [x] Synchroniser `categoryId`/`subcategoryId`/`categorySource` des virements et éviter FX sur comptes rejetés dans `apps/sync-worker/src/gemini-pipeline.ts`.
- **Verification:** `npx vitest run apps/api/src/settings-and-revolut.test.ts apps/api/src/accounts-governance-and-settings.test.ts apps/sync-worker/src/pipeline.test.ts`

### Tâche P1.3 : Cas limites `shared` (« Épargne & Placements », prorata, dates, BigInt FX) & `AiReviewTab`
- [x] Cache `MONEY_FORMATTERS`, garde rapide `toCents`/`toSyncRevision`, `parseDecimalMoneyToCents`, dates locales dans `packages/shared/src/index.ts`.
- [x] Promouvoir « Épargne & Placements » et valider dates dans `packages/shared/src/budget-table.ts`.
- [x] Corriger dates & prorata dans `packages/shared/src/budgets.ts`.
- [x] Corriger clamp remboursements, BigInt FX et récurrents manuels dans `packages/shared/src/analytics.ts`.
- [x] Exclure `UNCATEGORIZED_CATEGORY_ID` de l'auto-accept dans `apps/web/src/features/ledger/AiReviewTab.tsx`.
- **Verification:** `npx vitest run packages/shared apps/web/src/features/ledger/ai-review.test.ts`

### Tâche P1.4 : Révocation sessions SQL, Index manquants, Env prod & Crypto AAD `v2`
- [x] Ajouter `revoked_sessions` et index partiels manquants dans `apps/api/src/db/schema.ts` et `apps/api/src/db/ensure-v2-schema.ts`.
- [x] Rejeter `CHANGE_ME_*` / SHA-256 non salé en prod et ajouter `APP_SECRETS_ENCRYPTION_KEY` dans `apps/api/src/config/env.ts`.
- [x] Ajouter support `AAD` (`v2`) rétrocompatible `v1` dans `apps/api/src/config/secret-crypto.ts` et `apps/sync-worker/src/secret-crypto.ts`.
- **Verification:** `npx vitest run apps/api/src/app.test.ts apps/api/src/settings-and-revolut.test.ts`

### Tâche P1.5 : Quick Wins Performance Backend & Worker
- [x] Extraire `apps/sync-worker/src/transfer-matcher.ts` ($O(N \log N)$, fenêtre ±3 jours) et partager 1 client Neon + bulk insert dans `apps/sync-worker/src/gemini-pipeline.ts`.
- [x] Ajouter `compress()`, `bodyLimit()`, regex `X-Request-Id` dans `apps/api/src/app.ts`.
- [x] Tuner `Pool` dans `apps/api/src/db/client.ts`.
- [x] Brancher `revoked_sessions`, `httpDb.batch`, bulk SQL `runRuleRecalcInTx`/`reconcileTransfers`, streaming APK, échappement `ILIKE` et timeouts dans `apps/api/src/server.ts`.
- **Verification:** `npm --workspace apps/api run typecheck ; npm --workspace apps/sync-worker run typecheck ; npx vitest run apps/api apps/sync-worker`

### Tâche P1.6 : Résilience Offline Client & `React.lazy` Budget
- [x] Pré-compiler RegExp + éviter boucle 4xx outbox dans `apps/web/src/offline/deltaSyncEngine.ts`.
- [x] Reset `'syncing' -> 'pending'`, mutex sync, `category_id` optimiste, polling Drive/pause background, `useMemo` store dans `apps/web/src/offline/useOfflineStore.ts`.
- [x] Persister token Android Capacitor (`Preferences`) dans `apps/web/src/features/auth/authClient.ts`.
- [x] Extraire `apps/web/src/features/budget/budgetNavigation.ts` et nettoyer `apps/web/src/main.tsx`.

### Checkpoint 2 (Fin P1)
- [x] `npm run typecheck ; npm test ; npm run build` → 100 % PASS

---

## Phase 3 — Lot P2

### Tâche P2.1 : Accessibilité Critique (Sliders, Tableaux Recharts, Calendrier, Dialog Live, Drill-down)
- [x] `apps/web/src/features/analytics/ForecastSimulatorSection.tsx`
- [x] `apps/web/src/features/dashboard/DashboardCharts.tsx`
- [x] `apps/web/src/features/budget/RecurringCalendarTab.tsx`
- [x] `apps/web/src/features/ledger/BottomSheetNoteDialog.tsx`
- [x] `apps/web/src/features/analytics/OverviewAnalyticsPanel.tsx`
- **Verification:** `npx vitest run apps/web/src/features/analytics/analytics-lot4.test.ts apps/web/src/features/dashboard/`

### Tâche P2.2 : Accessibilité Modales & Formulaires (`useBackdropDismiss`)
- [x] Créer `apps/web/src/ui/useBackdropDismiss.ts`.
- [x] Mettre à jour `BudgetConfigDialog.tsx`, `BudgetOverrideDialog.tsx`, `RecurringSeriesDialog.tsx`, `BalanceAnchorsDialog.tsx`.
- **Verification:** `npm --workspace apps/web run typecheck ; npx vitest run apps/web/src/features/budget/ apps/web/src/features/dashboard/balance-anchors.test.ts`

### Tâche P2.3 : Accessibilité Navigation, Settings, Réconciliation & CSV
- [x] Mettre à jour `PendingAccountApprovalsList.tsx`, `SettingsDialog.tsx`, `TransferReconciliationPanel.tsx`, `DashboardChrome.tsx`, `csvExport.ts`.
- **Verification:** `npx vitest run apps/web/src/features/ledger/ apps/web/src/e2e-audit.test.ts`

### Tâche P2.4 : Durcissement Docker, Supply Chain & APK
- [x] Mettre à jour `docker-compose.yml`, `apps/api/Dockerfile`, `apps/sync-worker/Dockerfile`, `Dockerfile.apk-builder`, `scripts/build-apk.sh`.
- **Verification:** `node scripts/run-audit-bot.mjs`

### Tâche P2.5 : Nouveaux Tests Critiques, `lint-static` & Modernisation `audit-bot`
- [x] Créer `apps/api/src/auth/rate-limit.test.ts`, `apps/api/src/config/secret-crypto.test.ts`, `apps/sync-worker/src/drive-pdf.test.ts`, `scripts/lint-static.mjs`, `packages/shared/tsconfig.json`.
- [x] Moderniser `scripts/run-audit-bot.mjs` pour `v1.5.0`.

### Checkpoint 3 (Fin P2)
- [x] `npm run typecheck ; npm run lint ; npm test ; npm run build ; npm run audit` → 100 % PASS

---

## Phase 4 — Lot P3

### Tâche P3.1 : CSS Externalisé, Contraste, `forced-colors`, Polices `latin` & Shell
- [x] Créer `apps/web/src/styles/app.css` et alléger `apps/web/index.html`.
- [x] Importer CSS + polices `latin`/`latin-ext`, ajouter skip-link & `overviewBudgetAlertsSummary` conditionnel dans `apps/web/src/main.tsx`.
- [x] Adapter `apps/web/src/e2e-audit.test.ts` et `apps/web/src/features/ledger/categories-pixel8.test.ts`.
- **Verification:** `npm run build ; npx vitest run apps/web/src/e2e-audit.test.ts apps/web/src/features/ledger/categories-pixel8.test.ts ; npm run audit`

### Tâche P3.2 : Scalabilité Frontend & IndexedDB
- [x] Rendu unique + fenêtrage 150 lignes + `scope="col"` + focus dans `TransactionsSection.tsx`.
- [x] Rendu unique + a11y dans `BudgetCategoryTable.tsx`.
- [x] Extraire `BudgetYearMatrix.tsx` et optimiser `BudgetSection.tsx` (`useDeferredValue`, popover accessible).
- [x] Optimiser `buildCumulativeBalanceSeries` en $O(N+\text{slots})$ dans `apps/web/src/features/dashboard/types.ts`.
- [x] Optimiser `apps/web/src/offline/indexedDbStore.ts` (évitant la re-validation Zod répétitive en masse sur chaque sauvegarde de note tout en restant 100 % compatible).
- **Verification:** `npx vitest run apps/web/src/offline/offline.test.ts apps/web/src/features/budget/ apps/web/src/features/ledger/ apps/web/src/features/dashboard/`

### Tâche P3.3 : Version `1.5.0` & Mise à jour Documentaire
- [x] Aligner version `1.5.0` (`packages/shared/src/index.ts`, `package.json` racine & workspaces, `apps/web/Dockerfile`, `.env.example`).
- [x] Mettre à jour `CHANGELOG.md`, `README.md`, `PRODUCTION_DEPLOY.md`, `docs/USER_GUIDE.md`, `docs/API_DELTA_SYNC_CONTRACT.md`, `docs/HANDOFF_NEXT_SESSION.md`, `docs/BACKLOG.md`.

### Checkpoint 4 (Fin P3)
- [x] `npm run typecheck ; npm run lint ; npm test ; npm run build ; npm run audit` → 100 % PASS

---

## Phase 5 — Revue Qualité, Vérification & Livraison
- [x] **Tâche R1** : Revue `code-review-and-quality` via `code-reviewer` sur tout le diff + correction des constats + validation finale 100 % PASS.
- [x] **Tâche R2** : Commits atomiques propres et `git push origin main`.
