# Droplet Pay — Droplet Credits (DC) et Droplet Store

Des crédits Droplet en **boucle fermée** : on en achète par MTN MoMo ou Orange Money (1 DC = 1 F dans chaque pack), on les dépense dans le Droplet Store, on ne les retire pas, on ne les transfère pas. On peut offrir un **article**, jamais des DC.

- **Registre en partie double** dans PostgreSQL. Les montants sont des entiers, il n'y a pas de découvert, les écritures sont en ajout seul et le journal d'audit est chaîné (`src/schema.sql`, `src/registre.js`).
- **Recharges** : crédit seulement sur confirmation relue chez l'opérateur, une seule fois, et réconciliation toutes les 30 s (`src/recharges.js`).
- **Store** : catalogue en base, réglable sans redéployer (produits, catégories, collections, packs, historique des prix pour mesurer la demande) ; articles gratuits ; collections qui ne refacturent pas ce qu'on possède ; abonnements sans renouvellement automatique ; reçus signés, vérifiables hors ligne (`src/catalogue.js`, `src/achats.js`).
- **Administration** : `/admin` (page) et `/admin/v1/*` (API) derrière un jeton dont seule l'empreinte est en variable (`ADMIN_JETON_SHA256`). Prix, statuts, packs, recharges et leurs événements, transactions, remboursements, modération, créateurs, abonnements, signaux suspects, intégrité du registre et du journal. L'administration ne peut pas créditer un portefeuille (`src/admin.js`, `src/admin.html`).
- **Opérateurs** : MTN en direct, Fapshi (MTN et Orange), Orange en direct en attente de sa spécification (`src/fournisseurs/`, `docs/API-FOURNISSEURS.md`).
- **Identité** : requêtes signées par la clé d'appareil Droplet ID. Le compte est attesté par Droplet ID (`POST /v1/attestations`, branche `pay-attestation`).

## Lancer

```sh
npm install
DATABASE_URL=postgres://… npm start
```

| Variable | Rôle |
| --- | --- |
| `DATABASE_URL` | Base PostgreSQL dédiée (jamais celle de Droplet ID) |
| `DROPLET_ID_EMETTEUR`, `DROPLET_ID_CLE_ATTESTATION` | Qui atteste les appareils (clé publique Ed25519) |
| `PAY_CLE_RECUS` | Graine qui signe les reçus (`node outils/cles.js recus`) |
| `MTN_CLE_ABONNEMENT_COLLECTION`, `MTN_API_USER`, `MTN_API_KEY` | MTN (bac à sable : `node outils/mtn-sandbox.js`) |
| `MTN_ENVIRONNEMENT`, `MTN_DEVISE` | `sandbox` / `EUR` par défaut |
| `FAPSHI_USER`, `FAPSHI_KEY`, `FAPSHI_BASE` | Fapshi (bac à sable par défaut) |
| `ADRESSE_PUBLIQUE` | Pour les rappels des opérateurs |
| `RELAIS_CLE` | Facultatif : clé unique de secours ; préférer l'appairage depuis `/admin` |
| `RECEPTION_MTN`, `RECEPTION_ORANGE` | Numéros qui reçoivent les paiements (vides = opérateur inactif) |
| `RELAIS_EXPEDITEURS_MTN`, `RELAIS_EXPEDITEURS_ORANGE` | Noms d'expéditeur officiels des SMS, séparés par des virgules, en minuscules, tels qu'ils s'affichent sur le téléphone relais |
| `USSD_MODELE_MTN`, `USSD_MODELE_ORANGE` | Code composé par l'app, `{numero}` et `{montant}` remplis par le serveur |
| `RECEPTION_TITULAIRE_MTN`, `RECEPTION_TITULAIRE_ORANGE` | Nom affiché par l'opérateur, montré au client avant de payer |
| `RELAIS_EXPIRATION_HEURES` | 24 par défaut : une recharge SMS sans paiement est close et son montant libéré |
| `ADMIN_JETON_SHA256` | Empreinte du jeton d'administration (`printf '%s' "$JETON" \| sha256sum`). Sans elle, `/admin` répond 404. |

Par défaut, tout est en bac à sable : il faut écrire `production` pour encaisser de l'argent réel.

## Encaisser sans API : USSD + relais SMS

Quand ni MTN en direct ni Fapshi ne sont réglés, un opérateur passe par ce mode dès que son numéro de réception et ses expéditeurs sont réglés.

1. Le client choisit un pack. Le serveur réserve un **montant exact** (le prix du pack, ou quelques francs de plus si un autre client attend déjà ce montant, crédités eux aussi : 1 DC par franc) et rend le code USSD complet (`USSD_MODELE_MTN`, `USSD_MODELE_ORANGE`).
2. L'app compose ce code. La fenêtre de l'opérateur s'affiche (« transférer X F à … ») et le client y tape son PIN. Droplet ne voit jamais le PIN.
3. Le téléphone relais, qui porte la puce de réception, transmet le SMS « vous avez reçu », signé HMAC, à `POST /relais/v1/sms`.
4. Le serveur crédite seul : expéditeur officiel, identifiant de transaction inédit, montant exact réservé. Le contrôle du nouveau solde est un signal : un écart est noté, et à partir du troisième écart en 7 jours pour un compte, il n'y a plus de crédit automatique pour ce compte.
5. Paiement depuis une autre puce, paiement après la clôture, paiement libre d'un numéro connu : rapprochés automatiquement.

Appairage du relais : onglet « Téléphone relais » de `/admin`, ouvert sur le téléphone relais ; le code (adresse, identifiant, clé) se colle dans l'app relais et n'est montré qu'une fois. `RELAIS_CLE` reste possible comme clé unique de secours.

⚠️ Les formats exacts des SMS ne sont pas publiés : `src/sms.js` doit être vérifié sur de vrais SMS avant la mise en service.

## Renouvellement automatique

`POST /v1/renouvellements {produit, actif}`. Toutes les 10 minutes, les abonnements dont le renouvellement est activé et qui finissent dans l'heure sont rachetés depuis le solde DC, période collée à la précédente, sans double débit. Solde insuffisant : rien n'est débité, et `/v1/moi` le signale (`renouvellements[].dernier.etat = solde_insuffisant`).

## Tester

Les tests tournent sur un **vrai PostgreSQL** (`TEST_DATABASE_URL`). Seuls les opérateurs sont remplacés par des doubles de test.

```sh
TEST_DATABASE_URL=postgres://… npm test
```

## Correspondance avec la spécification

| Spécification | Ici |
| --- | --- |
| users | `comptes` (identifiant propre à Pay, attesté par Droplet ID) |
| credit_accounts | `comptes_registre` |
| credit_transactions | `operations` + `ecritures` (partie double) |
| credit_packages | `paliers` |
| payment_orders / payment_events | `recharges` / `evenements_paiement` |
| store_products / creator_products | `produits` (champ `createur`, statut de modération) |
| product_categories | `categories`, et `collections` |
| user_inventory / subscriptions | `droits` (sans fin = possédé ; daté = abonnement) |
| creator_profiles | `createurs` |
| admin_audit_logs | `journal` (chaîné, en ajout seul) |
