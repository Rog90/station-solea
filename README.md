# Dashboard Soléa

Tableau de bord transports (Soléa + TER SNCF), météo, alertes trafic, alarme de départ, mode hors ligne et espace personnel.

## Installation et lancement

Il faut Node.js 18 ou plus récent.

```bash
npm install
npm start
```

Ouvrir `http://localhost:3000` (ou `/compat?lang=fr` pour la page allégée).

L'application a besoin d'un serveur Node : GitHub Pages (fichiers statiques seulement) ne suffit pas.

## Installer sur l'écran d'accueil (Android)

1. Ouvrir l'adresse **https** du site dans Firefox (pas le fichier hors ligne téléchargé).
2. Toucher l'icône « maison + » dans la barre d'adresse, puis confirmer.

Le menu « Ajouter un raccourci » ne crée qu'un favori qui s'ouvre dans le navigateur.
Pour avoir des horaires sans réseau, ouvrir l'application au moins une fois avec réseau.

## Réglages (variables d'environnement, toutes facultatives)

| Variable | Rôle |
|---|---|
| `PORT` | Port du serveur (3000 par défaut) |
| `CITY` | Ville météo de la page allégée (Mulhouse par défaut) |
| `APP_CODE` | Code de « Mon espace », 6 caractères minimum |
| `ICS_URL` | Adresse(s) de calendrier au format ICS |
| `TODOIST_TOKEN` | Jeton Todoist pour les tâches |

Ne mettez jamais ces valeurs secrètes dans le dépôt GitHub : réglez-les chez votre hébergeur.

## Fonctions

- **Langues** : 10 langues ; la page s'ouvre dans celle de l'appareil (anglais sinon).
- **Alarme de départ** : touchez la cloche d'une ligne, réglez la marge, validez. Sonnerie et bannière au moment de partir (la page doit rester ouverte).
- **Écran tactile défaillant** : les contacts parasites (deux doigts, appui trop bref ou trop long, glissement, rebond, rafale) sont ignorés, sans recharger la page. Le zoom (pincement, double appui) et le « tirer pour actualiser » sont désactivés. Les seuils se règlent au début du « Filtre tactile » dans `index.html`.
- **Installer** : le bouton « téléphone + » lance l’installation, ou affiche un guide si le navigateur ne la permet pas directement.
- **Mode ordinateur** : le bouton « écran » explique comment activer la « version pour ordinateur » du navigateur.
- **Hors ligne** : le bouton de téléchargement enregistre une page avec les horaires théoriques. Après une mise à jour, retéléchargez-la.
