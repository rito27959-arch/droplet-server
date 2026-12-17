// ============================================================================
// L'API HTTP DE DROPLET PAY.
// ----------------------------------------------------------------------------
//   GET  /sante
//   GET  /v1/catalogue                      public
//   GET  /v1/operateurs                     public : MTN / Orange disponibles ?
//   GET  /v1/guides?langue=&version=        public : les vidéos Droplet Certified (version=play sans les payants)
//   POST /v1/appareils                      signé (X-Droplet-Cle) + attestation Droplet ID
//   DELETE /v1/compte                       signé ; { abandonnerSolde? } — supprime le compte
//   GET  /v1/moi                            signé : compte, solde, droits actifs
//   GET  /v1/historique?avant=&limite=      signé
//   POST /v1/recharges                      signé + Idempotency-Key
//   GET  /v1/recharges/:id                  signé : relit l'opérateur si en attente
//   POST /v1/achats                         signé + Idempotency-Key
//   POST|PUT /v1/rappels/mtn/:id            rappel MTN (corps ignoré)
//   POST /v1/rappels/fapshi                 rappel Fapshi (seul transId est lu)
//   POST /v1/renouvellements                signé : {produit, actif} renouvellement auto depuis les DC
//   POST /relais/v1/sms                     téléphone relais, signé HMAC (RELAIS_CLE)
//   GET  /relais/v1/etat                    expéditeurs à transmettre
//
// Le chemin signé est le chemin complet, requête comprise (`/v1/historique?avant=12`).
// Les entiers d'argent voyagent en CHAÎNES dans le JSON : un nombre JSON
// passe par un flottant dans la plupart des langages.
// ============================================================================

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import http from 'node:http';

import { acheter, droitsActifs } from './achats.js';
import { jetonValide, routeAdmin } from './admin.js';
import { catalogueExpose } from './catalogue.js';
import { manifesteGuides } from './guides.js';
import { supprimerCompte } from './compte.js';
import { enTransaction } from './db.js';
import { verifierAttestation } from './jetons.js';
import { journaliser } from './journal.js';
import { actualiserRecharge, creerRecharge, exposerRecharge } from './recharges.js';
import { recevoirSms } from './relais.js';
import { etatRenouvellements, reglerRenouvellement } from './renouvellement.js';
import { assurerCompteRegistre, codePortefeuille, ErreurMetier, historique, solde } from './registre.js';
import { verifierRequete } from './signature.js';
import { appliquerEtat, clientVersements, etatDeStatut } from './versements.js';
import { candidater, etatCreateur, proposerProduit, reglerVersement } from './espace_createur.js';

const TAILLE_MAX = 16 * 1024;

