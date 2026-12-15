// ============================================================================
// SUPPRIMER SON COMPTE — DELETE /v1/compte (demandé depuis l'app).
// ----------------------------------------------------------------------------
// Ce qui disparaît : tous les appareils du compte sont révoqués (plus aucune
// requête signée n'est acceptée), les renouvellements automatiques s'arrêtent,
// les droits (cadres, thèmes, Premium…) cessent, et le compte est marqué
// supprimé : un appareil ne peut plus s'y rattacher.
//
// Ce qui reste, et pourquoi : les opérations et écritures comptables (achats,
// recharges, remboursements). Ce sont des pièces comptables, à conserver ;
// elles ne portent que l'identifiant opaque du compte, propre à Droplet Pay,
// jamais un nom, un numéro ou un e-mail.
//
// Un solde de DC non nul n'est pas effacé sans accord explicite : la première
// demande répond 409 `solde_non_nul` avec le solde, l'app le montre, et la
// personne confirme avec `abandonnerSolde: true`.
// ============================================================================

import { journaliser } from './journal.js';
import { ErreurMetier, solde } from './registre.js';

export async function supprimerCompte(c, compte, { abandonnerSolde = false } = {}) {
  const reste = await solde(c, compte);
  if (reste > 0n && !abandonnerSolde) {
    throw new ErreurMetier('solde_non_nul', 409, { solde: reste.toString() });
  }
  await c.query('update appareils set revoque_le = now() where compte = $1 and revoque_le is null', [compte]);
  await c.query('update renouvellements_auto set actif = false, maj_le = now() where compte = $1', [compte]);
  await c.query('update droits set fin = now() where compte = $1 and revoque_le is null and (fin is null or fin > now())', [compte]);
  await c.query('update comptes set supprime_le = now() where id = $1', [compte]);
  await journaliser(c, compte, 'compte.supprime', { soldeAbandonne: reste.toString() });
  return { supprime: true };
}
