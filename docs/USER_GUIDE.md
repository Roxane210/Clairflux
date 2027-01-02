# Mode d'emploi ClairFlux (`v1.8.0`)

Bienvenue dans **ClairFlux**, votre application personnelle de suivi de comptes **BoursoBank** et **Revolut** (en **EUR** et en **USD**), utilisable sur ordinateur (navigateur Web) et sur smartphone Android (application APK), même **sans connexion Internet**.

---

## Sommaire

1. [Se connecter sur ordinateur et smartphone Android (Pixel 8 Portrait & Paysage)](#1-se-connecter-sur-ordinateur-et-smartphone-android)
2. [Consulter la Synthèse, le Cash Flow, le simulateur « Et si… » et le Bilan IA](#2-consulter-la-synthèse-le-cash-flow-le-simulateur--et-si--et-le-bilan-ia)
3. [Piloter votre Budget et vos Échéances Récurrentes (Onglet `Budget`)](#3-piloter-votre-budget-et-vos-échéances-récurrentes-onglet-budget)
4. [Gérer vos Catégories et Sous-catégories (`Transactions > Catégories`)](#4-gérer-vos-catégories-et-sous-catégories-transactions--catégories)
5. [Règles automatiques, notes rapides hors-ligne (Outbox) et Export CSV](#5-règles-automatiques-notes-rapides-hors-ligne-et-export-csv)
6. [Catégorisation hybride IA Gemini, Boîte de révision & Suggestions de règles](#6-catégorisation-hybride-ia-gemini-boîte-de-révision--suggestions-de-règles)
7. [Synchroniser Google Drive manuellement et installer l'APK Android](#7-synchroniser-google-drive-manuellement-et-installer-lapk-android)

---

## 1. Se connecter sur ordinateur et smartphone Android

### Connexion (Web Desktop & APK Android)
1. Ouvrez l'adresse Web de votre instance ClairFlux sur votre ordinateur, ou lancez l'application **ClairFlux** sur votre smartphone Android.
2. Saisissez votre **secret personnel d'accès** puis appuyez sur **Déverrouiller ClairFlux**.
   - Vous pouvez cliquer sur **Afficher / Masquer** pour vérifier votre saisie.
   - Par sécurité, après 5 erreurs consécutives, une pause temporaire s'applique automatiquement.
3. Une fois connecté, ClairFlux charge vos derniers comptes, opérations et catégories depuis le serveur.
4. **Si vous ouvrez l'application Android sans réseau** (avion, métro, zone blanche) : utilisez le bouton permettant de **continuer hors-ligne** dès que vos données ont déjà été synchronisées une première fois sur le téléphone.

### Ergonomie optimisée sur Google Pixel 8 (Portrait & Paysage)
ClairFlux s'adapte automatiquement à la tenue de votre **Google Pixel 8** (Android 15 Edge-to-Edge) :
- **En mode Portrait (`412×915`)** :
  - Les onglets principaux restent accessibles en bas de l'écran pour une navigation à une main, sans jamais recouvrir la barre de gestes Android.
  - Les fenêtres d'édition (notes, catégories, règles) s'ouvrent depuis le bas (*tiroir bas*) et l'affichage s'ajuste automatiquement quand le clavier apparaît pour ne jamais masquer vos champs.
- **En mode Paysage (`915×412`, rotation à gauche `90°` ou à droite `270°`)** :
  - **Aucun rechargement de page** lors de la rotation : vous gardez exactement votre écran et vos filtres en cours.
  - La barre du bas disparaît pour laisser toute la hauteur utile aux chiffres et graphiques, et laisse place à une **barre latérale compacte à gauche**.
  - Les marges s'ajustent des deux côtés pour que ni le poinçon caméra ni les gestes système ne masquent les boutons ou les montants à droite.
  - Les tiroirs d'édition s'ouvrent proprement en **panneau latéral à droite**.

---

## 2. Consulter la Synthèse, le Cash Flow, le simulateur « Et si… » et le Bilan IA

L'onglet **Synthèse** regroupe en un coup d'œil la situation de vos comptes, l'analyse détaillée de vos dépenses, vos prévisions et votre bilan mensuel.

### Choisir votre périmètre avec le bandeau de filtres commun
En haut de **Synthèse** (et de **Transactions**), le bandeau de filtres vous permet d'ajuster instantanément tous les chiffres :
- **Banque** : *Tous les comptes*, *BoursoBank* ou *Revolut*.
- **Devise** :
  - **EUR consolidé** : additionne vos comptes EUR et USD en convertissant chaque opération USD au taux de change historique du jour de l'opération.
  - **USD seul** : isole uniquement vos montants en dollars américains sans conversion.
- **Période** : *1 semaine*, *1 mois* (par défaut), *3 mois*, *6 mois*, *1 an*, *Tout* ou *Personnalisé* (dates **Du** et **Au**).
  - *Astuce* : sur les périodes courtes (`<= 45 jours`), les graphiques passent automatiquement à un affichage **jour par jour** ; au-delà, ils affichent une vue **mois par mois**.
- **Comptes inclus dans la synthèse (onglet Synthèse)** : cochez ou décochez individuellement chaque compte (par exemple un seul de vos deux comptes BoursoBank, ou les deux ensemble) grâce aux cases à cocher dédiées (avec boutons **Tout cocher** et **Tout décocher**). Votre sélection est mémorisée automatiquement sur l'appareil.

### Lire les 4 indicateurs clés
- **Solde consolidé** : solde total actuel des comptes correspondant au périmètre sélectionné.
- **Revenus** : total des entrées d'argent sur la période choisie.
- **Dépenses hors transferts** : vos vraies dépenses du quotidien, en excluant automatiquement vos virements entre vos propres comptes.
- **Transferts internes exclus** : montant des virements internes (par exemple entre BoursoBank et Revolut, ou conversions EUR ↔ USD) mis de côté pour ne jamais fausser vos dépenses.

### Lire les graphiques d'évolution et les alertes budgets
1. **Graphique 1 — Solde bancaire cumulé** : montre l'évolution de votre trésorerie sur la période (en courbe continue, jour par jour ou mois par mois). Survolez ou touchez un point pour voir le montant exact.
   - **Ancres de solde réel & réconciliation** : cliquez sur **Soldes réels & réconciliation** pour saisir un ou plusieurs soldes exacts datés par compte (fin de journée). La courbe et le solde consolidé utilisent alors vos soldes réels comme points fixes (les nouveaux relevés PDF ne les écrasent pas).
   - **Contrôle d'écart entre deux dates** : dès que deux dates sont saisies sur un même compte, ClairFlux vérifie si vos opérations PDF expliquent exactement le passage d'un solde à l'autre (**Réconcilié**) ou signale un éventuel relevé manquant (**Écart détecté**).
2. **Graphique 2 — Dépenses (hors transferts internes)** : affiche vos dépenses et propose **3 modes de comparaison** en un clic :
   - **Sans comparaison** : uniquement vos dépenses de la période.
   - **Période précédente (M-1)** : compare avec le mois précédent.
   - **Moyenne 3 mois** : compare avec votre rythme moyen des 3 derniers mois, avec l'écart en pourcentage affiché en bas de carte.
3. **Alertes budgets mensuels** : suit vos plafonds mensuels avec le **rythme d'avancement du mois** et trois niveaux visuels + textuels clairs : **Maîtrisé (`< 80 %`)**, **Vigilance (`>= 80 %`)**, **Dépassement (`>= 100 %`)**.

### Analyser le Cash Flow et les dépenses par Catégorie / Sous-catégorie
- **Dépenses par Catégorie (avec détail au clic)** : visualisez la part (en `%` et en montant) de chaque grande catégorie ainsi que sa comparaison avec votre moyenne sur 3 mois. Touchez ou cliquez sur une catégorie pour déplier immédiatement ses **sous-catégories** et voir exactement où part votre argent.
- **Top Marchands** : repérez d'un coup d'œil vos principaux commerçants sur la période (hors virements internes).
- **Cash Flow & Taux d'épargne** : affiche vos entrées, vos sorties, votre épargne nette et votre taux d'épargne :
  - **Sur ordinateur (`>= 1024 px`)** : un schéma de flux (**Sankey**) relie visuellement vos *Revenus* vers vos groupes (*Charges fixes*, *Dépenses variables*, *Non-mensuelles*) puis vers vos catégories et votre *Épargne nette* (avec un tableau détaillé ouvrable juste en dessous).
  - **Sur Pixel 8 (Portrait & Paysage)** : pour rester parfaitement lisible sans zoom ni défilement horizontal, le schéma se transforme automatiquement en **barres horizontales claires**.

### Utiliser les Prévisions 3 / 6 / 12 mois et le simulateur « Et si… » (même hors-ligne)
1. Choisissez l'horizon souhaité (**3 mois**, **6 mois** ou **12 mois**) pour voir l'évolution estimée de votre trésorerie (courbe centrale tendancielle encadrée par une fourchette *Prudente* et *Optimiste*).
2. Jouez librement avec les curseurs du simulateur **« Et si… »** (ou ajustez avec les boutons **`-` / `+`**) :
   - tester une **variation de revenus mensuels** ou de **dépenses variables**,
   - simuler un **achat exceptionnel ponctuel** sur un mois précis,
   - simuler l'**arrêt d'un abonnement récurrent** pour mesurer l'économie sur l'année.
3. **100 % hors-ligne sur Android** : tous les calculs du simulateur tournent localement sur votre téléphone ou votre ordinateur sans envoyer de données ni demander de connexion Internet — vous pouvez faire vos simulations en mode avion.

### Générer et relire votre Bilan IA mensuel
1. En bas de **Synthèse**, la carte **Bilan IA mensuel** résume en français clair les faits marquants du mois, vos points de vigilance budgétaires et votre niveau d'épargne.
2. **Déclenchement manuel uniquement** : aucun appel IA ne part sans votre accord. Cliquez sur **Générer le bilan IA du mois** (ou **Actualiser**, avec une connexion Internet active) pour créer la synthèse.
   - Seuls des totaux chiffrés anonymisés sont analysés pour rédiger ce résumé (aucun libellé brut ni numéro de compte).
   - Tant qu'aucune nouvelle opération n'a changé, le bilan mémorisé est réaffiché instantanément sans solliciter l'IA.
3. **Lisible hors-ligne** : une fois généré, votre dernier bilan reste enregistré et consultable même sans réseau sur votre Pixel 8.

---

## 3. Piloter votre Budget et vos Échéances Récurrentes (Onglet `Budget`)

L'onglet **Budget** est organisé en deux vues complémentaires en haut de l'écran : **Plan budgétaire** et **Récurrents & Calendrier**.

### Sous-onglet 1 — `Plan budgétaire` (Mois, Année & Rollover)

### Comprendre le bandeau et les 3 groupes de dépenses
- En haut de l'écran, le bandeau synthétique résume votre mois avec une équation simple :
  **`Revenus − Dépenses = Reste à épargner (Prévu vs Réel)`**.
  - Les virements internes entre vos propres comptes ne sont jamais comptés comme des dépenses.
- Vos postes de dépenses sont regroupés automatiquement en **3 grandes familles** :
  1. **Charges fixes** : loyer, énergie, abonnements, assurances.
  2. **Dépenses variables** : courses, restaurants, transports, loisirs.
  3. **Dépenses non-mensuelles** : vacances, impôts, entretien du véhicule ou imprévus.

### Naviguer entre Mois, Année et Période personnalisée
- **Mois** : utilisez les flèches **`< Mois YYYY >`** pour piloter un mois précis et gérer ses ajustements ponctuels ou son report (`Rollover`).
- **Année (12 mois)** : affichez votre budget annuel ajustable dans le tableau principal, puis éditez directement n'importe quel mois en cliquant sur sa cellule `(catégorie × mois)` dans la matrice sur ordinateur, ou en dépliant la fiche de la catégorie dans la grille tactile sur Pixel 8 (`< 768 px`).
- **Personnalisée** : sélectionnez **Personnalisée** puis indiquez vos dates **Du** et **au** pour comparer vos enveloppes proratisées et vos réalisations sur n'importe quelle fenêtre (trimestre, semestre, vacances).
- **Objectif d'épargne mensuel** : saisissez votre objectif mensuel en euros dans le bandeau **`Revenus − Dépenses = Reste à épargner`**. ClairFlux le compare en vue **Mois** (`×1`), **Année** (`×12`), et affiche en période **Personnalisée** votre objectif de référence ainsi qu'un **prorata indicatif sur `N` jours**.
- **Voir les opérations d'une catégorie (`Budget → Transactions`)** : cliquez sur le nom d'une catégorie (ou sous-catégorie) dans **Budget**, ou sur une ligne de **Synthèse → Alertes budgets mensuels**, pour ouvrir directement **`Transactions > Opérations`** déjà filtré sur cette catégorie et cette période (100 % fonctionnel hors-ligne), avec un bouton de retour direct (**`← Retour Budget`** / **`← Retour Synthèse`**).

### Construire votre budget depuis l'historique & ajuster chaque ligne (`+` / `−`)
1. Choisissez votre fenêtre d'historique (**3, 6, 12 derniers mois** ou **Tout l'historique**). ClairFlux exclut automatiquement vos virements internes réconciliés entre BoursoBank et Revolut afin de calculer au plus juste vos **revenus (`+`)** et vos **dépenses (`−`)**. Si des paires de virements restent ambiguës, un rappel vous invite à les valider dans **Transactions → À réviser (IA)**.
2. Cliquez sur **Construire depuis l'historique** pour pré-remplir en une fois toutes les catégories et sous-catégories pertinentes.
3. Ajustez chaque ligne directement dans le tableau, au choix via :
   - le **curseur** (`slider`),
   - la **saisie chiffrée** (en **positif `+`** pour les revenus ou en **négatif `−`** pour les dépenses — saisir `0` supprime l'enveloppe).
4. La ligne de total **Épargne prévue (Revenus + − Dépenses −)** et chaque colonne **Dépassement / Écart** se recalculent en direct. Cliquez enfin sur **Enregistrer le budget** (avec connexion Internet active).

### Configurer une enveloppe, un sous-plafond ou le Rollover (zéro double-comptage)
1. Cliquez sur **Options** sur une ligne budgétée pour activer ou régler son **Rollover** (report du reste non dépensé) ou supprimer l'enveloppe.
2. Si besoin, attribuez aussi un montant sur une **sous-catégorie** (ex. *Courses & Supermarché* sous *Alimentation*) : si le parent est également budgété, la sous-catégorie devient un **Sous-plafond interne** sans jamais créer de double-comptage dans l'épargne totale.

### Activer le report de solde (Rollover) et faire un ajustement ponctuel
- **À quoi sert le Rollover ?** Sur un poste irrégulier (comme *Voyages & Vacances* ou *Entretien & Imprévus*), si vous mettez `150 €` de côté chaque mois et ne dépensez rien en octobre ni en novembre, l'argent non dépensé s'ajoute automatiquement à votre disponible des mois suivants (avec un plafond maximum de cagnotte si vous souhaitez le limiter). À l'inverse, un dépassement se reporte pour rester réaliste.
- **Voir le détail du calcul** : dès qu'un report est actif, un indicateur dédié s'affiche sur la ligne ; appuyez sur son **bouton d'information** pour ouvrir une bulle explicative (*solde reporté du mois précédent + budget du mois − dépenses*).
- **Ajuster un seul mois exceptionnel (ex. décembre ou vacances d'août)** : ouvrez le réglage mensuel de la catégorie pour modifier le plafond **uniquement pour ce mois-là** (ou ajuster/remettre à zéro le report) sans modifier votre budget habituel des autres mois.

### Mode Hors-ligne sur Android (Plan budgétaire)
- **Consultation 100 % disponible hors-ligne** : dans l'avion ou sans réseau, vous pouvez consulter vos vues Mois et Année, vos jauges et vos détails de report à partir de la dernière synchronisation.
- **Modifications en ligne uniquement** : pour garantir la cohérence de vos calculs multi-mois, la création, la modification et la suppression d'enveloppes ou d'ajustements mensuels nécessitent une connexion Internet active.

### Sous-onglet 2 — `Récurrents & Calendrier` (Abonnements, Échéances lissées & Ajout manuel)
Vous pouvez accéder à cette vue depuis `Budget > Récurrents & Calendrier`, ou directement en cliquant sur **Gérer le calendrier →** depuis le radar des récurrents dans **Synthèse**.

#### 1. Lire les 3 compteurs clés du mois
En haut de l'écran, trois indicateurs résument votre charge récurrente :
- **Total mensuel lissé** : additionne vos abonnements mensuels **et** la part ramenée au mois de vos échéances trimestrielles, annuelles ou hebdomadaires (le sous-texte précise exactement la quote-part lissée issue des échéances annuelles/trimestrielles).
- **Déjà prélevé ce mois** : total des échéances déjà passées ou rapprochées sur vos relevés du mois affiché.
- **Reste à venir d'ici fin de mois** : montant des échéances attendues d'ici la fin du mois.

#### 2. Naviguer dans le calendrier et filtrer par jour
- Utilisez les flèches **`< Mois >`** pour passer au mois précédent ou suivant.
- Par défaut, seules les **dépenses récurrentes** sont comptées. Activez la bascule **Inclure revenus récurrents** si vous souhaitez voir apparaître également vos salaires ou rentrées régulières (repérés par une icône et la mention *Revenu*).
- **Filtrer par jour** : touchez ou cliquez sur un jour du calendrier (de `Lun` à `Dim`) pour n'afficher dans la liste que les échéances prévues ce jour-là, puis cliquez sur **Tout le mois** pour réafficher l'ensemble du mois.
  - *Ergonomie Pixel 8* : sur ordinateur et sur Pixel 8 en **Paysage**, le calendrier et la liste s'affichent côte à côte ; en **Portrait**, ils s'empilent proprement tout en gardant chaque case facile à toucher.

#### 3. Confirmer, ajuster, résilier ou ajouter une échéance anticipée
- Sur chaque ligne, un libellé clair indique l'état (*Prélevé*, *À venir*, *Hausse +X %* si un abonnement a augmenté, *Revenu*, *Ajout manuel*, *Résilié*).
- **Actions en 1 geste** (disponibles avec une connexion Internet active ; consultation seule hors-ligne) :
  - **Confirmer** : valide un abonnement détecté automatiquement pour qu'il soit pris en compte dans vos prévisions.
  - **Ignorer** : écarte définitivement un faux positif (par exemple un commerçant fréquent qui n'est pas un abonnement).
  - **Ajuster** : corrige le nom, le montant attendu, le jour de prélèvement ou la fréquence (*hebdomadaire*, *mensuelle*, *trimestrielle*, *annuelle*).
  - **Résilier** : indique que vous avez arrêté cet abonnement afin qu'il ne pèse plus dans les mois futurs tout en conservant son historique passé.
- **Ajouter une échéance anticipée (`+ Ajouter une échéance`)** :
  - Idéal pour noter dès aujourd'hui un nouvel abonnement ou une grosse échéance annuelle avant même le premier relevé bancaire.
  - Remplissez le libellé, le montant, la fréquence, le jour de prélèvement et choisissez *Dépense* ou *Revenu*.
  - **Rapprochement automatique sans doublon** : dès que votre prochain relevé PDF contiendra ce prélèvement, ClairFlux le rattachera automatiquement à votre échéance manuelle sans jamais créer de doublon.
  - Les échéances ajoutées manuellement peuvent aussi être **supprimées** à tout moment.

---

## 4. Gérer vos Catégories et Sous-catégories (`Transactions > Catégories`)

Depuis l'onglet **Transactions**, ouvrez le sous-onglet **Catégories** pour organiser votre classement financier sur mesure.

### Fonctionnement à 2 niveaux & Pack français de départ
- ClairFlux utilise une structure simple et lisible à **2 niveaux maximum** :
  - **Niveau 1 — Catégorie** (ex. *Alimentation*, *Logement*, *Transports*),
  - **Niveau 2 — Sous-catégorie** (ex. *Courses & Supermarché*, *Restaurants & Cafés*).
- Dès le départ, un **pack français complet** est déjà prêt (*Revenus*, *Logement*, *Abonnements & Télécoms*, *Banque & Assurances*, *Alimentation*, *Transports*, *Vie quotidienne & Achats*, *Loisirs & Culture*, *Voyages & Vacances*, *Impôts & Taxes*, *Entretien & Imprévus*, *Transferts & Hors budget*, plus *Non catégorisé*).
- Ce pack n'est **pas figé** : vous pouvez le renommer, le compléter, le fusionner ou l'alléger librement (sauf les catégories techniques protégées *Non catégorisé* et *Transfert interne*).

### Actions disponibles dans `Transactions > Catégories`
> **Important** : la création, modification, fusion et suppression de catégories nécessitent une **connexion Internet active**. Hors-ligne, vous pouvez consulter toute votre arborescence sans pouvoir la modifier.

1. **Déplier / replier une catégorie** : touchez ou cliquez sur une catégorie principale pour afficher ses sous-catégories et le nombre d'opérations associées.
2. **Créer une catégorie ou une sous-catégorie** :
   - Cliquez sur **+ Nouvelle catégorie** (ou sur le bouton d'ajout d'une sous-catégorie sous un parent).
   - Indiquez le **nom**, choisissez si c'est une **catégorie principale** (avec son groupe budgétaire : *Revenus*, *Charges fixes*, *Dépenses variables*, *Non-mensuelles*, *Épargne* ou *Transferts*) ou une **sous-catégorie** rattachée à une catégorie existante, puis validez.
3. **Modifier / Renommer** :
   - Cliquez sur **Modifier** à côté d'une catégorie ou sous-catégorie pour changer son nom, son groupe budgétaire (pour une catégorie racine) ou l'archiver si vous ne souhaitez plus la voir dans les sélecteurs.
   - Le renommage met automatiquement à jour le libellé affiché sur vos opérations et règles existantes.
4. **Fusionner deux catégories** :
   - Utile si vous avez deux postes proches (ex. regrouper *Cafés* dans *Restaurants & Cafés*).
   - Cliquez sur **Fusionner**, sélectionnez la **catégorie cible**, puis confirmez : toutes les opérations et règles de l'ancienne catégorie sont automatiquement transférées vers la cible, sans aucune perte.
5. **Supprimer avec réaffectation obligatoire** :
   - Cliquez sur **Supprimer**.
   - Si la catégorie contient encore des opérations ou des règles, ClairFlux vous demande obligatoirement de choisir une **catégorie de réaffectation** : aucune opération ne reste orpheline.
   - *Note* : si une catégorie principale possède encore des sous-catégories actives, supprimez ou fusionnez d'abord ses sous-catégories.

---

## 5. Règles automatiques, notes rapides hors-ligne et Export CSV

### Consulter, annoter et classer une opération (`Transactions > Opérations`)
1. Utilisez la barre de recherche (par libellé bancaire, catégorie, compte ou texte de note) et le bouton **Avec notes** pour retrouver immédiatement une dépense.
2. Touchez ou cliquez sur une ligne d'opération pour ouvrir son **tiroir de détail** :
   - **Catégorie / Sous-catégorie** : sélectionnez la catégorie souhaitée dans le menu groupé à 2 niveaux. Dès que vous changez manuellement la catégorie, elle est verrouillée comme choix manuel pour ne jamais être écrasée.
   - **Transfert interne** : activez ou désactivez cette case si une opération est un virement entre vos propres comptes.
   - **Note rapide** : ajoutez un commentaire personnel (ex. *« Remboursement restaurant avec Thomas »*), enregistrez ou supprimez la note.
   - **Créer une règle depuis ce libellé** : ouvre directement la création de règle pré-remplie avec le libellé du commerçant.

### Travailler sans réseau : le mode Hors-ligne et l'Outbox
Sur smartphone Android (ou si votre connexion coupe momentanément) :
- **Tout reste lisible** : vos graphiques, indicateurs, opérations, notes existantes, règles et catégories restent consultables à 100 %.
- **Notes rapides & recatégorisations locales actives** : vous pouvez continuer à ajouter/modifier des **notes rapides** et ajuster la catégorie d'une opération.
- **File d'attente sécurisée (*Outbox*)** : un bandeau vous indique en haut de l'écran (et par un badge sur l'onglet **Synchro Drive**) combien de modifications attendent d'être envoyées.
- Dès que Internet revient, ClairFlux envoie automatiquement vos modifications sans jamais créer de doublon (vous pouvez aussi appuyer sur **Synchroniser l'outbox maintenant**).

### Créer et gérer vos règles automatiques (`Transactions > Règles de catégorisation`)
1. Ouvrez le sous-onglet **Règles de catégorisation**.
2. Créez une règle en choisissant :
   - un **nom de règle** et un **texte à détecter** dans le libellé bancaire (ex. `BIOCOOP`, `SNCF`, `FREE MOBILE`),
   - le type de correspondance (contient, commence par, correspondance exacte, expression régulière),
   - éventuellement une **banque** ou un **type de compte** précis,
   - la **catégorie / sous-catégorie cible** (dans le sélecteur à 2 niveaux) ou le marquage en **Transfert interne**.
3. Ajustez l'ordre de priorité avec **Monter** / **Descendre** et activez ou mettez en pause chaque règle.
4. Utilisez le bouton de **réapplication des règles** pour classer les opérations non verrouillées.
   - *Garantie de sécurité* : ClairFlux **n'écrase jamais** les opérations que vous avez classées manuellement ni vos transferts internes appariés.

### Exporter vos opérations en CSV
- Dans `Transactions > Opérations`, filtrez éventuellement par période, banque, devise, recherche ou **Avec notes**, puis cliquez sur **Exporter CSV**.
- Le fichier téléchargé contient exactement les opérations affichées, au format compatible Excel / LibreOffice (séparateur `;`, accents UTF-8 préservés, protection contre les formules).

---

## 6. Catégorisation hybride IA Gemini, Boîte de révision & Suggestions de règles

ClairFlux combine vos règles gratuites et l'intelligence artificielle **Gemini** pour classer rapidement votre historique sans jamais perdre le contrôle.

### Garantie de sécurité : vos choix ne sont jamais écrasés
ClairFlux applique un ordre de priorité strict et inviolable :
**`Manuel > Virement interne > Règle utilisateur > IA Gemini`**

Concrètement :
- Toute opération que vous avez **classée manuellement** (ou déjà validée) reste verrouillée à jamais.
- Tous vos **virements internes** (BoursoBank ↔ Revolut, conversions EUR ↔ USD) restent exclus des dépenses.
- Toutes les opérations déjà couvertes par l'une de **vos règles** sont classées gratuitement sans solliciter l'IA.
- L'IA ne traite **que** les opérations restantes non classées, et uniquement quand vous le demandez.

### Lancer le rattrapage IA des opérations sans règle depuis `Synchro`
> **En ligne uniquement** : le lancement et l'annulation du rattrapage IA nécessitent une connexion Internet active (les boutons sont verrouillés hors-ligne).

1. Ouvrez l'onglet **Synchro Drive** (ou **Synchro**).
2. Dans l'encart dédié au **rattrapage IA des opérations sans règle**, cliquez sur le bouton de lancement manuel. ClairFlux utilise le modèle de décision `gemini-decision-2` (avec repli automatique sur `gemini-decision-1` puis Gemini 4 si indisponible), aussi bien lors de ce rattrapage manuel qu'à la suite de chaque synchronisation de relevés PDF.
3. ClairFlux analyse les opérations restantes par lots de 50 avec une **barre de progression en direct** indiquant combien d'opérations ont été classées automatiquement et combien attendent votre avis.
4. À tout moment, vous pouvez cliquer sur **Annuler** : le lot en cours se termine proprement et tout le travail déjà validé reste sauvegardé (vous pourrez reprendre plus tard sans recommencer de zéro).
5. **Changer ou tester la clé API Gemini** : en cas d'erreur d'authentification (`clé invalide` / `HTTP 401`), cliquez sur **Paramètres** en haut de l'écran (ou **Clé API Gemini** dans **Synchro**). Vous pouvez y **tester la clé active**, coller une nouvelle clé Google AI Studio (vérifiée et enregistrée chiffrée sur le serveur) ou revenir à la configuration serveur par défaut, sans redémarrer les conteneurs.
6. **Choisir le modèle Gemini 4 et le niveau d'effort** : dans **Paramètres > Modèle Gemini 4 & niveau d'effort**, vous pouvez choisir le modèle utilisé pour lire vos relevés PDF, rédiger le bilan mensuel IA et prendre le relais en catégorisation (`Gemini Helium` par défaut, `Hydrogen`, `Neon` ou `Carbon`) ainsi que son niveau de réflexion (`medium` par défaut, ou de `minimal` à `xhigh` selon le modèle choisi). Les modifications prennent effet immédiatement sans redémarrer l'application.

### Lire et traiter la Boîte de révision IA (`Transactions > À réviser (IA)`)
- **Confiance élevée (`>= 85 %`)** : l'IA classe directement l'opération dans votre grand livre (avec une explication synthétique locale du type `Catégorie probable : Courses (94 %).`, toujours modifiable ensuite).
- **Confiance modérée (`< 85 %`) ou opération atypique** : par prudence, l'opération apparaît dans **`Transactions > À réviser (IA)`** avec la suggestion de l'IA, son score de confiance et une explication locale construite à partir des probabilités comparées (par exemple : `Hésitation entre Courses (62 %) et Restaurants (31 %).`).

Sur chaque opération à réviser, vous disposez de 4 gestes simples :
1. **Valider en 1 clic** : confirme la proposition de l'IA et la verrouille comme choix validé.
2. **Corriger sur 2 niveaux (et « Appliquer + Règle »)** : choisissez directement la bonne **Catégorie** et **Sous-catégorie** dans le menu à 2 niveaux, puis cliquez sur **Appliquer** ou sur **Appliquer + Règle** pour créer la règle associée et solder toutes les opérations similaires en attente.
3. **Ignorer** : écarte la proposition sans classer l'opération pour l'instant.
4. **Valider + Règle** : confirme la catégorie **et** enregistre immédiatement une règle automatique pour ce commerçant en soldant toutes les opérations similaires en attente.

### Accepter les Suggestions de règles gratuites
Lorsque vous classez ou recevez au moins **3 opérations similaires** d'un même commerçant sans règle existante, ClairFlux vous propose automatiquement une **Suggestion de règle gratuite** en haut de l'écran de révision :
- Cliquez sur **Accepter** en 1 clic pour transformer ce commerçant en règle permanente (et classer automatiquement l'historique non verrouillé) : **les mois suivants, ce commerçant sera classé instantanément et gratuitement sans jamais appeler l'IA**.
- Cliquez sur **Ignorer** si vous ne souhaitez pas créer de règle pour ce libellé.

### Réconcilier vos virements entre comptes (`Transactions > À réviser (IA)`)
Pour éviter qu'un virement mensuel entre **BoursoBank** et **Revolut** ne gonfle artificiellement vos revenus ou vos dépenses :
- Cliquez sur **Analyser & réconcilier (IA)** dans l'encart **Virements entre vos comptes**.
- Les paires exactes (ou validées à `>= 85 %` par Gemini) sont marquées automatiquement en **Transfert interne**.
- Les cas ambigus (change EUR/USD, décalage de dates, frais) vous sont proposés en **confirmation 1 clic** (**Confirmer transfert** ou **C'est un vrai revenu / opération**).
- En cas d'erreur, dépliez **Virements réconciliés** puis cliquez sur **Annuler ce transfert**.

---

## 7. Synchroniser Google Drive manuellement et installer l'APK Android

### Règle d'or Google Drive : 100 % manuel et limité à 2 dossiers
Par conception, ClairFlux ne lance **jamais** de synchronisation automatique en arrière-plan et n'accède **qu'à vos deux dossiers dédiés** :
- **BoursoBank** (`1pGDvmcePbmIjxJ-lyKdeBMt974GxEx_h`)
- **Revolut** (`1cO74NPbgA7kp67Z3rkjAOMqFMDe_Ujus`)

### Importer vos nouveaux relevés PDF et archivage automatique dans `Archives`
1. Déposez vos relevés bancaires **PDF ou CSV** dans le dossier **BoursoBank** ou **Revolut** sur votre Google Drive. Les fichiers `.csv` sont lus instantanément sans consommer de quota Gemini (seules les opérations terminées sont importées côté Revolut) et suivent exactement la même déduplication et le même archivage dans `Archives`.
2. Dans ClairFlux (avec une connexion Internet active — la synchro Drive est verrouillée hors-ligne), cliquez sur **Synchroniser Drive / Gemini** dans l'onglet **Synchro** (ou **Synchroniser** depuis le bandeau).
3. ClairFlux détecte uniquement les nouveaux fichiers (ou ceux qui avaient échoué), extrait les opérations (EUR et USD avec taux historique), puis **déplace automatiquement chaque PDF importé dans le sous-dossier `Archives`** de sa banque (créé automatiquement s'il n'existe pas).
   - **Protection anti-doublon MD5** : si vous re-déposez par erreur une copie d'un PDF déjà importé (même banque + même empreinte MD5, quel que soit le nom ou l'identifiant du fichier), ClairFlux bloque toute ré-extraction Gemini, le comptabilise en fichier inchangé et le range dans `Archives` (avec suffixe discret `_copie_<empreinte>.pdf` si un fichier de même nom s'y trouve déjà). **Aucun fichier n'est jamais supprimé ni mis à la corbeille.**
   - **Rattrapage automatique & rôle Éditeur** : si le compte de service Google Drive n'a pas encore le rôle **Éditeur** sur les 2 dossiers, vos opérations restent bien enregistrées en base et l'onglet **Synchro** affiche un avertissement clair (*Importé en base, mais archivage Drive impossible : vérifiez le droit Éditeur sur Google Drive*). Dès le passage au rôle **Éditeur**, la synchronisation suivante rattrape automatiquement le rangement dans `Archives` sans rappeler Gemini.
4. Dans l'onglet **Synchro**, vous voyez l'état exact de chaque fichier (*Importé · Archivé sur Drive*, *Importé · Archivage Drive en échec*, *En attente de validation compte*, inchangé ou erreur détaillée à corriger).
5. **Valider tout nouveau compte détecté avant import (`v1.4.0`)** : dès qu'un relevé PDF contient une référence bancaire ou un compte inconnu, ClairFlux suspend l'import sans archiver le fichier et vous affiche ses détails (*banque*, *dates début → fin*, *devise*, *type*, *solde*, *nb d'opérations* et *3 aperçus*) dans un bandeau d'alerte, dans **`Synchro`** et dans **`Paramètres`**. Vous choisissez alors en un clic de **Joindre à un compte existant** (même banque + même devise, mémorisé pour les prochains relevés), **Créer ce nouveau compte** ou **Ignorer** — sans jamais relancer d'extraction payante Gemini.
6. **Regrouper manuellement vos comptes (`Paramètres > Regrouper des comptes`)** : en complément du bouton rapide *Fusionner les comptes Revolut en doublon*, vous pouvez sélectionner n'importe quel compte cible et absorber un ou plusieurs comptes de la **même banque et même devise**, prévisualiser l'impact exact (*opérations conservées*, *doublons supprimés*, *solde résultant* selon le mode *relevé le plus récent* ou *additionner les soldes*) avant de confirmer.

### Télécharger, vérifier et installer l'application Android (APK)
1. Sur votre ordinateur ou directement depuis le navigateur de votre Pixel 8 connecté à ClairFlux, ouvrez l'onglet **Synchro Drive** → carte **Application Android (APK)**.
2. Vérifiez que le statut indique que l'APK est disponible et notez sa version (`v1.8.0`) ainsi que son **empreinte SHA-256**.
3. Cliquez sur le bouton de téléchargement pour récupérer `clairflux-release.apk`.
4. *(Recommandé)* Vérifiez que l'empreinte SHA-256 du fichier téléchargé correspond exactement à celle affichée dans ClairFlux.
5. Sur votre **Pixel 8** :
   - Ouvrez le fichier `clairflux-release.apk` depuis l'application **Files / Fichiers** d'Android.
   - Autorisez ponctuellement l'installation depuis cette source si Android le demande, puis validez la mise à jour ou l'installation.
6. Lancez **ClairFlux** une première fois avec Internet activé et déverrouillez avec votre secret personnel : vos comptes, catégories et opérations sont alors enregistrés localement et utilisables partout, même hors-ligne.
