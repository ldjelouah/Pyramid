# Pyramid

Petite app mobile de gestion de bankroll **par paliers** : tu pars d'une mise, tu la joues, et à
chaque palier gagné tu rejoues **l'intégralité du gain** sur le palier suivant, jusqu'à atteindre
ton objectif.

- Tu saisis la **mise de départ** et l'**objectif**.
- À chaque palier, tu entres la **cote** du pari et tu appuies sur **Placer le pari**. Quand le
  résultat est connu, tu reviens appuyer sur **Gagné** ou **Perdu**. Un palier validé par erreur
  se corrige avec **Annuler le dernier palier**.
- **Paliers de retrait** : dès que le montant en jeu atteint 2× la mise, la mise de départ est
  mise de côté ; à 7,5× la mise, 1,5× la mise ; à 25×, 5× ; à 75×, 10× ; à 250×, 25× ; à 750×, 100× ;
  à 2 500×, 250× ; à 7 500×, 1 000× ; à 25 000×, 2 500× ; à 75 000×, 10 000×.
  Avec 1 € de départ : 1 € à 2 €, 1,50 € à 7,50 €, 5 € à 25 €, 10 € à 75 €, 25 € à 250 €, 100 € à 750 €,
  250 € à 2 500 €, 1 000 € à 7 500 €, 2 500 € à 25 000 €, 10 000 € à 75 000 €. Les seuils sont affichés sur l'anneau de progression. Ce qui est mis de
  côté reste acquis même si la série casse.
- **Retrait anticipé** : le bouton **Retirer maintenant** prend le prochain retrait avant son
  seuil, après confirmation. Il n'apparaît qu'à un palier du seuil, c'est-à-dire quand un gain à
  la cote moyenne suffirait à l'atteindre, hors pari en cours, et il doit rester de l'argent en jeu. Un retrait ne peut être ni sauté ni repoussé. Tant qu'aucun palier
  n'a suivi, il s'annule avec **Annuler le retrait anticipé**.
- **Modifier l'objectif** : pendant la partie, touche l'objectif au centre de l'anneau. Il doit rester
  au-dessus du total déjà obtenu (en jeu + coffre). Les paliers et les retraits restants sont
  recalculés, et le nouvel objectif sert aussi aux tentatives suivantes.
- **Déplacer un retrait** : dans les paliers à venir, chaque retrait a une poignée. Fais-le glisser
  sous un autre palier, plus bas ou plus haut : l'app choisit un seuil rond, en euros, qui tombe à ce
  palier à ta cote moyenne. C'est le seuil en euros qui compte ensuite : avec d'autres cotes, le
  retrait peut tomber un palier plus tôt ou plus tard. Il doit rester en jeu au moins autant que ce
  qui est retiré. Les seuils déplacés valent aussi pour les tentatives suivantes, et
  **Remettre les seuils d'origine** les annule.
- **Paliers à venir** : sous les paliers passés, une projection en pointillés montre les
  paliers restants jusqu'à l'objectif, retraits inclus. Elle utilise la moyenne des cotes des
  paris gagnés ou soldés en cashout de la tentative en cours. Avant le premier, elle reprend la
  moyenne des tentatives précédentes de la montante, ou 1,50 s'il n'y en a pas. C'est un repère
  théorique, pas une prévision.
- **Cashout** enregistre le montant proposé par le bookmaker pour solder le pari en cours. Ce
  montant devient la mise du palier suivant.
- **Encaisser** arrête la série avant l'objectif et garde le total obtenu.
- La flèche retour de l'écran de partie ramène à l'accueil **sans rien perdre** : la partie
  reste en cours et se reprend d'un bouton. Abandonner demande une confirmation en deux temps, et
  la dernière partie abandonnée peut être restaurée tant qu'une nouvelle n'a pas démarré.
- Chaque tentative terminée est archivée dans **Tentatives précédentes**, avec le détail de ses
  paliers, pour revoir jusqu'où tu es allé.
- L'app calcule le montant à rejouer, la progression vers l'objectif, l'historique des paliers et
  le compteur de tentatives. Tout est sauvegardé sur l'appareil, ça marche hors ligne.
- **Synchronisation** optionnelle entre plusieurs appareils, voir plus bas.

Zéro dépendance, zéro build : du HTML, du CSS et du JavaScript.

## Design

Direction « Aurora » : fond d'encre, aurore bleu cobalt qui bouge doucement en arrière-plan,
cartes en verre dépoli, thème sombre uniquement. L'écran de partie est centré sur un anneau de
progression (échelle logarithmique) avec les seuils de retrait en points, et trois puces : cote
moyenne, coffre (ce qui est mis de côté) et paliers restants.

