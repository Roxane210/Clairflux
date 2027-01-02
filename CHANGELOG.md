# Journal des versions (Changelog) — ClairFlux

Toutes les évolutions notables de **ClairFlux** sont consignées dans ce fichier, avec les versions applicatives (`CLAIRFLUX_BUILD_VERSION` / `docker-compose.yml`), la documentation normative associée et l'état vérifié de production.

---

## [1.8.0] - 2027-01-02 — Bascule Gemini Decision 2 (`gemini-decision-2`) avec repli `gemini-decision-1`

### Catégorisation IA & Virements inter-comptes (`apps/sync-worker`, `apps/web`, `docker-compose.yml`)
- **Moteur principal `gemini-decision-2` avec repli automatique `gemini-decision-1`** ([ai-categorizer.ts](file:///d:/Applications/Clairflux/apps/sync-worker/src/ai-categorizer.ts), [ai-transfer-decisions.ts](file:///d:/Applications/Clairflux/apps/sync-worker/src/ai-transfer-decisions.ts)) :
  - Passage de la catégorisation des opérations sans règle et de l'arbitrage des virements ambigus BoursoBank/Revolut sur **`gemini-decision-2`** (`POST /v1beta/decisions`, en-tête `x-goog-api-key`).
  - Chaîne de repli résiliente : en cas d'indisponibilité ou d'erreur non liée à la clé API (`429`, `5xx`, timeout, schéma invalide), bascule automatique sur **`gemini-decision-1`** avant de recourir à la chaîne générative **Gemini 4** (`gemini-helium` → …). L'arrêt immédiat sur clé invalide (`HTTP 401`/`403`) est préservé.
  - **Retour arrière sans redéploiement de code** : variable optionnelle `GEMINI_DECISION_MODEL` dans `sync-worker` (`gemini-decision-2` par défaut ; définir `gemini-decision-1` dans `.env` / Arcane pour forcer le repli immédiat).
- **Calibration complète `[0, 1]` & tests dédiés** : validation vérifiée sur toute la plage `0.0..1.0` (`0..10000 bp`, y compris `0.0`, `0.004`, `0.997`, `1.0`) pour la catégorisation et les virements inter-comptes.
- **Interface & documentation** : libellés mis à jour dans **Synchro**, **Paramètres**, [docs/BACKLOG.md](file:///d:/Applications/Clairflux/docs/BACKLOG.md) et [docs/USER_GUIDE.md](file:///d:/Applications/Clairflux/docs/USER_GUIDE.md).

---

## [1.7.1] - 2026-12-30 — Correctif suivi des mises à jour Arcane (tags & labels Docker Compose)

### Déploiement Docker & Arcane (`docker-compose.yml`, `.github/workflows/build-apk.yml`)
- **Tags d'images locaux explicites & `pull_policy: build`** : ajout de `image: clairflux-<service>:1.7.1` et `pull_policy: build` sur `web`, `api`, `sync-worker` et `apk-builder` pour supprimer les noms synthétiques `arcane.local/budget-*/<service>:latest` (que l'updater Arcane pouvait interpréter à tort comme un registre distant).
- **Labels OCI & exclusion auto-updater Arcane** : ajout des labels `org.opencontainers.image.title`, `org.opencontainers.image.version`, `org.opencontainers.image.source` et `com.getarcaneapp.arcane.updater: "false"` pour un suivi de version lisible dans Arcane sans fausses alertes de mise à jour distante.
- **Alignement CI & tag Git `v1.7.1`** : mise à jour du fallback `VITE_APP_VERSION` dans `.github/workflows/build-apk.yml` (`1.5.0-ci` → `1.7.1-ci`) et création du tag Git annoté `v1.7.1` (aucun tag Git n'existait depuis `v1.3.0`).

---

## [1.7.0] - 2026-12-29 — Synchronisation des relevés CSV (Revolut & BoursoBank)

### Ingestion Google Drive CSV déterministe (`apps/sync-worker`)
- **Découverte & archivage `.pdf` + `.csv`** ([drive-pdf.ts](file:///d:/Applications/Clairflux/apps/sync-worker/src/drive-pdf.ts)) : les deux dossiers exclusifs **BoursoBank** et **Revolut** acceptent désormais les relevés `.csv` (MIME `text/csv`, `application/csv`, `application/vnd.ms-excel`, `text/plain`) en complément des `.pdf`, avec protection anti-doublon MD5 et rangement automatique dans `Archives` en préservant l'extension `.csv`.
- **Parseur déterministe sans coût Gemini** ([csv-statement.ts](file:///d:/Applications/Clairflux/apps/sync-worker/src/csv-statement.ts), [gemini-pipeline.ts](file:///d:/Applications/Clairflux/apps/sync-worker/src/gemini-pipeline.ts)) :
  - **Revolut FR & EN** (`Type,Produit,Date de début,Date de fin,Description,Montant,Frais,Devise,État,Solde`) : filtrage strict sur les lignes terminées (`TERMINÉ` / `COMPLETED`), calcul exact en centimes entiers (frais inclus), canonicalisation de compte identique aux PDF (`REVOLUT-COURANT-USD`, `REVOLUT-COURANT-EUR`, etc.) et conversion historique USD→EUR.
  - **BoursoBank FR** (`dateOp;dateVal;label;...;amount;...;accountNum;accountLabel;accountbalance` et variante `Débit`/`Crédit`) : support UTF-8 et Windows-1252, virgule décimale française, masquage automatique des numéros de compte (`****XXXX`) et remise en ordre chronologique.

---

## [1.6.0] - 2026-12-29 — Choix du modèle Gemini 4 & niveau d'effort (`SettingsDialog`)

### Paramètres IA (`packages/shared`, `apps/api`, `apps/sync-worker`, `apps/web`)
- **Sélection du modèle Gemini 4 (`gemini-helium` par défaut)** : possibilité de choisir dans **Paramètres** entre `gemini-helium` (défaut), `gemini-4-hydrogen`, `gemini-4-neon` et `gemini-4-carbon`, avec bascule automatique vers les modèles de repli (`gemini-helium` / `gemini-4-hydrogen` → `gemini-3.8-flash` → `gemini-3.1-flash-lite`) pour l'extraction PDF Drive, le bilan IA mensuel et la catégorisation générative.
- **Sélection du niveau d'effort (`thinkingLevel`, défaut `medium`)** : choix dynamique parmi les niveaux supportés par le modèle retenu (`minimal`, `low`, `medium`, `high`, `xhigh` sur Helium ; sans `minimal` sur Hydrogen/Neon ; `low`, `medium`, `high` sur Carbon), transmis via `generationConfig.thinkingConfig.thinkingLevel` sur les appels Gemini 4 uniquement.
- **Persistance Neon & rechargement à chaud** : nouvelle table `app_settings` (migration `0007_app_settings_gemini_config_expand.sql`), routes `/api/settings/gemini-model` (`GET`/`PUT`/`DELETE`) et synchronisation instantanée du `sync-worker` via `POST /internal/settings/gemini-model/reload` (cache 10 s).

---

## [1.5.1] - 2026-12-26 — Correctif Déploiement Arcane / Synology (`budget-api-1`)

### Compatibilité `.env` Production & Réseau (`apps/api`, `docker-compose.yml`)
- **Rétablissement du démarrage `api` sur instances déployées (`parseApiEnv` / `auth-routes.ts`)** : suppression du blocage strict au démarrage sur le format exact `$argon2id$` / `$scrypt$` de `CLAIRFLUX_ACCESS_SECRET_HASH` qui faisait échouer le conteneur (`unhealthy`) avec des hashes existants en format `scrypt:<salt>:<hash>` ou `sha256:`. Le rejet des placeholders `CHANGE_ME` reste actif et un avertissement explicite est journalisé au démarrage en cas de format legacy.
- **Bind réseau Docker par défaut (`0.0.0.0`)** : rétablissement de `${CLAIRFLUX_BIND_HOST:-0.0.0.0}` dans `docker-compose.yml` pour préserver l'accès LAN NAS sans variable supplémentaire (`CLAIRFLUX_BIND_HOST=127.0.0.1` restant configurable derrière reverse proxy).

---

## [1.5.0] - 2026-12-25 — Consolidation Sécurité, Fiabilité, Accessibilité WCAG 2.1 AA, Scalabilité & CI (`P0`–`P3`)

### Fiabilité & Règles / Delta Sync (`P0`)
- **Pagination Delta Sync & fusion multi-comptes** : correction du curseur `batch_end_revision`, fusion incrémentale de `driveFiles` par `id`, et tris lexicographiques ASCII déterministes (`analytics-lot4.test.ts` immunisé contre la dérive calendaire).
- **Persistance API des règles & « Valider + Règle »** : câblage complet de `saveRule`, `reorderRule`, `toggleRule`, `reapplyRules` vers l'API, purge du statut `'pending_review'` sur les opérations similaires lors d'une règle ou de « Valider + Règle », et bouton **« Appliquer + Règle »** dans `AiReviewTab`.
- **Démarrage API / Worker & Migration `0006`** : attente bloquante de `ensureV2Schema` au démarrage, journalisation structurée des HTTP `500` (`app.onError`), gestionnaires `uncaughtException`/`unhandledRejection` côté worker, et migration SQL `0006_v13_v14_anchors_secrets_governance_expand.sql` enregistrée dans `_journal.json`.
- **Sécurité Auth & CI** : IP client anti-spoof (`X-Real-IP`), limitation globale par IP, Argon2id asynchrone sans blocage event loop, purge IndexedDB + token Android à la déconnexion, en-têtes Nginx (`X-Forwarded-Proto`, CSP, Permissions-Policy, gzip), et workflow CI GitHub Actions (`.github/workflows/ci.yml` + `build-apk.yml` durci).

### Sécurité IA, Intégrité Comptable & Performances Backend (`P1`)
- **Confidentialité Gemini & Drive PDF (`sync-worker`)** : masquage systématique des IBAN, BIC, numéros de carte et références longues dans `sanitizeBankLabelForAi` et `redactBankingPiiLine`, prompt d'extraction isolé via `systemInstruction`, repli OCR binaire opt-in uniquement (`ALLOW_RAW_PDF_GEMINI_OCR=false`), libération mémoire `page.cleanup()`, plafond de téléchargement `25 Mo` et allowlist `ALLOWED_GOOGLE_OAUTH_TOKEN_URIS`.
- **Consolidation Revolut & `shared`** : extraction de `classifyRevolutAccountCanonical` / `scoreRevolutTransactionRichness`, délégation de `consolidate-revolut.ts` vers `mergeAccountsInTx` (verrou `FOR UPDATE` + `UPDATE ... FROM VALUES`), flag `isManualTransferOverride: true`, cache `Intl.NumberFormat`, arithmétique BigInt exacte (`scaleAmountByMicroRate`) et promotion d'« Épargne & Placements » dans `budget-table.ts`.
- **Sessions & Secrets (`api`)** : table `revoked_sessions` persistée en PostgreSQL Neon, rejet des secrets par défaut `CHANGE_ME_*` en production, clé dédiée `APP_SECRETS_ENCRYPTION_KEY` avec AES-256-GCM AAD `v2` (compatible `v1`), appariement de transferts $O(N \log N)$ (`transfer-matcher.ts`), compression HTTP (`hono/compress`, hors téléchargement APK), `hono/body-limit` (`1 Mo`), streaming APK (`createReadStream`) et timeouts / pool Neon bornés.
- **Résilience Offline-First (`web`)** : récupération `'syncing' -> 'pending'` au réveil, mutex `runExclusiveSync`, isolation des erreurs `4xx` dans `flushOutbox`, `category_id`/`subcategory_id` optimistes, pause de polling en arrière-plan (`visibilitychange`), persistance du token Android via Capacitor `Preferences`, et restauration du lazy-loading de `BudgetSection` via `budgetNavigation.ts`.

### Accessibilité WCAG 2.1 AA, Durcissement Docker/APK & Tests (`P2`)
- **WCAG 2.1 AA** : `aria-valuetext` sur les sliders simulateur, tableaux `<details>` sur les graphiques Recharts, table sémantique `.cf-cal-table` pour le calendrier des récurrents, live region interne `BottomSheetNoteDialog`, retour focus drill-down, hook `useBackdropDismiss`, `aria-describedby`/`aria-invalid` sur les 4 modales, labels visibles, fermeture `onClose` `SettingsDialog`, cibles tactiles `>= 44×44px` et export CSV blindé anti-injection (`\n` / `trimStart`).
- **Durcissement Docker & APK** : `cap_drop: [ALL]`, `no-new-privileges`, `read_only`, `tmpfs`, écoute `127.0.0.1` par défaut (`CLAIRFLUX_BIND_HOST`), suppression des fallbacks `|| npm install`, utilisateur non-root `builder` et Capacitor `7.4.3` épinglé avec `--ignore-scripts`, `android:allowBackup="false"` et `android:usesCleartextTraffic="false"`.
- **Qualité continue** : nouveaux tests (`rate-limit.test.ts`, `secret-crypto.test.ts`, `drive-pdf.test.ts`), `scripts/lint-static.mjs` (parité de version & règles EGM) et `scripts/run-audit-bot.mjs` modernisé (`v1.5.0`).

### CSS Externalisé, Scalabilité Frontend & Documentation (`P3`)
- **Architecture Web & CSS** : externalisation des styles vers `apps/web/src/styles/app.css` (jeton `--border-control: #858075`, `@media (forced-colors: active)`, `font-size: 100%`, `.cf-skip-link` + `#main-content`), chargement uniquement des tranches `@fontsource/*` `latin`/`latin-ext`, et calcul conditionnel de `overviewBudgetAlertsSummary`.
- **Scalabilité UI & IndexedDB** : hook `useIsDesktopViewport` (rendu unique Desktop/Mobile en navigateur), fenêtrage incrémental par tranches de `150` lignes dans `TransactionsSection`, extraction de `BudgetYearMatrix`, `useDeferredValue(effectiveConfigs)` + navigation clavier `tablist`/`tabpanel` et popover accessible dans `BudgetSection`, balayage chronologique $O(N \log N + \text{slots} \times A \log N)$ dans `buildCumulativeBalanceSeries`, et écriture rapide `saveSnapshot(..., { trusted: true })`.

---

## [1.4.0] - 2026-12-15 — Lot 1 : Gouvernance & Fusion des Comptes, Objectif d'Épargne, Vue Année Éditable & Navigation Croisée

### Gouvernance & Fusion Manuelle des Comptes (`packages/shared`, `apps/api`, `apps/sync-worker`, `apps/web`)
- **Approbation obligatoire avant création de compte PDF (`pending_account_approvals` + `awaiting_account_approval`)** : tout compte inconnu détecté dans un relevé BoursoBank ou Revolut (y compris le tout premier compte) met le checkpoint en pause sans appeler Gemini deux fois ni archiver le PDF, en affichant les métadonnées complètes (*fichier PDF*, *banque*, *dates début → fin*, *devise*, *type*, *nb d'opérations*, *solde* et *3 aperçus*).
- **3 actions simultanées sans ré-extraction** : *Joindre à un compte existant* (même banque et même devise, avec mémorisation permanente dans `account_aliases`), *Créer ce nouveau compte* (libellé et type personnalisables), ou *Ignorer* (sans jamais ré-ouvrir un compte rejeté). Reprise automatique et idempotente du worker via `POST /internal/checkpoints/:checkpointId/resume-commit` (verrou `FOR UPDATE`).
- **Fusion manuelle multi-comptes (`POST /api/accounts/merge`)** : regroupement dans **Paramètres** de plusieurs comptes de même banque et même devise vers un compte cible avec prévisualisation `dry_run`, choix du calcul de solde (*relevé le plus récent* par défaut avec `NULLS LAST` ou *addition*), déduplication en deux passes sur `dedup_hash`, préservation des transferts internes et purge locale de `clairflux_overview_excluded_accounts_v1`.

### Pilotage Budgétaire Enrichi & Navigation Croisée (`packages/shared`, `apps/api`, `apps/web`)
- **Objectif d'épargne mensuel (`budget_settings` + Delta Sync v2)** : saisie d'un objectif mensuel en EUR dans **Budget**, synchronisé sur Android et comparé au *Reste à épargner* en vue **Mois** (`×1`), **Année** (`×12`) et **Personnalisée** (rappel de référence + prorata indicatif exact sur `N` jours inclusifs).
- **Vue Année 12 mois éditable Desktop & Mobile** : clic direct sur n'importe quelle cellule `(catégorie × mois)` pour ouvrir la modale d'exception mensuelle sans quitter la vue, et bascule adaptative (`@container budget-year < 768 px`) vers des fiches `<details>` avec grille tactile `>= 44×44 px` et `aria-label` explicites.
- **Navigation croisée & Alertes Synthèse réelles** : calcul dynamique du **rythme du mois** et alimentation des **Alertes budgets mensuels** depuis les vrais plans (`BudgetAlertsPanel` + bouton *Piloter dans Budget*). Cliquer sur une catégorie dans **Budget** ou sur une alerte dans **Synthèse** bascule instantanément vers **`Transactions > Opérations`** filtré sur la catégorie/sous-catégories et la période (100 % fonctionnel hors-ligne) avec bandeau retour.

---

## [1.3.1] - 2026-12-15 — Clé API Gemini gérable, Synthèse par compte & Consolidation Revolut

### Fiabilité `gemini-decision-1` & Gestion de la clé Gemini (`apps/sync-worker`, `apps/api`, `apps/web`)
- **Confirmation `gemini-decision-1` & arrêt immédiat sur clé invalide** : vérification que le modèle `gemini-decision-1` (`v1beta/decisions`) est bien appelé en priorité aussi bien lors du rattrapage manuel que juste après l'import d'un relevé PDF ; les erreurs HTTP `401` / `403` déclenchent désormais un arrêt immédiat (`GEMINI_AUTH_INVALID`) sans boucler inutilement sur les modèles de repli ni sur tous les lots restants.
- **Menu **Paramètres** (clé API Gemini)** : nouvelle table `app_secrets` chiffrée en **AES-256-GCM** côté serveur, routes `/api/settings/gemini-key*` + synchronisation immédiate vers le `sync-worker`, et fenêtre **Paramètres IA & Comptes** pour tester la clé active, la remplacer ou revenir à la configuration serveur sans exposer le secret dans le navigateur ni redéployer.

### Périmètre de la Synthèse & Comptes Revolut (`apps/web`, `apps/api`, `apps/sync-worker`)
- **Cases à cocher par compte sur la page **Synthèse**** : sélection individuelle des comptes inclus dans les KPIs et tous les graphiques (avec boutons *Tout cocher* / *Tout décocher* et mémorisation locale).
- **Consolidation des comptes Revolut en doublon** : normalisation automatique des futurs imports Revolut vers des références canoniques stables (*Compte Courant Revolut EUR/USD*, *Pockets*, *Investissement*, *Cassiopée*) sans toucher à BoursoBank, et bouton de fusion en 1 clic (`POST /api/accounts/consolidate-revolut`) conservant vos opérations, notes, règles et soldes de référence.

---

## [1.3.0] - 2026-12-14 — Provenance bancaire, Ancres de solde, Virements IA & Budget statistique

### Lot 1 : Provenance bancaire & Cash Flow agrandi
- **Banque d'origine dans Transactions et la Boîte de révision IA (`packages/shared`, `apps/api`, `apps/web`)** : affichage visuel systématique de la banque (**BoursoBank** / **Revolut**) sur chaque opération du grand livre (desktop & mobile) et sur chaque carte de la boîte de révision IA (avec nom du compte associé).
- **Graphique Cash Flow & Taux d'épargne agrandi (`apps/web`)** : passage en pleine largeur dans l'onglet **Synthèse** et agrandissement du diagramme Sankey (`1120 × 500`, étiquettes et colonnes plus lisibles).

### Lot 2 : Ancres multi-dates de solde réel & réconciliation
- **Points de contrôle de solde réel par compte (`packages/shared`, `apps/api`, `apps/web`)** : nouvelle table additive `account_balance_anchors` + API `/api/balance-anchors` + Delta Sync permettant de saisir un ou plusieurs soldes exacts datés par compte depuis **Synthèse > Soldes réels & réconciliation**.
- **Courbe ancrée sans dérive & contrôle d'écart multi-dates** : la courbe **Solde bancaire cumulé** et le KPI **Solde consolidé** s'ancrent directement sur vos soldes réels saisis (les nouveaux imports PDF ne les écrasent plus), et chaque paire de dates consécutives sur un compte affiche automatiquement le statut **Réconcilié (`0,00 €` d'écart)** ou l'**Écart détecté**.

### Lot 3 : Réconciliation hybride des virements inter-comptes (`gemini-decision-1`)
- **Détection & appariement 1-à-1 hybride (`packages/shared`, `apps/sync-worker`, `apps/api`)** : détection des virements sortants/entrants entre vos comptes BoursoBank et Revolut avec marquage automatique des paires exactes ou validées à `>= 85 %` par `gemini-decision-1` (`/internal/ai/transfer-decisions`, masquage des IBAN).
- **Confirmation 1 clic & annulation réversible (`apps/web`)** : nouvel encart **Virements entre vos comptes** dans **`Transactions > À réviser (IA)`** permettant de confirmer ou d'écarter les cas ambigus (EUR/USD, décalages, frais) en 1 clic et d'annuler à tout moment un transfert réconcilié pour assainir vos revenus et dépenses partout (Synthèse, Cash Flow, Budget).

### Lot 4 : Tableau budgétaire statistique & ajustable (`+` / `−`, curseur ou chiffre)
- **Moteur multi-périodes & constructeur statistique (`packages/shared`)** : calcul unifié sur période **Mois**, **Année (12 mois)** ou **Personnalisée** (`Du … au …`) incluant les **revenus (`+`)** et les **dépenses (`−`)**, avec construction automatique depuis les statistiques historiques (3, 6, 12 mois ou tout l'historique) et exclusion stricte des virements inter-comptes réconciliés.
- **Sauvegarde groupée atomique (`apps/api`, `apps/web`)** : nouvelle route transactionnelle `PUT /api/budgets/configs/bulk` (avec remise à zéro possible par catégorie à `0 €` et isolation des revenus hors miroir v1) connectée au store hors-ligne (`applyBudgetConfigsBatch`).
- **Tableau complet par catégorie et sous-catégorie (`apps/web`)** : affichage simultané de la statistique historique, du budget alloué modifiable en direct par **curseur (`slider`)** ou **saisie chiffrée (`+`/`−`)**, du réel et du dépassement/écart, plus ligne totale dynamique **Épargne prévue**.

---

## [1.2.0] - 2026-12-05 — Catégorisation IA via Gemini Decisions API (`gemini-decision-1`)

### Moteur de catégorisation par lots (`apps/sync-worker/src/ai-categorizer.ts`)
- **Bascule sur Gemini Decisions API (`POST https://generativelanguage.googleapis.com/v1beta/decisions`, modèle `gemini-decision-1`)** : authentification stricte par en-tête `x-goog-api-key` sans aucune modification de base de données, de contrat API, de variable `.env` Portainer ni d'interface web (seuil normatif `85 %` / `8500 bp` conservé à l'identique).
- **Lots de 50 opérations optimisés** : le catalogue des catégories/sous-catégories actives est transmis **une seule fois** dans le bloc `input` partagé (table de correspondance locale vers des identifiants ASCII `<= 64` caractères), sans répéter les descriptions dans les `criteria` des 50 questions `choice`.
- **Cas atypiques, plafond 254 options & explication locale** : ajout de l'option explicite `other_review` (tout choix `other_review` ou `< 85 %` passe en `Transactions > À réviser (IA)`), bascule automatique sur la chaîne générative si le catalogue dépasse 254 options actives, et génération locale de l'explication en français à partir des probabilités (`Catégorie probable : ... (94 %).` ou `Hésitation entre ... (62 %) et ... (31 %).`).
- **Repli automatique & observabilité** : conservation du repli transparent vers `gemini-4-hydrogen → gemini-3.8-flash → gemini-3.1-flash-lite` en cas d'erreur réseau, timeout, statut HTTP non-2xx ou réponse invalide, avec journalisation par lot du moteur utilisé, de la latence en ms et du comptage auto-catégorisées / à réviser (sans clé API ni donnée bancaire en clair).
- **Déploiement (`packages/shared`, `docker-compose.yml`, `PRODUCTION_DEPLOY.md`)** : incrément coordonné de `CLAIRFLUX_BUILD_VERSION` et des valeurs par défaut Docker vers `1.2.0` (zéro modification du `.env` Portainer).

---

## [1.1.0-build.5] - 2026-12-04 — Archivage Google Drive (`Archives`) & Déduplication anti-copie par empreinte MD5

### Contrats partagés & Migration SQL additive (`0005_drive_archives_md5_expand.sql`)
- **Statuts d'archivage (`packages/shared`)** : ajout de `ArchiveStatusSchema` (`pending | archived | archive_failed`) et extension rétrocompatible de `DriveSyncFileStatusSchema` (`archive_status`, `archive_error_message`, `archived_at` avec valeurs par défaut pour préserver les snapshots IndexedDB existants).
- **Migration SQL 100 % additive (`0005_drive_archives_md5_expand.sql` + `ensureDriveArchivesSchema`)** : ajout idempotent sur `drive_files` des colonnes `archive_status` (contrainte `CHECK`, défaut `'pending'`), `archive_error_message`, `archived_at` et des index `idx_drive_files_bank_md5` et `idx_drive_files_archive_status` (zéro `DROP`/`TRUNCATE`/`DELETE`).

### Worker Drive & Déduplication MD5 (`apps/sync-worker`)
- **Archivage automatique vers `Archives` (`drive-pdf.ts`)** : passage du JWT Service Account au scope `https://www.googleapis.com/auth/drive` strictement verrouillé sur les 2 dossiers autorisés (`InvalidDriveFolderScopeError`), création/réutilisation en cache du sous-dossier `Archives` par banque, échappement sécurisé des apostrophes, renommage anti-homonyme `<basename>_copie_<md5.slice(0,8)>.pdf` et zéro suppression/corbeille Drive.
- **Blocage anti-copie `(bank, md5Checksum)` & découplage SQL (`gemini-pipeline.ts`)** : toute copie re-déposée (même banque + même MD5, quel que soit son `driveFileId`) ou fichier déjà `committed` encore à la racine est détecté avant `pdfjs`/Gemini, compté en `filesSkippedUnchanged`, déplacé vers `Archives` sans créer d'enregistrement orphelin. En cas d'échec Drive (ex. HTTP `401`/`403`), les transactions restent `committed`, `archive_status` passe à `archive_failed` et la synchro suivante rattrape le déplacement.

### API Delta Sync, UI `Synchro` & Exploitation (`apps/api`, `apps/web`, `PRODUCTION_DEPLOY.md`)
- **`GET /api/sync/delta` & `SyncDrivePanel`** : exposition des 3 champs d'archivage dans `drive_sync_status.files`, affichage sobre (`Importé · Archivé sur Drive` ou alerte actionnable sur `archive_failed` demandant le rôle **Éditeur**), compatibilité Pixel 8 Portrait/Paysage et `320×568`.
- **Déploiement (`docker-compose.yml`, `PRODUCTION_DEPLOY.md`)** : incrément coordonné vers `1.1.0-build.5` sans aucune modification du `.env` Portainer (seul le rôle **Éditeur** sur les 2 dossiers Drive est requis côté Google Drive).

---

## [1.1.0-build.4] - 2026-11-30 — Lot 4 : Analytique Monarch, Projections « Et si… », Récurrents & Calendrier et Bilan IA Mensuel

### Socle partagé & Migration SQL additive (`0004_lot4_analytics_recurring_expand.sql`)
- **Moteurs purs & contrats (`packages/shared/src/analytics.ts`)** : schémas Zod et calculs déterministes en centimes entiers (zéro flottant) pour l'analytique par catégories (`computeCategoryAnalytics`), le Cash Flow & graphe DAG Sankey (`computeCashflowAndSankey`), le lissage mensuel des récurrents (`computeRecurringSmoothedCents` : `weekly`, `monthly`, `quarterly`, `yearly`), le rapprochement prioritaire `source = 'manual'` sans doublon + détection anti-faux-positifs (`reconcileAndDetectRecurringSeries`), le calendrier mensuel (`computeRecurringCalendarForMonth` avec `include_income` et `cancelled_at`), les prévisions `3 / 6 / 12` mois + scénarios `whatIf` (`computeForecast`) et le classement Top Marchands (`computeTopMerchants`).
- **Migration SQL additive & schéma Drizzle** : ajout des enums `recurring_cadence`, `recurring_status` (`detected | confirmed | dismissed | cancelled`), `recurring_source`, `recurring_direction`, des tables **`recurring_series`** et **`ai_monthly_briefs`**, et de `transactions.recurring_series_id` + index `idx_tx_recurring_series` via `0004_lot4_analytics_recurring_expand.sql` et `ensureLot4AnalyticsRecurringSchema` (zéro `DROP`/`TRUNCATE`/`DELETE`).
- **Delta Sync v2** : passage de `CLAIRFLUX_DELTA_SCHEMA_VERSION` à `'2.0.0'` et `CLAIRFLUX_BUILD_VERSION` à `'1.1.0-build.4'`, avec synchronisation incrémentale de `recurring_series`, `latest_ai_brief` et `transactions.recurring_series_id`.

### Worker Gemini Bilan IA & Routes API (`/api/analytics/*`, `/api/ai/monthly-brief`)
- **Worker Bilan IA (`apps/sync-worker/src/ai-monthly-brief.ts`)** : endpoint interne `POST /internal/ai/monthly-brief` protégé par `X-Internal-Token`, n'acceptant que des agrégats strictement anonymisés en centimes (aucun IBAN ni opération brute), appelant la chaîne de repli 3 modèles (`gemini-4-hydrogen` → `gemini-3.8-flash` → `gemini-3.1-flash-lite`) via `'x-goog-api-key'` avec validation `AiMonthlyBriefSummarySchema` et rejet de tout HTML.
- **API REST (`/api/analytics/*` & `/api/ai/monthly-brief`)** :
  - `GET /api/analytics/categories`, `GET /api/analytics/cashflow`, `GET /api/analytics/forecast`, `GET /api/analytics/merchants`,
  - `GET /api/analytics/recurring`, `POST /api/analytics/recurring` (échéance manuelle anticipée), `PATCH /api/analytics/recurring/:id` (confirmation, ajustement, résiliation avec `cancelled_at` auto), `DELETE /api/analytics/recurring/:id` (soft-delete manuel, `409 RECURRING_AUTO_SERIES_USE_DISMISS` sur série auto-détectée),
  - `GET /api/ai/monthly-brief` & `POST /api/ai/monthly-brief` (hit cache SQL à révision inchangée = 0 appel Gemini).

### Interface Web, Web Worker offline & Pixel 8 (`Budget > Récurrents & Calendrier`)
- **Analytique `Synthèse` (`OverviewAnalyticsPanel.tsx`, `CashflowSankeyDesktop.tsx`, `forecast.worker.ts`)** : drill-down Catégories → Sous-catégories, Top Marchands, Cash Flow + Sankey SVG `React.lazy` monté **uniquement sur `>= 1024 px`** (avec `<details>` tabulaire et fallback barres empilées sur mobile `< 1024 px`), projection `3 / 6 / 12` mois + simulateur *« Et si… »* recalculé hors thread principal dans `forecast.worker.ts` (100 % actif hors-ligne), Radar des récurrents avec raccourci *« Gérer le calendrier → »* et Bilan IA Mensuel en texte pur React.
- **Sous-onglet `Budget > Récurrents & Calendrier` (`RecurringCalendarTab.tsx`, `RecurringSeriesDialog.tsx`)** : 3 compteurs clés `tabular-nums` (*Total mensuel lissé* + quote-part annuelle/trimestrielle, *Déjà prélevé ce mois*, *Reste à venir d'ici fin de mois*), grille 7 jours (`>= 44×44 px`) + liste chronologique (2 colonnes côte à côte en Desktop & Pixel 8 Paysage, empilée en Portrait & `320 px`), bascule *Inclure revenus récurrents*, filtre par jour, statuts WCAG 2.1 AA sans couleur seule, actions 1 tap et `<dialog>` d'ajout/ajustement manuel.
- **Infrastructure & Documentation** : resynchronisation automatique `local_schema_version !== '2.0.0' -> since=0`, mise à jour de `docker-compose.yml` vers `1.1.0-build.4` (secret `GEMINI_API_KEY` strictement isolé dans `sync-worker`), [`README.md`](./README.md), [`CHANGELOG.md`](./CHANGELOG.md) et [`docs/USER_GUIDE.md`](./docs/USER_GUIDE.md).

---

## [1.1.0-build.3] - 2026-11-29 — Lot 3 : Onglet Budget Monarch, Rollover multi-mois, Vues Mois & Année et Sous-plafonds

### Moteur pur Rollover, Base de données additive & API (`/api/budgets/*`)
- **Moteur pur partagé serveur / hors-ligne (`packages/shared`)** : calcul déterministe en centimes entiers (`bigint` / `Cents`, zéro flottant) du report cumulatif multi-mois (avec plafond `rollover_cap_cents` et ajustements manuels), de l'équation `Revenus − Dépenses = Reste à épargner`, et des sous-plafonds optionnels par sous-catégorie sans double-comptage dans l'enveloppe parente.
- **Migration SQL additive `0003_lot3_budget_monarch_expand.sql` & `ensureLot3BudgetMonarchSchema`** : création idempotente des tables **`budget_configs`** et **`budget_monthly_overrides`** (zéro `DROP`/`TRUNCATE`/`DELETE`), avec backfill automatique sans perte des plafonds v1 existants dans `budget_limits`.
- **4 routes REST `/api/budgets/*` & Delta Sync** :
  - `GET /api/budgets/plan` (`?month=YYYY-MM&scope=...`),
  - `PUT /api/budgets/configs/:categoryId` & `DELETE /api/budgets/configs/:categoryId` (configuration par catégorie ou sous-plafond sur sous-catégorie),
  - `PUT /api/budgets/overrides/:categoryId/:month` (exception budgétaire et ajustement rollover pour un mois isolé),
  - Extension rétrocompatible de `GET /api/sync/delta` (`budget_configs`, `budget_monthly_overrides`) pour consultation 100 % hors-ligne.

### Interface Web & Mobile (4e onglet `Budget`)
- **4e onglet principal `Budget` lazy-loadé** : intégré au rail Desktop (`240 px`), à la barre basse 4 colonnes Pixel 8 Portrait (`<= 15 %`) et au rail compact Pixel 8 Paysage (`76 px`, `0 %` sticky vertical).
- **Vues Mois & Année (12 mois)** : sélecteur de mois, bandeau `Revenus − Dépenses = Reste à épargner (Prévu vs Réel)`, synthèse des 3 groupes (**Charges fixes / Dépenses variables / Non-mensuelles**), et tableau annuel 12 mois à défilement horizontal local (colonne catégorie figée à gauche, zéro débordement de page, optimisé Pixel 8 Portrait & Paysage).
- **`[popover]` détail Rollover & Modales `<dialog>`** : explication interactive mois par mois du report de solde, modales `<dialog>` pour configurer une enveloppe, un sous-plafond ou poser un ajustement mensuel ciblé (consultation 100 % active hors-ligne sur Android, éditions verrouillées hors connexion).
- **Infrastructure & Documentation** : passage de `docker-compose.yml` à `1.1.0-build.3` et mise à jour de [`README.md`](./README.md), [`CHANGELOG.md`](./CHANGELOG.md) et [`docs/USER_GUIDE.md`](./docs/USER_GUIDE.md).

---

## [1.1.0-build.2] - 2026-11-26 — Lot 2 : Catégorisation hybride IA Gemini, Boîte de révision & Suggestions de règles

### Base de données additive (Expand) & Contrats partagés
- **Migration SQL additive `0002_lot2_ai_categorization_expand.sql` & `ensureLot2AiSchema`** : création idempotente des enums `ai_backfill_run_status` / `ai_rule_suggestion_status`, des tables **`ai_categorization_runs`** (index unique partiel garantissant un seul lot actif à la fois) et **`ai_rule_suggestions`** (index unique par `merchant_pattern`), ainsi que d'un index partiel sur la file de révision `transactions(ai_review_status)` — zéro `DROP`/`TRUNCATE`/`DELETE`.
- **Module partagé `packages/shared/src/ai.ts`** : seuil normatif `AI_AUTO_APPLY_CONFIDENCE_BP = 8500` (`85 %`), taille de lot `AI_BATCH_SIZE = 50`, seuil `AI_RULE_SUGGESTION_MIN_SAMPLES = 3`, défense anti-prompt-injection (`sanitizeBankLabelForAi`), extraction normalisée de motif commerçant (`extractMerchantPatternForRule`) et extension rétrocompatible de `TransactionSchema` / `DeltaSyncResponseSchema`.

### Moteur batch Gemini (`sync-worker`) & API (`/api/ai/*`)
- **Pipeline IA par lots de 50 opérations (`sync-worker`)** : exécution exclusivement manuelle via la chaîne de repli 3 modèles **`gemini-4-hydrogen` → `gemini-3.8-flash` → `gemini-3.1-flash-lite`** (clé `GEMINI_API_KEY` isolée dans `sync-worker` via en-tête `x-goog-api-key`), respect absolu de la priorité **`Manuel > Virement interne > Règle utilisateur > IA Gemini`**.
- **Aiguillage intelligent & détection de règles** : application automatique à `>= 85 %`, placement en file de révision (`pending_review`) sous `< 85 %`, et génération automatique de suggestions de règles gratuites dès 3 opérations similaires sans règle.
- **Routes REST `/api/ai/*`** :
  - `POST /api/ai/categorize/backfill`, `GET /api/ai/categorize/status`, `POST /api/ai/categorize/cancel` (lancement manuel, suivi temps réel et annulation coopérative),
  - `GET /api/ai/review-queue`, `POST /api/ai/review-queue/resolve` (résolution unitaire ou par lot : `accept`, `override`, `reject` + option `create_rule`),
  - `GET /api/ai/rule-suggestions`, `POST /api/ai/rule-suggestions/:id/accept`, `POST /api/ai/rule-suggestions/:id/dismiss`,
  - Extension rétrocompatible de `GET /api/sync/delta` (`ai_rule_suggestions`, `pending_ai_review_count`).

### Interface Web & Mobile
- **Sous-onglet `Transactions > À réviser (IA)`** : liste des opérations `< 85 %` avec explication IA et score de confiance, actions rapides (Valider en 1 clic, Corriger sur 2 niveaux, Ignorer, ou Valider + Créer une règle permanente) et encart **Suggestions de règles gratuites** (Accepter / Ignorer en 1 clic).
- **Panneau de rattrapage IA dans `Synchro`** : lancement manuel sur les opérations sans règle, barre de progression en direct (lots, auto-appliquées, à réviser) et bouton **Annuler** (verrouillé hors-ligne).
- **Infrastructure & Documentation** : passage de `docker-compose.yml` à `1.1.0-build.2` (aucun ajout requis dans `.env`) et mise à jour de [`README.md`](./README.md), [`CHANGELOG.md`](./CHANGELOG.md) et [`docs/USER_GUIDE.md`](./docs/USER_GUIDE.md).

---

## [1.1.0-build.1] - 2026-11-26 — Lot 1 : Catégories 2 niveaux & Google Pixel 8 Portrait/Paysage

### Ajouts fonctionnels & API
- **Arbre de Catégories & Sous-catégories à 2 niveaux** :
  - Ajout du référentiel hiérarchique (`Catégorie → Sous-catégorie`, profondeur strictement bornée à 2 niveaux) rattaché aux groupes budgétaires canoniques (`budget_group_enum` : Revenus, Charges fixes, Dépenses variables, Non-mensuelles, Épargne, Transferts).
  - Fourniture d'un **pack français initial** (12 catégories racines + sous-catégories et repli protégé *Non catégorisé*), 100 % modifiable, fusionnable et supprimable.
  - Exposition des routes REST **`/api/categories`** : `GET /api/categories`, `POST /api/categories`, `PATCH /api/categories/:id`, `POST /api/categories/:id/merge` (fusion atomique avec réaffectation), `DELETE /api/categories/:id` (réaffectation obligatoire et protection des catégories système).
  - Extension rétrocompatible de **`GET /api/sync/delta`** incluant les `categories` pour le cache hors-ligne.
- **Interface `Transactions > Catégories` & Sélecteur 2 niveaux** :
  - Nouveau sous-onglet **Catégories** dans le Grand Livre (`TransactionsSection` + `CategoriesTab`) avec arbre natif `<details>`/`<summary>` groupé par type budgétaire et modale `<dialog>` (créer, modifier, fusionner, supprimer avec réaffectation).
  - Sélecteur groupé à 2 niveaux (`<optgroup>`) dans le tiroir d'opération (`BottomSheetNoteDialog`) et dans l'onglet **Règles de catégorisation** (`RulesTab`).
  - Verrouillage propre des mutations structurelles de catégories hors-ligne tout en conservant la consultation complète et l'outbox pour les notes rapides et recatégorisations manuelles.
- **Migration base de données Neon (Expand)** :
  - Ajout additif sans aucune perte de données (`0001_lot1_categories_expand.sql` et `ensure-v2-schema.ts`) avec rétrocompatibilité descendante (`transactions.category` et `categorization_rules.target_category`).

### Améliorations Mobile & Google Pixel 8 (Portrait / Paysage / Android 15)
- **Google Pixel 8 Portrait (`412×915`) & Mobile minimal (`320×568`)** :
  - Ajout de `interactive-widget=resizes-content` dans `<meta name="viewport">` pour préserver l'accès aux champs de saisie lorsque le clavier virtuel s'ouvre.
  - Distinction CSS `.cf-dialog--modal` (modale centrée Desktop / tiroir bas mobile) vs `.cf-dialog--drawer` et correction du focus clavier sur l'onglet *Transactions* (`ledger-heading`).
- **Google Pixel 8 Paysage (`915×412`, rotations 90° & 270°)** :
  - Sous `@media (orientation: landscape) and (max-height: 500px)`, masquage de la barre basse et bascule automatique vers un rail latéral gauche compact (`76 px`), `0 %` de sticky vertical, absorption des 4 `env(safe-area-inset-*)` face au poinçon caméra et bascule de `<dialog>` en panneau latéral droit.
- **APK Android 15 / SDK 35** :
  - Configuration `adjustMarginsForEdgeToEdge: 'auto'` et `webContentsDebuggingEnabled: false` dans `apps/web/capacitor.config.ts`.
  - Patch automatique du manifeste et des styles Android dans `scripts/build-apk.sh` (`screenOrientation="fullUser"`, `configChanges` complet évitant tout rechargement à la rotation, `windowSoftInputMode="adjustResize"`, `windowLayoutInDisplayCutoutMode="shortEdges"`, `windowLightStatusBar` et `windowLightNavigationBar`).
  - Fermeture prioritaire des `[popover]` ouverts avant `<dialog open>` sur le bouton Retour Android.

### Documentation & Gouvernance EGM
- Création de [`CHANGELOG.md`](./CHANGELOG.md) et du mode d'emploi [`docs/USER_GUIDE.md`](./docs/USER_GUIDE.md).
- Mise à jour de [`README.md`](./README.md) et de [`docker-compose.yml`](./docker-compose.yml) vers `1.1.0-build.1`.
- Documentation normative v2 de référence : [`docs/architecture/design_draft_ai_budget_analytics.md`](./docs/architecture/design_draft_ai_budget_analytics.md), [`docs/ADR/0005`](./docs/ADR/0005-categories-hierarchy-and-gemini-hybrid-categorization.md), [`docs/ADR/0006`](./docs/ADR/0006-monarch-budget-rollover-and-forecasting.md), [`docs/architecture/audit_baseline_modern_web_v2.md`](./docs/architecture/audit_baseline_modern_web_v2.md) et [`docs/prototypes/PROTOTYPE_SPEC_V2.md`](./docs/prototypes/PROTOTYPE_SPEC_V2.md).

---

## [1.0.1-build.3] - 2026-11-24 — État de production vérifié & Pipeline Multi-Devises

### État de production vérifié
- **Ingestion complète validée sur Neon PostgreSQL** : **17 relevés PDF** traités (BoursoBank & Revolut), **2 940 transactions** consolidées et **40 taux de change FX** historiques enregistrés en base.

### Corrections & Stabilisation (`1.0.1-build.1` → `1.0.1-build.3`)
- **Taux de change BCE & normalisation Revolut** : branchement du resolver FX BCE (taux historiques `USD → EUR` en micro-unités `fx_rate_micro`), filtrage GBP et mapping des opérations d'investissement Revolut.
- **Robustesse pipeline PDF & Gemini** : isolation de `pdfjs-dist` en sous-processus dédié avec encadrement `stdout`, ajout d'un fallback OCR natif Gemini, sécurisation du Pool Neon et des contraintes de checkpoints (`chk_checkpoint_failed_code`), support du compte de service Google Drive.
- **Traçabilité applicative** : exposition et alignement de `CLAIRFLUX_BUILD_VERSION` sur `@clairflux/shared`, `api`, `sync-worker`, `web` et `docker-compose.yml`.

---

## [1.0.0-rc1] - Socle initial ClairFlux (Jalon 3)

### Fondations livrées
- **Architecture EGM & Monorepo** : `@clairflux/shared`, `@clairflux/api`, `@clairflux/sync-worker` et `@clairflux/web`, audit automatisé en 6 points (`npm run audit`), arithmétique stricte en centimes entiers (`bigint` / `Cents`).
- **Authentification & Sécurité** : déverrouillage personnel `/api/auth/*` (hash Argon2id, jeton session HMAC-SHA256, protection CSRF fail-closed, anti-brute-force 5 échecs / 15 min).
- **Synchronisation Google Drive manuelle exclusive** : périmètre verrouillé sur les 2 dossiers **BoursoBank** et **Revolut**, reprise granulaire par checkpoints SQL et déduplication `md5_checksum` / `dedup_hash`.
- **Synthèse, Grand Livre & Export CSV** : filtres globaux temporels (`1 semaine` à `Tout` / `Personnalisé`) et devise (`EUR consolidé` / `USD seul`), graphiques Recharts (*Solde bancaire cumulé* et *Dépenses* avec 3 modes de comparaison), alertes budgets `80 % / 100 %`, règles de catégorisation ordonnées et export CSV UTF-8 BOM anti-injection de formule.
- **Android APK Capacitor Offline-First** : stockage local `IndexedDB` (`clairflux_offline_v1`), file d'attente outbox idempotente (`applied_client_mutations`), conteneur `apk-builder` et workflow GitHub Actions `.github/workflows/build-apk.yml`.
