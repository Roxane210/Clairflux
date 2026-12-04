# Design Draft EGM — Archivage Google Drive (`Archives`) & Déduplication par Empreinte MD5

- **Statut** : Validé par le Product Owner (`interview-me` + `idea-refine` Direction 1) — Prêt pour implémentation
- **Date** : 2026-11-24
- **Références** :
  - [TECHNICAL_STANDARDS.md](../TECHNICAL_STANDARDS.md)
  - [DATA_MODEL_DRIZZLE_SPEC.md](../DATA_MODEL_DRIZZLE_SPEC.md)
  - [API_DELTA_SYNC_CONTRACT.md](../API_DELTA_SYNC_CONTRACT.md)
  - [ADR 0001 — Exclusivité Google Drive & Déduplication](../ADR/0001-drive-exclusive-sync-and-deduplication.md)
  - [design_draft_drive_sync_409_recovery.md](./design_draft_drive_sync_409_recovery.md)

---

## 1. Intention Validée & Hors Périmètre

### 1.1 Résultat fonctionnel attendu
Lors de chaque synchronisation manuelle (*Synchro Drive*), dès qu'un relevé PDF d'un des 2 dossiers bancaires exclusifs a été entièrement importé sans erreur (`committed`), `sync-worker` le déplace automatiquement depuis la racine vers un sous-dossier unique **`Archives`** propre à sa banque :
- `BoursoBank` (`1pGDvmcePbmIjxJ-lyKdeBMt974GxEx_h`) → sous-dossier `Archives`
- `Revolut` (`1cO74NPbgA7kp67Z3rkjAOMqFMDe_Ujus`) → sous-dossier `Archives`

Ainsi, les racines des 2 dossiers Drive ne contiennent plus que :
1. les **nouveaux relevés** à importer,
2. les relevés **en erreur** (qui ne doivent jamais être archivés tant qu'ils n'ont pas réussi).

