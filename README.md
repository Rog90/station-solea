# Station Soléa : serveur avec vrais horaires

Ce dossier contient :
- `server.js` : récupère les horaires temps réel Soléa et TER (SNCF) et la météo (Météo-France + DWD ICON + ECMWF IFS via Open-Meteo, sans clé).
- `public/index.html` : votre tableau de bord, branché sur le serveur (retombe sur la simulation si le serveur ne répond pas).
- Infos trafic et perturbations (alertes Soléa et SNCF) : retards et suppressions appliqués aux horaires, avec un message sur la ligne concernée. Adresses modifiables : `SOLEA_ALERTS_URL`, `SNCF_ALERTS_URL`.
- Adresse `/compat` : version très simple pour vieux appareils (se met à jour toute seule).
- Adresse `/api/debug` : diagnostic (quels arrêts ont été reconnus, quels TER passent à Mulhouse).

## Mise en ligne gratuite (Render), sans ligne de commande
1. Créez un compte gratuit sur github.com, puis un dépôt nommé `station-solea`.
2. Dans le dépôt : « Add file » puis « Upload files ». Glissez `server.js`, `package.json` et le dossier `public`.
3. Créez un compte gratuit sur render.com, puis « New » puis « Web Service », et choisissez votre dépôt.
4. Réglages : Build Command `npm install`, Start Command `node server.js`, offre « Free ».
5. Une fois « Live », ouvrez l'adresse fournie. En haut à droite, la page indique « Temps réel : Soléa ✓ · SNCF ✓ ».
L'offre gratuite s'endort après un moment sans visite : le premier chargement est alors plus lent.

## Test sur votre PC (facultatif)
Installez Node.js (version 18 ou plus), ouvrez PowerShell dans ce dossier, puis lancez une commande à la fois :
- `npm install`
- `node server.js`
Puis ouvrez http://localhost:3000

## Points à vérifier au premier lancement (non testables sans accès à ces sites)
- Adresses des flux : modifiables sans toucher au code via les variables `SOLEA_GTFS_URL`, `SOLEA_RT_URL`, `SNCF_RT_URL` (réglages « Environment » de Render). Le flux temps réel Soléa peut demander une clé auprès de Fluo : si `/api/debug` montre une erreur HTTP 401 ou 403 pour Soléa, c'est la cause.
- Code de la gare de Belfort : `87184001` par défaut, à confirmer avec `/api/debug` (liste des arrêts suivants des TER). Variable : `BELFORT_CODES` (plusieurs codes séparés par des virgules).
- Ville de la page compatible : variable `CITY` (Mulhouse par défaut).

## Météo
Trois modèles de prévision sont comparés heure par heure. La fiabilité affichée (faible, moyenne, élevée) mesure leur accord : écart de température et nombre de modèles qui prévoient de la pluie.
