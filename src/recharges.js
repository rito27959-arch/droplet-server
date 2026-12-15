// ============================================================================
// LES RECHARGES — de l'argent Mobile Money vers des Droplet Credits (DC).
// ----------------------------------------------------------------------------
// Le parcours :
//
//   creee ──initier()──▶ en_attente ──statut()=reussie──▶ reussie  (+ DC)
//                          │                  └─────────▶ echouee
//                          └── trop long, ou réponse douteuse ──▶ a_verifier
//
// ⚠️ TROIS RÈGLES, QUI VALENT CHACUNE UNE PERTE D'ARGENT SI ON LES OUBLIE :
//
//   1. On ne crédite que sur la parole de l'OPÉRATEUR, relue par nous
//      (statut()), jamais sur celle de l'app, ni sur le corps d'un rappel.
//   2. Un délai dépassé n'est PAS un échec : l'argent peut être parti. La
//      recharge passe « à vérifier » et reste relue ; seul l'opérateur peut
//      dire « échouée ».
//   3. On crédite UNE fois : l'opération porte la référence `recharge:<id>`,
//      unique dans la base. Deux relectures simultanées, un rappel et la
//      réconciliation en même temps : une seule écriture passe.
// ============================================================================

import { createHash, randomUUID } from 'node:crypto';

import { lirePalier } from './catalogue.js';
import { enTransaction } from './db.js';
import { masquer, numeroLocal } from './fournisseurs/telephone.js';
import { journaliser } from './journal.js';
import { codePortefeuille, ErreurMetier, passerOperation } from './registre.js';

/** (payment_events.) Chaque réponse d'opérateur, gardée telle quelle. */
async function evenement(c, recharge, source, s) {
  await c.query(
    'insert into evenements_paiement (recharge, source, etat, montant, devise, message) values ($1, $2, $3, $4, $5, $6)',
    [recharge, source, s.etat ?? null, s.montant != null ? s.montant.toString() : null, s.devise ?? null, s.message ? String(s.message).slice(0, 200) : null],
  );
}

/** Empreinte d'un numéro local : on compare des numéros sans les garder en clair. */
export function empreinteNumero(local) {
  return createHash('sha256').update(`droplet-pay-numero:${local}`).digest('hex');
}

/**
 * `fournisseurs` est facultatif : quand il est donné et que la recharge passe
 * par le relais SMS, la réponse porte la marche à suivre (numéro de réception,
 * montant exact). Le numéro vient de la configuration du serveur, jamais de
 * l'app.
 */
export function exposerRecharge(r, fournisseurs = null) {
  const f = fournisseurs?.par(r.fournisseur);
  const ouverte = ['creee', 'en_attente', 'a_verifier'].includes(r.etat);
  return {
    id: r.id,
    palier: r.palier,
    montantXaf: r.montant_xaf.toString(),
    montantAPayer: (r.montant_a_payer ?? r.montant_xaf).toString(),
    credits: r.credits.toString(),
    operateurFournisseur: r.fournisseur,
    operateur: r.operateur ?? null,
    telephone: r.telephone_masque,
    etat: r.etat,
    message: r.message ?? null,
    creeLe: r.cree_le,
    instructions: f?.mode === 'sms' && ouverte
      ? {
        mode: 'ussd',
        operateur: f.operateur,
        montant: (r.montant_a_payer ?? r.montant_xaf).toString(),
        titulaire: f.titulaire,
        ussd: f.modeleUssd ? f.modeleUssd.replace('{numero}', f.numeroReception).replace('{montant}', (r.montant_a_payer ?? r.montant_xaf).toString()) : null,
      }
      : null,
  };
}

/**
 * Le crédit d'une recharge : UNE opération, référence `recharge:<id>`.
 * Rejoué (relecture, rappel, SMS en double), il ne crédite pas deux fois.
 */
export async function crediterRecharge(c, r, details = {}) {
  const op = await passerOperation(c, {
    nature: 'recharge',
    reference: `recharge:${r.id}`,
    details: { recharge: r.id, fournisseur: r.fournisseur, montantXaf: r.montant_xaf.toString(), devise: r.devise, ...details },
    lignes: [
      { code: `compensation:${r.fournisseur}`, nature: 'compensation', montant: -r.credits },
      { code: codePortefeuille(r.compte), nature: 'portefeuille', compte: r.compte, montant: r.credits },
    ],
  });
  const u = await c.query(
    `update recharges set etat = 'reussie', message = null, maj_le = now() where id = $1 and etat <> 'reussie' returning *`,
    [r.id],
  );
  if (!op.deja) await journaliser(c, 'systeme', 'recharge.reussie', { recharge: r.id, credits: r.credits, operation: op.id, ...details });
  return { recharge: u.rows[0] ?? { ...r, etat: 'reussie' }, operation: op.id, deja: op.deja };
}