### 1.2 Règles métier retenues (Direction 1)
1. **Rattrapage des fichiers déjà importés** : lors du premier passage, tout PDF déjà au statut `committed` encore présent à la racine est déplacé vers `Archives` sans rappeler Gemini.
2. **Protection stricte anti-copie par `(bank, md5Checksum)`** : si un PDF déjà importé est re-déposé à la racine ou ressorti manuellement de `Archives` (même `driveFileId` ou **nouvel `driveFileId` avec le même `md5Checksum` pour la même banque**), ClairFlux bloque toute ré-extraction Gemini, le comptabilise en fichier inchangé (`filesSkippedUnchanged`) et le range directement dans `Archives`.
3. **Découplage strict Import SQL vs Archivage Drive** : la validation comptable dans Neon PostgreSQL a toujours lieu **avant** le déplacement Drive. Si le déplacement échoue (ex. droit Google Drive encore en « Lecteur », coupure réseau), les opérations restent 100 % sauvegardées, un avertissement explicite remonte dans *Synchro Drive*, et la synchro suivante rattrape automatiquement le déplacement.
4. **Anti-collision visuelle dans `Archives`** : si un fichier portant exactement le même nom existe déjà dans `Archives` (ex. re-dépôt d'une copie), le fichier entrant est renommé discrètement lors du déplacement (ex. `nom_copie_<8_premiers_car_md5>.pdf`) pour éviter deux fichiers homonymes dans `Archives`.

### 1.3 Hors périmètre (`Not Doing`)
- Aucun sous-dossier par année (`Archives/2026`, etc.) : un seul dossier `Archives` par banque.
- Aucune suppression définitive (ni mise à la corbeille) de PDF sur Google Drive.
- Aucune ré-extraction Gemini automatique sur un PDF déjà `committed`.
- Aucun déclenchement planifié (cron/polling) : déclenchement manuel uniquement.

---

## 2. Prérequis d'Exploitation Google Drive (Hors Code)

Pour autoriser la création du sous-dossier `Archives` et le déplacement des PDF :
1. Le **compte de service Google** configuré dans `google_drive_credentials.json` doit passer du rôle **Lecteur** au rôle **Éditeur** sur chacun des 2 dossiers (`1pGDvmcePbmIjxJ-lyKdeBMt974GxEx_h` et `1cO74NPbgA7kp67Z3rkjAOMqFMDe_Ujus`).
2. Dans [apps/sync-worker/src/drive-pdf.ts](../../apps/sync-worker/src/drive-pdf.ts), le scope OAuth JWT (`signServiceAccountJwt`) doit passer de `https://www.googleapis.com/auth/drive.readonly` à **`https://www.googleapis.com/auth/drive`** (le scope `drive.file` étant insuffisant pour déplacer des fichiers déposés manuellement par l'utilisateur). Le périmètre d'exécution reste strictement verrouillé côté code et SQL sur les 2 dossiers autorisés.

---

## 3. Contrats Techniques Détaillés

### 3.1 Extension du client Google Drive (`apps/sync-worker/src/drive-pdf.ts`)
1. **`GoogleDriveClient` enrichi** :
   - Conserver `listFolderPdfFiles` sur la racine stricte (`'${scope.folderId}' in parents and mimeType = 'application/pdf' and trashed = false`) : ainsi, tout PDF déplacé dans `Archives` sort automatiquement des prochains scans.
   - Ajouter `archivePdfFile(input: { readonly driveFileId: string; readonly driveFolderId: string; readonly fileName: string; readonly md5Checksum: string }): Promise<{ readonly archivesFolderId: string; readonly archivedFileName: string }>` :
     1. Vérifier `assertAllowedDriveFolderId(input.driveFolderId)` (refus immédiat hors des 2 dossiers).
     2. **`ensureArchivesFolderId(scope.folderId)`** (avec cache mémoire par `folderId`) :
        - Rechercher un dossier enfant direct nommé `'Archives'` (`mimeType = 'application/vnd.google-apps.folder' and trashed = false`).
        - Si absent, le créer via `POST /drive/v3/files?supportsAllDrives=true`.
     3. **Contrôle homonyme dans `Archives`** :
        - Lister les fichiers non supprimés dans `archivesFolderId` portant `name = '${escapedName}'`.
        - Si un fichier tiers (`id !== driveFileId`) porte déjà ce nom, calculer un nom non ambigu (`<basename>_copie_<md5.slice(0,8)>.pdf`).
     4. **Déplacement atomique** via `PATCH /drive/v3/files/${encodeURIComponent(driveFileId)}`:
        - `addParents=${archivesFolderId}`, `removeParents=${scope.folderId}`, `supportsAllDrives=true` (et `body: { name }` uniquement si renommage anti-homonyme nécessaire).
        - Sur HTTP `401` / `403`, lever une `DriveDownloadError` explicite mentionnant le besoin du droit **Éditeur** sur le dossier Drive.

### 3.2 Déduplication `(bank, md5Checksum)` & Archivage dans le Pipeline (`apps/sync-worker/src/gemini-pipeline.ts`)
1. **Recherche de doublon binaire avant création/reprise Gemini** :
   - Ajouter sur `CheckpointStore` une méthode `findCommittedDuplicateByMd5(input: { readonly bank: Bank; readonly md5Checksum: string }): Promise<{ readonly driveFileId: string; readonly fileName: string } | null>` (interrogeant `drive_files` joint à `pdf_ingestion_checkpoints` avec `status = 'committed'`).
   - Dans `runIngestionPipeline` :
     - Si `checkpoint.status === 'committed'` **OU** si un autre enregistrement `(bank, md5Checksum)` est déjà `committed` :
       - Ne lancer **aucune** extraction `pdfjs` ni **aucun** appel Gemini ;
       - Incrémenter `filesSkippedUnchanged` ;
       - Tenter `archivePdfFile(...)` pour ranger ce fichier à la racine dans `Archives` (rattrapage et blocage des copies re-déposées).
     - Après un commit réussi (`commitParsedStatement`) sur un nouveau fichier :
       - Tenter `archivePdfFile(...)` immédiatement après commit.
2. **Tolérance aux échecs d'archivage** :
   - Encapsuler `archivePdfFile(...)` dans un `try / catch` dédié **séparé** du `try / catch` d'extraction/commit :
     - Succès → appeler `checkpointStore.markFileArchived({ driveFileRecordId, archivesFolderId, archivedFileName })`.
     - Échec → logger un avertissement clair et appeler `checkpointStore.markFileArchiveFailed({ driveFileRecordId, message })` **sans** incrémenter `filesFailed` ni invalider les transactions importées.
   - Tant que `archiveStatus !== 'archived'` et que le PDF est encore découvert à la racine lors d'une synchro future, `archivePdfFile` est retenté automatiquement.

### 3.3 Schéma Base de Données & Contrats Partagés (`packages/shared`, `apps/api`)
1. **Nouveaux champs dans `packages/shared/src/index.ts`** :
   - `ArchiveStatusSchema = z.enum(['pending', 'archived', 'archive_failed'])`
   - Étendre `DriveSyncFileStatusSchema` avec :
     - `archive_status: ArchiveStatusSchema`
     - `archive_error_message: z.string().nullable()`
     - `archived_at: IsoDateTimeSchema.nullable()`
2. **Extension `drive_files` (`apps/api/src/db/schema.ts`, `apps/sync-worker/src/gemini-pipeline.ts`, migrations SQL idempotentes)** :
   - Ajouter sur `drive_files` (avec `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` idempotent si nécessaire au démarrage, en plus du schéma Drizzle) :
     - `archive_status` (`varchar(24)` ou `pgEnum`, défaut `'pending'`, `CHECK (archive_status IN ('pending', 'archived', 'archive_failed'))`)
     - `archive_error_message` (`text`, nullable)
     - `archived_at` (`timestamptz`, nullable)
   - Exposer ces champs dans `/api/sync/delta` (`drive_sync_status.files`) via `apps/api/src/server.ts`.

### 3.4 Interface Utilisateur (`apps/web`)
- Dans `SyncDrivePanel` ([apps/web/src/features/dashboard/DashboardChrome.tsx](../../apps/web/src/features/dashboard/DashboardChrome.tsx)) :
  - Conserver une présentation sobre respectant les règles UI (zéro carte imbriquée, zéro pill statique inutile) :
    - Mention textuelle claire sur chaque fichier importé : `Importé · Archivé sur Drive` ou, si `archive_status === 'archive_failed'`, message d'alerte actionnable (`Importé en base, mais archivage Drive impossible : vérifiez le droit Éditeur sur Google Drive`).

---

## 4. Plan de Vérification & Tests Obligatoires (EGM)

À exécuter avant livraison sur `origin/main` :
1. **Tests unitaires dans [apps/sync-worker/src/pipeline.test.ts](../../apps/sync-worker/src/pipeline.test.ts)** :
   - Création automatique du dossier `Archives` + réutilisation sans doublon si `Archives` existe déjà.
   - Blocage strict (`InvalidDriveFolderScopeError`) si tentative d'archivage hors des 2 dossiers autorisés.
   - Rattrapage d'un fichier déjà `committed` encore à la racine → déplacé vers `Archives` sans appel Gemini.
   - Re-dépôt d'une copie (nouvel `driveFileId`, même `md5Checksum`, même `bank`) → 0 appel Gemini, compté inchangé, déplacé dans `Archives` avec suffixe anti-homonyme si un fichier de même nom y existe déjà.
   - Échec Drive HTTP 403 lors de l'archivage → transactions et checkpoint restent `committed`, `archive_status = 'archive_failed'` enregistré, et archivage réussi au run suivant une fois les droits rétablis.
2. **Tests API & UI** ([apps/api/src/app.test.ts](../../apps/api/src/app.test.ts), [apps/web/src/offline/offline.test.ts](../../apps/web/src/offline/offline.test.ts)) mis à jour pour les nouveaux champs de `DriveSyncFileStatusSchema`.
3. **Suite de validation finale** : `npm run audit` (**PASS 100 %**), incrément de `CLAIRFLUX_BUILD_VERSION` dans [packages/shared/src/index.ts](../../packages/shared/src/index.ts) et [docker-compose.yml](../../docker-compose.yml), commits atomiques et push sur `origin/main`.
