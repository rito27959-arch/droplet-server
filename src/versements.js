// ============================================================================
// LES VERSEMENTS AUX CRÉATEURS — leur part des ventes, sur leur MoMo ou Orange
// Money, par Notch Pay. Droplet ne garde jamais leur argent plus longtemps que
// le seuil de versement.
// ----------------------------------------------------------------------------
// 1. À chaque vente d'un article de créateur, sa part va sur son compte du
//    registre `createur:<id>` (achats.js).
// 2. `verserCreateurs` : pour chaque créateur actif, avec un numéro de
//    versement et au moins le minimum, une opération `versement` sort la
//    somme du registre (vers `versements_sortants`), puis Notch Pay l'envoie
//    (POST /transfers). Un seul versement en cours par créateur (index unique).
// 3. Le résultat arrive par le webhook signé de Notch Pay, ou par
//    `actualiserVersement` (GET /transfers/{reference}). Un échec remet la
//    somme sur le compte du créateur (opération `versement_annule`).
//
// Endpoints relevés dans la documentation (send-money/transfers.md) :
//   POST /recipients { channel|type: 'cm.mtn'|'cm.orange', name, phone, account_number }
//   POST /transfers  { recipient, amount, currency: 'XAF', description }
//   GET  /transfers/{reference}
//   statuts : pending | sent | processing | complete | failed | reversed
// En-têtes `Authorization: <clé publique>` et `X-Grant: <clé privée>`.
// L'adresse IP du serveur doit être autorisée dans le tableau de bord Notch
// Pay pour les versements par API.
// ⚠️ La documentation donne deux noms pour le canal d'un destinataire
// (`channel` dans un exemple, `type` dans l'autre) : les deux sont envoyés.
// ============================================================================

import { randomUUID } from 'node:crypto';

import { codeCreateur } from './achats.js';
import { enTransaction } from './db.js';
import { journaliser } from './journal.js';
import { passerOperation } from './registre.js';

const SORTANTS = { code: 'versements_sortants', nature: 'compensation' };

export function clientVersements(cfg, { fetch: f = fetch } = {}) {
  const base = (cfg?.base || 'https://api.notchpay.co').replace(/\/$/, '');
  const disponible = Boolean(cfg?.clePublique && cfg?.clePrivee);
  const entetes = () => ({ 'Content-Type': 'application/json', Accept: 'application/json', Authorization: cfg.clePublique, 'X-Grant': cfg.clePrivee });
  const lire = (rep) => rep.json().catch(() => ({}));
  return {
    disponible,
    async creerDestinataire({ nom, canal, telephone }) {
      const rep = await f(`${base}/recipients`, {
        method: 'POST',
        headers: entetes(),
        body: JSON.stringify({ channel: canal, type: canal, name: nom, phone: telephone, account_number: telephone }),
      });
      const d = await lire(rep);
      const id = d?.recipient?.id ?? d?.data?.recipient?.id ?? d?.data?.id ?? d?.id;
      if (!rep.ok || !id) throw new Error(`notchpay recipients ${rep.status} ${d?.message ?? ''}`.trim());
      return String(id);
    },
    async transferer({ destinataire, montant, description }) {
      const rep = await f(`${base}/transfers`, {
        method: 'POST',
        headers: entetes(),
        body: JSON.stringify({ recipient: destinataire, amount: Number(montant), currency: 'XAF', description }),
      });
      const d = await lire(rep);
      const ref = d?.transfer?.reference;
      if (!rep.ok || !ref) throw Object.assign(new Error(`notchpay transfers ${rep.status}`), { refus: rep.status >= 400 && rep.status < 500, detail: d?.message });
      return { reference: String(ref), statut: String(d.transfer.status || 'pending') };
    },
    async statut(reference) {
      const rep = await f(`${base}/transfers/${encodeURIComponent(reference)}`, { headers: entetes() });
      if (!rep.ok) return null;
      const d = await lire(rep);
      return String(d?.transfer?.status || '');
    },
  };
}

/** Le statut Notch Pay d'un transfert, traduit. */
export function etatDeStatut(s) {
  const v = String(s || '').toLowerCase();
  if (v === 'complete') return 'reussi';
  if (v === 'failed' || v === 'reversed') return 'echoue';
  return 'en_cours';
}

/**
 * Verse ce qui est dû. Rend la liste des versements lancés (ou refusés).
 * Chaque créateur est traité seul : un échec n'empêche pas les autres.
 */