export async function creerRecharge(pool, fournisseurs, { compte, palier, operateur, telephone }) {
  const p = await lirePalier(pool, String(palier ?? ''));
  if (!p) throw new ErreurMetier('palier_inconnu');
  const local = numeroLocal(telephone);
  if (!local) throw new ErreurMetier('telephone_invalide');
  const f = fournisseurs.pour(operateur);
  if (!f) throw new ErreurMetier('operateur_indisponible', 503);
  if (f.minimum && p.montantXaf < f.minimum) throw new ErreurMetier('montant_sous_minimum');

  const id = randomUUID();
  if (f.mode === 'sms') return creerRechargeSms(pool, f, { id, compte, palier, p, local, operateur });
  // MTN prend NOTRE identifiant comme référence (X-Reference-Id) : on la
  // connaît avant même l'appel, et on peut relire le statut même si la
  // réponse s'est perdue en route.
  const refAvance = f.nom === 'mtn' ? id : null;

  const r = await enTransaction(pool, async (c) => {
    const ins = await c.query(
      `insert into recharges (id, compte, palier, montant_xaf, credits, fournisseur, devise, telephone_masque, ref_fournisseur, etat)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'creee') returning *`,
      [id, compte, palier, p.montantXaf.toString(), p.credits.toString(), f.nom, f.devise, masquer(local), refAvance],
    );
    await journaliser(c, compte, 'recharge.creee', { recharge: id, palier, fournisseur: f.nom });
    return ins.rows[0];
  });

  let maj;
  try {
    const { refFournisseur } = await f.initier({ reference: id, montant: p.montantXaf, telephone: local, description: 'Droplet Credits', operateur });
    maj = { etat: 'en_attente', ref: refFournisseur, message: null };
  } catch (e) {
    // Réponse explicite de l'opérateur (« numéro invalide ») : rien n'est
    // parti. Coupure réseau : on ne sait pas — à vérifier, si l'on peut.
    // Seul un refus 4xx est un « non » certain. Un 5xx peut cacher une
    // demande partie quand même.
    const explicite = /\b4\d\d\b/.test(e.message ?? '');
    maj = explicite
      ? { etat: 'echouee', ref: refAvance, message: String(e.message ?? 'erreur').slice(0, 200) }
      : { etat: 'a_verifier', ref: refAvance, message: 'réponse de l’opérateur perdue' };
  }

  return enTransaction(pool, async (c) => {
    const u = await c.query(
      `update recharges set etat = $2, ref_fournisseur = coalesce($3, ref_fournisseur), message = $4, maj_le = now()
        where id = $1 and etat = 'creee' returning *`,
      [id, maj.etat, maj.ref, maj.message],
    );
    await evenement(c, id, 'initiation', { etat: maj.etat, message: maj.message });
    await journaliser(c, compte, `recharge.${maj.etat}`, { recharge: id });
    return exposerRecharge(u.rows[0] ?? r);
  });
}

/**
 * Recharge par relais SMS : rien n'est demandé à l'opérateur. On réserve un
 * montant à payer qui n'appartient qu'à cette recharge parmi celles ouvertes
 * au même fournisseur : le palier lui-même si personne d'autre ne l'attend,
 * sinon le palier + 1 à 99 F. C'est ce montant exact qui permet de rapprocher
 * un SMS « vous avez reçu » même quand il ne cite pas le numéro du payeur.
 */
