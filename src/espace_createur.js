// ============================================================================
// L'ESPACE CRÉATEUR — ce qu'une créatrice fait elle-même, depuis l'app.
// ----------------------------------------------------------------------------
// 1. Candidater (nom public, présentation). L'équipe accepte ou refuse.
// 2. Une fois acceptée : proposer des articles (toujours « en revue » : rien
//    n'est publié sans la modération), suivre ses ventes et ce qui lui est dû,
//    choisir où recevoir ses versements (MTN ou Orange, via Notch Pay).
//
// ⚠️ Le numéro de versement n'est jamais renvoyé en entier : seulement ses
// deux derniers chiffres.
// ============================================================================
import { randomBytes } from 'node:crypto';

import { ErreurMetier } from './registre.js';

export const GENRES_CREATEUR = ['cadre', 'style_nom', 'badge', 'theme', 'stickers'];
const CATEGORIE = { cadre: 'identite', style_nom: 'identite', badge: 'identite', theme: 'messenger', stickers: 'messenger' };
export const PRIX_MIN = 100n;
export const PRIX_MAX = 20000n;
const EN_REVUE_MAX = 20;

const texte = (v, min, max, code) => {
  const s = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (s.length < min || s.length > max) throw new ErreurMetier(code);
  return s;
};

export function masquer(tel) {
  if (!tel) return null;
  return `••• ${String(tel).replace(/\D/g, '').slice(-2)}`;
}

async function createurDuCompte(c, compte) {
  const r = await c.query('select * from createurs where compte = $1', [compte]);
  return r.rows[0] ?? null;
}

export async function etatCreateur(c, compte) {
  const cand = (await c.query('select nom_public, statut, motif, cree_le from candidatures_createurs where compte = $1', [compte])).rows[0] ?? null;
  const cr = await createurDuCompte(c, compte);
  if (!cr) {
    return { candidature: cand && { nomPublic: cand.nom_public, statut: cand.statut, motif: cand.motif, creeLe: cand.cree_le }, createur: null };
  }
  const produits = await c.query(
    `select p.cle, p.genre, p.prix, p.statut, p.motif, p.donnees->'nom' as nom, p.cree_le,
            (select count(*)::int from operations o where o.details->>'produit' = p.cle and o.nature in ('achat', 'cadeau')
               and not exists (select 1 from operations r where r.reference = 'remboursement:' || o.id)) as ventes
       from produits p where p.createur = $1 order by p.cree_le desc`,
    [cr.id],
  );
  const du = (await c.query("select coalesce((select solde from comptes_registre where code = 'createur:' || $1), 0) as s", [cr.id])).rows[0].s;
  const versements = await c.query('select montant, etat, cree_le from versements where createur = $1 order by cree_le desc limit 10', [cr.id]);
  return {
    candidature: null,
    createur: {
      id: cr.id,
      nomPublic: cr.nom_public,
      statut: cr.statut,
      // Montants en chaîne : règle de Droplet Pay pour les entiers.
      du: String(du),
      ventes: produits.rows.reduce((n, p) => n + p.ventes, 0),
      versement: { canal: cr.canal_versement, telephone: masquer(cr.telephone_versement) },
      produits: produits.rows.map((p) => ({ cle: p.cle, genre: p.genre, prix: String(p.prix), statut: p.statut, motif: p.motif, nom: p.nom, ventes: p.ventes })),
      versements: versements.rows.map((v) => ({ montant: String(v.montant), etat: v.etat, le: v.cree_le })),
      genres: GENRES_CREATEUR,
      prixMin: String(PRIX_MIN),
      prixMax: String(PRIX_MAX),
    },
  };
}

export async function candidater(c, compte, b) {
  const nom = texte(b.nomPublic, 2, 40, 'nom_public_invalide');
  const presentation = String(b.presentation ?? '').trim().slice(0, 500);
  if (await createurDuCompte(c, compte)) throw new ErreurMetier('deja_createur', 409);
  const r = await c.query(
    `insert into candidatures_createurs (compte, nom_public, presentation) values ($1, $2, $3)
     on conflict (compte) do update set nom_public = excluded.nom_public, presentation = excluded.presentation,
       statut = 'en_attente', motif = null, maj_le = now()
       where candidatures_createurs.statut = 'refusee'
     returning statut`,
    [compte, nom, presentation],
  );
  if (!r.rowCount) throw new ErreurMetier('candidature_en_cours', 409);
  return { statut: 'en_attente' };
}

