// ============================================================================
// LES GUIDES DROPLET CERTIFIED — 20 courtes vidéos, en 10 langues.
// ----------------------------------------------------------------------------
// Le service ne sert que le manifeste : quelles vidéos existent, leur titre,
// leur poids et leur adresse. Les fichiers eux-mêmes vivent là où
// GUIDES_BASE_URL le dit (un stockage public), sous la forme
//   <base>/guide-<langue>-<nn>.mp4   et   <base>/guide-<langue>-<nn>.jpg
// Tant que GUIDES_BASE_URL n'est pas réglée, la liste est vide : l'app
// n'affiche pas de vidéo qui n'existe pas.
//
// version=play : sans les guides des fonctions payantes (la version Google
// Play n'a ni achat dans l'app ni renvoi vers un autre moyen de paiement).
// ============================================================================

import { readFileSync } from 'node:fs';

const DONNEES = JSON.parse(readFileSync(new URL('./guides-donnees.json', import.meta.url), 'utf8'));
export const LANGUES_GUIDES = ['fr', 'en', 'es', 'pt', 'de', 'it', 'ru', 'zh', 'ar', 'hi'];

export function manifesteGuides({ base, langue, version }, donnees = DONNEES) {
  const l = LANGUES_GUIDES.includes(langue) ? langue : 'en';
  const play = version === 'play';
  const racine = (base || '').replace(/\/+$/, '');
  const guides = !racine ? [] : donnees.guides
    .filter((g) => !(play && g.payant))
    .filter((g) => g.fichiers[l])
    .map((g) => {
      const nn = String(g.n).padStart(2, '0');
      return {
        n: g.n,
        id: g.id,
        payant: g.payant,
        titre: g.titres[l],
        video: `${racine}/guide-${l}-${nn}.mp4`,
        miniature: `${racine}/guide-${l}-${nn}.jpg`,
        octets: String(g.fichiers[l].octets),
        duree: g.fichiers[l].duree,
      };
    });
  // Le premier message de la conversation, avant les vidéos.
  const intro = guides.length ? (donnees.intro?.[l] ?? '') : '';
  return { version: donnees.version, langue: l, total: donnees.guides.length, intro, guides };
}
