import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, describe, test } from 'node:test';

import { creerNotchPay } from '../src/fournisseurs/notchpay.js';
import { verifierRegistre } from '../src/registre.js';
import { actualiserVersements, clientVersements, verserCreateurs } from '../src/versements.js';
import { appareil, baseNeuve, demarrer, fournisseurDouble } from './outils.js';

// Un double de l'API Notch Pay : on note les appels, on décide des réponses.
function notchDouble() {
  const d = { appels: [], transferts: new Map(), refuserTransfert: false };
  d.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const corps = opts.body ? JSON.parse(opts.body) : null;
    d.appels.push({ methode: opts.method ?? 'GET', chemin: u.pathname, corps, entetes: opts.headers });
    const rep = (statut, json) => ({ ok: statut < 400, status: statut, json: async () => json });
    if (u.pathname === '/recipients') return rep(201, { recipient: { id: 'rcp_test_1' } });
    if (u.pathname === '/transfers' && opts.method === 'POST') {
      if (d.refuserTransfert) return rep(422, { message: 'numéro refusé' });
      const ref = `trf_${d.transferts.size + 1}`;
      d.transferts.set(ref, 'pending');
      return rep(201, { transfer: { reference: ref, status: 'pending' } });
    }
    const m = u.pathname.match(/^\/transfers\/(.+)$/);
    if (m) return rep(200, { transfer: { reference: m[1], status: d.transferts.get(m[1]) } });
    if (u.pathname === '/payments' && opts.method === 'POST') return rep(201, { transaction: { reference: 'trx_1', status: 'pending' } });
    if (u.pathname === '/payments/trx_1' && opts.method === 'POST') return rep(202, { transaction: { status: 'processing' } });
    if (u.pathname === '/payments/trx_1') return rep(200, { transaction: { status: d.paiement ?? 'processing', amount: 500, currency: 'XAF' } });
    return rep(404, {});
  };
  return d;
}

let pool;
let env;
let op;
let notch;
let versements;
const SECRET = 'secret-webhook-de-test';
const jeton = 'jeton-admin-de-test-0123456789abcdefghijkl';
const admin = (methode, chemin, corps) =>
  fetch(env.base + chemin, { method: methode, headers: { Authorization: `Bearer ${jeton}`, 'Content-Type': 'application/json' }, body: corps ? JSON.stringify(corps) : undefined })
    .then(async (r) => ({ statut: r.status, corps: await r.json() }));

before(async () => {
  pool = await baseNeuve();
  op = fournisseurDouble('double');
  notch = notchDouble();
  versements = clientVersements({ clePublique: 'test_pub', clePrivee: 'test_priv' }, { fetch: notch.fetch });
  const config = { fournisseurs: { notchpay: { secretWebhook: SECRET } } };
  env = await demarrer({ pool, fournisseur: op, versements });
  env.config.fournisseurs.notchpay = { ...env.config.fournisseurs.notchpay, ...config.fournisseurs.notchpay };
});
after(async () => {
  env.serveur.close();
  await pool.end();
});

async function acheteur(dc) {
  const a = appareil(env);
  await a.enregistrer();
  const r = await a.requete('POST', '/v1/recharges', { palier: dc, operateur: 'mtn', telephone: '+237 6 99 00 11 22' }, { entetes: { 'Idempotency-Key': `r-${Math.random().toString(36).slice(2, 12)}` } });
  op.regler(r.corps.id, { etat: 'reussie' });
  await a.requete('GET', `/v1/recharges/${r.corps.id}`);
  return a;
}

