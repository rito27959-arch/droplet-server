// ============================================================================
// NOTCH PAY — agrégateur camerounais : il encaisse MTN MoMo et Orange Money
// pour Droplet, garde l'argent sur le solde marchand, et le vire sur le
// compte bancaire du titulaire (compte de versement réglé UNE FOIS dans son
// tableau de bord : l'API ne permet pas de le créer). Il sert aussi à verser
// leur part aux créateurs du Store (voir versements.js).
//
// Endpoints, relevés dans la documentation le 15 décembre 2026
// (developer.notchpay.co, api-reference/payments.md et authentication.md) :
//
//   POST {base}/payments              { amount, currency, phone, reference, description }
//        → { transaction: { reference, status: 'pending' }, authorization_url }
//   POST {base}/payments/{reference}  { channel: 'cm.mtn' | 'cm.orange', data: { phone } }
//        → { transaction: { status: 'processing' } }   (la demande part sur le téléphone)
//   GET  {base}/payments/{reference}  → { transaction: { status, amount, currency } }
//        status : pending | processing | complete | failed | canceled | expired
//
// En-tête `Authorization: <clé publique>` (sans « Bearer »). La clé privée
// (`X-Grant`) n'est envoyée que pour les versements (/transfers, /recipients).
// Clés `test_…` : mode test, aucune somme réelle. Montants en XAF entiers.
// Le numéro est donné au format international (+2376XXXXXXXX), comme dans
// les exemples de la documentation.
// ============================================================================

export function creerNotchPay(cfg, { fetch: f = fetch } = {}) {
  const disponible = Boolean(cfg.clePublique);
  const base = (cfg.base || 'https://api.notchpay.co').replace(/\/$/, '');
  const entetes = () => ({ 'Content-Type': 'application/json', Accept: 'application/json', Authorization: cfg.clePublique });

  async function lire(rep) {
    return rep.json().catch(() => ({}));
  }

  return {
    nom: 'notchpay',
    disponible,
    raison: disponible ? null : 'cle_notchpay_absente',
    devise: 'XAF',
    minimum: 100n,
    test: String(cfg.clePublique || '').startsWith('test_') || String(cfg.clePublique || '').startsWith('pk_test'),

    async initier({ reference, montant, telephone, description, operateur }) {
      const tel = `+237${String(telephone).replace(/\D/g, '').slice(-9)}`;
      const rep = await f(`${base}/payments`, {
        method: 'POST',
        headers: entetes(),
        body: JSON.stringify({ amount: Number(montant), currency: 'XAF', phone: tel, reference, description }),
      });
      const d = await lire(rep);
      const ref = d?.transaction?.reference;
      if (!rep.ok || !ref) throw Object.assign(new Error(`notchpay payments ${rep.status}`), { message: d?.message });
      // La demande de paiement part sur le téléphone de la personne.
      const canal = operateur === 'orange' ? 'cm.orange' : operateur === 'mtn' ? 'cm.mtn' : 'cm.mobile';
      const charge = await f(`${base}/payments/${encodeURIComponent(ref)}`, {
        method: 'POST',
        headers: entetes(),
        body: JSON.stringify({ channel: canal, data: { phone: tel } }),
      });
      if (!charge.ok) {
        const e = await lire(charge);
        throw Object.assign(new Error(`notchpay charge ${charge.status}`), { message: e?.message });
      }
      return { refFournisseur: String(ref) };
    },

    async statut(refFournisseur) {
      const rep = await f(`${base}/payments/${encodeURIComponent(refFournisseur)}`, { headers: entetes() });
      if (!rep.ok) return { etat: 'inconnu', message: `http ${rep.status}` };
      const t = (await lire(rep))?.transaction ?? {};
      const s = String(t.status || '').toLowerCase();
      const etat = s === 'complete' ? 'reussie' : ['failed', 'canceled', 'expired'].includes(s) ? 'echouee' : 'en_attente';
      const m = Number(t.amount);
      return { etat, montant: Number.isSafeInteger(m) ? BigInt(m) : null, devise: t.currency || 'XAF', message: s };
    },
  };
}
