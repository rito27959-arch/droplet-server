// ============================================================================
// LA CONFIGURATION — tout vient de l'environnement, rien n'est dans le dépôt.
// ----------------------------------------------------------------------------
// Les identifiants des opérateurs vivent dans les variables du service
// (Railway), jamais dans le code ni dans l'app Flutter.
//
// ⚠️ PAR DÉFAUT, TOUT EST EN BAC À SABLE. Un service démarré sans réglage ne
// peut pas encaisser d'argent réel : il faut écrire `production` en toutes
// lettres, fournisseur par fournisseur.
// ============================================================================

const env = process.env;

function lire(nom, defaut) {
  const v = env[nom];
  return v === undefined || v === '' ? defaut : v;
}

/** La part des créateurs (en %), lue à chaque vente : un réglage changé
 *  dans Railway s'applique aux ventes suivantes, jamais aux passées. */
export function partCreateursPourcent() {
  const n = Number(lire('CREATEURS_PART_POURCENT', 70));
  return Number.isFinite(n) ? n : 70;
}

export function chargerConfig(surcharges = {}) {
  const c = {
    port: Number(lire('PORT', 8080)),
    baseDeDonnees: lire('DATABASE_URL', 'postgres://pay@localhost:54329/pay'),

    // L'adresse publique du service, pour les rappels des opérateurs.
    adressePublique: lire('ADRESSE_PUBLIQUE', ''),

    // Où sont posées les vidéos des guides Droplet Certified (stockage public).
    guidesBase: lire('GUIDES_BASE_URL', ''),

    // Fenêtre de validité d'une requête signée, en secondes.
    fenetreSignature: 300,

    // Droplet ID : qui signe les attestations « cet appareil appartient à ce
    // compte ». Clé publique Ed25519 brute en base64url.
    dropletId: {
      emetteur: lire('DROPLET_ID_EMETTEUR', 'https://id.dropletmesh.app'),
      clePublique: lire('DROPLET_ID_CLE_ATTESTATION', ''),
    },

    // L'administration : l'EMPREINTE SHA-256 (hex) du jeton, jamais le jeton.
    adminEmpreinte: lire('ADMIN_JETON_SHA256', '').toLowerCase(),

    // La clé qui signe les reçus de droits, pour que l'app les vérifie hors
    // ligne, comme les licences. Graine Ed25519 brute, base64url.
    cleRecus: lire('PAY_CLE_RECUS', ''),

    fournisseurs: {
      mtn: {
        environnement: lire('MTN_ENVIRONNEMENT', 'sandbox'),
        base: lire('MTN_BASE', 'https://sandbox.momodeveloper.mtn.com'),
        cleAbonnement: lire('MTN_CLE_ABONNEMENT_COLLECTION', ''),
        apiUser: lire('MTN_API_USER', ''),
        apiKey: lire('MTN_API_KEY', ''),
        // Le bac à sable MTN n'accepte que l'euro ; la production, la devise
        // du pays (XAF au Cameroun).
        devise: lire('MTN_DEVISE', lire('MTN_ENVIRONNEMENT', 'sandbox') === 'sandbox' ? 'EUR' : 'XAF'),
      },
      fapshi: {
        base: lire('FAPSHI_BASE', 'https://sandbox.fapshi.com/'),
        apiUser: lire('FAPSHI_USER', ''),
        apiKey: lire('FAPSHI_KEY', ''),
      },
      // Notch Pay : encaissement MoMo / Orange Money ET versements aux
      // créateurs. Le compte bancaire de réception se règle dans le tableau
      // de bord Notch Pay, pas ici.
      notchpay: {
        base: lire('NOTCHPAY_BASE', 'https://api.notchpay.co'),
        clePublique: lire('NOTCHPAY_CLE_PUBLIQUE', ''),
        clePrivee: lire('NOTCHPAY_CLE_PRIVEE', ''),
        secretWebhook: lire('NOTCHPAY_SECRET_WEBHOOK', ''),
      },
      orange: {
        // Vide tant que la spécification marchande d'Orange Money Cameroun
        // n'a pas été obtenue : voir docs/API-FOURNISSEURS.md.
        base: lire('ORANGE_BASE', ''),
      },
    },

    // Le relais SMS : encaisser sans API d'opérateur. Un téléphone Android
    // qui porte la puce de réception transmet les SMS de l'opérateur, signés
    // avec RELAIS_CLE. Tant que la clé, le numéro de réception et les noms
    // d'expéditeur ne sont pas réglés, l'opérateur concerné reste inactif.
    relais: {
      cle: lire('RELAIS_CLE', ''),
      // Au-delà, une recharge sans paiement reçu est close (le montant
      // réservé est libéré). Un paiement plus tardif part « à revoir ».
      expirationHeures: Number(lire('RELAIS_EXPIRATION_HEURES', 24)),
      mtn: {
        numero: lire('RECEPTION_MTN', ''),
        expediteurs: lire('RELAIS_EXPEDITEURS_MTN', '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean),
        // Vérifié à la main par le titulaire sur une puce MTN, le 3 décembre 2026.
        modeleUssd: lire('USSD_MODELE_MTN', '*126*1*1*{numero}*{montant}#'),
        titulaire: lire('RECEPTION_TITULAIRE_MTN', ''),
      },
      orange: {
        numero: lire('RECEPTION_ORANGE', ''),
        expediteurs: lire('RELAIS_EXPEDITEURS_ORANGE', '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean),
        // Vérifié à la main par le titulaire sur une puce Orange, le 3 décembre 2026.
        modeleUssd: lire('USSD_MODELE_ORANGE', '#150*1*1*{numero}*{montant}#'),
        titulaire: lire('RECEPTION_TITULAIRE_ORANGE', ''),
      },
    },

    // Combien de temps une recharge reste « en attente » avant d'être
    // signalée pour vérification humaine. Elle n'est JAMAIS déclarée échouée
    // sur un simple délai : l'argent peut être parti.
    delaiVerificationMinutes: Number(lire('DELAI_VERIFICATION_MINUTES', 60)),

    // Les créateurs du Store : leur part de chaque vente (en %), le seuil à
    // partir duquel on leur verse, et la cadence des versements (0 = à la
    // main, depuis l'administration).
    createurs: {
      part: Number(lire('CREATEURS_PART_POURCENT', 70)),
      minimumVersement: BigInt(lire('CREATEURS_VERSEMENT_MINIMUM', '1000')),
      cadenceHeures: Number(lire('CREATEURS_VERSEMENT_HEURES', 0)),
    },
  };
  return { ...c, ...surcharges };
}
