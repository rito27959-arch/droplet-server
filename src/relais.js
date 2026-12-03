// ============================================================================
// LE RELAIS SMS — du SMS de l'opérateur au crédit de DC, sans API.
// ----------------------------------------------------------------------------
//   POST /relais/v1/sms        appelé par le téléphone relais, signé HMAC
//
// Le téléphone relais porte la puce du numéro de réception. Il ne transmet
// que les SMS des expéditeurs officiels réglés dans l'app relais ; le
// serveur refait ce contrôle et n'enregistre rien d'autre (aucun SMS
// personnel n'est gardé).
//
// ⚠️ CE QUI EMPÊCHE DE CRÉDITER SUR UN FAUX SMS, dans l'ordre :
//   1. La signature HMAC du relais (RELAIS_CLE) et un nonce à usage unique :
//      personne d'autre que le téléphone relais ne peut déposer un SMS.
//   2. L'expéditeur doit être un nom officiel de l'opérateur. Les escrocs
//      envoient leurs faux « vous avez reçu » depuis des numéros ordinaires.
//   3. L'identifiant de transaction ne sert qu'une fois.
//   4. Le montant doit correspondre à une recharge : le montant exact réservé
//      pour elle (et le numéro du payeur, s'il est cité).
//   5. Le nouveau solde cité doit suivre le précédent. Un écart ne bloque pas
//      (un SMS manqué en produit aussi), mais il est noté, et un compte qui
//      cumule deux écarts en 7 jours n'est plus crédité automatiquement.
// Rien de tout cela n'attend un humain. Seuls restent « à revoir » les SMS
// illisibles et les paiements qu'aucune recharge ni aucun numéro connu
// n'explique. Et les DC ne se retirent pas en argent : un fraudeur ne
// pourrait obtenir que des articles, jamais de l'argent.
// ============================================================================

import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

import { enTransaction } from './db.js';
import { masquer } from './fournisseurs/telephone.js';
import { journaliser } from './journal.js';
import { crediterRecharge, empreinteNumero, exposerRecharge } from './recharges.js';
import { ErreurMetier } from './registre.js';
import { lireSms, normaliser } from './sms.js';

const FENETRE_S = 300;

/** Ce que signe l'app relais. */
export function texteRelais(ts, nonce, corps) {
  return `${ts}\n${nonce}\n${createHash('sha256').update(corps).digest('hex')}`;
}

export function signerRelais(cle, ts, nonce, corps) {
  return createHmac('sha256', cle).update(texteRelais(ts, nonce, corps)).digest('base64url');
}

async function verifierSignature(c, cleEnv, entetes, corps) {
  // La clé du téléphone appairé (X-Relais-Id), ou à défaut RELAIS_CLE.
  const id = String(entetes['x-relais-id'] ?? '');
  let cle = cleEnv;
  if (id) {
    const a = (await c.query('select cle from relais_appareils where id = $1 and revoque_le is null', [id])).rows[0];
    if (!a) throw new ErreurMetier('relais_inconnu', 401);
    cle = a.cle;
  }
  if (!cle) throw new ErreurMetier('relais_non_configure', 503);
  const ts = String(entetes['x-relais-ts'] ?? '');
  const nonce = String(entetes['x-relais-nonce'] ?? '');
  const sig = String(entetes['x-relais-sig'] ?? '');
  if (!/^\d{10}$/.test(ts) || !/^[A-Za-z0-9_-]{16,64}$/.test(nonce) || !sig) throw new ErreurMetier('signature_relais_absente', 401);
  if (Math.abs(Date.now() / 1000 - Number(ts)) > FENETRE_S) throw new ErreurMetier('horodatage_relais', 401);
  const attendue = Buffer.from(signerRelais(cle, ts, nonce, corps));
  const recue = Buffer.from(sig);
  if (attendue.length !== recue.length || !timingSafeEqual(attendue, recue)) throw new ErreurMetier('signature_relais_invalide', 401);
  const n = await c.query('insert into nonces (nonce) values ($1) on conflict do nothing', [`relais:${nonce}`]);
  if (!n.rowCount) throw new ErreurMetier('nonce_rejoue', 401);
  if (id) await c.query('update relais_appareils set vu_le = now() where id = $1', [id]);
}

/**
 * Appaire un téléphone relais : rend un code à coller dans l'app relais, qui
 * contient l'adresse du serveur, l'identifiant et la clé. Montré une seule fois.
 */
