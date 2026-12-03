// Le relais SMS et le renouvellement automatique.
//
// ⚠️ Les textes de SMS ci-dessous sont des FORMATS SUPPOSÉS, écrits pour
// tester la logique (montant, solde, numéro, identifiant). Ils ne sont pas
// des copies de SMS réels de MTN ou d'Orange : à remplacer par de vrais
// exemples dès qu'ils sont disponibles.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';

import { enTransaction } from '../src/db.js';
import { creerFournisseurs } from '../src/fournisseurs/index.js';
import { verifierJournal } from '../src/journal.js';
import { verifierRegistre } from '../src/registre.js';
import { expirerRechargesSms, signerRelais } from '../src/relais.js';
import { renouveler } from '../src/renouvellement.js';
import { lireSms } from '../src/sms.js';
import { appareil, baseNeuve, demarrer } from './outils.js';

const CLE = 'cle-relais-de-test-0123456789abcdef';
const ADMIN = { Authorization: 'Bearer jeton-admin-de-test-0123456789abcdefghijkl', 'Content-Type': 'application/json' };
const RECEPTION = '670000001';
let pool;
let env;
let solde = 50_000n; // le solde fictif du compte de réception

before(async () => {
  pool = await baseNeuve();
  env = await demarrer({
    pool,
    config: {
      relais: {
        cle: CLE, expirationHeures: 24,
        mtn: { numero: RECEPTION, expediteurs: ['mobilemoney'], modeleUssd: '*126*1*1*{numero}*{montant}#', titulaire: 'Titulaire Test' },
        orange: { numero: '', expediteurs: [], modeleUssd: '' },
      },
    },
    fournisseurs: (config) => creerFournisseurs(config),
  });
});
after(async () => {
  env.serveur.close();
  await pool.end();
});

