# Droplet Relais

L'app à installer sur le téléphone qui porte la puce de réception des paiements. Elle transmet au serveur Droplet Pay les SMS de MTN et d'Orange (et rien d'autre), signés avec la clé reçue à l'appairage.

## Installer

1. Télécharger l'APK : onglet **Actions** du dépôt, dernière exécution « Droplet Relais (Android) », artefact `droplet-relais`.
2. L'installer sur le téléphone relais. Si Android grise l'autorisation SMS : **Paramètres → Applications → Droplet Relais → ⋮ → Autoriser les paramètres restreints**.
3. Ouvrir Droplet Relais, autoriser les SMS, désactiver l'économie de batterie.
4. Sur le même téléphone, ouvrir `/admin` de Droplet Pay → onglet **Téléphone relais** → **Appairer ce téléphone** → copier le code → le coller dans Droplet Relais.
5. Vérifier les **expéditeurs** : les noms affichés en haut des SMS de paiement (en minuscules), séparés par des virgules. Ils doivent être identiques à `RELAIS_EXPEDITEURS_MTN` / `RELAIS_EXPEDITEURS_ORANGE` sur le serveur.

## Ce qu'il faut savoir

- Le téléphone doit rester allumé, chargé et connecté. Hors ligne, les SMS sont gardés et envoyés au retour du réseau.
- Un SMS n'est retiré de la file que lorsque le serveur l'a reçu.
- APK de débogage : il s'installe à la main, pas sur le Play Store, ce qui convient à un téléphone dédié.