export async function appairerRelais(pool, { adresse, nom = 'relais' }) {
  const id = `rl_${randomBytes(6).toString('hex')}`;
  const cle = randomBytes(32).toString('base64url');
  await enTransaction(pool, async (c) => {
    await c.query('insert into relais_appareils (id, cle, nom) values ($1, $2, $3)', [id, cle, String(nom).slice(0, 40)]);
    await journaliser(c, 'admin', 'relais.appaire', { id, nom });
  });
  const code = Buffer.from(JSON.stringify({ v: 1, u: adresse, i: id, k: cle })).toString('base64url');
  return { id, code };
}

export async function listerRelais(pool) {
  const r = await pool.query(
    `select id, nom, cree_le, vu_le, revoque_le,
            (select max(recu_serveur_le) from sms_recus) as dernier_sms
       from relais_appareils order by cree_le desc`,
  );
  return r.rows;
}

export async function revoquerRelais(pool, id) {
  return enTransaction(pool, async (c) => {
    const u = await c.query('update relais_appareils set revoque_le = now() where id = $1 and revoque_le is null returning id', [id]);
    if (!u.rowCount) throw new ErreurMetier('relais_inconnu', 404);
    await journaliser(c, 'admin', 'relais.revoque', { id });
    return { ok: true };
  });
}

function operateurDe(expediteur, relais) {
  const e = normaliser(expediteur);
  for (const op of ['mtn', 'orange']) if (relais[op].expediteurs.includes(e)) return op;
  return null;
}

/**
 * Reçoit un SMS transmis par le relais. Rend ce qui en a été fait — le
 * relais l'affiche, et ne renvoie pas un SMS déjà accepté.
 */
export async function recevoirSms(pool, config, fournisseurs, { entetes, corps }) {
  let b;
  try { b = JSON.parse(corps || '{}'); } catch { throw new ErreurMetier('json_invalide'); }
  return enTransaction(pool, async (c) => {
    await verifierSignature(c, config.relais.cle, entetes, corps);

    const expediteur = String(b.expediteur ?? '').slice(0, 40);
    const texte = String(b.corps ?? '').slice(0, 1200);
    const recuLe = new Date(Number(b.recuLe));
    if (!texte || Number.isNaN(recuLe.getTime())) throw new ErreurMetier('sms_invalide');
    if (recuLe.getTime() > Date.now() + 120_000) throw new ErreurMetier('sms_du_futur');

    const operateur = operateurDe(expediteur, config.relais);
    // Un expéditeur inconnu n'est pas enregistré : ce n'est pas un SMS
    // d'opérateur, et il peut être personnel.
    if (!operateur) return { etat: 'ignore', motif: 'expediteur_inconnu' };

    const empreinte = createHash('sha256').update(`${operateur}\n${normaliser(expediteur)}\n${texte}\n${recuLe.toISOString()}`).digest('hex');
    const deja = await c.query('select id, etat, motif from sms_recus where empreinte = $1', [empreinte]);
    if (deja.rowCount) return { etat: deja.rows[0].etat, motif: deja.rows[0].motif, id: Number(deja.rows[0].id), deja: true };

    // Tout ce qui touche ce numéro de réception passe l'un après l'autre :
    // c'est ce qui rend le contrôle du solde fiable.
    await c.query('select pg_advisory_xact_lock(hashtext($1))', [`relais:${operateur}`]);

    const f = fournisseurs.par(`sms_${operateur}`);
    const lu = lireSms(texte, { exclus: [f?.numeroReception].filter(Boolean) });
    let etat = 'a_revoir';
    let motif = null;
    let recharge = null;

    // L'identifiant de transaction ne sert qu'une fois.
    if (lu.idTransaction) {
      const vu = await c.query('select 1 from sms_recus where operateur = $1 and id_transaction = $2', [operateur, lu.idTransaction]);
      if (vu.rowCount) {
        etat = 'rejete'; motif = 'transaction_deja_vue';
      }
    }

    // Le solde : il doit suivre exactement le précédent. C'est un SIGNAL, pas
    // un verrou : un SMS manqué pendant une coupure du relais rend aussi le
    // solde « incohérent ». Un crédit incohérent passe, mais il est marqué, et
    // un compte qui en accumule n'est plus crédité seul (voir plus bas).
    let suspect = false;
    if (etat !== 'rejete' && lu.soldeApres !== null && lu.montant !== null && lu.sens === 'credit') {
      const prec = await c.query(
        // Seuls les SMS déjà reconnus servent de référence : un SMS rejeté ne
        // doit pas pouvoir déplacer le solde attendu.
        `select solde_apres from sms_recus where operateur = $1 and solde_apres is not null and recu_le <= $2
            and etat in ('apparie', 'ignore') order by recu_le desc, id desc limit 1`,
        [operateur, recuLe],
      );
      if (prec.rowCount && prec.rows[0].solde_apres + lu.montant !== lu.soldeApres) suspect = true;
    }

    if (etat === 'rejete') {
      // rien de plus
    } else if (lu.sens !== 'credit') {
      etat = 'ignore'; motif = lu.sens === 'debit' ? 'sortie' : 'pas_un_paiement';
    } else if (lu.montant === null) {
      motif = 'montant_illisible';
    } else {
      const choix = await choisirRecharge(c, operateur, lu, recuLe);
      if (choix.recharge && suspect && await tropDeSuspects(c, choix.recharge.compte)) {
        motif = 'suspects_repetes';
      } else if (choix.recharge) {
        const cr = await crediterRecharge(c, choix.recharge, { sms: true, idTransaction: lu.idTransaction, controle: suspect ? 'solde_incoherent' : 'ok', rapprochement: choix.comment });
        recharge = cr.recharge;
        etat = 'apparie';
        motif = suspect ? 'solde_incoherent' : choix.comment === 'montant_et_numero' || choix.comment === 'montant' ? null : choix.comment;
      } else {
        motif = 'aucune_recharge';
      }
    }

    const ins = await c.query(
      `insert into sms_recus (empreinte, operateur, expediteur, corps, recu_le, sens, montant, numero_empreinte, numero_masque,
                              id_transaction, solde_apres, etat, motif, recharge, traite_par)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'relais') returning id`,
      [empreinte, operateur, normaliser(expediteur), texte, recuLe, lu.sens, lu.montant?.toString() ?? null,
        lu.numero ? empreinteNumero(lu.numero) : null, lu.numero ? masquer(lu.numero) : null,
        etat === 'rejete' ? null : lu.idTransaction, lu.soldeApres?.toString() ?? null, etat, motif, recharge?.id ?? null],
    );
    await journaliser(c, 'relais', `sms.${etat}`, { sms: Number(ins.rows[0].id), operateur, motif, recharge: recharge?.id ?? null });
    return { etat, motif, id: Number(ins.rows[0].id), recharge: recharge ? exposerRecharge(recharge) : null };
  });
}