async function creerRechargeSms(pool, f, { id, compte, palier, p, local, operateur }) {
  const fournisseurs = { par: () => f };
  const r = await enTransaction(pool, async (c) => {
    // Un seul choix de montant à la fois par fournisseur.
    await c.query('select pg_advisory_xact_lock(hashtext($1))', [`sms:${f.nom}`]);
    // Une seule recharge SMS ouverte par numéro de payeur : sinon deux
    // paiements identiques du même numéro seraient indiscernables.
    const ouverte = await c.query(
      `select * from recharges where fournisseur = $1 and compte = $2 and telephone_empreinte = $3
        and etat in ('creee', 'en_attente', 'a_verifier') and cree_le > now() - interval '24 hours' order by cree_le desc limit 1`,
      [f.nom, compte, empreinteNumero(local)],
    );
    if (ouverte.rowCount) {
      if (ouverte.rows[0].palier === palier) return { ...ouverte.rows[0], _reprise: true };
      throw new ErreurMetier('recharge_deja_ouverte', 409);
    }
    const pris = await c.query(
      `select montant_a_payer from recharges where fournisseur = $1 and etat in ('creee', 'en_attente', 'a_verifier')
        and cree_le > now() - interval '24 hours' and montant_a_payer between $2 and $2 + 99`,
      [f.nom, p.montantXaf.toString()],
    );
    const occupes = new Set(pris.rows.map((x) => x.montant_a_payer));
    let montant = null;
    for (let d = 0n; d <= 99n; d++) if (!occupes.has(p.montantXaf + d)) { montant = p.montantXaf + d; break; }
    if (montant === null) throw new ErreurMetier('trop_de_recharges_en_cours', 503);
    const ins = await c.query(
      `insert into recharges (id, compte, palier, montant_xaf, credits, fournisseur, devise, telephone_masque, telephone_empreinte,
                              ref_fournisseur, etat, operateur, montant_a_payer, message)
       values ($1::uuid, $2, $3, $4, $5, $6, 'XAF', $7, $8, $1::text, 'en_attente', $9, $10, 'en attente du SMS de l’opérateur') returning *`,
      // Les quelques francs ajoutés pour distinguer ce paiement sont crédités
      // aussi : 1 DC par franc, comme tous les packs. Le client ne perd rien.
      [id, compte, palier, montant.toString(), (p.credits + (montant - p.montantXaf)).toString(), f.nom, masquer(local), empreinteNumero(local), operateur, montant.toString()],
    );
    await evenement(c, id, 'initiation', { etat: 'en_attente', montant, devise: 'XAF', message: 'relais SMS' });
    await journaliser(c, compte, 'recharge.creee', { recharge: id, palier, fournisseur: f.nom, montantAPayer: montant });
    return ins.rows[0];
  });
  return exposerRecharge(r, fournisseurs);
}

/**
 * Relit une recharge chez l'opérateur et en tire les conséquences.
 * Sans effet sur une recharge déjà terminée.
 */
export async function actualiserRecharge(pool, fournisseurs, id, { delaiVerificationMinutes = 60, source = 'statut' } = {}) {
  const lue = await pool.query('select * from recharges where id = $1', [id]);
  const r = lue.rows[0];
  if (!r) throw new ErreurMetier('recharge_inconnue', 404);
  if (r.etat === 'reussie' || r.etat === 'echouee' || !r.ref_fournisseur) return exposerRecharge(r);

  const f = fournisseurs.par(r.fournisseur);
  // Relais SMS : il n'y a rien à relire chez l'opérateur ; c'est l'arrivée du
  // SMS qui crédite (relais.js), et l'expiration qui clôt.
  if (f?.mode === 'sms') return exposerRecharge(r, fournisseurs);
  let s;
  try {
    s = await f.statut(r.ref_fournisseur, r.id);
  } catch (e) {
    s = { etat: 'inconnu', message: String(e.message).slice(0, 200) };
  }
  await evenement(pool, r.id, source, s);

  if (s.etat === 'reussie') {
    // Le montant et la devise relus chez l'opérateur doivent être ceux que
    // nous avons demandés. Sinon, on ne crédite rien et un humain regarde.
    const montantFaux = s.montant !== null && s.montant !== undefined && s.montant !== r.montant_xaf;
    const deviseFausse = s.devise && s.devise !== r.devise;
    if (montantFaux || deviseFausse) {
      return marquer(pool, r, 'a_verifier', `montant ou devise inattendus (${s.montant} ${s.devise})`);
    }
    return enTransaction(pool, async (c) => exposerRecharge((await crediterRecharge(c, r)).recharge));
  }

  if (s.etat === 'echouee') return marquer(pool, r, 'echouee', s.message);

  const age = (Date.now() - new Date(r.cree_le).getTime()) / 60000;
  if (r.etat === 'en_attente' && (s.etat === 'inconnu' || age > delaiVerificationMinutes)) {
    return marquer(pool, r, 'a_verifier', s.message ?? 'toujours en attente');
  }
  return exposerRecharge(r);
}

async function marquer(pool, r, etat, message) {
  return enTransaction(pool, async (c) => {
    const u = await c.query(
      `update recharges set etat = $2, message = $3, maj_le = now()
        where id = $1 and etat in ('creee', 'en_attente', 'a_verifier') returning *`,
      [r.id, etat, message ? String(message).slice(0, 200) : null],
    );
    if (u.rowCount && etat !== r.etat) await journaliser(c, 'systeme', `recharge.${etat}`, { recharge: r.id });
    return exposerRecharge(u.rows[0] ?? r);
  });
}

/** La réconciliation : relit tout ce qui n'est pas terminé. */
export async function reconcilier(pool, fournisseurs, options = {}) {
  const r = await pool.query(
    `select id from recharges
      where etat in ('en_attente', 'a_verifier') and ref_fournisseur is not null
        and maj_le < now() - interval '10 seconds'
      order by maj_le limit 50`,
  );
  const resultats = [];
  for (const { id } of r.rows) resultats.push(await actualiserRecharge(pool, fournisseurs, id, options));
  return resultats;
}
