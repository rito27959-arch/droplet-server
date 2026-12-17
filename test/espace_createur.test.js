import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { verifierRegistre } from '../src/registre.js';
import { appareil, baseNeuve, demarrer, fournisseurDouble } from './outils.js';

const jeton = 'jeton-admin-de-test-0123456789abcdefghijkl';
let pool;
let env;
const admin = (methode, chemin, corps) =>
  fetch(env.base + chemin, { method: methode, headers: { Authorization: `Bearer ${jeton}`, 'Content-Type': 'application/json' }, body: corps ? JSON.stringify(corps) : undefined })
    .then(async (r) => ({ statut: r.status, corps: await r.json() }));

before(async () => {
  pool = await baseNeuve();
  env = await demarrer({ pool, fournisseur: fournisseurDouble('double') });
});
after(async () => {
  env.serveur.close();
  await pool.end();
});

test('parcours complet : candidature, acceptation, article en revue, versement', async () => {
  const a = appareil(env);
  await a.enregistrer();

  let r = await a.requete('GET', '/v1/createur');
  assert.equal(r.statut, 200);
  assert.deepEqual(r.corps, { candidature: null, createur: null });

  r = await a.requete('POST', '/v1/createur/produits', { genre: 'cadre', nom: 'Soleil', prix: '500' });
  assert.equal(r.statut, 403, 'pas encore créatrice');

  r = await a.requete('POST', '/v1/createur/candidature', { nomPublic: 'Aïcha Créations', presentation: 'Cadres et thèmes.' });
  assert.equal(r.statut, 201);
  r = await a.requete('POST', '/v1/createur/candidature', { nomPublic: 'Encore' });
  assert.equal(r.statut, 409, 'une seule candidature en attente');
  assert.equal((await a.requete('GET', '/v1/createur')).corps.candidature.statut, 'en_attente');

  const liste = await admin('GET', '/admin/v1/candidatures');
  assert.equal(liste.corps.candidatures[0].nom_public, 'Aïcha Créations');
  r = await admin('POST', `/admin/v1/candidatures/${a.compte}`, { decision: 'accepter' });
  assert.equal(r.statut, 200);
  assert.equal(r.corps.createur, 'aicha_creations');

  r = await a.requete('POST', '/v1/createur/produits', { genre: 'cadre', nom: 'Soleil d’Adamaoua', prix: '500', description: 'Un cadre doré.' });
  assert.equal(r.statut, 201);
  assert.equal(r.corps.statut, 'en_revue');
  // Rien n'est public tant que la modération n'a pas publié.
  const cat = await (await fetch(`${env.base}/v1/catalogue`)).json();
  assert.ok(!JSON.stringify(cat).includes(r.corps.cle));
  const mod = await admin('GET', '/admin/v1/moderation');
  assert.ok(mod.corps.aRevoir.some((p) => p.cle === r.corps.cle));

  for (const [corps, code] of [
    [{ genre: 'pro', nom: 'Pro', prix: '500' }, 'genre_inconnu'],
    [{ genre: 'cadre', nom: 'X', prix: '500' }, 'nom_invalide'],
    [{ genre: 'cadre', nom: 'Bon nom', prix: '50' }, 'prix_hors_limites'],
    [{ genre: 'cadre', nom: 'Bon nom', prix: 500 }, 'prix_invalide'],
  ]) {
    const x = await a.requete('POST', '/v1/createur/produits', corps);
    assert.equal(x.corps.erreur, code);
  }

  r = await a.requete('PUT', '/v1/createur/versement', { canal: 'cm.mtn', telephone: '+237 6 77 12 34 56' });
  assert.equal(r.statut, 200);
  assert.equal(r.corps.telephone, '••• 56');
  assert.equal((await a.requete('PUT', '/v1/createur/versement', { canal: 'cm.mtn', telephone: '12345' })).corps.erreur, 'telephone_invalide');

  const etat = (await a.requete('GET', '/v1/createur')).corps.createur;
  assert.equal(etat.nomPublic, 'Aïcha Créations');
  assert.equal(etat.du, '0');
  assert.equal(etat.produits.length, 1);
  assert.equal(etat.versement.telephone, '••• 56');
  assert.ok(!JSON.stringify(etat).includes('771234'), 'le numéro complet ne ressort jamais');
  assert.deepEqual(await verifierRegistre(pool), []);
});

test('une candidature refusée peut être renouvelée', async () => {
  const b = appareil(env);
  await b.enregistrer();
  await b.requete('POST', '/v1/createur/candidature', { nomPublic: 'Paul' });
  assert.equal((await admin('POST', `/admin/v1/candidatures/${b.compte}`, { decision: 'refuser' })).corps.erreur, 'motif_requis');
  await admin('POST', `/admin/v1/candidatures/${b.compte}`, { decision: 'refuser', motif: 'Portfolio manquant' });
  const e = (await b.requete('GET', '/v1/createur')).corps.candidature;
  assert.equal(e.statut, 'refusee');
  assert.equal(e.motif, 'Portfolio manquant');
  assert.equal((await b.requete('POST', '/v1/createur/candidature', { nomPublic: 'Paul Essomba' })).statut, 201);
});