/**
 * À quelle recharge appartient ce paiement ? Dans l'ordre :
 *   1. une seule recharge ouverte du montant exact (et du numéro, s'il est cité) ;
 *   2. le montant exact seul : le client a payé depuis son autre puce ;
 *   3. une recharge du même numéro close faute de paiement depuis moins de 48 h
 *      (le client a payé en retard) : elle est rouverte et créditée ;
 *   4. un paiement libre d'un numéro qui n'a servi qu'à UN compte : ce compte
 *      reçoit autant de DC que de francs (1 DC = 1 F, comme tous les packs).
 */
async function choisirRecharge(c, operateur, lu, recuLe) {
  const fournisseur = `sms_${operateur}`;
  const ouvertes = (await c.query(
    `select * from recharges where fournisseur = $1 and etat in ('en_attente', 'a_verifier')
      and montant_a_payer = $2 and cree_le <= $3::timestamptz + interval '2 minutes'
      order by cree_le for update`,
    [fournisseur, lu.montant.toString(), recuLe],
  )).rows;
  const e = lu.numero ? empreinteNumero(lu.numero) : null;
  if (e) {
    const meme = ouvertes.filter((r) => r.telephone_empreinte === e);
    if (meme.length) return { recharge: meme[0], comment: 'montant_et_numero' };
  }
  if (ouvertes.length) return { recharge: ouvertes[0], comment: e ? 'autre_numero' : 'montant' };
  if (!e) return { recharge: null };

  const tardive = (await c.query(
    `select * from recharges where fournisseur = $1 and etat = 'echouee' and telephone_empreinte = $2
       and montant_a_payer = $3 and cree_le > $4::timestamptz - interval '48 hours' order by cree_le desc limit 1 for update`,
    [fournisseur, e, lu.montant.toString(), recuLe],
  )).rows[0];
  if (tardive) return { recharge: tardive, comment: 'paiement_tardif' };

  const comptes = (await c.query(
    `select distinct compte from recharges where telephone_empreinte = $1 and cree_le > now() - interval '90 days'`,
    [e],
  )).rows;
  if (comptes.length !== 1) return { recharge: null };
  const id = randomUUID();
  const libre = (await c.query(
    `insert into recharges (id, compte, palier, montant_xaf, credits, fournisseur, devise, telephone_masque, telephone_empreinte,
                            ref_fournisseur, etat, operateur, montant_a_payer, message)
     values ($1::uuid, $2, 'libre', $3, $3, $4, 'XAF', $5, $6, $1::text, 'en_attente', $7, $3, 'paiement sans recharge préalable') returning *`,
    [id, comptes[0].compte, lu.montant.toString(), fournisseur, masquer(lu.numero), e, operateur],
  )).rows[0];
  return { recharge: libre, comment: 'paiement_libre' };
}