describe('créateurs : part des ventes et versements Notch Pay', () => {
  test('une vente d’un article de créateur lui donne 70 %', async () => {
    assert.equal((await admin('POST', '/admin/v1/createurs', { id: 'amina', nomPublic: 'Amina' })).statut, 201);
    const pr = await admin('POST', '/admin/v1/produits', {
      cle: 'cadre_amina', categorie: 'identite', genre: 'cadre', prix: 1000, createur: 'amina', statut: 'publie',
      donnees: { nom: { fr: 'Cadre Amina', en: 'Amina frame' } },
    });
    assert.equal(pr.statut, 201, JSON.stringify(pr.corps));
    const a = await acheteur('premium');
    const achat = await a.requete('POST', '/v1/achats', { produit: 'cadre_amina' }, { entetes: { 'Idempotency-Key': 'achat-amina-1' } });
    assert.equal(achat.statut, 200, JSON.stringify(achat.corps));
    const du = (await admin('GET', '/admin/v1/createurs')).corps.createurs.find((c) => c.id === 'amina').du;
    assert.equal(String(du), '700');
    assert.deepEqual(await verifierRegistre(pool), []);
  });

  test('sans numéro de versement, rien n’est versé', async () => {
    assert.deepEqual(await verserCreateurs(pool, versements, { minimum: 500n }), []);
  });

  test('le versement part, puis se confirme par le webhook signé', async () => {
    assert.equal((await admin('PATCH', '/admin/v1/createurs/amina/versement', { canal: 'cm.mtn', telephone: '670000000' })).corps.erreur, 'telephone_invalide');
    assert.equal((await admin('PATCH', '/admin/v1/createurs/amina/versement', { canal: 'cm.mtn', telephone: '+237670000000' })).statut, 200);
    const faits = await verserCreateurs(pool, versements, { minimum: 500n });
    assert.equal(faits.length, 1);
    assert.equal(faits[0].montant, '700');
    const t = notch.appels.find((x) => x.chemin === '/transfers' && x.methode === 'POST');
    assert.deepEqual(t.corps, { recipient: 'rcp_test_1', amount: 700, currency: 'XAF', description: 'Droplet Store · Amina' });
    assert.equal(t.entetes['X-Grant'], 'test_priv');
    // Le dû est à zéro dès l'envoi ; un second déclenchement ne verse pas deux fois.
    assert.deepEqual(await verserCreateurs(pool, versements, { minimum: 1n }), []);

    // Webhook mal signé : refusé.
    const ev = JSON.stringify({ id: 'evt_1', type: 'transfer.complete', data: { reference: faits[0].reference } });
    const faux = await fetch(`${env.base}/v1/rappels/notchpay`, { method: 'POST', headers: { 'X-Notch-Signature': 'abc' }, body: ev });
    assert.equal(faux.status, 401);
    // Bien signé : l'état est RELU chez Notch Pay, pas pris dans le corps.
    notch.transferts.set(faits[0].reference, 'complete');
    const sig = createHmac('sha256', SECRET).update(ev).digest('hex');
    const vrai = await fetch(`${env.base}/v1/rappels/notchpay`, { method: 'POST', headers: { 'X-Notch-Signature': sig }, body: ev });
    assert.equal(vrai.status, 200);
    const v = (await pool.query('select etat from versements where id = $1', [faits[0].versement])).rows[0];
    assert.equal(v.etat, 'reussi');
    assert.deepEqual(await verifierRegistre(pool), []);
  });

  test('un versement refusé rend la somme au créateur', async () => {
    const a = await acheteur('premium');
    await a.requete('POST', '/v1/achats', { produit: 'cadre_amina' }, { entetes: { 'Idempotency-Key': 'achat-amina-2' } });
    notch.refuserTransfert = true;
    const faits = await verserCreateurs(pool, versements, { minimum: 500n });
    assert.equal(faits.length, 1);
    assert.ok(faits[0].erreur);
    const du = (await admin('GET', '/admin/v1/createurs')).corps.createurs.find((c) => c.id === 'amina').du;
    assert.equal(String(du), '700');
    const v = (await pool.query("select etat from versements where createur = 'amina' order by cree_le desc limit 1")).rows[0];
    assert.equal(v.etat, 'echoue');
    assert.deepEqual(await verifierRegistre(pool), []);
    notch.refuserTransfert = false;
  });

  test('relecture : un versement en cours se termine sans webhook', async () => {
    const faits = await verserCreateurs(pool, versements, { minimum: 500n });
    notch.transferts.set(faits[0].reference, 'complete');
    await actualiserVersements(pool, versements);
    const v = (await pool.query('select etat from versements where id = $1', [faits[0].versement])).rows[0];
    assert.equal(v.etat, 'reussi');
  });
});

describe('Notch Pay : encaissement', () => {
  test('initier crée le paiement puis le lance sur le bon opérateur', async () => {
    const d = notchDouble();
    const f = creerNotchPay({ clePublique: 'test_pub' }, { fetch: d.fetch });
    const r = await f.initier({ reference: 'rch-1', montant: 500n, telephone: '699001122', description: 'Droplet Credits', operateur: 'orange' });
    assert.equal(r.refFournisseur, 'trx_1');
    assert.deepEqual(d.appels[0].corps, { amount: 500, currency: 'XAF', phone: '+237699001122', reference: 'rch-1', description: 'Droplet Credits' });
    assert.deepEqual(d.appels[1].corps, { channel: 'cm.orange', data: { phone: '+237699001122' } });
    assert.equal(d.appels[0].entetes.Authorization, 'test_pub');
    assert.equal(d.appels[0].entetes['X-Grant'], undefined);
    assert.equal((await f.statut('trx_1')).etat, 'en_attente');
    d.paiement = 'complete';
    assert.deepEqual(await f.statut('trx_1'), { etat: 'reussie', montant: 500n, devise: 'XAF', message: 'complete' });
    d.paiement = 'expired';
    assert.equal((await f.statut('trx_1')).etat, 'echouee');
  });
});
