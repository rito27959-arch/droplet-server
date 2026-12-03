// ============================================================================
// LE RENOUVELLEMENT AUTOMATIQUE — depuis le solde de Droplet Credits.
// ----------------------------------------------------------------------------
// Sans API de prélèvement, on ne peut pas débiter un compte Mobile Money
// chaque mois. On peut, en revanche, débiter des DC déjà achetés.
//
//   - L'utilisateur l'active ou le coupe, abonnement par abonnement.
//   - Une heure avant la fin (ou jusqu'à 3 jours après, si le service était
//     arrêté), le serveur achète la période suivante, au prix du moment.
//   - La nouvelle période commence exactement à la fin de la précédente.
//   - L'achat porte la clé `renouv-<produit>-<échéance>` : rejoué, il ne
//     débite pas deux fois.
//   - Solde insuffisant : rien n'est débité, l'échec est noté et l'app
//     propose de recharger.
// ============================================================================

import { acheter } from './achats.js';
import { enTransaction } from './db.js';
import { journaliser } from './journal.js';
import { ErreurMetier } from './registre.js';

export async function reglerRenouvellement(pool, { compte, produit, actif }) {
  const p = await pool.query("select type from produits where cle = $1 and statut = 'publie'", [produit]);
  if (!p.rowCount) throw new ErreurMetier('produit_inconnu', 404);
  if (p.rows[0].type !== 'abonnement') throw new ErreurMetier('pas_un_abonnement', 422);
  await enTransaction(pool, async (c) => {
    await c.query(
      `insert into renouvellements_auto (compte, produit, actif) values ($1, $2, $3)
         on conflict (compte, produit) do update set actif = excluded.actif, maj_le = now()`,
      [compte, produit, Boolean(actif)],
    );
    await journaliser(c, compte, actif ? 'renouvellement.active' : 'renouvellement.coupe', { produit });
  });
  return etatRenouvellements(pool, compte);
}

/** Ce que l'app affiche : réglage, prochaine échéance, dernier résultat. */
export async function etatRenouvellements(c, compte) {
  const r = await c.query(
    `select a.produit, a.actif, p.prix,
            (select max(fin) from droits d where d.compte = a.compte and d.produit = a.produit and d.revoque_le is null) as fin,
            (select row_to_json(x) from (select etat, echeance, quand from renouvellements n
               where n.compte = a.compte and n.produit = a.produit order by quand desc limit 1) x) as dernier
       from renouvellements_auto a join produits p on p.cle = a.produit where a.compte = $1`,
    [compte],
  );
  return r.rows.map((x) => ({ produit: x.produit, actif: x.actif, prix: x.prix.toString(), fin: x.fin, dernier: x.dernier }));
}

/** Le passage périodique. Rend ce qui a été fait, pour les journaux. */
export async function renouveler(pool, { clePrivee = null, maintenant = new Date() } = {}) {
  const dus = await pool.query(
    `select a.compte, a.produit, max(d.fin) as fin
       from renouvellements_auto a
       join droits d on d.compte = a.compte and d.produit = a.produit and d.revoque_le is null
      where a.actif
      group by a.compte, a.produit
     having max(d.fin) between $1::timestamptz - interval '3 days' and $1::timestamptz + interval '1 hour'`,
    [maintenant],
  );
  const faits = [];
  for (const { compte, produit, fin } of dus.rows) {
    const echeance = new Date(fin);
    const cle = `renouv-${produit}-${Math.floor(echeance.getTime() / 1000)}`;
    try {
      const a = await enTransaction(pool, (c) => acheter(c, { compte, produit, cle, clePrivee }));
      if (!a.deja) {
        await pool.query(
          `insert into renouvellements (compte, produit, echeance, etat, operation) values ($1, $2, $3, 'renouvele', $4)
             on conflict do nothing`,
          [compte, produit, echeance, a.operation],
        );
      }
      faits.push({ compte, produit, etat: 'renouvele', deja: a.deja });
    } catch (e) {
      const etat = e instanceof ErreurMetier && e.code === 'solde_insuffisant' ? 'solde_insuffisant'
        : e instanceof ErreurMetier && e.code === 'produit_inconnu' ? 'produit_retire' : null;
      if (!etat) throw e;
      await enTransaction(pool, async (c) => {
        const n = await c.query(
          `insert into renouvellements (compte, produit, echeance, etat) values ($1, $2, $3, $4) on conflict do nothing returning id`,
          [compte, produit, echeance, etat],
        );
        if (n.rowCount) await journaliser(c, 'systeme', `renouvellement.${etat}`, { compte, produit });
      });
      faits.push({ compte, produit, etat });
    }
  }
  return faits;
}
