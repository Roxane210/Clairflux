# Backlog Produit — Prochaines Évolutions ClairFlux

- **Dernière mise à jour** : `2027-01-02`
- **Périmètre** : Évolutions planifiées pour les versions suivant le Lot 1 (`v1.4.0`).

---

## 1. Boîte de révision IA — « Valider + Règle » (et « Corriger + Règle ») : validation automatique de toutes les opérations similaires en attente

- **Statut** : `Résolu en v1.5.0` (`runRuleRecalcInTx` solde désormais `aiReviewStatus = 'accepted'` pour les opérations couvertes et `AiReviewTab` propose **« Appliquer + Règle »** en mode Correction).

### Besoin utilisateur
Dans `Transactions > À réviser (IA)`, lorsque le Product Owner clique sur le bouton **« Valider + Règle »** sur une opération (ou choisit une catégorie via **« Corriger »** puis crée la règle associée), **toutes les autres opérations en attente de révision (`pending_review`) similaires** qui correspondent à cette règle doivent être automatiquement catégorisées avec cette règle **et validées / retirées de la boîte « À réviser (IA) »** en une seule action.

### Diagnostic technique relevé sur `v1.3.1`
1. **`apps/api/src/server.ts` (`runRuleRecalcInTx`, lignes 3392–3404)** :
   Lors de la réapplication rétroactive des règles, l'API met bien à jour `category`, `categoryId`, `subcategoryId`, `categorySource: 'rule'` et `matchedRuleId`, mais **ne met pas à jour `aiReviewStatus`**. Les opérations similaires restent donc bloquées en statut `'pending_review'` dans la boîte de révision IA au lieu d'en sortir.
2. **`apps/web/src/features/ledger/AiReviewTab.tsx` (lignes 191–229)** :
   - Le bouton **« Valider + Règle »** applique aujourd'hui uniquement la proposition de l'IA.
   - En mode **« Corriger »**, seul le bouton **« Appliquer »** est proposé ; il manque un bouton **« Appliquer + Règle »** permettant de créer la règle avec la catégorie choisie par l'utilisateur et de valider d'un coup toutes les opérations similaires en attente.

### Critères d'acceptation attendus
- Cliquer sur **« Valider + Règle »** (avec la catégorie proposée) ou sur **« Appliquer + Règle »** (après **« Corriger »** avec une catégorie personnalisée) :
  1. Crée la règle permanente avec la catégorie/sous-catégorie choisie (et accepte une éventuelle suggestion de règle correspondante).
  2. Applique la règle à toutes les opérations similaires éligibles (tout en protégeant strictement les opérations déjà catégorisées manuellement et les virements internes).
  3. Fait sortir toutes les opérations similaires concernées du statut `'pending_review'` (ex. passage de `aiReviewStatus` vers `'none'` ou `'accepted'`).
  4. Rafraîchit immédiatement la liste **À réviser (IA)**, son compteur et le cache local synchronisé.

---

## 2. Migration vers Gemini Decision 2 (`gemini-decision-2` & recalibrage des seuils)

- **Statut** : `Résolu en v1.8.0` (bascule principale sur `gemini-decision-2` avec repli automatique sur `gemini-decision-1` puis Gemini 4, rollback optionnel via `GEMINI_DECISION_MODEL=gemini-decision-1`, et tests dédiés sur les bornes `[0, 1]`).
- **Référence officielle** : https://aistudio.google.com/docs/decisions-api#calibration-migration

### Pourquoi migrer ?
La version **`gemini-decision-2`** améliore la précision de décision par rapport à `gemini-decision-1`, mais modifie la calibration des probabilités retournées :
- **`gemini-decision-1`** : renvoyait des probabilités strictement bornées entre **`0.01` et `0.99`**.
- **`gemini-decision-2`** : couvre désormais la plage complète **`[0, 1]`** (ex. `0.004`, `0.997`, voire `0.0` ou `1.0` sur les cas certains).

### Checklist d'adaptation dans ClairFlux
1. **Mise à jour du modèle cible (`apps/sync-worker`)** : passer de `gemini-decision-1` à `gemini-decision-2` pour la catégorisation IA des opérations sans règle (`ai-categorizer.ts`) et la réconciliation IA des virements inter-comptes (`ai-transfer-decisions.ts`).
2. **Parseurs & validations Zod sans borne `[0.01, 0.99]`** : vérifier qu'aucune validation client/serveur ni conversion en points de base (`bp`) ne rejette ou ne suppose des probabilités bornées à `[0.01, 0.99]` (accepter strictement toute la plage `[0, 1]` → `0..10000 bp`).
3. **Recalibrage des seuils de décision automatique** : ré-évaluer et ajuster si besoin les seuils de validation automatique vs boîte de révision IA (actuellement fixés à `85 %` / `8500 bp` pour la catégorisation et les virements inter-comptes) afin de refléter la nouvelle courbe de distribution des confiances.
4. **Tests & UI** : mettre à jour les tests unitaires (`ai-categorizer.test.ts`, `ai-transfer-decisions.test.ts` avec des valeurs limites `0.0` / `1.0` / `0.004` / `0.997`), les mentions de modèle dans [SettingsDialog.tsx](file:///d:/Applications/Clairflux/apps/web/src/features/settings/SettingsDialog.tsx) et le numéro de version de l'application avant commit.

---

## 3. Autres pistes déjà identifiées pour les versions suivantes

- **Lot 2 dissocié — Coach budgétaire IA « Faire le point & rééquilibrer »** : analyse de l'historique (3 à 12 mois) vs budget prévu + objectif d'épargne mensuel, détection de saisonnalité (exceptions mensuelles) et validation *Actuel → Proposé* (*Tout appliquer en 1 clic* ou *Ligne par ligne*).
- **Évolution ultérieure éventuelle — Ajout d'une nouvelle banque / dossier Drive** : extension au-delà du périmètre strict BoursoBank + Revolut (nécessitera un ADR dédié, une évolution des contraintes SQL `CHECK` et une mise à jour du robot d'audit).
