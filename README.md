# ClairFlux

Application personnelle de suivi financier multi-banques et multi-comptes (**BoursoBank** & **Revolut**), conçue selon la gouvernance **EGM (Elephant-and-Goldfish Model)** : spécifications normatives verrouillées avant code, arithmétique comptable exacte en centimes entiers, ingestion PDF manuelle via Google Drive & Gemini, et application Web / APK Android **Offline-First**.

- **Version active** : `v1.8.0` (Bascule `gemini-decision-2` avec repli automatique & rollback `gemini-decision-1`)
- **Dépôt GitHub officiel** : <https://github.com/Roxane210/Clairflux>
- **Mode d'emploi utilisateur (Product Owner)** : [./docs/USER_GUIDE.md](./docs/USER_GUIDE.md)
- **Journal des versions** : [./CHANGELOG.md](./CHANGELOG.md)
- **Guide de mise en production** : [./PRODUCTION_DEPLOY.md](./PRODUCTION_DEPLOY.md)
- **Modèle de variables d'environnement** : [./.env.example](./.env.example)

---

## Nouveautés `v1.8.0`

- **Gemini Decision 2 (`gemini-decision-2`) avec repli `gemini-decision-1` (`apps/sync-worker`)** : bascule de la catégorisation IA des opérations sans règle et de la réconciliation des virements inter-comptes sur `gemini-decision-2` (`POST /v1beta/decisions`), avec repli automatique vers `gemini-decision-1` puis la chaîne Gemini 4 en cas d'erreur non-auth, calibration complète `[0, 1]` vérifiée et retour arrière optionnel par variable `GEMINI_DECISION_MODEL=gemini-decision-1`.

---

## Nouveautés `v1.7.0`

- **Relevés `.csv` BoursoBank & Revolut (`apps/sync-worker`)** : les fichiers `.csv` déposés dans vos deux dossiers surveillés **BoursoBank** et **Revolut** sont désormais importés directement de manière déterministe (**0 appel Gemini**, centimes entiers exacts, filtrage `TERMINÉ` / `COMPLETED`, masquage des numéros de compte, taux FX USD→EUR, déduplication et archivage automatique dans `Archives`).

---

## Nouveautés `v1.6.0`

- **Choix du modèle Gemini 4 & niveau d'effort (`SettingsDialog`, `app_settings`, `/api/settings/gemini-model`)** : sélection dans **Paramètres** du modèle Gemini 4 (`gemini-helium` par défaut, `gemini-4-hydrogen`, `gemini-4-neon`, `gemini-4-carbon`) et de son niveau d'effort (`minimal` à `xhigh` selon le modèle, `medium` par défaut), avec persistance PostgreSQL Neon et rechargement à chaud dans `sync-worker`.

---

## Nouveautés `v1.5.0`

- **Sécurité & Confidentialité IA (`P0`/`P1`)** : masquage complet des IBAN, BIC, PAN et références longues avant envoi Gemini, repli OCR binaire désactivé par défaut (`ALLOW_RAW_PDF_GEMINI_OCR=false`), révocation de sessions persistée dans `revoked_sessions` (Neon), clé de chiffrement dédiée `APP_SECRETS_ENCRYPTION_KEY` (AES-256-GCM AAD `v2`), limitation IP anti-spoof et CI GitHub Actions (`ci.yml`).
- **Fiabilité Sync, Règles & Calculs (`P0`/`P1`)** : pagination Delta Sync `batch_end_revision`, persistance serveur complète des règles (`Valider + Règle` / `Appliquer + Règle`), outbox Offline-First avec reprise `'syncing' -> 'pending'`, mutex de synchro, token Android persisté (`Preferences`), appariement de transferts $O(N \log N)$ et SQL bulk.
- **Accessibilité WCAG 2.1 AA & Performance (`P2`/`P3`)** : CSS externalisé (`apps/web/src/styles/app.css`), mode Contraste Élevé (`forced-colors`), skip-link, navigation clavier complète des modales/onglets/tableaux, polices `@fontsource` `latin`/`latin-ext`, fenêtrage 150 lignes du Grand Livre, `BudgetYearMatrix`, courbe 6M par préfixes chronologiques et durcissement Docker / Android APK (`cap_drop: [ALL]`, `allowBackup="false"`, `usesCleartextTraffic="false"`).

---

## Nouveautés `v1.4.0`

