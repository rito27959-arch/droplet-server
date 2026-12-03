// ============================================================================
// LE FOURNISSEUR « RELAIS SMS » — un opérateur sans API.
// ----------------------------------------------------------------------------
// initier() ne contacte personne : le client envoie lui-même l'argent au
// numéro de réception, depuis son menu Mobile Money. C'est le SMS de
// l'opérateur, transmis par le téléphone relais, qui crédite (src/relais.js).
// ============================================================================

import { numeroLocal } from './telephone.js';

export function creerSms(operateur, config, cleRelais) {
  const numero = numeroLocal(config.numero);
  const manque = !cleRelais ? 'cle_relais_absente' : !numero ? 'numero_reception_absent' : !config.expediteurs.length ? 'expediteurs_absents' : null;
  return {
    nom: `sms_${operateur}`,
    mode: 'sms',
    operateur,
    disponible: !manque,
    raison: manque,
    devise: 'XAF',
    numeroReception: numero,
    expediteurs: config.expediteurs,
    ussd: config.ussd || null,
    minimum: 100n,
    async initier({ reference }) {
      return { refFournisseur: reference };
    },
    async statut() {
      return { etat: 'en_attente', montant: null, devise: 'XAF', message: 'en attente du SMS' };
    },
  };
}
