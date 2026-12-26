# Implementation Plan: Remédiation Audit Complet ClairFlux (`v1.5.0` : Lots P0 + P1 + P2 + P3)

Source audit : Rapport d'audit complet du 2026-12-25 (`v1.4.0`)
Task list : [`tasks/todo.md`](./todo.md)

## Overview
Remédiation séquentielle complète des constats critiques, élevés, moyens et faibles identifiés lors de l'audit approfondi de ClairFlux (`v1.4.0`), structurée en 4 lots (P0 → P3) avec zéro nouvelle dépendance npm externe, mise à jour vers `v1.5.0`, revue qualité multi-axes (`code-review-and-quality`), validation CI complète (`typecheck`, `lint`, `test`, `build`, `audit`) et publication sur `origin/main`.

## Dependency Graph

```text
Phase 0: Task 0 (tasks/plan.md, tasks/todo.md)
  │
  ├── Phase 1 (P0): P0.1 (Delta Sync + Test Date) → P0.2 (Règles API + Valider+Règle) → P0.3 (Startup DDL + 0006.sql) → P0.4 (Auth/IP/Argon2/Logout/CSP) → P0.5 (CI GitHub)
  │     └── Checkpoint 1 (typecheck + test + build + audit PASS)
  │
  ├── Phase 2 (P1): P1.1 (Gemini Privacy/Prompt) → P1.2 (Revolut/Merge/Worker) → P1.3 (Shared Budgets/Analytics/AiReview) → P1.4 (Sessions SQL/Crypto/Env) → P1.5 (Perf Backend/Worker) → P1.6 (Offline Outbox/Lazy)
  │     └── Checkpoint 2 (typecheck + test + build PASS)
  │
  ├── Phase 3 (P2): P2.1 (A11y Charts/Cal/Dialog/Drill) → P2.2 (A11y Dialogs/Backdrop) → P2.3 (A11y Settings/Chrome/CSV) → P2.4 (Docker/APK Hardening) → P2.5 (Tests Secu/Worker + Audit-Bot/Lint)
  │     └── Checkpoint 3 (typecheck + lint + test + build + audit PASS)
  │
  ├── Phase 4 (P3): P3.1 (CSS Externalisé/WCAG/Fonts) → P3.2 (Scalabilité UI/IDB/O(N)) → P3.3a/b (Version 1.5.0 & Docs)
  │     └── Checkpoint 4 (typecheck + lint + test + build + audit PASS)
  │
  └── Phase 5 (Clôture): R1 (Code Review & Quality) → R2 (Commit atomique & Push origin/main)
```

## Task List

### Phase 0 — Planning & Task Breakdown
- [x] **Tâche 0** : Rédiger `tasks/plan.md` et `tasks/todo.md`.

### Phase 1 — Lot P0
- [x] **Tâche P0.1** : Pagination Delta Sync (`batch_end_revision`), merge `driveFiles`, tri ASCII & fix date-bomb `analytics-lot4.test.ts`.
- [x] **Tâche P0.2** : Persistance API des règles (`saveRule`/`reorderRule`/`toggleRule`/`reapplyRules`) & « Valider + Règle » (`pending_review`).
- [x] **Tâche P0.3** : Démarrage API bloquant sur DDL, logs 500 `app.onError`, `uncaughtException` worker & migration `0006` + `_journal.json`.
- [x] **Tâche P0.4** : Auth IP anti-spoof (`X-Real-IP`), rate-limit global, Argon2id async, vidage IndexedDB au logout, Nginx `X-Forwarded-Proto` + CSP + gzip.
- [x] **Tâche P0.5** : Workflow CI GitHub Actions (`push`/`PR`) & durcissement `build-apk.yml`.

### Phase 2 — Lot P1
- [x] **Tâche P1.1** : Masquage PII/IBAN Gemini, `systemInstruction` PDF, opt-in OCR binaire, `page.cleanup()`, plafond 25 Mo, `token_uri` allowlist.
- [x] **Tâche P1.2** : Unification `classifyRevolutAccountCanonical`, délégation `mergeAccountsInTx` pour Revolut, `isManualTransferOverride: true`, `categoryId` transferts worker.
- [x] **Tâche P1.3** : Cache `Intl.NumberFormat`, `toCents` rapide, « Épargne & Placements » dans `budget-table.ts`, prorata/dates/remboursements/BigInt FX, exclusion `Non catégorisé` dans `AiReviewTab`.
- [x] **Tâche P1.4** : Table `revoked_sessions` & index manquants, rejet `CHANGE_ME_*` en prod, `APP_SECRETS_ENCRYPTION_KEY` + AAD `v2`.
- [x] **Tâche P1.5** : `transfer-matcher.ts` $O(N \log N)$, SQL bulk & 1 révision/lot, `hono/compress` & `hono/body-limit`, streaming APK, timeouts & pool Neon.
- [x] **Tâche P1.6** : Outbox `'syncing' -> 'pending'`, mutex sync, `category_id` optimiste, polling Drive/pause arrière-plan, persistance token Android, extraction `budgetNavigation.ts` (`React.lazy` Budget).

### Phase 3 — Lot P2
- [x] **Tâche P2.1** : A11y sliders `aria-valuetext`, tableaux `<details>` Recharts, `<table>` calendrier récurrents, live region interne `BottomSheetNoteDialog`, focus drill-down.
- [x] **Tâche P2.2** : Hook `useBackdropDismiss`, `aria-describedby`/`aria-invalid`/focus erreurs sur 4 modales, zéro cartes imbriquées dans `BalanceAnchorsDialog`.
- [x] **Tâche P2.3** : Labels visibles `PendingAccountApprovalsList`, `onClose` `SettingsDialog`, `<summary>` `>= 44px`, landmarks `DashboardChrome`, CSV `\n`/trimStart.
- [x] **Tâche P2.4** : Durcissement `docker-compose.yml`, suppression `|| npm install` Dockerfiles, non-root `apk-builder`, `allowBackup="false"` & `usesCleartextTraffic="false"`.
- [x] **Tâche P2.5** : Tests `rate-limit.test.ts`, `secret-crypto.test.ts`, `drive-pdf.test.ts`, `scripts/lint-static.mjs`, modernisation `scripts/run-audit-bot.mjs` (`v1.5.0`) + `packages/shared/tsconfig.json`.

### Phase 4 — Lot P3
- [x] **Tâche P3.1** : Externalisation CSS vers `apps/web/src/styles/app.css` (`--border-control`, `forced-colors`, `font-size: 100%`, skip-link), `@fontsource` latin uniquement, `overviewBudgetAlertsSummary` conditionnel.
- [x] **Tâche P3.2** : Rendu unique + fenêtrage `TransactionsSection` & `BudgetCategoryTable`, extraction `BudgetYearMatrix`, `buildCumulativeBalanceSeries` $O(N+\text{slots})$, optimisation `indexedDbStore.ts`.
- [x] **Tâche P3.3** : Alignement version `1.5.0` partout & mise à jour documentaire (`CHANGELOG.md`, `README.md`, `PRODUCTION_DEPLOY.md`, `USER_GUIDE.md`, `API_DELTA_SYNC_CONTRACT.md`, `HANDOFF_NEXT_SESSION.md`, `BACKLOG.md`).

### Phase 5 — Revue Qualité, Vérification & Livraison
- [x] **Tâche R1** : Revue multi-axes (`code-review-and-quality`), correction des constats et validation `typecheck` + `lint` + `test` + `build` + `audit` 100 % PASS.
- [x] **Tâche R2** : Commits atomiques propres et `git push origin main`.