- **Validation obligatoire avant création de compte PDF (`pending_account_approvals`, `account_aliases`)** : tout compte inconnu détecté dans un relevé BoursoBank ou Revolut met le checkpoint en pause (`awaiting_account_approval`) sans archiver le PDF ni rappeler Gemini ; les écrans **Synchro**, **Paramètres** et le bandeau d'alerte affichent les métadonnées du PDF (*fichier*, *dates début → fin*, *devise*, *type*, *nb d'opérations*, *solde* et *3 aperçus*) avec 3 actions simultanées (**Joindre à un compte existant**, **Créer ce nouveau compte**, **Ignorer** sans résurrection) et reprise atomique côté worker (`POST /internal/checkpoints/:checkpointId/resume-commit`).
- **Fusion manuelle multi-comptes (`POST /api/accounts/merge`)** : regroupement dans **Paramètres** de plusieurs comptes de même banque et même devise vers un compte cible avec prévisualisation `dry_run`, choix du calcul de solde (*relevé le plus récent* par défaut ou *additionner les soldes*), déduplication en deux passes sur `dedup_hash`, préservation des transferts internes et purge locale de `clairflux_overview_excluded_accounts_v1`.
- **Objectif d'épargne mensuel (`budget_settings`, `/api/budgets/settings`)** : saisie et synchronisation Delta Sync v2 d'un objectif mensuel en EUR comparé au *Reste à épargner* en vue **Mois** (`×1`), **Année** (`×12`) et **Personnalisée** (rappel de référence + prorata indicatif sur `N` jours).
- **Vue Année éditable Desktop / Mobile, Navigation croisée & Alertes Synthèse réelles** : édition directe par cellule `(catégorie × mois)` sur ordinateur et via fiches `<details>` tactiles sur mobile (`@container < 768 px`, `>= 44×44 px`), bascule directe `Budget / Synthèse Alertes → Transactions > Opérations` 100 % fonctionnelle hors-ligne avec bandeau retour, et vrai rythme du mois dans `BudgetAlertsPanel`.

---

## Nouveautés `v1.3.1`

- **Fiabilité `gemini-decision-1` & Gestion de la clé Gemini** : confirmation de l'usage prioritaire de `gemini-decision-1` (`v1beta/decisions`) sur la catégorisation manuelle et post-PDF, arrêt immédiat sur HTTP `401`/`403` (`GEMINI_AUTH_INVALID`), stockage chiffré AES-256-GCM en base (`app_secrets`, `/api/settings/gemini-key*`) et fenêtre **Paramètres** pour tester, changer ou réinitialiser la clé sans redémarrer.
- **Cases à cocher par compte (`Synthèse`) & Consolidation Revolut** : sélection individuelle des comptes inclus dans les KPIs et graphiques de la page **Synthèse**, canonicalisation des futurs relevés Revolut et fusion en 1 clic des comptes Revolut existants en doublon (`POST /api/accounts/consolidate-revolut`, sans toucher à BoursoBank).

---

## Nouveautés `v1.3.0`

### Lots 1 à 4 : Provenance bancaire, Ancres de solde réel, Virements IA & Budget statistique
- **Provenance bancaire & Cash Flow agrandi (`Transactions`, `À réviser (IA)`, `Synthèse`)** : affichage systématique de la banque (**BoursoBank** / **Revolut**) et du compte associé sur chaque opération et carte de révision IA ; diagramme Sankey **Cash Flow & Taux d'épargne** agrandi en pleine largeur (`1120 × 500`).
- **Ancres multi-dates de solde réel & contrôle d'écart (`account_balance_anchors`, `/api/balance-anchors`)** : saisie d'un ou plusieurs soldes exacts datés par compte depuis **Synthèse > Soldes réels & réconciliation** ; la courbe cumulée et le KPI consolidé s'ancrent sur ces points sans être écrasés par les nouveaux relevés PDF, avec contrôle automatique d'écart entre dates consécutives.
- **Réconciliation hybride et réversible des virements inter-comptes (`gemini-decision-1`)** : appariement 1-à-1 automatique des paires exactes et arbitrage IA `>= 85 %` (`/internal/ai/transfer-decisions`, IBAN masqués) avec encart **Virements entre vos comptes** dans **`Transactions > À réviser (IA)`** pour confirmer, écarter ou annuler un transfert réconcilié en 1 clic.
- **Tableau budgétaire statistique & ajustable (`+` / `−`, `PUT /api/budgets/configs/bulk`)** : remplacement du menu déroulant par un tableau complet par catégorie et sous-catégorie sur période **Mois**, **Année (12 mois)** ou **Personnalisée** (`Du … au …`), pré-remplissage statistique des **revenus (`+`)** et **dépenses (`−`)** (virements internes exclus), ajustement en direct via **curseur** ou **saisie chiffrée (`+`/`−`/`0`)** et ligne totale dynamique **Épargne prévue**.