Animations : le montant défile jusqu'à sa nouvelle valeur, l'anneau se remplit, une gerbe de
particules part du centre à chaque palier gagné, les nouveaux paliers montent avec un léger
ressort, un retrait s'annonce par une notification et fait rebondir le coffre. Sur une perte,
l'anneau vire au rouge et tremble ; à l'objectif, grande gerbe sur l'écran de fin. Tout est
désactivé quand le téléphone demande de réduire les animations.

## Plusieurs montantes

Une montante par bookmaker. Le sélecteur en haut de l'accueil permet de passer de l'une à
l'autre, d'en créer une nouvelle avec « + » (Winamax, Bet365, Betclic… ou un nom libre), de
la renommer ou de la supprimer. Chaque montante a ses propres paramètres, sa partie en cours,
son historique, son bilan et son plafond de perte.

## Synchroniser téléphone et PC

La synchro passe par un gist **secret** sur ton compte GitHub, sans serveur à gérer.

1. Sur l'appareil où se trouvent tes montantes : accueil → **Synchronisation** → **Activer la synchro**.
2. Suis le lien pour créer une clé GitHub (« token classic ») avec le seul droit `gist`, et colle-la.
3. Refais la même chose sur l'autre appareil, avec le même compte GitHub. Une clé par appareil
   permet d'en révoquer une sans toucher à l'autre.

Ensuite tout est automatique : lecture à l'ouverture, au retour dans l'app et chaque minute, envoi
juste après chaque changement. Hors ligne, l'app continue et envoie au retour du réseau.

- La fusion se fait montante par montante. Si la même a changé sur les deux appareils, l'app montre
  les deux versions et demande laquelle garder.
- La clé reste dans le navigateur (`localStorage`) et n'est envoyée qu'à `api.github.com`. Elle se
  révoque dans **GitHub → Settings → Developer settings → Personal access tokens**.
- Un gist secret n'est listé nulle part publiquement, mais il est lisible par qui possède son lien.
  Il contient les noms des montantes, les montants et les cotes, jamais la clé.
- **Déconnecter** arrête la synchro sur l'appareil sans effacer ses montantes ni le gist.

**Exporter un fichier** et **Importer un fichier** servent de sauvegarde, avec ou sans synchro.
L'import ajoute les montantes absentes et demande quoi garder pour celles qui diffèrent.

## Garde-fous

- **Bilan global** sur l'écran d'accueil : résultat net de toutes les tentatives archivées, total
  misé, perdu, gagné ou encaissé, mis de côté.
- **Plafond de perte** (optionnel) : quand tes pertes cumulées atteignent ce montant, l'app
  affiche un écran de pause avec le bilan et propose d'attendre 24 h. Un lien discret permet de
  relancer quand même, après confirmation. Le compteur de pertes repart de zéro après la pause.

## Lancer sur ton téléphone

### 1. Publication automatique sur GitHub Pages

Le workflow `.github/workflows/pages.yml` publie l'app à chaque push sur `main`.
Il active GitHub Pages tout seul au premier passage. Si besoin, vérifie dans
**Settings → Pages** que la source est bien **GitHub Actions**.

L'app est en ligne sur : `https://ldjelouah.github.io/Pyramid/`

### 2. Ajouter à l'écran d'accueil

- **iPhone (Safari)** : ouvre l'URL, bouton **Partager** → **Sur l'écran d'accueil**.
- **Android (Chrome)** : ouvre l'URL, menu **⋮** → **Ajouter à l'écran d'accueil** (ou
  **Installer l'application**).

L'app s'ouvre alors en plein écran comme une app native.

## Mises à jour

L'app vérifie s'il existe une nouvelle version à chaque ouverture et se recharge d'elle-même
quand elle en trouve une. Le numéro de version est affiché en bas de l'écran d'accueil.

## Lancer en local

```bash
python3 -m http.server 8000
# puis ouvrir http://localhost:8000
```

## Structure

| Fichier | Rôle |
|---|---|
| `sync.js` | Fusion des versions et échanges avec l'API GitHub. |
| `index.html` | Les trois écrans : paramètres, partie en cours, fin. |
| `styles.css` | Design mobile-first « Aurora », thème sombre. |
| `app.js` | Logique des paliers, persistance `localStorage`, service worker. |
| `manifest.webmanifest` | Rend l'app installable (PWA). |
| `sw.js` | Cache des fichiers pour le hors ligne. |
| `icons/` | Icône de l'app (SVG + PNG 192 et 512). |
| `fonts/` | Polices Inter et Inter Tight (licence SIL OFL 1.1), servies avec l'app pour le hors ligne. |