function json(res, statut, corps) {
  const texte = JSON.stringify(corps, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
  res.writeHead(statut, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(texte);
}

function lireCorps(req) {
  return new Promise((ok, ko) => {
    let n = 0;
    const morceaux = [];
    req.on('data', (m) => {
      n += m.length;
      if (n > TAILLE_MAX) {
        ko(new ErreurMetier('corps_trop_grand', 413));
        req.destroy();
      } else morceaux.push(m);
    });
    req.on('end', () => ok(Buffer.concat(morceaux).toString('utf8')));
    req.on('error', ko);
  });
}

function analyser(texte) {
  if (!texte) return {};
  try {
    const v = JSON.parse(texte);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch {}
  throw new ErreurMetier('json_invalide');
}

export function creerApp({ pool, config, fournisseurs, clePriveeRecus, versements = clientVersements(config.fournisseurs.notchpay) }) {
  async function signe(req, chemin, corps) {
    return enTransaction(pool, (c) => verifierRequete(c, {
      methode: req.method, chemin, entetes: req.headers, corps, fenetre: config.fenetreSignature,
    }));
  }

  /** Idempotence : la même clé rend la même réponse, sans refaire l'action. */
  async function idempotent(req, compte, chemin, corps, action) {
    const cle = req.headers['idempotency-key'];
    if (!cle || !/^[A-Za-z0-9_-]{8,100}$/.test(cle)) throw new ErreurMetier('cle_idempotence_requise');
    const empreinte = createHash('sha256').update(`${req.method}\n${chemin}\n${corps}`).digest('hex');
    const ins = await pool.query(
      'insert into idempotence (compte, cle, empreinte) values ($1, $2, $3) on conflict do nothing',
      [compte, cle, empreinte],
    );
    if (!ins.rowCount) {
      const ex = (await pool.query('select empreinte, statut, reponse from idempotence where compte = $1 and cle = $2', [compte, cle])).rows[0];
      if (ex.empreinte !== empreinte) throw new ErreurMetier('cle_idempotence_reutilisee', 422);
      if (ex.statut === null) throw new ErreurMetier('requete_en_cours', 409);
      return { statut: ex.statut, corps: ex.reponse };
    }
    try {
      const corpsRep = await action(cle);
      const propre = JSON.parse(JSON.stringify(corpsRep, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
      await pool.query('update idempotence set statut = 200, reponse = $3 where compte = $1 and cle = $2', [compte, cle, propre]);
      return { statut: 200, corps: propre };
    } catch (e) {
      // Une erreur ne se mémorise pas : après une recharge, le même achat
      // refusé pour solde insuffisant doit pouvoir être retenté.
      await pool.query('delete from idempotence where compte = $1 and cle = $2', [compte, cle]);
      throw e;
    }
  }

  async function router(req, res) {
    // L'adresse vue par le client (derrière le proxy de Railway) : sert au code
    // d'appairage du relais. ADRESSE_PUBLIQUE, si elle est réglée, prime.
    const hote = config.adressePublique || `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers.host || 'local'}`;
    const url = new URL(req.url, hote);
    const p = url.pathname;
    const chemin = `${url.pathname}${url.search}`;
    const corps = req.method === 'GET' ? '' : await lireCorps(req);
    let m;

    if (req.method === 'GET' && p === '/sante') return json(res, 200, { ok: true });
    if (req.method === 'GET' && p === '/v1/catalogue') return json(res, 200, await catalogueExpose(pool));
    if (req.method === 'GET' && p === '/v1/guides') {
      return json(res, 200, manifesteGuides({ base: config.guidesBase, langue: url.searchParams.get('langue'), version: url.searchParams.get('version') }));
    }
    if (req.method === 'GET' && p === '/v1/operateurs') {
      const etat = (op) => {
        const f = fournisseurs.pour(op);
        if (f?.mode === 'sms') return { disponible: true, via: 'sms', sandbox: false };
        return f ? { disponible: true, via: f.nom, sandbox: f.nom === 'mtn' ? config.fournisseurs.mtn.environnement === 'sandbox' : f.nom === 'fapshi' ? config.fournisseurs.fapshi.base.includes('sandbox') : f.nom === 'notchpay' ? f.test : true } : { disponible: false };
      };
      return json(res, 200, { mtn: etat('mtn'), orange: etat('orange') });
    }

    // ── Rappels des opérateurs : un simple « va relire » ──
    if ((req.method === 'POST' || req.method === 'PUT') && (m = p.match(/^\/v1\/rappels\/mtn\/([0-9a-f-]{36})$/))) {
      await actualiserRecharge(pool, fournisseurs, m[1], { ...config, source: 'rappel' }).catch(() => {});
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/v1/rappels/fapshi') {
      const transId = String(analyser(corps).transId ?? '');
      const r = await pool.query("select id from recharges where fournisseur = 'fapshi' and ref_fournisseur = $1", [transId]);
      if (r.rowCount) await actualiserRecharge(pool, fournisseurs, r.rows[0].id, { ...config, source: 'rappel' }).catch(() => {});
      return json(res, 200, { ok: true });
    }

    // ── Notch Pay : paiements et versements. La signature est vérifiée, et
    //    même signé, l'événement n'est qu'un « va relire » : l'état vient
    //    toujours de l'API de Notch Pay, jamais du corps reçu. ──
    if (req.method === 'POST' && p === '/v1/rappels/notchpay') {
      const secret = config.fournisseurs.notchpay?.secretWebhook;
      if (!secret) throw new ErreurMetier('webhook_non_configure', 503);
      const attendue = createHmac('sha256', secret).update(corps).digest('hex');
      const recue = String(req.headers['x-notch-signature'] ?? '');
      const ok = recue.length === attendue.length && timingSafeEqual(Buffer.from(recue), Buffer.from(attendue));
      if (!ok) throw new ErreurMetier('signature_invalide', 401);
      const ev = analyser(corps);
      const ref = String(ev?.data?.reference ?? '');
      const type = String(ev?.type ?? '');
      if (ref && type.startsWith('payment.')) {
        const r = await pool.query("select id from recharges where fournisseur = 'notchpay' and ref_fournisseur = $1", [ref]);
        if (r.rowCount) await actualiserRecharge(pool, fournisseurs, r.rows[0].id, { ...config, source: 'rappel' }).catch(() => {});
      } else if (ref && type.startsWith('transfer.')) {
        const v = await pool.query("select id from versements where ref_notchpay = $1 and etat = 'en_cours'", [ref]);
        if (v.rowCount) {
          const s = await versements.statut(ref).catch(() => null);
          if (s) await appliquerEtat(pool, v.rows[0].id, etatDeStatut(s), s);
        }
      }
      return json(res, 200, { ok: true });
    }

    // ── Le téléphone relais : SMS de l'opérateur, signés HMAC ──
    if (req.method === 'POST' && p === '/relais/v1/sms') {
      return json(res, 200, await recevoirSms(pool, config, fournisseurs, { entetes: req.headers, corps }));
    }
    if (req.method === 'GET' && p === '/relais/v1/etat') {
      // Pour l'écran du relais : ce qu'il doit transmettre. Aucun secret.
      return json(res, 200, {
        actif: Boolean(config.relais.cle),
        expediteurs: { mtn: config.relais.mtn.expediteurs, orange: config.relais.orange.expediteurs },
      });
    }

    // ── L'administration : une page, et son API derrière un jeton ──
    if (p === '/admin' || p.startsWith('/admin/')) {
      if (!config.adminEmpreinte) throw new ErreurMetier('introuvable', 404);
      if (req.method === 'GET' && (p === '/admin' || p === '/admin/')) {
        const page = await readFile(new URL('./admin.html', import.meta.url));
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
          'X-Frame-Options': 'DENY',
        });
        return res.end(page);
      }
      if (!jetonValide(req.headers.authorization, config.adminEmpreinte)) throw new ErreurMetier('non_autorise', 401);
      const r = await routeAdmin(pool, { methode: req.method, p, url, corps: corps ? analyser(corps) : {}, versements, config });
      if (!r) throw new ErreurMetier('introuvable', 404);
      return json(res, r.statut, r.corps);
    }

    // ── Enregistrement d'un appareil ──
    if (req.method === 'POST' && p === '/v1/appareils') {
      const qui = await signe(req, chemin, corps);
      if (!qui.cleBrute) throw new ErreurMetier('cle_requise', 400);
      const a = verifierAttestation(analyser(corps).attestation, config.dropletId, qui.cleBrute);
      return json(res, 200, await enTransaction(pool, async (c) => {
        await c.query('insert into comptes (id) values ($1) on conflict do nothing', [a.compte]);
        const supprime = await c.query('select 1 from comptes where id = $1 and supprime_le is not null', [a.compte]);
        if (supprime.rowCount) throw new ErreurMetier('compte_supprime', 410);
        const ex = await c.query('select compte, cle_pub, revoque_le from appareils where id = $1', [a.appareil]);
        if (ex.rowCount) {
          const e = ex.rows[0];
          if (e.compte !== a.compte || e.cle_pub !== a.cle || e.revoque_le) throw new ErreurMetier('appareil_conflit', 409);
        } else {
          await c.query('insert into appareils (id, compte, cle_pub) values ($1, $2, $3)', [a.appareil, a.compte, a.cle]);
          await journaliser(c, a.compte, 'appareil.enregistre', { appareil: a.appareil });
        }
        await assurerCompteRegistre(c, codePortefeuille(a.compte), 'portefeuille', a.compte);
        return { compte: a.compte, appareil: a.appareil };
      }));
    }

    // ── Tout le reste exige un appareil enregistré ──
    if (!p.startsWith('/v1/')) throw new ErreurMetier('introuvable', 404);
    const qui = await signe(req, chemin, corps);
    if (!qui.compte) throw new ErreurMetier('appareil_non_enregistre', 401);
    const compte = qui.compte;

    // ── Supprimer son compte (voir compte.js) ──
    if (req.method === 'DELETE' && p === '/v1/compte') {
      const { abandonnerSolde } = corps ? analyser(corps) : {};
      return json(res, 200, await enTransaction(pool, (c) => supprimerCompte(c, compte, { abandonnerSolde: abandonnerSolde === true })));
    }

    if (req.method === 'GET' && p === '/v1/moi') {
      const c = await pool.connect();
      try {
        return json(res, 200, {
          compte, solde: await solde(c, compte), droits: await droitsActifs(c, compte, clePriveeRecus),
          renouvellements: await etatRenouvellements(c, compte),
        });
      } finally {
        c.release();
      }
    }

    if (req.method === 'GET' && p === '/v1/historique') {
      const avant = url.searchParams.get('avant');
      const lignes = await historique(pool, compte, {
        avant: avant && /^\d+$/.test(avant) ? avant : null,
        limite: Number(url.searchParams.get('limite') || 30),
      });
      return json(res, 200, { lignes });
    }

    if (req.method === 'POST' && p === '/v1/recharges') {
      const b = analyser(corps);
      const r = await idempotent(req, compte, chemin, corps, () =>
        creerRecharge(pool, fournisseurs, { compte, palier: b.palier, operateur: b.operateur, telephone: b.telephone }));
      return json(res, r.statut, r.corps);
    }

    if (req.method === 'GET' && (m = p.match(/^\/v1\/recharges\/([0-9a-f-]{36})$/))) {
      const r = await pool.query('select * from recharges where id = $1 and compte = $2', [m[1], compte]);
      if (!r.rowCount) throw new ErreurMetier('recharge_inconnue', 404);
      const fini = r.rows[0].etat === 'reussie' || r.rows[0].etat === 'echouee';
      return json(res, 200, fini ? exposerRecharge(r.rows[0]) : await actualiserRecharge(pool, fournisseurs, m[1], config));
    }

    if (req.method === 'POST' && p === '/v1/renouvellements') {
      const b = analyser(corps);
      return json(res, 200, { renouvellements: await reglerRenouvellement(pool, { compte, produit: String(b.produit ?? ''), actif: b.actif === true }) });
    }

    if (req.method === 'POST' && p === '/v1/achats') {
      const b = analyser(corps);
      const r = await idempotent(req, compte, chemin, corps, (cle) =>
        enTransaction(pool, async (c) => {
          const a = await acheter(c, { compte, produit: b.produit, destinataire: b.destinataire ?? null, cle, clePrivee: clePriveeRecus });
          return { ...a, solde: await solde(c, compte) };
        }));
      return json(res, r.statut, r.corps);
    }

    // ── L'espace créateur (voir espace_createur.js) ──
    if (req.method === 'GET' && p === '/v1/createur') {
      const c = await pool.connect();
      try {
        return json(res, 200, await etatCreateur(c, compte));
      } finally {
        c.release();
      }
    }
    if (req.method === 'POST' && p === '/v1/createur/candidature') {
      return json(res, 201, await enTransaction(pool, (c) => candidater(c, compte, analyser(corps))));
    }
    if (req.method === 'POST' && p === '/v1/createur/produits') {
      return json(res, 201, await enTransaction(pool, (c) => proposerProduit(c, compte, analyser(corps))));
    }
    if (req.method === 'PUT' && p === '/v1/createur/versement') {
      return json(res, 200, await enTransaction(pool, (c) => reglerVersement(c, compte, analyser(corps))));
    }

    throw new ErreurMetier('introuvable', 404);
  }

  return http.createServer((req, res) => {
    router(req, res).catch((e) => {
      if (e instanceof ErreurMetier) return json(res, e.statut, e.details ? { erreur: e.code, ...e.details } : { erreur: e.code });
      console.error('[pay]', e);
      json(res, 500, { erreur: 'interne' });
    });
  });
}