---

## Nouveautés `v1.2.0`

### Catégorisation IA via Gemini Decisions API (`gemini-decision-1`)
- **Moteur principal `gemini-decision-1` (`apps/sync-worker/src/ai-categorizer.ts`)** : bascule de la catégorisation par lots de 50 opérations sur `POST /v1beta/decisions` (`x-goog-api-key`) avec catalogue partagé une seule fois dans `input`, identifiants ASCII sécurisés, option explicite `other_review` (plafond 254 options actives), explication locale en français à partir des probabilités, et repli automatique conservé sur `gemini-4-hydrogen → gemini-3.8-flash → gemini-3.1-flash-lite`.

---

## Nouveautés `v1.1.0-build.5`

### Archivage automatique `Archives`, rattrapage & blocage anti-copie MD5
- **Archivage dans `Archives` par banque (`apps/sync-worker/src/drive-pdf.ts`)** : tout relevé PDF `committed` est automatiquement déplacé de la racine vers le sous-dossier `Archives` propre à sa banque (`BoursoBank` ou `Revolut`), avec création idempotente de `Archives` (cache mémoire), échappement des apostrophes, renommage anti-homonyme `<basename>_copie_<md5>.pdf` et zéro suppression/corbeille Drive.
- **Blocage anti-copie `(bank, md5Checksum)` avant Gemini (`gemini-pipeline.ts`)** : tout fichier déjà `committed` à la racine ou re-déposé en copie (même banque + même MD5, même sous un nouvel `driveFileId`) déclenche **0 appel `pdfjs`/Gemini**, est comptabilisé en `filesSkippedUnchanged`, ne crée aucun enregistrement orphelin et est déplacé vers `Archives`.
- **Découplage SQL vs Drive & visibilité UI (`0005_drive_archives_md5_expand.sql`, `SyncDrivePanel`)** : en cas d'erreur Drive (ex. HTTP `401`/`403` si le compte de service n'a pas encore le rôle **Éditeur**), les transactions restent `committed`, `archive_status` passe à `archive_failed` avec message actionnable dans `Synchro`, et la synchro suivante rattrape le déplacement automatiquement (zéro modification du `.env` Portainer).

---

## Nouveautés Lot 4 (`v1.1.0-build.4`)

### Analytique Monarch complète, Projections « Et si… », Récurrents & Calendrier et Bilan IA Mensuel
- **Analytique avancée dans `Synthèse` (`OverviewAnalyticsPanel`)** :
  - **Dépenses par Catégorie → Sous-catégorie (drill-down)** (`GET /api/analytics/categories`) & **Top Marchands** (`GET /api/analytics/merchants`), strictement hors transferts internes.
  - **Cash Flow & Taux d'épargne** (`GET /api/analytics/cashflow`) avec **diagramme Sankey SVG réservé au Desktop (`>= 1024 px`)** chargé en chunk `React.lazy` séparé (`CashflowSankeyDesktop`) + équivalent tabulaire `<details>`, et fallback mobile en barres horizontales empilées (`< 1024 px`).
  - **Prévisions `3 / 6 / 12 mois` & Simulateur « Et si… » hors-ligne** (`GET /api/analytics/forecast` + Web Worker `forecast.worker.ts`) : courbe tendancielle + bande d'incertitude Prudent/Optimiste recalculées localement en centimes entiers sans requête réseau.
  - **Bilan IA Mensuel manuel avec cache SQL** (`GET` / `POST /api/ai/monthly-brief`, table `ai_monthly_briefs`) : envoie uniquement des agrégats anonymisés en centimes vers `sync-worker` (`POST /internal/ai/monthly-brief`, `GEMINI_API_KEY` isolée), sert le cache sans coût à révision inchangée et reste lisible hors-ligne en texte pur React.
