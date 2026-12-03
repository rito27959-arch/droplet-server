// ============================================================================
// LA LECTURE D'UN SMS D'OPÉRATEUR — sans API, à partir du texte reçu.
// ----------------------------------------------------------------------------
// MTN et Orange envoient au titulaire d'un compte Mobile Money un SMS à
// chaque mouvement. Ce module en tire ce qui sert à créditer :
//
//   sens          credit | debit | autre
//   montant       entier, en francs CFA
//   numero        le numéro du payeur, s'il figure dans le texte
//   idTransaction l'identifiant de l'opérateur, s'il figure
//   soldeApres    le nouveau solde, s'il figure — c'est le garde-fou contre
//                 les faux SMS : il doit suivre exactement le solde précédent
//
// ⚠️ LES FORMATS EXACTS NE SONT PAS PUBLIÉS par les opérateurs. Ce lecteur
// est volontairement tolérant sur la forme (accents, espaces, majuscules,
// séparateurs de milliers) et strict sur le fond : s'il hésite, il ne rend
// rien, et le SMS part « à revoir » au lieu de créditer au hasard.
// Les motifs se règlent ici, à partir de vrais SMS, sans toucher au reste.
// ============================================================================

/** Minuscules, sans accents, espaces simples. */
export function normaliser(t) {
  return String(t ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[  ]/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

// Un montant : chiffres avec séparateurs de milliers (espace, point,
// virgule, apostrophe), suivi de l'unité. Les décimales « ,00 » sont
// acceptées et ignorées ; toute autre décimale rend le montant illisible.
const MONTANT = String.raw`(\d{1,3}(?:[ .,']\d{3})+|\d+)(?:[.,](\d{1,2}))?\s*(?:fcfa|f ?cfa|xaf|frs?\b|f\b)`;

const CREDIT = [
  /\b(?:vous avez|you have) re[cç]u\b/, /\brecu\b.*\bde\b/, /\breceived\b/,
  /\btransfert re[cç]u\b/, /\bdepot\b.*\b(?:effectue|recu)\b/, /\bcredite?\b/,
];
const DEBIT = [
  /\b(?:vous avez|you have) (?:envoye|sent|transfere|paye|retire)\b/, /\bretrait\b/, /\bpaiement (?:de|effectue)\b/,
  /\bdebit(?:e)?\b/, /\btransfert (?:de .* )?(?:vers|a|au)\b/, /\bachat\b/,
];

function entier(chiffres, decimales) {
  if (decimales && !/^0+$/.test(decimales)) return null; // pas de centimes en XAF
  const net = chiffres.replace(/[ .,']/g, '');
  if (!/^\d{1,12}$/.test(net)) return null;
  return BigInt(net);
}

/** Premier montant qui suit `apres` dans le texte (ou le premier tout court). */
function montantApres(t, apres) {
  const depuis = apres ? t.search(apres) : 0;
  const zone = depuis >= 0 ? t.slice(depuis) : t;
  const m = new RegExp(MONTANT).exec(zone);
  return m ? entier(m[1], m[2]) : null;
}

/** Le nouveau solde : « nouveau solde : 12 500 FCFA », « new balance is 12500 XAF »… */
function solde(t) {
  const m = new RegExp(String.raw`(?:nouveau solde|new balance|solde (?:actuel|disponible)?)\s*(?:est|is|:|=)?\s*(?:de\s*)?` + MONTANT).exec(t);
  return m ? entier(m[1], m[2]) : null;
}

/** L'identifiant de la transaction, tel que l'opérateur l'écrit. */
function idTransaction(brut) {
  const m = /(?:transaction\s*id|trans(?:action)?\.?\s*id|id\s*(?:de\s*)?transaction|txn\s*id|ref(?:erence)?\.?|id)\s*[:#.]?\s*([A-Za-z0-9][A-Za-z0-9.\-]{5,40})/i.exec(brut);
  if (!m) return null;
  const v = m[1].replace(/[.\-]+$/, '');
  return /\d/.test(v) ? v : null; // un identifiant sans chiffre est un mot, pas une référence
}

/** Le numéro du payeur : 6XXXXXXXX, avec ou sans 237, hors numéro de réception. */
function numero(t, exclus) {
  const re = /(?<!\d)(?:\+?237[ .]?)?(6(?:[ .]?\d){8})(?!\d)/g;
  let m;
  while ((m = re.exec(t))) {
    const local = m[1].replace(/\D/g, '');
    if (!exclus.includes(local)) return local;
  }
  return null;
}

/**
 * Lit un SMS d'opérateur. `exclus` : les numéros de réception de Droplet,
 * pour ne pas les prendre pour celui du payeur.
 */
export function lireSms(corps, { exclus = [] } = {}) {
  const t = normaliser(corps);
  const estDebit = DEBIT.some((r) => r.test(t));
  const estCredit = !estDebit && CREDIT.some((r) => r.test(t));
  const sens = estCredit ? 'credit' : estDebit ? 'debit' : 'autre';
  // Le montant du mouvement est celui qui suit le verbe ; jamais le solde.
  const verbe = estCredit ? /re[cç]u|received|depot|credite?/ : estDebit ? /envoye|sent|transfere|paye|retire|retrait|paiement|debit|achat/ : null;
  let montant = montantApres(t, verbe);
  const s = solde(t);
  // Si le seul montant trouvé est le solde, on n'a pas le montant du mouvement.
  if (montant !== null && s !== null && montant === s && (t.match(new RegExp(MONTANT, 'g')) ?? []).length < 2) montant = null;
  return {
    sens,
    montant,
    numero: numero(t, exclus),
    idTransaction: idTransaction(String(corps ?? '')),
    soldeApres: s,
  };
}
