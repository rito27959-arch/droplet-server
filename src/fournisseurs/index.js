// ============================================================================
// LES FOURNISSEURS — une seule interface, PaymentProvider :
//
//   nom, disponible, raison, devise
//   initier({ reference, montant: BigInt, telephone: '6XXXXXXXX', description })
//     → { refFournisseur }
//   statut(refFournisseur, reference)
//     → { etat: 'en_attente' | 'reussie' | 'echouee' | 'inconnu', montant: BigInt|null, devise, message }
//
// L'app choisit un OPÉRATEUR (MTN ou Orange) ; le serveur choisit le
// FOURNISSEUR qui le sert. MTN passe en direct dès que ses identifiants sont
// réglés, sinon par Fapshi. Orange passe par Fapshi : l'API marchande
// d'Orange Money Cameroun n'est pas publique (voir docs/API-FOURNISSEURS.md),
// et on n'invente pas d'endpoint.
// ============================================================================

import { creerFapshi } from './fapshi.js';
import { creerMtn } from './mtn.js';
import { creerNotchPay } from './notchpay.js';
import { creerSms } from './sms.js';

function orangeDirect() {
  return {
    nom: 'orange',
    disponible: false,
    raison: 'specification_marchande_orange_requise',
    devise: 'XAF',
    async initier() {
      throw new Error('orange direct non disponible');
    },
    async statut() {
      return { etat: 'inconnu', message: 'orange direct non disponible' };
    },
  };
}

export function creerFournisseurs(config, options = {}) {
  const tous = {
    mtn: creerMtn(config.fournisseurs.mtn, { adressePublique: config.adressePublique, fetch: options.fetch }),
    notchpay: creerNotchPay(config.fournisseurs.notchpay ?? {}, { fetch: options.fetch }),
    fapshi: creerFapshi(config.fournisseurs.fapshi, { fetch: options.fetch }),
    orange: orangeDirect(),
    sms_mtn: creerSms('mtn', config.relais?.mtn ?? { numero: '', expediteurs: [] }, config.relais?.cle),
    sms_orange: creerSms('orange', config.relais?.orange ?? { numero: '', expediteurs: [] }, config.relais?.cle),
  };

  function pour(operateur) {
    // Une API d'opérateur passe avant le relais SMS quand elle est réglée.
    // Notch Pay, quand sa clé est réglée, passe avant Fapshi et le relais :
    // l'argent arrive sur son solde marchand, puis sur le compte bancaire.
    if (operateur === 'mtn') return [tous.mtn, tous.notchpay, tous.fapshi, tous.sms_mtn].find((f) => f.disponible) ?? null;
    if (operateur === 'orange') return [tous.orange, tous.notchpay, tous.fapshi, tous.sms_orange].find((f) => f.disponible) ?? null;
    return null;
  }

  return { tous, pour, par: (nom) => tous[nom] ?? null };
}
