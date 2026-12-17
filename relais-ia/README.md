# Relais IA de Droplet

L'Assistant en ligne **sans clé à fournir**. Le téléphone envoie la requête que Groq attend, le relais y ajoute la clé du serveur et renvoie le flux tel quel.

- `POST /v1/ia` : discussion (flux SSE).
- `POST /v1/ia/transcriptions` : messages vocaux → texte.
- `GET /sante` : état du relais (sans secret).

## Règles

- **Rien du contenu n'est gardé** : ni messages, ni réponses, ni audio. Seuls des compteurs du jour, en mémoire.
- Quota par installation (en-tête `X-Droplet-Install`, identifiant aléatoire), par IP et global. Au-delà, réponse `429 {"erreur":"quota","reinitialisation":"…"}`, que l'app affiche déjà.
- Seuls les modèles utilisés par l'app sont acceptés (liste `MODELES_AUTORISES`). Les réponses sont plafonnées à 8 192 jetons.

## Variables (Railway)

| Variable | Rôle | Défaut |
| --- | --- | --- |
| `GROQ_API_KEY` | Clé Groq (gratuite sur console.groq.com). **À saisir dans Railway, jamais dans le code.** | — |
| `QUOTA_PAR_INSTALLATION` | Requêtes par appareil et par jour | 40 |
| `QUOTA_PAR_IP` | Requêtes par adresse IP et par jour | 300 |
| `QUOTA_GLOBAL` | Plafond total par jour | 20000 |

## Déployer

Service Railway séparé, dossier racine `relais-ia`, commande `npm start`. Puis compiler l'app avec `--dart-define=RELAIS_IA_URL=https://<domaine>/v1/ia`.

## Tests

`npm test` (6 tests, sans réseau : Groq est simulé).
