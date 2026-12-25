# Dashboard Soléa

Tableau de bord transports (Soléa + TER SNCF), météo, alertes trafic, alarme de départ avec sonnerie, mode hors ligne et espace personnel.

## Installation et lancement

```bash
npm install
npm start
```

Ouvrir `http://localhost:3000` (ou `/compat?lang=fr` pour la page allégée).

## Alarme de départ
- Sur chaque carte de ligne, cliquez sur **🔔** pour activer une alarme basée sur le temps de marche réglé (+ marge optionnelle en minutes).
- Une sonnerie Web Audio + bannière d'alerte (et notification navigateur si autorisée) se déclenche au moment de partir.