async function relayer(corps, { expediteur = 'MobileMoney', recuLe = Date.now(), cle = CLE, ts = Math.floor(Date.now() / 1000), nonce, id = null } = {}) {
  const texte = JSON.stringify({ expediteur, corps, recuLe, appareil: 'relais-test' });
  const n = nonce ?? randomBytes(16).toString('base64url');
  const rep = await fetch(`${env.base}/relais/v1/sms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Relais-Ts': String(ts), 'X-Relais-Nonce': n, 'X-Relais-Sig': signerRelais(cle, ts, n, texte), ...(id ? { 'X-Relais-Id': id } : {}) },
    body: texte,
  });
  return { statut: rep.status, corps: await rep.json() };
}

/** Un SMS de crédit au format supposé, avec un solde cohérent. */
function smsCredit(montant, { numero = '699001122', id = String(Date.now()) + randomBytes(2).toString('hex'), soldeFaux = null } = {}) {
  solde += BigInt(montant);
  const s = soldeFaux ?? solde;
  return `Vous avez recu ${Number(montant).toLocaleString('fr-FR')} FCFA de JEAN D. (237${numero}). Transaction Id: ${id}. Nouveau solde: ${s} FCFA.`;
}

async function compte() {
  const a = appareil(env);
  assert.equal((await a.enregistrer()).statut, 200);
  return a;
}

async function recharge(a, palier = 'standard', telephone = '+237 699 00 11 22') {
  const r = await a.requete('POST', '/v1/recharges', { palier, operateur: 'mtn', telephone }, { entetes: { 'Idempotency-Key': `k-${randomBytes(6).toString('hex')}` } });
  assert.equal(r.statut, 200, JSON.stringify(r.corps));
  return r.corps;
}

describe('lecture des SMS (formats supposés)', () => {
  test('crédit : montant avec séparateur, numéro, identifiant, solde', () => {
    const l = lireSms('Vous avez reçu 1 000 FCFA de JEAN (237699001122). Transaction Id: 8812345678. Nouveau solde : 51 000 FCFA', { exclus: [RECEPTION] });
    assert.deepEqual({ ...l }, { sens: 'credit', montant: 1000n, numero: '699001122', idTransaction: '8812345678', soldeApres: 51000n });
  });
  test('variante anglaise et points de milliers', () => {
    const l = lireSms('You have received 2.500 XAF from 699001122. Transaction ID: AB12345678. New balance is 12.500 XAF');
    assert.equal(l.sens, 'credit');
    assert.equal(l.montant, 2500n);
    assert.equal(l.soldeApres, 12500n);
  });
  test('un envoi n’est pas un crédit', () => {
    assert.equal(lireSms('Vous avez envoye 1000 FCFA a 699001122. Nouveau solde: 3000 FCFA').sens, 'debit');
  });
  test('des centimes non nuls rendent le montant illisible', () => {
    assert.equal(lireSms('Vous avez recu 1000,50 FCFA de 699001122').montant, null);
  });
  test('le numéro de réception n’est pas pris pour le payeur', () => {
    assert.equal(lireSms(`Vous avez recu 500 FCFA sur ${RECEPTION} de 677112233`, { exclus: [RECEPTION] }).numero, '677112233');
  });
});

describe('relais SMS : sécurité', () => {
  test('sans signature, ou mal signé : refusé', async () => {
    const r = await relayer('x', { cle: 'une-autre-cle-pas-la-bonne-0000' });
    assert.equal(r.statut, 401);
    assert.equal(r.corps.erreur, 'signature_relais_invalide');
  });
  test('un nonce ne sert qu’une fois', async () => {
    const nonce = randomBytes(16).toString('base64url');
    await relayer('Bonjour', { nonce, expediteur: 'Maman' });
    const r = await relayer('Bonjour', { nonce, expediteur: 'Maman' });
    assert.equal(r.corps.erreur, 'nonce_rejoue');
  });
  test('un expéditeur inconnu (faux SMS, SMS personnel) n’est ni lu ni gardé', async () => {
    const r = await relayer(smsCredit(500), { expediteur: '+237699887766' });
    solde -= 500n;
    assert.equal(r.corps.motif, 'expediteur_inconnu');
    const n = await pool.query("select count(*)::int as n from sms_recus where expediteur like '%699887766%'");
    assert.equal(n.rows[0].n, 0);
  });
});

describe('relais SMS : crédit automatique', () => {
  test('un paiement qu’aucune recharge ni aucun numéro connu n’explique attend', async () => {
    const r = await relayer(smsCredit(100, { numero: '655000000' }));
    assert.equal(r.corps.etat, 'a_revoir');
    assert.equal(r.corps.motif, 'aucune_recharge');
    // L'administration confirme : ce solde devient la référence.
    const c = await fetch(`${env.base}/admin/v1/sms/${r.corps.id}/confirmer`, { method: 'POST', headers: ADMIN });
    assert.equal(c.status, 200);
  });

  test('paiement du bon montant depuis le numéro déclaré : DC crédités', async () => {
    const a = await compte();
    const rc = await recharge(a);
    assert.equal(rc.instructions.ussd, `*126*1*1*${RECEPTION}*500#`);
    assert.equal(rc.instructions.titulaire, 'Titulaire Test');
    assert.equal(rc.instructions.montant, '500');
    assert.equal(rc.etat, 'en_attente');
    const r = await relayer(smsCredit(500));
    assert.equal(r.corps.etat, 'apparie', JSON.stringify(r.corps));
    assert.equal((await a.requete('GET', '/v1/moi')).corps.solde, '500');
    assert.equal((await a.requete('GET', `/v1/recharges/${rc.id}`)).corps.etat, 'reussie');
  });

  test('le même SMS renvoyé deux fois ne crédite qu’une fois', async () => {
    const a = await compte();
    await recharge(a, 'starter', '677001100');
    const corps = smsCredit(100, { numero: '677001100' });
    const recuLe = Date.now();
    assert.equal((await relayer(corps, { recuLe })).corps.etat, 'apparie');
    const r2 = await relayer(corps, { recuLe });
    assert.equal(r2.corps.deja, true);
    assert.equal((await a.requete('GET', '/v1/moi')).corps.solde, '100');
  });

  test('un identifiant de transaction déjà vu est rejeté', async () => {
    const a = await compte();
    await recharge(a, 'starter', '677001101');
    await relayer(smsCredit(100, { numero: '677001101', id: 'TX-UNIQUE-0001' }));
    const r = await relayer(smsCredit(100, { numero: '677001101', id: 'TX-UNIQUE-0001' }) + ' ');
    solde -= 100n; // rejeté : il ne compte pas dans le solde de référence
    assert.equal(r.corps.etat, 'rejete');
    assert.equal(r.corps.motif, 'transaction_deja_vue');
  });

  test('solde incohérent : crédité mais marqué ; au troisième en 7 jours, plus de crédit automatique', async () => {
    const a = await compte();
    for (let k = 0; k < 3; k++) {
      await recharge(a, 'premium', '677001102');
      const r = await relayer(smsCredit(1000, { numero: '677001102', soldeFaux: 900_000n + BigInt(k) }));
      solde -= 1000n; // le solde « réel » n'a pas bougé
      if (k < 2) {
        assert.equal(r.corps.etat, 'apparie', JSON.stringify(r.corps));
        assert.equal(r.corps.motif, 'solde_incoherent');
      } else {
        assert.equal(r.corps.etat, 'a_revoir');
        assert.equal(r.corps.motif, 'suspects_repetes');
      }
    }
    assert.equal((await a.requete('GET', '/v1/moi')).corps.solde, '2000');
    // On ferme la recharge restée ouverte pour ne pas gêner la suite.
    await pool.query("update recharges set etat = 'echouee' where compte = $1 and etat = 'en_attente'", [a.compte]);
  });

  test('deux recharges du même palier : montants à payer distincts', async () => {
    const a = await compte();
    const b = await compte();
    const ra = await recharge(a, 'ultimate', '677001103');
    const rb = await recharge(b, 'ultimate', '677001104');
    assert.notEqual(ra.instructions.montant, rb.instructions.montant);
    // Un SMS sans numéro de payeur : seul le montant exact tranche.
    solde += BigInt(rb.instructions.montant);
    const r = await relayer(`Vous avez recu ${rb.instructions.montant} FCFA. Transaction Id: ${randomBytes(5).toString('hex')}9. Nouveau solde: ${solde} FCFA.`);
    assert.equal(r.corps.etat, 'apparie');
    // Les francs ajoutés pour distinguer le paiement sont crédités aussi.
    assert.equal((await b.requete('GET', '/v1/moi')).corps.solde, rb.instructions.montant);
    assert.equal((await a.requete('GET', '/v1/moi')).corps.solde, '0');
  });

  test('payé depuis son autre puce : crédité quand même (montant exact)', async () => {
    const a = await compte();
    await recharge(a, 'standard', '677001105');
    const r = await relayer(smsCredit(500, { numero: '690909090' }));
    assert.equal(r.corps.etat, 'apparie');
    assert.equal(r.corps.motif, 'autre_numero');
    assert.equal((await a.requete('GET', '/v1/moi')).corps.solde, '500');
  });

  test('payé après la clôture de la recharge : rouverte et créditée', async () => {
    const a = await compte();
    const rc = await recharge(a, 'starter', '677001107');
    await pool.query("update recharges set cree_le = now() - interval '25 hours' where id = $1", [rc.id]);
    await expirerRechargesSms(pool, env.config);
    const r = await relayer(smsCredit(Number(rc.instructions.montant), { numero: '677001107' }));
    assert.equal(r.corps.motif, 'paiement_tardif');
    assert.equal((await a.requete('GET', '/v1/moi')).corps.solde, '100');
  });

  test('paiement libre d’un numéro connu d’un seul compte : autant de DC que de francs', async () => {
    const a = await compte();
    const rc = await recharge(a, 'starter', '677001108');
    assert.equal((await relayer(smsCredit(Number(rc.instructions.montant), { numero: '677001108' }))).corps.etat, 'apparie');
    const r = await relayer(smsCredit(750, { numero: '677001108' }));
    assert.equal(r.corps.motif, 'paiement_libre');
    assert.equal((await a.requete('GET', '/v1/moi')).corps.solde, '850');
  });

  test('appairage d’un téléphone relais, puis révocation', async () => {
    const ap = await fetch(`${env.base}/admin/v1/relais`, { method: 'POST', headers: ADMIN, body: JSON.stringify({ nom: 'Pixel relais' }) }).then((x) => x.json());
    const code = JSON.parse(Buffer.from(ap.code, 'base64url').toString());
    assert.equal(code.i, ap.id);
    const ok = await relayer('Bonjour', { expediteur: 'Inconnu', cle: code.k, id: code.i });
    assert.equal(ok.statut, 200);
    await fetch(`${env.base}/admin/v1/relais/${ap.id}/revoquer`, { method: 'POST', headers: ADMIN });
    const ko = await relayer('Bonjour', { expediteur: 'Inconnu', cle: code.k, id: code.i });
    assert.equal(ko.corps.erreur, 'relais_inconnu');
  });

  test('une recharge sans paiement est close après le délai, le montant est libéré', async () => {
    const a = await compte();
    const rc = await recharge(a, 'starter', '677001106');
    await pool.query("update recharges set cree_le = now() - interval '25 hours' where id = $1", [rc.id]);
    assert.ok((await expirerRechargesSms(pool, env.config)) >= 1);
    assert.equal((await a.requete('GET', `/v1/recharges/${rc.id}`)).corps.etat, 'echouee');
  });

  test('registre et journal restent intègres', async () => {
    assert.deepEqual(await verifierRegistre(pool), []);
    assert.equal((await verifierJournal(pool)).ok, true);
  });
});