/** Plus de deux crédits au solde incohérent en 7 jours : on ne crédite plus seul. */
async function tropDeSuspects(c, compte) {
  const r = await c.query(
    `select count(*)::int as n from sms_recus s join recharges r on r.id = s.recharge
      where r.compte = $1 and s.motif = 'solde_incoherent' and s.etat = 'apparie' and s.recu_le > now() - interval '7 days'`,
    [compte],
  );
  return r.rows[0].n >= 2;
}

/** Clôt les recharges SMS restées sans paiement : le montant réservé est libéré. */
export async function expirerRechargesSms(pool, config) {
  const r = await pool.query(
    `update recharges set etat = 'echouee', message = 'aucun paiement reçu', maj_le = now()
      where fournisseur like 'sms\\_%' and etat in ('creee', 'en_attente', 'a_verifier')
        and cree_le < now() - ($1 || ' hours')::interval returning id`,
    [String(config.relais.expirationHeures)],
  );
  return r.rowCount;
}

// ── Administration ─────────────────────────────────────────────────────────

export async function listerSms(pool, { etat = 'a_revoir', limite = 100 } = {}) {
  const r = await pool.query(
    `select id, operateur, expediteur, corps, recu_le, sens, montant, numero_masque, id_transaction, solde_apres, etat, motif, recharge
       from sms_recus where ($1 = 'tous' or etat = $1) order by recu_le desc limit $2`,
    [etat, Math.min(Number(limite) || 100, 500)],
  );
  return r.rows;
}

/** Un humain rattache un SMS à une recharge : crédit, une seule fois. */
export async function apparierSms(pool, { sms, recharge, acteur = 'admin' }) {
  return enTransaction(pool, async (c) => {
    const s = (await c.query('select * from sms_recus where id = $1 for update', [sms])).rows[0];
    if (!s) throw new ErreurMetier('sms_inconnu', 404);
    if (s.etat === 'apparie') throw new ErreurMetier('sms_deja_apparie', 409);
    if (s.sens !== 'credit' || s.montant === null) throw new ErreurMetier('sms_pas_un_paiement', 422);
    const r = (await c.query('select * from recharges where id = $1 for update', [recharge])).rows[0];
    if (!r) throw new ErreurMetier('recharge_inconnue', 404);
    if (r.etat === 'reussie') throw new ErreurMetier('recharge_deja_creditee', 409);
    if (r.fournisseur !== `sms_${s.operateur}`) throw new ErreurMetier('operateur_different', 422);
    // Le client doit avoir payé au moins le montant du palier.
    if (s.montant < r.montant_xaf) throw new ErreurMetier('montant_insuffisant', 422);
    const cr = await crediterRecharge(c, r, { sms: true, idTransaction: s.id_transaction, manuel: acteur });
    await c.query("update sms_recus set etat = 'apparie', motif = null, recharge = $2, traite_par = $3 where id = $1", [sms, r.id, acteur]);
    await journaliser(c, acteur, 'sms.apparie_manuellement', { sms, recharge: r.id });
    return exposerRecharge(cr.recharge);
  });
}

/**
 * Un humain confirme un SMS authentique qui ne correspond à aucune recharge
 * (premier solde, virement personnel) : il devient une référence de solde.
 */
export async function confirmerSms(pool, { sms, acteur = 'admin' }) {
  return enTransaction(pool, async (c) => {
    const u = await c.query(
      "update sms_recus set etat = 'ignore', motif = 'confirme_par_admin', traite_par = $2 where id = $1 and etat = 'a_revoir' returning id",
      [sms, acteur],
    );
    if (!u.rowCount) throw new ErreurMetier('sms_inconnu_ou_traite', 404);
    await journaliser(c, acteur, 'sms.confirme', { sms });
    return { ok: true };
  });
}

export async function rejeterSms(pool, { sms, motif, acteur = 'admin' }) {
  return enTransaction(pool, async (c) => {
    const u = await c.query("update sms_recus set etat = 'rejete', motif = $2, traite_par = $3 where id = $1 and etat <> 'apparie' returning id", [sms, String(motif ?? 'rejete').slice(0, 100), acteur]);
    if (!u.rowCount) throw new ErreurMetier('sms_inconnu_ou_apparie', 404);
    await journaliser(c, acteur, 'sms.rejete', { sms, motif });
    return { ok: true };
  });
}