export async function verserCreateurs(pool, client, { minimum = 1000n } = {}) {
  if (!client.disponible) return [];
  const dus = await pool.query(
    `select cr.id, cr.nom_public, cr.canal_versement, cr.telephone_versement, cr.destinataire_notchpay, r.solde
       from createurs cr join comptes_registre r on r.code = 'createur:' || cr.id
      where cr.statut = 'actif' and cr.canal_versement is not null and cr.telephone_versement is not null
        and r.solde >= $1
        and not exists (select 1 from versements v where v.createur = cr.id and v.etat = 'en_cours')`,
    [minimum.toString()],
  );
  const faits = [];
  for (const cr of dus.rows) {
    faits.push(await verserUn(pool, client, cr).catch((e) => ({ createur: cr.id, erreur: e.message })));
  }
  return faits;
}

async function verserUn(pool, client, cr) {
  // Le destinataire Notch Pay se crée une fois, puis se réutilise.
  let destinataire = cr.destinataire_notchpay;
  if (!destinataire) {
    destinataire = await client.creerDestinataire({ nom: cr.nom_public, canal: cr.canal_versement, telephone: cr.telephone_versement });
    await pool.query('update createurs set destinataire_notchpay = $2 where id = $1', [cr.id, destinataire]);
  }

  // D'abord le registre : la somme sort du compte du créateur AVANT l'envoi.
  const id = randomUUID();
  const montant = BigInt(cr.solde);
  await enTransaction(pool, async (c) => {
    await c.query('insert into versements (id, createur, montant) values ($1, $2, $3)', [id, cr.id, montant.toString()]);
    const op = await passerOperation(c, {
      nature: 'versement',
      reference: `versement:${id}`,
      details: { versement: id, createur: cr.id },
      lignes: [
        { code: codeCreateur(cr.id), nature: 'createur', montant: -montant },
        { ...SORTANTS, montant },
      ],
    });
    await c.query('update versements set operation = $2 where id = $1', [id, op.id]);
    await journaliser(c, 'systeme', 'versement.cree', { versement: id, createur: cr.id, montant: montant.toString() });
  });

  try {
    const t = await client.transferer({ destinataire, montant, description: `Droplet Store · ${cr.nom_public}` });
    await pool.query('update versements set ref_notchpay = $2, maj_le = now() where id = $1', [id, t.reference]);
    await appliquerEtat(pool, id, etatDeStatut(t.statut), t.statut);
    return { createur: cr.id, versement: id, montant: montant.toString(), reference: t.reference };
  } catch (e) {
    // Refus explicite (4xx) : rien n'est parti, la somme revient. Coupure :
    // on ne sait pas — le versement reste « en cours » et sera relu.
    if (e.refus) await appliquerEtat(pool, id, 'echoue', e.detail ?? e.message);
    throw e;
  }
}

/** Applique un état final à un versement (une seule fois). */
export async function appliquerEtat(pool, id, etat, message = null) {
  if (etat === 'en_cours') return;
  await enTransaction(pool, async (c) => {
    const v = (await c.query("select * from versements where id = $1 and etat = 'en_cours' for update", [id])).rows[0];
    if (!v) return;
    await c.query('update versements set etat = $2, message = $3, maj_le = now() where id = $1', [id, etat, message ? String(message).slice(0, 200) : null]);
    if (etat === 'echoue') {
      await passerOperation(c, {
        nature: 'versement_annule',
        reference: `versement_annule:${id}`,
        details: { versement: id, createur: v.createur },
        lignes: [
          { ...SORTANTS, montant: -BigInt(v.montant) },
          { code: codeCreateur(v.createur), nature: 'createur', montant: BigInt(v.montant) },
        ],
      });
    }
    await journaliser(c, 'systeme', `versement.${etat}`, { versement: id, createur: v.createur });
  });
}

/** Relit les versements en cours (rattrapage si un webhook s'est perdu). */
export async function actualiserVersements(pool, client) {
  if (!client.disponible) return;
  const r = await pool.query("select id, ref_notchpay from versements where etat = 'en_cours' and ref_notchpay is not null");
  for (const v of r.rows) {
    const s = await client.statut(v.ref_notchpay).catch(() => null);
    if (s) await appliquerEtat(pool, v.id, etatDeStatut(s), s);
  }
}
