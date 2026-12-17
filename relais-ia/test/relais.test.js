import { test } from 'node:test';
import assert from 'node:assert/strict';
import { creerServeur, Compteurs } from '../server.js';

const cfg = { cle: 'cle-test', quotaInstall: 2, quotaIp: 100, quotaGlobal: 1000 };
const INSTALL = 'abcdefghijklmnop1234';

async function demarrer(fetchFn, c = cfg, compteurs = new Compteurs()) {
  const s = creerServeur({ cfg: c, compteurs, fetchFn });
  await new Promise((ok) => s.listen(0, ok));
  return { s, base: `http://127.0.0.1:${s.address().port}` };
}

function fauxGroq(appels) {
  return async (url, init) => {
    appels.push({ url, init });
    return new Response('data: {"choices":[{"delta":{"content":"Bonjour"}}]}\n\ndata: [DONE]\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  };
}

const corps = (m = 'openai/gpt-oss-120b') =>
  JSON.stringify({ model: m, messages: [{ role: 'user', content: 'salut' }], stream: true, max_completion_tokens: 999999 });

test('relaie le flux avec la clé du serveur, sans la renvoyer', async () => {
  const appels = [];
  const { s, base } = await demarrer(fauxGroq(appels));
  const r = await fetch(`${base}/v1/ia`, { method: 'POST', headers: { 'X-Droplet-Install': INSTALL, 'Content-Type': 'application/json' }, body: corps() });
  const texte = await r.text();
  assert.equal(r.status, 200);
  assert.match(texte, /Bonjour/);
  assert.equal(appels[0].init.headers.Authorization, 'Bearer cle-test');
  assert.ok(appels[0].url.endsWith('/chat/completions'));
  assert.equal(JSON.parse(appels[0].init.body).max_completion_tokens, 8192, 'jetons plafonnés');
  assert.ok(!texte.includes('cle-test'));
  s.close();
});

test('quota par installation : 429 avec la date de remise à zéro', async () => {
  const { s, base } = await demarrer(fauxGroq([]));
  const envoyer = () => fetch(`${base}/v1/ia`, { method: 'POST', headers: { 'X-Droplet-Install': INSTALL }, body: corps() });
  assert.equal((await envoyer()).status, 200);
  assert.equal((await envoyer()).status, 200);
  const r = await envoyer();
  assert.equal(r.status, 429);
  const j = await r.json();
  assert.equal(j.erreur, 'quota');
  assert.ok(!Number.isNaN(Date.parse(j.reinitialisation)));
  s.close();
});

test('refuse un modèle hors liste, une installation absente, une clé manquante', async () => {
  const { s, base } = await demarrer(fauxGroq([]));
  let r = await fetch(`${base}/v1/ia`, { method: 'POST', headers: { 'X-Droplet-Install': INSTALL }, body: corps('modele/tres-cher') });
  assert.equal(r.status, 400);
  r = await fetch(`${base}/v1/ia`, { method: 'POST', body: corps() });
  assert.equal(r.status, 400);
  s.close();
  const sansCle = await demarrer(fauxGroq([]), { ...cfg, cle: '' });
  r = await fetch(`${sansCle.base}/v1/ia`, { method: 'POST', headers: { 'X-Droplet-Install': INSTALL }, body: corps() });
  assert.equal(r.status, 503);
  sansCle.s.close();
});

test('un refus ne consomme pas de quota', async () => {
  const { s, base } = await demarrer(fauxGroq([]));
  await fetch(`${base}/v1/ia`, { method: 'POST', headers: { 'X-Droplet-Install': INSTALL }, body: 'pas du json' });
  assert.equal((await fetch(`${base}/v1/ia`, { method: 'POST', headers: { 'X-Droplet-Install': INSTALL }, body: corps() })).status, 200);
  assert.equal((await fetch(`${base}/v1/ia`, { method: 'POST', headers: { 'X-Droplet-Install': INSTALL }, body: corps() })).status, 200);
  s.close();
});

test('les compteurs repartent à zéro le lendemain (UTC)', () => {
  let t = new Date('2026-12-17T23:59:00Z');
  const c = new Compteurs(() => t);
  const lim = { quotaInstall: 1, quotaIp: 10, quotaGlobal: 10 };
  assert.equal(c.prendre('a', 'ip', lim), true);
  assert.equal(c.prendre('a', 'ip', lim), false);
  assert.equal(c.reinitialisation(), '2026-12-18T00:00:00.000Z');
  t = new Date('2026-12-18T00:00:01Z');
  assert.equal(c.prendre('a', 'ip', lim), true);
});

test('transcription : multipart transmis tel quel au bon point', async () => {
  const appels = [];
  const { s, base } = await demarrer(fauxGroq(appels));
  const f = new FormData();
  f.set('model', 'whisper-large-v3-turbo');
  f.set('file', new Blob([new Uint8Array([1, 2, 3])]), 'a.m4a');
  const r = await fetch(`${base}/v1/ia/transcriptions`, { method: 'POST', headers: { 'X-Droplet-Install': INSTALL }, body: f });
  assert.equal(r.status, 200);
  assert.ok(appels[0].url.endsWith('/audio/transcriptions'));
  assert.match(appels[0].init.headers['Content-Type'], /multipart\/form-data; boundary=/);
  s.close();
});
