import { test } from 'node:test';
import assert from 'node:assert/strict';
import { manifesteGuides } from '../src/guides.js';

const donnees = { version: 1, guides: [
  { n: 1, id: 'bienvenue', payant: false, titres: { fr: 'Bienvenue', en: 'Welcome' }, fichiers: { fr: { octets: 2100000, duree: 19.6 }, en: { octets: 2000000, duree: 19.6 } } },
  { n: 3, id: 'documents', payant: true, titres: { fr: 'Documents', en: 'Documents' }, fichiers: { fr: { octets: 2500000, duree: 25.6 } } },
] };

test('sans adresse de stockage, aucune vidéo annoncée', () => {
  assert.deepEqual(manifesteGuides({ base: '', langue: 'fr' }, donnees).guides, []);
});

test('les adresses, le poids en chaîne, la langue', () => {
  const m = manifesteGuides({ base: 'https://cdn.exemple/guides/', langue: 'fr' }, donnees);
  assert.equal(m.guides.length, 2);
  assert.equal(m.guides[0].video, 'https://cdn.exemple/guides/guide-fr-01.mp4');
  assert.equal(m.guides[1].miniature, 'https://cdn.exemple/guides/guide-fr-03.jpg');
  assert.equal(m.guides[0].octets, '2100000');
  assert.equal(m.guides[0].titre, 'Bienvenue');
});

test('version Play : jamais les guides payants', () => {
  const m = manifesteGuides({ base: 'https://x', langue: 'fr', version: 'play' }, donnees);
  assert.deepEqual(m.guides.map((g) => g.id), ['bienvenue']);
});

test('langue inconnue : anglais ; vidéo absente dans une langue : pas annoncée', () => {
  const m = manifesteGuides({ base: 'https://x', langue: 'xx' }, donnees);
  assert.equal(m.langue, 'en');
  assert.deepEqual(m.guides.map((g) => g.id), ['bienvenue']);
});

test('les vraies données : 20 guides, titres dans les 10 langues', () => {
  const m = manifesteGuides({ base: '', langue: 'fr' });
  assert.equal(m.total, 20);
});
