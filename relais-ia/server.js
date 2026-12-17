// ============================================================================
// RELAIS IA DE DROPLET
// ----------------------------------------------------------------------------
// L'Assistant en ligne sans clé à fournir. Le téléphone envoie exactement la
// requête que Groq attend ; le relais y ajoute la clé (variable
// d'environnement GROQ_API_KEY, jamais dans le code) et renvoie le flux tel
// quel.
//
// Contrat fixé côté app dans lib/core/services/groq_service.dart :
//   POST /v1/ia                 → chat/completions (flux SSE ou JSON)
//   POST /v1/ia/transcriptions  → audio/transcriptions (multipart)
//   429 {"erreur":"quota","reinitialisation":"<ISO 8601>"} au-delà du quota
//
// ⚠️ RIEN DU CONTENU N'EST JOURNALISÉ. Ni les messages, ni les réponses, ni
// l'audio. Le relais ne garde qu'un compteur par installation et par IP,
// en mémoire, remis à zéro chaque jour à minuit UTC.
// ============================================================================
import http from 'node:http';

export const MODELES_AUTORISES = new Set([
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'qwen/qwen3.8-27b',
  'minimaxai/minimax-m2.7',
  'meta-llama/llama-prompt-guard-2-86m',
  'llama-3.1-8b-instant',
  'whisper-large-v3-turbo',
]);

const GROQ = process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1';
const TAILLE_MAX_CHAT = 1024 * 1024; // 1 Mo : texte + 3 images réduites
const TAILLE_MAX_AUDIO = 20 * 1024 * 1024;
const JETONS_MAX = 8192;

export function config(env = process.env) {
  return {
    cle: env.GROQ_API_KEY || '',
    quotaInstall: Number(env.QUOTA_PAR_INSTALLATION || 40),
    quotaIp: Number(env.QUOTA_PAR_IP || 300),
    quotaGlobal: Number(env.QUOTA_GLOBAL || 20000),
  };
}

/** Compteurs du jour (UTC), en mémoire. */
export class Compteurs {
  constructor(maintenant = () => new Date()) {
    this.maintenant = maintenant;
    this.jour = '';
    this.parCle = new Map();
    this.total = 0;
  }
  _verifierJour() {
    const j = this.maintenant().toISOString().slice(0, 10);
    if (j !== this.jour) {
      this.jour = j;
      this.parCle.clear();
      this.total = 0;
    }
  }
  reinitialisation() {
    const d = this.maintenant();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString();
  }
  /** Compte une requête ; rend false si une des limites est atteinte. */
  prendre(install, ip, cfg) {
    this._verifierJour();
    const ki = `i:${install}`;
    const kp = `p:${ip}`;
    const ni = this.parCle.get(ki) || 0;
    const np = this.parCle.get(kp) || 0;
    if (ni >= cfg.quotaInstall || np >= cfg.quotaIp || this.total >= cfg.quotaGlobal) return false;
    this.parCle.set(ki, ni + 1);
    this.parCle.set(kp, np + 1);
    this.total += 1;
    return true;
  }
}

function lireCorps(req, max) {
  return new Promise((ok, ko) => {
    const morceaux = [];
    let taille = 0;
    req.on('data', (m) => {
      taille += m.length;
      if (taille > max) {
        ko(Object.assign(new Error('trop gros'), { code: 413 }));
        req.destroy();
        return;
      }
      morceaux.push(m);
    });
    req.on('end', () => ok(Buffer.concat(morceaux)));
    req.on('error', ko);
  });
}

function json(res, code, objet, entetes = {}) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...entetes });
  res.end(JSON.stringify(objet));
}

/** Identifiant d'installation : aléatoire côté app, 16 à 64 caractères sûrs. */
export function installValide(v) {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(v);
}

function ipDe(req) {
  const fw = req.headers['x-forwarded-for'];
  return (typeof fw === 'string' && fw.split(',')[0].trim()) || req.socket.remoteAddress || '?';
}

async function relayer(res, reponse) {
  const entetes = { 'Content-Type': reponse.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-store' };
  res.writeHead(reponse.status, entetes);
  if (!reponse.body) return res.end();
  for await (const morceau of reponse.body) res.write(morceau);
  res.end();
}

export function creerServeur({ cfg = config(), compteurs = new Compteurs(), fetchFn = fetch } = {}) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      if (req.method === 'GET' && url.pathname === '/sante') {
        return json(res, 200, { ok: true, cle: cfg.cle ? 'présente' : 'absente' });
      }
      const chat = url.pathname === '/v1/ia';
      const audio = url.pathname === '/v1/ia/transcriptions';
      if (req.method !== 'POST' || (!chat && !audio)) return json(res, 404, { erreur: 'introuvable' });
      if (!cfg.cle) return json(res, 503, { erreur: 'relais_non_configure' });

      const install = req.headers['x-droplet-install'];
      if (!installValide(install)) return json(res, 400, { erreur: 'installation' });

      const corps = await lireCorps(req, chat ? TAILLE_MAX_CHAT : TAILLE_MAX_AUDIO);
      let envoi = corps;
      if (chat) {
        let o;
        try {
          o = JSON.parse(corps.toString('utf8'));
        } catch {
          return json(res, 400, { erreur: 'json' });
        }
        if (!MODELES_AUTORISES.has(o.model)) return json(res, 400, { erreur: 'modele' });
        if (!Array.isArray(o.messages) || o.messages.length === 0) return json(res, 400, { erreur: 'messages' });
        const max = Number(o.max_completion_tokens || o.max_tokens || 1024);
        o.max_completion_tokens = Math.min(Math.max(1, max), JETONS_MAX);
        delete o.max_tokens;
        delete o.user;
        envoi = Buffer.from(JSON.stringify(o));
      } else {
        const modele = /name="model"\r\n\r\n([^\r]+)/.exec(corps.toString('latin1'));
        if (!modele || !MODELES_AUTORISES.has(modele[1])) return json(res, 400, { erreur: 'modele' });
      }

      if (!compteurs.prendre(install, ipDe(req), cfg)) {
        return json(res, 429, { erreur: 'quota', reinitialisation: compteurs.reinitialisation() });
      }

      const reponse = await fetchFn(`${GROQ}/${chat ? 'chat/completions' : 'audio/transcriptions'}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.cle}`,
          'Content-Type': chat ? 'application/json' : req.headers['content-type'],
        },
        body: envoi,
      });
      return await relayer(res, reponse);
    } catch (e) {
      if (e && e.code === 413) return json(res, 413, { erreur: 'trop_gros' });
      // Seul le type d'erreur est noté, jamais la requête.
      console.error('[relais-ia] échec', e && e.name);
      if (!res.headersSent) return json(res, 502, { erreur: 'amont' });
      res.end();
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 8080);
  creerServeur().listen(port, () => console.log(`[relais-ia] prêt sur ${port}`));
}
