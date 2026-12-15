import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { verifierJournal } from '../src/journal.js';
import { appareil, baseNeuve, demarrer, fournisseurDouble } from './outils.js';

let pool;
let env;
let op;
before(async () => {
  pool = await baseNeuve();
  op = fournisseurDouble('double');
  env = await demarrer({ pool, fournisseur: op });
});
after(async () => {
  env.serveur.close();
  await pool.end();
});

describe('supprimer son compte', () => {
  test('un compte vide se supprime, puis plus rien n’est accepté', async () => {
    const a = appareil(env);
    await a.enregistrer();
    const r = await a.requete('DELETE', '/v1/compte', {});
    assert.equal(r.statut, 200, JSON.stringify(r.corps));
    assert.equal(r.corps.supprime, true);
    assert.equal((await a.requete('GET', '/v1/moi')).corps.erreur, 'appareil_revoque');
    const ligne = (await pool.query('select supprime_le from comptes where id = $1', [a.compte])).rows[0];
    assert.ok(ligne.supprime_le);
  });

  test('le même compte ne peut plus rattacher un appareil', async () => {
    const a = appareil(env);
    await a.enregistrer();
    await a.requete('DELETE', '/v1/compte', {});
    const b = appareil(env, { compte: a.compte });
    const r = await b.enregistrer();
    assert.equal(r.statut, 410);
    assert.equal(r.corps.erreur, 'compte_supprime');
  });

  test('un solde non nul demande une confirmation explicite', async () => {
    const a = appareil(env);
    await a.enregistrer();
    const rec = await a.requete('POST', '/v1/recharges', { palier: 'starter', operateur: 'mtn', telephone: '+237 6 99 00 11 22' }, { entetes: { 'Idempotency-Key': 'suppr-solde-1' } });
    assert.equal(rec.statut, 200, JSON.stringify(rec.corps));
    op.regler(rec.corps.id, { etat: 'reussie' });
    await a.requete('GET', `/v1/recharges/${rec.corps.id}`);
    const refus = await a.requete('DELETE', '/v1/compte', {});
    assert.equal(refus.statut, 409);
    assert.equal(refus.corps.erreur, 'solde_non_nul');
    assert.equal(refus.corps.solde, '100');
    const ok = await a.requete('DELETE', '/v1/compte', { abandonnerSolde: true });
    assert.equal(ok.statut, 200);
    assert.equal((await verifierJournal(pool)).ok, true);
  });
});
