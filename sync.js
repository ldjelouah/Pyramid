/* Pyramid — synchronisation entre appareils via un gist GitHub secret.
 * Ce fichier ne connaît ni l'écran ni le stockage local : il compare des versions et parle à GitHub.
 */
(() => {
  'use strict';

  const API = 'https://api.github.com';
  const FILE_NAME = 'pyramid-sync.json';
  const TIMEOUT_MS = 20000;

  // ---------- Comparaison ----------
  /** Texte identique pour deux montantes identiques, quel que soit l'ordre des champs.
   *  `view` (écran affiché) est propre à chaque appareil : il ne compte pas comme un changement. */
  function canonical(ladder) {
    const sort = (v) => {
      if (Array.isArray(v)) return v.map(sort);
      if (v && typeof v === 'object') {
        return Object.keys(v).sort().reduce((o, k) => { o[k] = sort(v[k]); return o; }, {});
      }
      return v;
    };
    const copy = JSON.parse(JSON.stringify(ladder));
    delete copy.view;
    return JSON.stringify(sort(copy));
  }

  /** Fusion à trois versions, montante par montante : ici (local), GitHub (remote), et la dernière
   *  version commune connue de cet appareil (base, { id: texte canonique }).
   *  Un seul côté a changé : il gagne. Les deux ont changé : conflit, on ne touche à rien.
   *  Une suppression ne l'emporte jamais sur une modification faite de l'autre côté. */
  function merge(local, remote, base) {
    const localById = new Map(local.map((l) => [l.id, l]));
    const remoteById = new Map(remote.map((l) => [l.id, l]));
    const out = { ladders: [], push: [], base: {}, taken: [], removed: [], conflicts: [], needsPush: false };
    new Set([...localById.keys(), ...remoteById.keys()]).forEach((id) => {
      const l = localById.get(id);
      const r = remoteById.get(id);
      const L = l ? canonical(l) : null;
      const R = r ? canonical(r) : null;
      const B = Object.prototype.hasOwnProperty.call(base, id) ? base[id] : null;
      const keepLocal = () => {
        if (l) { out.ladders.push(l); out.push.push(l); }
        if (B !== null) out.base[id] = B;
        out.needsPush = true;
      };
      const takeRemote = () => {
        if (r) { out.ladders.push(r); out.push.push(r); out.base[id] = R; out.taken.push(id); } else out.removed.push(id);
      };
      if (L === R) { out.ladders.push(l); out.push.push(l); out.base[id] = R; }
      else if (L === B) takeRemote();
      else if (R === B) keepLocal();
      else if (R === null) keepLocal();
      else if (L === null) takeRemote();
      else {
        out.ladders.push(l);
        out.push.push(r);
        if (B !== null) out.base[id] = B;
        out.conflicts.push({ id, local: l, remote: r });
      }
    });
    return out;
  }

  // ---------- GitHub ----------
  class SyncError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }

  async function request(token, method, path, body) {
    const headers = { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}` };
    if (body) headers['Content-Type'] = 'application/json';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      let res;
      try {
        res = await fetch(API + path, {
          method,
          headers,
          body: body ? JSON.stringify(body) : undefined,
          cache: 'no-store', // GitHub autorise 60 s de cache : on relirait une ancienne version
          signal: ctrl.signal,
        });
      } catch {
        throw new SyncError('network', 'GitHub est injoignable.');
      }
      if (res.status === 401) throw new SyncError('auth', 'La clé GitHub est refusée ou a expiré.');
      if (res.status === 404) throw new SyncError('missing', 'Sauvegarde introuvable sur GitHub.');
      if (res.status === 403 || res.status === 429) {
        throw new SyncError('denied', 'GitHub refuse la demande : trop de demandes, ou la clé n\'a pas le droit « gist ».');
      }
      if (!res.ok) throw new SyncError('server', `GitHub a répondu par une erreur (${res.status}).`);
      try {
        return await res.json();
      } catch {
        throw new SyncError('network', 'La réponse de GitHub est incomplète.');
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /** Le gist de l'app sur ce compte, ou null. Le plus ancien s'il y en a plusieurs, pour que tous les appareils choisissent le même. */
  async function findGist(token) {
    const found = [];
    for (let page = 1; page <= 30; page += 1) {
      const list = await request(token, 'GET', `/gists?per_page=100&page=${page}`);
      found.push(...list.filter((g) => g.files && g.files[FILE_NAME]));
      if (list.length < 100) break;
    }
    found.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    return found.length ? found[0].id : null;
  }

  async function readGist(token, id) {
    const gist = await request(token, 'GET', `/gists/${encodeURIComponent(id)}`);
    const file = gist.files && gist.files[FILE_NAME];
    if (!file) throw new SyncError('missing', 'Sauvegarde introuvable sur GitHub.');
    let doc = null;
    if (!file.truncated) {
      try { doc = JSON.parse(file.content); } catch { /* traité juste après */ }
    }
    // Contenu illisible : on s'arrête, surtout sans l'écraser.
    if (!doc || !Array.isArray(doc.ladders)) throw new SyncError('corrupt', 'La sauvegarde GitHub est illisible.');
    return doc;
  }

  const filesOf = (doc) => ({ [FILE_NAME]: { content: JSON.stringify(doc) } });

  async function createGist(token, doc) {
    try {
      const gist = await request(token, 'POST', '/gists', { description: 'Pyramid : synchronisation des montantes', public: false, files: filesOf(doc) });
      return gist.id;
    } catch (e) {
      // GitHub répond « introuvable » quand la clé n'a pas le droit de créer un gist.
      if (e.code === 'missing') throw new SyncError('denied', 'La clé n\'a pas le droit « gist ». Crée-en une nouvelle avec le lien ci-dessus.');
      throw e;
    }
  }

  const writeGist = (token, id, doc) => request(token, 'PATCH', `/gists/${encodeURIComponent(id)}`, { files: filesOf(doc) });

  window.PyramidSync = { canonical, merge, findGist, readGist, createGist, writeGist, SyncError };
})();
