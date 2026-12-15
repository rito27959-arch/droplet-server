import { chargerConfig } from './config.js';
import { migrer, ouvrir } from './db.js';
import { creerFournisseurs } from './fournisseurs/index.js';
import { clePriveeDepuisGraine } from './jetons.js';
import { reconcilier } from './recharges.js';
import { expirerRechargesSms } from './relais.js';
import { renouveler } from './renouvellement.js';
import { verifierRegistre } from './registre.js';
import { purgerNonces } from './signature.js';
import { creerApp } from './app.js';
import { actualiserVersements, clientVersements, verserCreateurs } from './versements.js';

const config = chargerConfig();
const pool = ouvrir(config.baseDeDonnees);
await migrer(pool);

const fournisseurs = creerFournisseurs(config);
const clePriveeRecus = config.cleRecus ? clePriveeDepuisGraine(config.cleRecus) : null;

for (const f of Object.values(fournisseurs.tous)) {
  console.log(`[pay] ${f.nom} : ${f.disponible ? 'actif' : `inactif (${f.raison})`}`);
}
if (!clePriveeRecus) console.warn('[pay] PAY_CLE_RECUS absente : les droits seront rendus sans reçu signé');
if (!config.dropletId.clePublique) console.warn('[pay] DROPLET_ID_CLE_ATTESTATION absente : aucun appareil ne peut s’enregistrer');

const versements = clientVersements(config.fournisseurs.notchpay);
console.log(`[pay] versements aux créateurs : ${versements.disponible ? 'actifs (Notch Pay)' : 'inactifs (NOTCHPAY_CLE_PRIVEE absente)'}`);

creerApp({ pool, config, fournisseurs, clePriveeRecus, versements }).listen(config.port, () => console.log(`[pay] écoute sur ${config.port}`));

// La réconciliation : toutes les 30 s, relire ce qui attend encore.
setInterval(() => {
  reconcilier(pool, fournisseurs, config).catch((e) => console.error('[pay] réconciliation', e.message));
}, 30_000);

// Une fois par heure : purge des nonces, et contrôle d'intégrité du registre.
setInterval(async () => {
  try {
    await purgerNonces(pool, config.fenetreSignature);
    const anomalies = await verifierRegistre(pool);
    if (anomalies.length) console.error('[pay] ANOMALIES DU REGISTRE', JSON.stringify(anomalies, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
  } catch (e) {
    console.error('[pay] contrôle', e.message);
  }
}, 3_600_000);

// Toutes les 10 min : renouvellements automatiques depuis le solde DC, et
// clôture des recharges SMS restées sans paiement.
setInterval(async () => {
  try {
    const faits = await renouveler(pool, { clePrivee: clePriveeRecus });
    if (faits.length) console.log(`[pay] renouvellements : ${faits.length}`);
    await expirerRechargesSms(pool, config);
  } catch (e) {
    console.error('[pay] renouvellement', e.message);
  }
}, 600_000);

// Les versements aux créateurs : relire ceux en cours toutes les 10 min, et
// verser ce qui est dû à la cadence réglée (CREATEURS_VERSEMENT_HEURES ;
// 0 = seulement depuis l'administration).
setInterval(() => {
  actualiserVersements(pool, versements).catch((e) => console.error('[pay] versements (relecture)', e.message));
}, 600_000);
if (config.createurs.cadenceHeures > 0 && versements.disponible) {
  setInterval(() => {
    verserCreateurs(pool, versements, { minimum: config.createurs.minimumVersement })
      .then((faits) => faits.length && console.log(`[pay] versements : ${faits.length}`))
      .catch((e) => console.error('[pay] versements', e.message));
  }, config.createurs.cadenceHeures * 3_600_000);
}