export async function proposerProduit(c, compte, b) {
  const cr = await createurDuCompte(c, compte);
  if (!cr) throw new ErreurMetier('pas_createur', 403);
  if (cr.statut !== 'actif') throw new ErreurMetier('createur_suspendu', 403);
  if (!GENRES_CREATEUR.includes(b.genre)) throw new ErreurMetier('genre_inconnu');
  const nom = texte(b.nom, 2, 40, 'nom_invalide');
  const description = String(b.description ?? '').trim().slice(0, 300);
  if (typeof b.prix !== 'string' || !/^\d{1,9}$/.test(b.prix)) throw new ErreurMetier('prix_invalide');
  const prix = BigInt(b.prix);
  if (prix < PRIX_MIN || prix > PRIX_MAX) throw new ErreurMetier('prix_hors_limites');
  const extra = b.donnees ?? {};
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) throw new ErreurMetier('donnees_invalides');
  const donnees = { ...extra, nom: { fr: nom, en: nom }, description: description ? { fr: description, en: description } : undefined };
  if (JSON.stringify(donnees).length > 8000) throw new ErreurMetier('donnees_trop_grandes');
  const enRevue = (await c.query("select count(*)::int as n from produits where createur = $1 and statut = 'en_revue'", [cr.id])).rows[0].n;
  if (enRevue >= EN_REVUE_MAX) throw new ErreurMetier('trop_en_revue', 429);
  const cle = `cr_${cr.id}_${randomBytes(4).toString('hex')}`.slice(0, 60);
  await c.query(
    `insert into produits (cle, categorie, genre, type, prix, createur, statut, donnees)
     values ($1, $2, $3, 'definitif', $4, $5, 'en_revue', $6)`,
    [cle, CATEGORIE[b.genre], b.genre, prix.toString(), cr.id, donnees],
  );
  await c.query("insert into prix_historique (produit, prix, par) values ($1, $2, 'createur')", [cle, prix.toString()]);
  return { cle, statut: 'en_revue' };
}

export async function reglerVersement(c, compte, b) {
  const cr = await createurDuCompte(c, compte);
  if (!cr) throw new ErreurMetier('pas_createur', 403);
  if (!['cm.mtn', 'cm.orange'].includes(b.canal)) throw new ErreurMetier('canal_inconnu');
  const chiffres = String(b.telephone ?? '').replace(/\D/g, '');
  const local = chiffres.startsWith('237') ? chiffres.slice(3) : chiffres;
  if (!/^6\d{8}$/.test(local)) throw new ErreurMetier('telephone_invalide');
  await c.query(
    'update createurs set canal_versement = $2, telephone_versement = $3, destinataire_notchpay = null where id = $1',
    [cr.id, b.canal, `+237${local}`],
  );
  return { canal: b.canal, telephone: masquer(local) };
}

// ── Côté équipe (admin) ────────────────────────────────────────────────
export async function listerCandidatures(c) {
  const r = await c.query("select compte, nom_public, presentation, statut, motif, cree_le from candidatures_createurs order by (statut = 'en_attente') desc, cree_le desc limit 200");
  return r.rows;
}

export async function deciderCandidature(c, compte, b) {
  const cand = (await c.query("select * from candidatures_createurs where compte = $1 and statut = 'en_attente' for update", [compte])).rows[0];
  if (!cand) throw new ErreurMetier('rien_a_decider', 404);
  if (b.decision === 'refuser') {
    const motif = texte(b.motif, 2, 300, 'motif_requis');
    await c.query("update candidatures_createurs set statut = 'refusee', motif = $2, maj_le = now() where compte = $1", [compte, motif]);
    return { statut: 'refusee' };
  }
  if (b.decision !== 'accepter') throw new ErreurMetier('decision_inconnue');
  const base = (b.id ?? cand.nom_public).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24) || 'createur';
  let id = base;
  for (let i = 2; (await c.query('select 1 from createurs where id = $1', [id])).rowCount; i++) id = `${base}_${i}`;
  await c.query('insert into createurs (id, compte, nom_public) values ($1, $2, $3)', [id, compte, cand.nom_public]);
  await c.query("update candidatures_createurs set statut = 'acceptee', createur = $2, maj_le = now() where compte = $1", [compte, id]);
  return { statut: 'acceptee', createur: id };
}