- **Sous-onglet `Budget > Récurrents & Calendrier` (`RecurringCalendarTab` & `RecurringSeriesDialog`)** :
  - **3 compteurs lissés en centimes entiers** (*Total mensuel lissé* incluant la quote-part annuelle/trimestrielle, *Déjà prélevé ce mois*, *Reste à venir d'ici fin de mois*) et raccourci direct depuis le radar de `Synthèse`.
  - **Grille 7 jours (`Lun → Dim`, cellules `>= 44×44 px`) + Liste chronologique** : 2 colonnes côte à côte sur Desktop & Pixel 8 Paysage (`915×412`), empilée en Portrait & `320 px`, filtre par jour, bascule *Inclure revenus récurrents* (`include_income`), actions 1 tap (*Confirmer*, *Ignorer*, *Ajuster*, *Résilier*, *Supprimer*) et modale `+ Ajouter une échéance` avec rapprochement automatique sans doublon sur les séries manuelles.
- **Migration SQL additive (`0004_lot4_analytics_recurring_expand.sql`) & Delta Sync `2.0.0`** :
  - Tables `recurring_series` et `ai_monthly_briefs`, colonne `transactions.recurring_series_id`, routes `/api/analytics/*` et `/api/ai/monthly-brief`, et passage de `CLAIRFLUX_DELTA_SCHEMA_VERSION` à `'2.0.0'` avec resynchronisation automatique transparente des clients locaux.

---

## Nouveautés Lot 3 (`v1.1.0-build.3`)

### Onglet `Budget` Monarch, Rollover multi-mois, Vues Mois & Année et Sous-plafonds
- **4e onglet principal `Budget`** : intégré dans le rail Desktop (`240 px`), la barre basse 4 colonnes Pixel 8 Portrait (`64 px + safe-area-bottom <= 15 %`) et le rail compact Pixel 8 Paysage (`76 px + safe-area-left`).
- **Plan budgétaire Monarch (`Vue Mois` & `Vue Année 12 mois`)** :
  - Bandeau synthétique **`Revenus − Dépenses = Reste à épargner` (Prévu vs Réel)** et répartition par piliers (**Charges fixes** / **Dépenses variables** / **Non-mensuelles**).
  - Jauge WCAG 2.1 AA par catégorie (`Maîtrisé < 80 %`, `Vigilance >= 80 %`, `Dépassement >= 100 %`), consultation 100 % active hors-ligne et édition en ligne via `<dialog>`.
- **Rollover cumulatif multi-mois & Sous-plafonds sans double-comptage** :
  - Calcul déterministe en centimes entiers partagé serveur/offline (`rollover_enabled`, `rollover_start_month`, plafond `rollover_cap_cents` et ajustements ponctuels `rollover_adjustment_cents`) avec **`[popover]` explicatif** du calcul mois par mois.
  - Sous-plafonds optionnels par sous-catégorie sans jamais double-compter les montants dans l'enveloppe parente ni dans le total mensuel.
- **API `/api/budgets/*` & Migration SQL additive (`0003_lot3_budget_monarch_expand.sql`)** :
  - `GET /api/budgets/plan` (`?month=YYYY-MM&scope=...`), `PUT /api/budgets/configs/:categoryId`, `DELETE /api/budgets/configs/:categoryId`, `PUT /api/budgets/overrides/:categoryId/:month`.
  - Tables `budget_configs` et `budget_monthly_overrides` avec backfill idempotent depuis `budget_limits` et extension rétrocompatible de `GET /api/sync/delta`.

---

## Nouveautés Lot 2 (`v1.1.0-build.2`)

### Catégorisation hybride IA Gemini, Boîte de révision & Suggestions de règles
- **Hiérarchie de priorité stricte** : **`Manuel > Virement interne > Règle utilisateur > IA Gemini`**. Aucune correction manuelle, aucun virement interne apparié ni aucune règle existante n'est jamais écrasé par l'IA.
- **Seuil d'application automatique (`>= 85 %` / `8500 bp`) & Boîte de révision IA** :
  - Confiance `>= 85 %` : classement automatique en sous-catégorie du pack actif (toujours modifiable ensuite).
  - Confiance `< 85 %` : mise en attente dans **`Transactions > À réviser (IA)`** avec explication courte et score de confiance (Valider en 1 clic, Corriger sur 2 niveaux, Ignorer, ou Valider + Créer une règle permanente).
- **Suggestions automatiques de règles gratuites** : dès **3 opérations similaires** sans règle (`ai_rule_suggestions`), ClairFlux propose une règle durable acceptable en 1 clic afin que les relevés suivants soient classés localement sans consommer d'appel Gemini.
- **Rattrapage manuel de l'historique depuis `Synchro`** : déclenchement exclusivement manuel (jamais en tâche de fond), traitement par lots de 50 opérations dans `sync-worker` via **Gemini Decisions API (`gemini-decision-1` sur `v1beta/decisions`)** en moteur principal avec chaîne de repli automatique **`gemini-4-hydrogen` → `gemini-3.8-flash` → `gemini-3.1-flash-lite`** (clé `GEMINI_API_KEY` isolée dans `sync-worker` via en-tête `x-goog-api-key`, zéro ajout `.env` requis), barre de progression en direct et bouton d'annulation coopérative.
- **Persistance & API `/api/ai/*`** : migration SQL additive `0002_lot2_ai_categorization_expand.sql` (`ai_categorization_runs`, `ai_rule_suggestions`), routes `/api/ai/categorize/*`, `/api/ai/review-queue*`, `/api/ai/rule-suggestions*` et extension rétrocompatible de `GET /api/sync/delta`.

---

## Nouveautés Lot 1 (`v1.1.0-build.1`)

### 1. Catégories & Sous-catégories à 2 niveaux (`Transactions > Catégories`)
- **Arborescence libre bornée à 2 niveaux (`Catégorie → Sous-catégorie`)** : chaque catégorie racine porte un groupe budgétaire canonique (`budget_group_enum` : `income`, `fixed`, `variable`, `non_monthly`, `savings`, `transfer`), avec contrainte serveur et SQL interdisant tout 3e niveau.
- **Pack français de démarrage modifiable** : 12 catégories racines en français et leurs sous-catégories (plus le repli protégé *Non catégorisé*), entièrement renommables, fusionnables et supprimables depuis `Transactions > Catégories` (toute suppression impose une réaffectation des opérations et règles existantes).
- **Endpoints API `/api/categories` & Delta Sync** :
  - `GET /api/categories` (filtre `?include_archived=true|false`)
  - `POST /api/categories`, `PATCH /api/categories/:id` (dual-write sur `transactions.category` et `categorization_rules.target_category`)
  - `POST /api/categories/:id/merge` (fusion transactionnelle ACID)
  - `DELETE /api/categories/:id` (réaffectation obligatoire `reassign_to_category_id`, protection des catégories système)
  - Inclusion des `categories` dans `GET /api/sync/delta` et sélecteur groupé 2 niveaux (`<optgroup>`) dans le tiroir d'opération et les règles.
- **Migration SQL additive (Expand)** : `0001_lot1_categories_expand.sql` et `ensure-v2-schema.ts` préservant intégralement les données existantes.

### 2. Optimisation Google Pixel 8 (Portrait & Paysage) & Android 15 Edge-to-Edge
- **Pixel 8 Portrait (`412×915`) & Mobile (`>= 320 px`)** : barre de navigation basse compacte (`64 px + safe-area-bottom <= 15 %`), `interactive-widget=resizes-content` dans `<meta name="viewport">`, `<dialog>` en tiroir bas (`bottom sheet`) avec cibles tactiles `>= 44×44 px`.
- **Pixel 8 Paysage (`915×412`, rotations 90° & 270°)** : sous `@media (orientation: landscape) and (max-height: 500px)`, la barre basse bascule automatiquement vers un **rail latéral gauche compact (`76 px`)** (`0 %` de sticky vertical), absorption complète des 4 `env(safe-area-inset-*)` face au poinçon caméra, graphiques côte à côte via `@container` et `<dialog>` basculé en panneau latéral droit.
- **APK Android 15 / SDK 35** : `adjustMarginsForEdgeToEdge: 'auto'` et `webContentsDebuggingEnabled: false` dans `apps/web/capacitor.config.ts`, plus patch idempotent dans `scripts/build-apk.sh` (`screenOrientation="fullUser"`, `configChanges` évitant tout rechargement à la rotation, `adjustResize`, `windowLayoutInDisplayCutoutMode="shortEdges"`, `windowLightStatusBar` et `windowLightNavigationBar`).

---

## Vue d'ensemble fonctionnelle & invariants du socle

### 1. Périmètre Google Drive exclusif, extraction PDF, archivage `Archives` & reprise Gemini
- **Archivage encadré (zéro suppression/corbeille)** limité à **deux dossiers Google Drive codés en dur** (validés dans `@clairflux/shared`, `@clairflux/api`, `@clairflux/sync-worker` et par contrainte SQL `CHECK` dans PostgreSQL Neon, avec rôle **Éditeur** pour déplacer les PDF validés vers le sous-dossier `Archives` de chaque banque) :
  - **BoursoBank** : `1pGDvmcePbmIjxJ-lyKdeBMt974GxEx_h`
  - **Revolut** : `1cO74NPbgA7kp67Z3rkjAOMqFMDe_Ujus`
- **Déclenchement 100 % manuel** (`POST /api/sync/drive` → `POST /internal/runs` authentifié par `INTERNAL_WORKER_TOKEN` avec `timingSafeEqual`) : aucun cron, aucun webhook, aucun polling automatique en arrière-plan.
- **Pipeline PDF `pdfjs-dist` + Chaîne de fallback Gemini** : découpage PDF en sous-processus avec fallback OCR natif Gemini (`drive-pdf.ts`), chaîne ordonnée **`gemini-4-hydrogen` → `gemini-3.8-flash` → `gemini-3.1-flash-lite`** (clé transmise via en-tête HTTP `x-goog-api-key`), résolution `fx_rate_micro` (client FX BCE) et reprise granulaire par checkpoints SQL PostgreSQL Neon (`pending | skipped | extracting | parsed | committing | committed | failed`, contrôle `md5_checksum` et `dedup_hash`).

### 2. Multi-comptes, multi-devises EUR / USD, budgets SQL & grand livre
- **Multi-comptes par banque** : prise en charge de plusieurs comptes et poches par banque (`courant`, `epargne`, `carte_differee`, `multi_devises`, `coffre`, `autre`), librement renommables (`nickname`).
- **Zéro flottant & conversion historique figée** : montants en centimes entiers (`amount_cents`, `amount_eur_cents`) et taux `USD → EUR` en micro-unités (`fx_rate_micro`, `1.000000 = 1_000_000`) figés à `booking_date`.
- **Synthèse Recharts & Alertes Budgets SQL** :
  - **Solde bancaire cumulé** (`AreaChart`) avec périmètre `Tous les comptes` / `BoursoBank` / `Revolut`, filtres temporels communs (`1 semaine` à `Tout` / `Personnalisé`) et bascule `EUR consolidé` / `USD seul`.
  - **Dépenses** (`AreaChart`) avec sélecteur 3 modes (`Sans comparaison`, `Période précédente (M-1)`, `Moyenne 3 mois`) excluant strictement les transferts internes.
  - **Alertes budgets mensuels** (`/api/budgets`) persistés dans la table SQL Neon **`budget_limits`** avec seuils visuels + textuels explicites (`Maîtrisé < 80 %`, `Vigilance >= 80 %`, `Dépassement >= 100 %`).
- **Grand livre, Règles, Catégories & Export CSV sécurisé** :
  - Sous-onglets `Opérations` (filtre *« Avec notes »*, recherche, colonnes *Banque* & *Type de compte*, Export CSV `;` UTF-8 BOM avec neutralisation anti-injection de formule), `Règles de catégorisation` (CRUD, priorité `Monter`/`Descendre`, réapplication globale protégée) et `Catégories` (arbre 2 niveaux).
  - Protection absolue des choix manuels : `is_manual_category = true`, `transfer_group_id !== null` et `is_manual_transfer_override = true` ne sont jamais écrasés par les règles.

### 3. Android APK Capacitor Offline-First, Outbox SQL & Distribution
- **Configuration Capacitor (`apps/web/capacitor.config.ts`)** : cible `com.clairflux.finance` (`webDir: 'dist'`, `androidScheme: 'https'`, `allowMixedContent: false`, `adjustMarginsForEdgeToEdge: 'auto'`), polices `@fontsource/*` bundlées localement, interception bouton retour Android (`[popover]` puis `<dialog open>`) et retour haptique léger.
- **Consultation intégrale + Notes rapides hors-ligne (`apps/web/src/offline/`)** :
  - Cache local `IndexedDB` (`clairflux_offline_v1`) avec fallback mémoire, conservant comptes, transactions, notes, catégories, règles, budgets et statuts Drive.
  - **Outbox hors-ligne** (`outbox_mutations`) : ajout/modification de notes rapides et recatégorisations manuelles via le tiroir `<dialog>` (`BottomSheetNoteDialog`) même sans réseau, bouton de synchronisation immédiate dans `OfflineStatusBanner` / `SyncDrivePanel`, rejeu idempotent par `client_mutation_id` (`POST /api/sync/delta`) garanti côté serveur par **`applied_client_mutations`**, et tirage incrémental (`GET /api/sync/delta?since=...`).
  - **Garde stricte hors-ligne** : la synchronisation Drive/Gemini et l'édition structurelle des catégories (`/api/categories`) sont explicitement bloquées hors connexion.
- **Compilation & distribution APK** :
  - Conteneur dédié **`apk-builder`** ([`./Dockerfile.apk-builder`](./Dockerfile.apk-builder) + [`./scripts/build-apk.sh`](./scripts/build-apk.sh)) produisant `clairflux-release.apk` et `clairflux-release.apk.sha256` dans `apk-artifacts:/shared-apk`.
  - Endpoints API authentifiés **`GET /api/apk/status`** et **`GET /api/apk/download`** consommés par **`ApkDownloadCard`**.
  - Workflow CI alternatif sans Docker local : [`.github/workflows/build-apk.yml`](./.github/workflows/build-apk.yml) (`workflow_dispatch` et tags `v*`).

### 4. Déploiement Docker Multi-Stage & Isolation Réseau
- **4 services orchestrés (`docker-compose.yml`)** :
  - `web` ([`./apps/web/Dockerfile`](./apps/web/Dockerfile)) : build Vite multi-stage → `nginxinc/nginx-unprivileged:1.27-alpine` non-root (`8080`), reverse-proxy `/api/`, fallback SPA `try_files $uri /index.html`, headers sécurité, zéro secret serveur.
  - `api` ([`./apps/api/Dockerfile`](./apps/api/Dockerfile)) : multi-stage `node:22-alpine`, exécution non-root `USER node` sur `apps/api/src/server.ts`, `HEALTHCHECK` `/healthz` (`3000`), volume `apk-artifacts:/shared-apk:ro`, connecté à `frontend_net` et `backend_net`.
  - `sync-worker` ([`./apps/sync-worker/Dockerfile`](./apps/sync-worker/Dockerfile)) : multi-stage `node:22-alpine`, exécution non-root `USER node` sur `apps/sync-worker/src/gemini-pipeline.ts`, `HEALTHCHECK` `/healthz` (`4001`), isolé exclusivement sur `backend_net`.
  - `apk-builder` ([`./Dockerfile.apk-builder`](./Dockerfile.apk-builder)) : JDK 21, Android SDK 35, Node 22, Capacitor et Gradle générant l'APK dans `apk-artifacts:/shared-apk` sans aucun secret Neon/Gemini/Drive.

---

## Index des packages (EGM Blueprint)

| Workspace / Artefact | Rôle (`v1.4.0`) | Documentation EGM |
| :--- | :--- | :--- |
| **`@clairflux/shared`** | Contrats Zod partagés (`MergeAccounts*`, `PendingAccountApproval*`, `BudgetSettings*`, `ArchiveStatusSchema`, `DriveSyncFileStatusSchema`, `BalanceAnchorSchema`, `ReconcileTransfers*`, `BulkUpsertBudgetConfigsBodySchema`, `GeminiKeyStatusSchema`, `ConsolidateRevolutResultSchema`), Branded Types, constantes Drive, pack français à 2 niveaux, moteurs purs (`budgets.ts`, `budget-table.ts`, `balance-anchors.ts`, `transfers.ts`, `analytics.ts`), arithmétique centimes/FX, `CLAIRFLUX_DELTA_SCHEMA_VERSION = '2.0.0'` et `CLAIRFLUX_BUILD_VERSION = '1.4.0'`. | [./packages/shared/README.md](./packages/shared/README.md) |
| **`@clairflux/api`** | API HTTP Node 22 (`Hono` + `apps/api/src/server.ts`), auth Argon2id/HMAC-SHA256 + CSRF fail-closed, routes métier (`/api/accounts/merge`, `/api/accounts/pending-approvals*`, `/api/categories`, `/api/ai/*`, `/api/budgets/*` dont `settings` et `configs/bulk`, `/api/balance-anchors`, `/api/transfers/*`, `/api/analytics/*`, `/api/transactions`, `/api/rules`, `GET/POST /api/sync/delta` v2, `POST /api/sync/drive`, `/api/apk/*`), persistance Drizzle Neon (`account_aliases`, `pending_account_approvals`, `budget_settings`, `ensureGovernanceAndBudgetSettingsSchema`). | [./apps/api/README.md](./apps/api/README.md) |
| **`@clairflux/sync-worker`** | Worker isolé Drive (2 dossiers exclusifs, `Archives`, anti-homonyme & anti-copie MD5, résolution `account_aliases`, pause `awaiting_account_approval` et reprise idempotente `POST /internal/checkpoints/:checkpointId/resume-commit`) + `pdfjs-dist` isolé + fallback OCR Gemini + catégorisation IA (`gemini-decision-1`), arbitrage virements ambigus (`/internal/ai/transfer-decisions`) et Bilan IA Mensuel (`/internal/ai/monthly-brief`) + resolver FX BCE + checkpoints SQL Neon (`backend_net`). | [./apps/sync-worker/README.md](./apps/sync-worker/README.md) |
| **`@clairflux/web`** | Frontend React 19 + Vite + Recharts (`OverviewAnalyticsPanel`, `BudgetAlertsPanel` alimenté sur plans réels, ancrage multi-dates `BalanceAnchorsDialog`, Web Worker `forecast.worker.ts`) + `Budget` (objectif d'épargne mensuel, Vue Année Desktop/Mobile éditable, tableau statistique & sliders `+`/`−`, Rollover, `Récurrents & Calendrier`) + `SettingsDialog` (`PendingAccountApprovalsList`, fusion multi-comptes) + Grand Livre (`Opérations`, navigation croisée hors-ligne, `À réviser (IA)`, `Règles`, `Catégories`) + `Synchro` + Offline IndexedDB/Outbox + `ApkDownloadCard`. | [./apps/web/README.md](./apps/web/README.md) |

---

## Documentation normative, produit & exploitation

- [Mode d'emploi ClairFlux (`docs/USER_GUIDE.md`)](./docs/USER_GUIDE.md)
- [Journal des versions (`CHANGELOG.md`)](./CHANGELOG.md)
- [Guide de Mise en Production (`PRODUCTION_DEPLOY.md`)](./PRODUCTION_DEPLOY.md)
- [Design Draft EGM v1.4.0 — Gouvernance Comptes, Budget & Navigation](./docs/architecture/design_draft_v1_4_budget_ergonomie_comptes.md)
- [Design Draft EGM — Archivage Drive (`Archives`) & Déduplication MD5](./docs/architecture/design_draft_drive_archives_and_md5_dedup.md)
- [Design Draft EGM v2 — Catégories IA, Budget Monarch & Pack Analytique](./docs/architecture/design_draft_ai_budget_analytics.md)
- [Audit de compatibilité Baseline & WebView Android v2](./docs/architecture/audit_baseline_modern_web_v2.md)
- [Spécification Prototype Mock-First v2](./docs/prototypes/PROTOTYPE_SPEC_V2.md)
- [Standards techniques & normes d'ingénierie](./docs/TECHNICAL_STANDARDS.md)
- [Modèle de données Neon PostgreSQL & Drizzle ORM](./docs/DATA_MODEL_DRIZZLE_SPEC.md)
- [Contrat formel d'API, Delta Sync & Infrastructure](./docs/API_DELTA_SYNC_CONTRACT.md)
- **ADRs** :
  - [0001 — Exclusivité Drive & Déduplication](./docs/ADR/0001-drive-exclusive-sync-and-deduplication.md)
  - [0002 — Ledger Neon/Drizzle & Checkpoints](./docs/ADR/0002-neon-drizzle-ledger-and-checkpoints.md)
  - [0003 — Capacitor Offline-First & Delta Sync](./docs/ADR/0003-capacitor-offline-first-delta-sync.md)
  - [0004 — UI Baseline & Architecture Recharts](./docs/ADR/0004-ui-baseline-and-recharts-architecture.md)
  - [0005 — Catégories Hiérarchiques à 2 Niveaux & Catégorisation Hybride Gemini](./docs/ADR/0005-categories-hierarchy-and-gemini-hybrid-categorization.md)
  - [0006 — Budget Monarch par Catégorie, Rollover, Projections & Analytique](./docs/ADR/0006-monarch-budget-rollover-and-forecasting.md)

---

## Commandes de vérification & mise en service

Exécuter depuis la racine du monorepo :

```bash
# 1. Bootstrap initial du schéma Drizzle sur une base Neon vierge (sslmode=require)
#    Note : pour toute évolution ultérieure du schéma en production avec données existantes,
#    utiliser les migrations SQL versionnées (`db:generate` + `db:migrate`, cf. DATA_MODEL_DRIZZLE_SPEC.md).
npm --workspace apps/api run db:push

# 2. Vérification TypeScript stricte sur tous les workspaces
npm run typecheck

# 3. Exécution de la suite de tests Vitest
npm test

# 4. Contrôle statique & build de production Frontend (@clairflux/web)
npm run lint
npm run build

# 5. Audit automatisé complet en 6 points (scripts/run-audit-bot.mjs)
npm run audit

# 6. Validation Docker Compose & lancement production (inclut apk-builder)
docker compose config
docker compose up -d --build
```