describe('renouvellement automatique depuis les DC', () => {
  async function avecPremium(dc) {
    const a = await compte();
    const num = `6770${String(Math.floor(Math.random() * 1e5)).padStart(5, '0')}`;
    const rc = await recharge(a, dc === 1000 ? 'premium' : 'standard', num);
    // On paie le montant EXACT demandé (il peut dépasser le palier de quelques francs).
    const r0 = await relayer(smsCredit(Number(rc.instructions.montant), { numero: num }));
    assert.equal(r0.corps.etat, 'apparie', JSON.stringify(r0.corps));
    const r = await a.requete('POST', '/v1/achats', { produit: 'premium_30j' }, { entetes: { 'Idempotency-Key': `p-${randomBytes(6).toString('hex')}` } });
    assert.equal(r.statut, 200, JSON.stringify(r.corps));
    return a;
  }

  test('activé, solde suffisant : la période suivante est achetée, sans trou ni double débit', async () => {
    const a = await avecPremium(1000);
    const reg = await a.requete('POST', '/v1/renouvellements', { produit: 'premium_30j', actif: true });
    assert.equal(reg.corps.renouvellements[0].actif, true);
    const fin = (await pool.query("select max(fin) as fin from droits where compte = $1 and produit = 'premium_30j'", [a.compte])).rows[0].fin;
    const quand = new Date(new Date(fin).getTime() - 30 * 60_000);
    await renouveler(pool, { maintenant: quand, clePrivee: env.cleRecus });
    await renouveler(pool, { maintenant: quand, clePrivee: env.cleRecus }); // rejoué
    const d = await pool.query("select debut, fin from droits where compte = $1 and produit = 'premium_30j' order by debut", [a.compte]);
    assert.equal(d.rowCount, 2);
    assert.equal(new Date(d.rows[1].debut).getTime(), new Date(d.rows[0].fin).getTime());
    assert.equal((await a.requete('GET', '/v1/moi')).corps.solde, '0');
  });

  test('solde insuffisant : rien n’est débité, l’échec est visible dans /v1/moi', async () => {
    const a = await avecPremium(500);
    await a.requete('POST', '/v1/renouvellements', { produit: 'premium_30j', actif: true });
    const fin = (await pool.query("select max(fin) as fin from droits where compte = $1 and produit = 'premium_30j'", [a.compte])).rows[0].fin;
    await renouveler(pool, { maintenant: new Date(new Date(fin).getTime() - 30 * 60_000) });
    const moi = (await a.requete('GET', '/v1/moi')).corps;
    assert.equal(moi.solde, '0');
    assert.equal(moi.renouvellements[0].dernier.etat, 'solde_insuffisant');
  });

  test('désactivé : rien ne se passe', async () => {
    const a = await avecPremium(1000);
    await a.requete('POST', '/v1/renouvellements', { produit: 'premium_30j', actif: false });
    const fin = (await pool.query("select max(fin) as fin from droits where compte = $1 and produit = 'premium_30j'", [a.compte])).rows[0].fin;
    await renouveler(pool, { maintenant: new Date(new Date(fin).getTime() - 30 * 60_000) });
    assert.equal((await a.requete('GET', '/v1/moi')).corps.solde, '500');
  });
});
