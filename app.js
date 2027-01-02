/* Pyramid — gestion de bankroll par paliers.
 * Règle du jeu : on mise un montant ; à chaque palier gagné on rejoue
 * l'intégralité du gain sur le palier suivant, jusqu'à atteindre l'objectif.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'pyramid:v2';
  /** Numéro de version affiché sur l'accueil ; à garder aligné avec VERSION dans sw.js. */
  const APP_VERSION = '26';
  const LEGACY_KEY = 'pyramid:v1';
  /** Réglages de synchronisation, propres à cet appareil. */
  const SYNC_KEY = 'pyramid:sync';

  const fmtMoney = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
  const fmtOdds = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const money = (n) => fmtMoney.format(n);
  const odds = (n) => fmtOdds.format(n);
  const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

  /** Type d'une entrée de l'historique des paliers ('win' par défaut pour les anciens états). */
  const kindOf = (step) => step.kind || 'win';
  /** Entrées qui ne sont pas des paliers joués : retraits automatiques et anciennes récupérations de mise. */
  const isReserveStep = (s) => kindOf(s) === 'checkpoint' || kindOf(s) === 'secure';
  /** Nombre de paliers joués. */
  const tierCount = (steps) => steps.filter((s) => !isReserveStep(s)).length;

  /** Paliers de retrait, en multiples de la mise : [seuil atteint, montant mis de côté].
   *  Dès 2× la mise on récupère la mise ; à 7,5× on met de côté 1,5× la mise ; à 25×, 5× la mise ;
   *  puis au seuil 7,5 × 10^k on met de côté 10^k × la mise, et entre deux, au seuil 25 × 10^k, 2,5 × 10^k × la mise. */
  const CHECKPOINTS = [
    [2, 1], [7.5, 1.5], [25, 5], [75, 10], [250, 25], [750, 100],
    [2500, 250], [7500, 1000], [25000, 2500], [75000, 10000],
  ];
  /** Retraits d'une montante, du seuil le plus bas au plus haut. `mult` (seuil d'origine en multiple de la
   *  mise) identifie chaque retrait ; `settings.moved` donne le multiple choisi pour ceux qui ont été déplacés. */
  function checkpointsFor({ stake, moved }) {
    if (!(stake > 0)) return [];
    return CHECKPOINTS.map(([mult, m], index) => {
      const custom = moved && moved[mult] > 0 ? moved[mult] : null;
      const origin = round2(stake * mult);
      return { index, mult, amount: round2(stake * m), origin, threshold: custom ? round2(stake * custom) : origin, moved: !!custom };
    }).sort((a, b) => a.threshold - b.threshold || a.index - b.index);
  }
  /** Retraits pas encore faits dans la tentative. (Dérivés des entrées, et non d'un compteur.)
   *  Les entrées sans `mult` datent d'avant le déplacement des retraits : elles valent pour tous les
   *  seuils d'origine au plus égaux, ce qui reste juste même si la liste a changé entre-temps. */
  function pendingCheckpoints(run, settings) {
    const taken = new Set();
    let upTo = 0;
    run.steps.forEach((s) => {
      if (kindOf(s) !== 'checkpoint') return;
      if (s.mult > 0) taken.add(s.mult); else upTo = Math.max(upTo, s.threshold);
    });
    return checkpointsFor(settings).filter((c) => !taken.has(c.mult) && c.origin > upTo);
  }
  const nextCheckpoint = (run, settings) => pendingCheckpoints(run, settings)[0] || null;
  /** Entrée d'historique d'un retrait. */
  const checkpointStep = (c) => ({ kind: 'checkpoint', index: c.index, mult: c.mult, amount: c.amount, threshold: c.threshold });
  /** Prochain retrait s'il peut être pris en avance : hors pari en cours (l'argent est déjà misé),
   *  s'il reste de quoi jouer ensuite, et seulement à un palier du seuil : un gain à la cote de
   *  projection doit suffire à l'atteindre. Toujours le suivant, jamais un plus lointain. */
  function earlyCheckpoint(run, settings) {
    if (run.status !== 'playing' || run.pending) return null;
    const next = nextCheckpoint(run, settings);
    if (!next || next.threshold >= settings.target || run.bankroll <= next.amount) return null;
    return round2(run.bankroll * projectionOdds(state).odds) >= next.threshold ? next : null;
  }
  /** Total de la tentative : montant en jeu + montant mis de côté. */
  const totalOf = (run) => round2(run.bankroll + (run.secured || 0));
  const ICON_GOAL = '<svg viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const ICON_CASH = '<svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
  const ICON_LOST = '<svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg>';
  const GRIP = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.7"/><circle cx="15" cy="6" r="1.7"/><circle cx="9" cy="12" r="1.7"/><circle cx="15" cy="12" r="1.7"/><circle cx="9" cy="18" r="1.7"/><circle cx="15" cy="18" r="1.7"/></svg>';
  const LOCK = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';

  /** Accepte "12", "12,5", "12.50", " 1 234,5 " → nombre ou NaN. */
  const parseNum = (raw) => {
    if (raw == null) return NaN;
    const cleaned = String(raw).trim().replace(/\s/g, '').replace(',', '.');
    if (!/^\d*\.?\d+$/.test(cleaned) && !/^\d+\.?$/.test(cleaned)) return NaN;
    return Number(cleaned);
  };

  // ---------- État ----------
  const newId = () => `l_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

  /** Une montante : paramètres, partie en cours, compteurs, historique, garde-fou. */
  const defaultLadder = (name) => ({
    id: newId(),
    name,
    createdAt: Date.now(),
    // `moved` : retraits déplacés, { seuil d'origine: nouveau seuil }, en multiples de la mise.
    settings: { stake: null, target: null, lossCap: null, moved: {} },
    run: { status: 'idle', bankroll: 0, steps: [], attempt: 0, lostAt: null, pending: null, secured: 0 },
    attempts: { total: 0, won: 0, lost: 0, cashed: 0 },
    history: [],
    // Garde-fou : pertes mesurées depuis `since`, pause active jusqu'à `pausedUntil`.
    guard: { since: 0, pausedUntil: null },
    // 'home' : l'utilisateur a quitté l'écran de partie avec la flèche, la partie reste en cours.
    view: 'auto',
    // Dernière partie abandonnée, restaurable jusqu'au démarrage de la suivante.
    abandoned: null,
  });

  const PAUSE_MS = 24 * 60 * 60 * 1000;

  /** Nom stocké, ou reconstruit depuis bookmaker + libellé (format d'une version intermédiaire). */
  function legacyName(parsed) {
    const clean = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '');
    const name = clean(parsed.name);
    if (name) return name.slice(0, 24);
    const bookmaker = clean(parsed.bookmaker);
    if (!bookmaker) return '';
    const label = clean(parsed.label);
    return (label ? `${bookmaker} ${label}` : bookmaker).slice(0, 24);
  }

  /** Fusionne une montante stockée avec les valeurs par défaut (anciens champs absents). */
  function normalizeLadder(parsed, fallbackName) {
    const base = defaultLadder(fallbackName);
    return {
      id: typeof parsed.id === 'string' && parsed.id ? parsed.id : base.id,
      name: legacyName(parsed) || fallbackName,
      createdAt: parsed.createdAt || base.createdAt,
      settings: { ...base.settings, ...(parsed.settings || {}) },
      run: { ...base.run, ...(parsed.run || {}) },
      attempts: { ...base.attempts, ...(parsed.attempts || {}) },
      history: Array.isArray(parsed.history) ? parsed.history : [],
      guard: { ...base.guard, ...(parsed.guard || {}) },
      view: parsed.view === 'home' ? 'home' : 'auto',
      abandoned: parsed.abandoned && parsed.abandoned.run ? parsed.abandoned : null,
    };
  }

  /** Synchro : null si inactive, sinon { token, gistId, rev, writeId, base, pending, lastAt }.
   *  `base` est la dernière version commune à cet appareil et à GitHub, montante par montante. */
  let sync = loadSync();
  let syncTimer = null;
  let syncRunning = false;
  let syncAgain = false;
  /** Erreur qui demande une action (clé refusée…) : on n'insiste pas tout seul. */
  let syncBlocked = false;
  let syncError = '';
  let syncFormOpen = false;
  /** Montantes modifiées des deux côtés, en attente d'un choix : { id, local, remote, fromFile }. */
  let conflicts = [];
  /** Conflit affiché, et conflit remis à plus tard (rouvert au retour dans l'app ou à la demande). */
  let conflictShown = '';
  let conflictPostponed = '';

  /** Racine : toutes les montantes et celle qui est affichée. */
  let root = load();
  /** La montante active. Tout le reste du code lit et écrit `state`. */
  let state = activeLadder();
  /** Dernier contenu lu ou écrit par cet onglet, pour repérer les changements faits par un autre onglet. */
  let lastRaw = null;
  // Persiste tout de suite le format courant (utile juste après une migration depuis v1).
  persist();

  function activeLadder() {
    let found = root.ladders.find((l) => l.id === root.activeId);
    if (!found) { found = root.ladders[0]; root.activeId = found.id; }
    return found;
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const ladders = (Array.isArray(parsed.ladders) ? parsed.ladders : [])
          .map((l, i) => normalizeLadder(l, `Montante ${i + 1}`));
        if (ladders.length > 0) return { activeId: parsed.activeId, ladders };
      }
      // Migration depuis l'ancien format à une seule montante. La clé v1 est laissée en place.
      const legacy = localStorage.getItem(LEGACY_KEY);
      if (legacy) {
        const ladder = normalizeLadder(JSON.parse(legacy), 'Bet365');
        return { activeId: ladder.id, ladders: [ladder] };
      }
    } catch {
      /* état illisible : on repart de zéro */
    }
    const ladder = defaultLadder('Montante 1');
    return { activeId: ladder.id, ladders: [ladder] };
  }

  function persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(root));
    } catch {
      /* stockage indisponible (navigation privée) : on continue en mémoire */
    }
    try { lastRaw = localStorage.getItem(STORAGE_KEY); } catch { /* idem */ }
  }

  /** Enregistre un changement fait ici, puis l'envoie aux autres appareils si la synchro est active. */
  function save() {
    persist();
    scheduleSync();
  }

  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);
  const el = {
    screens: {
      setup: $('screen-setup'),
      play: $('screen-play'),
      end: $('screen-end'),
    },
    // setup
    setupForm: $('setup-form'),
    inputStake: $('input-stake'),
    inputTarget: $('input-target'),
    setupError: $('setup-error'),
    setupHint: $('setup-hint'),
    setupMult: $('setup-mult'),
    setupStats: $('setup-stats'),
    inputLossCap: $('input-losscap'),
    pauseCard: $('pause-card'),
    pauseSub: $('pause-sub'),
    pauseRemaining: $('pause-remaining'),
    btnResume: $('btn-resume'),
    balanceCard: $('balance-card'),
    balanceNet: $('balance-net'),
    balanceCount: $('balance-count'),
    balanceCountLabel: $('balance-count-label'),
    balanceStaked: $('balance-staked'),
    balanceLost: $('balance-lost'),
    balanceGained: $('balance-gained'),
    balanceSecured: $('balance-secured'),
    capBlock: $('cap-block'),
    capProgress: $('cap-progress'),
    capProgressBar: $('cap-progress-bar'),
    capProgressText: $('cap-progress-text'),
    endCapBanner: $('end-cap-banner'),
    btnSeeBalance: $('btn-see-balance'),
    statAttempts: $('stat-attempts'),
    statWon: $('stat-won'),
    statLost: $('stat-lost'),
    btnReset: $('btn-reset'),
    appVersion: $('app-version'),
    ladderTabs: $('ladder-tabs'),
    ladderActions: $('ladder-actions'),
    btnRename: $('btn-rename'),
    btnDelete: $('btn-delete'),
    ladderForm: $('ladder-form'),
    ladderFormTitle: $('ladder-form-title'),
    ladderSuggest: $('ladder-suggest'),
    inputLadderName: $('input-ladder-name'),
    ladderError: $('ladder-error'),
    btnLadderCancel: $('btn-ladder-cancel'),
    btnLadderSubmit: $('btn-ladder-submit'),
    playLadder: $('play-ladder'),
    setupAttempts: $('setup-attempts'),
    setupAttemptsList: $('setup-attempts-list'),
    // play
    btnQuit: $('btn-quit'),
    resumeCard: $('resume-card'),
    resumeKicker: $('resume-kicker'),
    resumeAmount: $('resume-amount'),
    resumeDetail: $('resume-detail'),
    btnContinue: $('btn-continue'),
    btnAbandon: $('btn-abandon'),
    btnRestore: $('btn-restore'),
    playStep: $('play-step'),
    playAttempt: $('play-attempt'),
    playCard: $('play-card'),
    playBankroll: $('play-bankroll'),
    playProgress: $('play-progress'),
    playRing: $('play-ring'),
    playAvg: $('play-avg'),
    playLeft: $('play-left'),
    toast: $('toast'),
    toastTitle: $('toast-title'),
    toastSub: $('toast-sub'),
    // synchro
    syncCard: $('sync-card'),
    syncOff: $('sync-off'),
    syncForm: $('sync-form'),
    syncOn: $('sync-on'),
    syncStatus: $('sync-status'),
    syncError: $('sync-error'),
    inputSyncToken: $('input-sync-token'),
    btnSyncSetup: $('btn-sync-setup'),
    btnSyncCancel: $('btn-sync-cancel'),
    btnSyncConnect: $('btn-sync-connect'),
    btnSyncNow: $('btn-sync-now'),
    btnSyncStop: $('btn-sync-stop'),
    btnExport: $('btn-export'),
    btnImport: $('btn-import'),
    inputImport: $('input-import'),
    conflictDialog: $('conflict-dialog'),
    conflictTitle: $('conflict-title'),
    conflictText: $('conflict-text'),
    btnConflictLocal: $('btn-conflict-local'),
    btnConflictOther: $('btn-conflict-other'),
    btnConflictLater: $('btn-conflict-later'),
    burst: $('burst'),
    checkpointMarks: $('checkpoint-marks'),
    nextCheckpointEl: $('next-checkpoint'),
    btnEarly: $('btn-early'),
    setupCheckpoints: $('setup-checkpoints'),
    playStart: $('play-start'),
    playTarget: $('play-target'),
    btnTarget: $('btn-target'),
    targetDialog: $('target-dialog'),
    targetForm: $('target-form'),
    inputNewTarget: $('input-new-target'),
    targetHint: $('target-hint'),
    targetError: $('target-error'),
    btnTargetCancel: $('btn-target-cancel'),
    inputOdds: $('input-odds'),
    oddsQuick: $('odds-quick'),
    playPayout: $('play-payout'),
    playError: $('play-error'),
    playHistory: $('play-history'),
    playHistoryList: $('play-history-list'),
    playHistoryTitle: $('play-history-title'),
    playProjection: $('play-projection'),
    playProjectionHint: $('play-projection-hint'),
    playProjectionList: $('play-projection-list'),
    projectionMoveHint: $('projection-move-hint'),
    btnMovesReset: $('btn-moves-reset'),
    btnUndo: $('btn-undo'),
    playSecured: $('play-secured'),
    playSecuredAmount: $('play-secured-amount'),
    sideActions: $('side-actions'),
    btnCashin: $('btn-cashin'),
    btnCashout: $('btn-cashout'),
    cashoutForm: $('cashout-form'),
    inputCashout: $('input-cashout'),
    cashoutError: $('cashout-error'),
    btnCashoutCancel: $('btn-cashout-cancel'),
    pendingHint: $('pending-hint'),
    statCashed: $('stat-cashed'),
    endCashed: $('end-cashed'),
    endTotal: $('end-total'),
    endSecured: $('end-secured'),
    endSecuredRow: $('end-secured-row'),
    pendingCard: $('pending-card'),
    pendingStake: $('pending-stake'),
    pendingOdds: $('pending-odds'),
    pendingPayout: $('pending-payout'),
    btnEditOdds: $('btn-edit-odds'),
    oddsCard: document.querySelector('.odds-card'),
    actionsPlace: $('actions-place'),
    actionsResult: $('actions-result'),
    btnPlace: $('btn-place'),
    btnWin: $('btn-win'),
    btnLose: $('btn-lose'),
    // end
    endHero: $('end-hero'),
    endBadge: $('end-badge'),
    endTitle: $('end-title'),
    endSub: $('end-sub'),
    endFinal: $('end-final'),
    endStake: $('end-stake'),
    endTarget: $('end-target'),
    endSteps: $('end-steps'),
    endMult: $('end-mult'),
    endHistory: $('end-history'),
    endHistoryList: $('end-history-list'),
    endAttempts: $('end-attempts'),
    endWon: $('end-won'),
    endLost: $('end-lost'),
    endAttempts2: $('end-attempts-history'),
    endAttemptsList: $('end-attempts-history-list'),
    btnEdit: $('btn-edit'),
    btnReplay: $('btn-replay'),
  };

  /** Progression en échelle logarithmique : chaque multiplication compte autant,
   *  quelle que soit la taille de l'objectif (1 → 10 € vaut autant que 10 → 100 €). */
  function progressPercent(bankroll, stake, target) {
    if (!(stake > 0) || !(target > stake) || !(bankroll > 0)) return 0;
    const pct = (Math.log(bankroll / stake) / Math.log(target / stake)) * 100;
    return Math.max(0, Math.min(100, pct));
  }

  // ---------- Bilan global et garde-fou ----------
  /** Résultat net d'une tentative archivée : ce qu'on a en plus ou en moins par rapport à la mise. */
  function netOf(entry) {
    const secured = entry.secured || 0;
    if (entry.status === 'lost') return round2(secured - entry.stake);
    return round2(entry.finalBankroll + secured - entry.stake);
  }

  function summarize(entries) {
    const sum = { count: entries.length, staked: 0, lost: 0, gained: 0, secured: 0, net: 0 };
    entries.forEach((e) => {
      const net = netOf(e);
      sum.staked += e.stake;
      sum.secured += e.secured || 0;
      sum.net += net;
      if (net < 0) sum.lost += -net; else sum.gained += net;
    });
    Object.keys(sum).forEach((k) => { if (k !== 'count') sum[k] = round2(sum[k]); });
    return sum;
  }

  /** Perte nette cumulée depuis une date (0 si le solde est positif). */
  function lossSince(ts) {
    const net = state.history.filter((e) => (e.endedAt || 0) >= ts).reduce((acc, e) => acc + netOf(e), 0);
    return net < 0 ? round2(-net) : 0;
  }

  const isPaused = () => state.guard.pausedUntil != null && state.guard.pausedUntil > Date.now();

  /** Lève une pause expirée et réarme le compteur de pertes. */
  function expirePause() {
    const { guard } = state;
    if (guard.pausedUntil != null && guard.pausedUntil <= Date.now()) {
      // Date de fin de pause, et non l'heure d'ouverture : tous les appareils arrivent au même résultat.
      guard.since = guard.pausedUntil;
      guard.pausedUntil = null;
      save();
    }
  }

  /** Déclenche la pause si le plafond de perte vient d'être atteint. Renvoie true si c'est le cas. */
  function checkLossCap() {
    const cap = state.settings.lossCap;
    if (!(cap > 0) || isPaused()) return false;
    if (lossSince(state.guard.since) >= cap) {
      state.guard.pausedUntil = Date.now() + PAUSE_MS;
      return true;
    }
    return false;
  }

  function formatRemaining(ms) {
    const totalMin = Math.max(1, Math.ceil(ms / 60000));
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    if (h === 0) return `${m} min`;
    return `${h} h ${String(m).padStart(2, '0')} min`;
  }

  const fmtDate = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long' });

  function signedMoney(n) {
    if (n > 0) return `+${money(n)}`;
    if (n < 0) return `−${money(-n)}`;
    return money(0);
  }

  function setSignClass(node, n) {
    node.classList.toggle('pos', n > 0);
    node.classList.toggle('neg', n < 0);
    node.classList.toggle('zero', n === 0);
  }

  function renderBalance() {
    const { history, settings, guard, attempts } = state;
    el.balanceCard.hidden = history.length === 0;
    if (history.length === 0) return;
    const sum = summarize(history);
    el.balanceNet.textContent = signedMoney(sum.net);
    setSignClass(el.balanceNet, sum.net);
    el.balanceCount.textContent = sum.count;
    el.balanceCountLabel.textContent = attempts.total > sum.count ? 'Tentatives (avec montants connus)' : 'Tentatives';
    el.balanceStaked.textContent = money(sum.staked);
    el.balanceLost.textContent = sum.lost > 0 ? `−${money(sum.lost)}` : money(0);
    el.balanceGained.textContent = sum.gained > 0 ? `+${money(sum.gained)}` : money(0);
    el.balanceSecured.textContent = money(sum.secured);

    const cap = settings.lossCap;
    el.capBlock.hidden = !(cap > 0);
    if (cap > 0) {
      const loss = lossSince(guard.since);
      const pct = Math.max(0, Math.min(100, (loss / cap) * 100));
      el.capProgressText.textContent = `${money(loss)} / ${money(cap)}`;
      el.capProgressBar.style.width = `${pct}%`;
      el.capProgress.classList.toggle('progress-danger', pct >= 80);
    }
  }

  let pauseTimer = null;
  function renderPause() {
    const paused = isPaused();
    el.pauseCard.hidden = !paused;
    el.setupForm.hidden = paused || state.run.status === 'playing';
    if (pauseTimer) { clearInterval(pauseTimer); pauseTimer = null; }
    if (!paused) return;
    const { guard, settings } = state;
    const since = state.history.filter((e) => (e.endedAt || 0) >= guard.since);
    const sum = summarize(since);
    const from = since.length ? fmtDate.format(new Date(Math.min(...since.map((e) => e.endedAt)))) : '';
    el.pauseSub.textContent = `Tu as perdu ${money(sum.lost - sum.gained)} sur ${sum.count} tentative${sum.count > 1 ? 's' : ''}` +
      (from ? ` depuis le ${from}` : '') + `, pour un plafond de ${money(settings.lossCap)}.`;
    const tick = () => {
      if (!isPaused()) { expirePause(); render(); return; }
      el.pauseRemaining.textContent = formatRemaining(guard.pausedUntil - Date.now());
    };
    tick();
    pauseTimer = setInterval(tick, 30000);
  }

  // ---------- Confirmation en deux temps (abandon, suppression) ----------
  /** Premier appui : bouton rouge inactif 2 s, puis actif 8 s. Second appui : onConfirm(). */
  function twoStep(btn, idleLabel, confirmLabel, onConfirm) {
    let timers = [];
    const reset = () => {
      timers.forEach(clearTimeout);
      timers = [];
      btn.classList.remove('btn-danger-confirm');
      btn.disabled = false;
      btn.textContent = idleLabel;
      btn.dataset.armed = '';
    };
    const click = () => {
      if (btn.dataset.armed === 'ready') { reset(); onConfirm(); return; }
      if (btn.dataset.armed === 'arming') return;
      btn.dataset.armed = 'arming';
      btn.classList.add('btn-danger-confirm');
      btn.disabled = true;
      let left = 2;
      btn.textContent = `${confirmLabel} (${left})`;
      const tick = () => {
        left -= 1;
        if (left > 0) {
          btn.textContent = `${confirmLabel} (${left})`;
          timers.push(setTimeout(tick, 1000));
        } else {
          btn.textContent = confirmLabel;
          btn.disabled = false;
          btn.dataset.armed = 'ready';
          timers.push(setTimeout(reset, 8000));
        }
      };
      timers.push(setTimeout(tick, 1000));
    };
    return { click, reset };
  }

  // ---------- Montantes (sélecteur) ----------
  const LADDER_NAME_MAX = 24;
  let ladderFormMode = null; // null | 'create' | 'rename'

  function ladderStatus(l) {
    if (l.guard.pausedUntil != null && l.guard.pausedUntil > Date.now()) return 'paused';
    if (l.run.status === 'playing') return l.run.pending ? 'pending' : 'playing';
    return 'idle';
  }

  function renderLadderTabs() {
    el.ladderTabs.innerHTML = '';
    root.ladders.forEach((l) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `ladder-tab${l.id === root.activeId ? ' active' : ''}`;
      b.dataset.id = l.id;
      b.innerHTML = `<span class="ladder-dot ${ladderStatus(l)}" aria-hidden="true"></span>${escapeHtml(l.name)}`;
      b.setAttribute('aria-pressed', String(l.id === root.activeId));
      el.ladderTabs.appendChild(b);
    });
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'ladder-tab add';
    add.dataset.action = 'add';
    add.textContent = '+';
    add.setAttribute('aria-label', 'Nouvelle montante');
    el.ladderTabs.appendChild(add);

    el.btnDelete.hidden = root.ladders.length <= 1;
    el.ladderActions.hidden = ladderFormMode !== null;
    el.ladderForm.hidden = ladderFormMode === null;
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function selectLadder(id) {
    if (!root.ladders.some((l) => l.id === id)) return;
    root.activeId = id;
    state = activeLadder();
    ladderFormMode = null;
    el.inputStake.value = '';
    el.inputTarget.value = '';
    el.inputLossCap.value = '';
    el.inputOdds.value = '';
    save();
    render();
  }

  function openLadderForm(mode) {
    ladderFormMode = mode;
    el.ladderFormTitle.textContent = mode === 'rename' ? 'Renommer la montante' : 'Nouvelle montante';
    el.btnLadderSubmit.textContent = mode === 'rename' ? 'Renommer' : 'Créer';
    el.inputLadderName.value = mode === 'rename' ? state.name : '';
    el.ladderError.hidden = true;
    el.ladderSuggest.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.name === el.inputLadderName.value));
    renderLadderTabs();
    setTimeout(() => el.inputLadderName.focus({ preventScroll: true }), 50);
  }

  function closeLadderForm() {
    ladderFormMode = null;
    renderLadderTabs();
  }

  function validLadderName(raw, excludeId) {
    const name = String(raw || '').trim().replace(/\s+/g, ' ').slice(0, LADDER_NAME_MAX);
    if (!name) return { error: 'Indique un nom pour cette montante.' };
    const dup = root.ladders.some((l) => l.id !== excludeId && l.name.toLowerCase() === name.toLowerCase());
    if (dup) return { error: `Une montante « ${name} » existe déjà.` };
    return { name };
  }

  function onLadderSubmit(event) {
    event.preventDefault();
    const check = validLadderName(el.inputLadderName.value, ladderFormMode === 'rename' ? state.id : null);
    if (check.error) {
      el.ladderError.textContent = check.error;
      el.ladderError.hidden = false;
      return;
    }
    if (ladderFormMode === 'rename') {
      state.name = check.name;
      ladderFormMode = null;
      save();
      render();
      return;
    }
    const ladder = defaultLadder(check.name);
    root.ladders.push(ladder);
    ladderFormMode = null;
    selectLadder(ladder.id);
  }

  function onDeleteConfirmed() {
    if (root.ladders.length <= 1) return;
    const idx = root.ladders.findIndex((l) => l.id === state.id);
    root.ladders.splice(idx, 1);
    selectLadder(root.ladders[Math.max(0, idx - 1)].id);
  }

  // ---------- Partie en cours vue depuis l'accueil ----------
  const abandonCtl = twoStep(el.btnAbandon, 'Abandonner cette partie', "Confirmer l'abandon", onAbandonConfirmed);
  const deleteCtl = twoStep(el.btnDelete, 'Supprimer', 'Confirmer la suppression', onDeleteConfirmed);
  function resetAbandon() {
    abandonCtl.reset();
    deleteCtl.reset();
  }

  function renderResume() {
    const { run, abandoned } = state;
    const playing = run.status === 'playing';
    el.resumeCard.hidden = !playing;
    resetAbandon();
    if (playing) {
      const tiers = tierCount(run.steps);
      el.resumeKicker.textContent = `Partie en cours · Palier ${tiers + 1} · Tentative ${run.attempt}`;
      el.resumeAmount.textContent = money(run.bankroll);
      const bits = [];
      if (run.pending) bits.push(`Pari en cours à la cote ${odds(run.pending.odds)}`);
      if (run.secured > 0) bits.push(`${money(run.secured)} sécurisés`);
      el.resumeDetail.textContent = bits.join(' · ');
    }
    el.btnRestore.hidden = !abandoned || playing;
    if (abandoned && !playing) {
      const r = abandoned.run;
      el.btnRestore.textContent = `Restaurer la partie abandonnée (palier ${tierCount(r.steps) + 1}, ${money(r.bankroll)} en jeu)`;
    }
  }

  // ---------- Rendu ----------
  function showScreen(name) {
    particles = [];
    Object.entries(el.screens).forEach(([key, node]) => {
      node.hidden = key !== name;
    });
    window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
  }

  function render() {
    expirePause();
    const { run } = state;
    if (run.status === 'playing' && state.view !== 'home') {
      renderPlay();
      showScreen('play');
    } else if (run.status === 'won' || run.status === 'lost' || run.status === 'cashed') {
      renderEnd();
      showScreen('end');
    } else {
      renderSetup();
      showScreen('setup');
    }
  }

  function renderSetup() {
    const { settings, attempts } = state;
    if (settings.stake != null && !el.inputStake.value) el.inputStake.value = String(settings.stake).replace('.', ',');
    if (settings.target != null && !el.inputTarget.value) el.inputTarget.value = String(settings.target).replace('.', ',');
    if (settings.lossCap != null && !el.inputLossCap.value) el.inputLossCap.value = String(settings.lossCap).replace('.', ',');
    updateSetupHint();
    renderLadderTabs();
    renderSync();
    renderPause();
    renderResume();
    renderBalance();

    const hasHistory = attempts.total > 0;
    el.setupStats.hidden = !hasHistory;
    el.btnReset.hidden = !hasHistory && settings.stake == null;
    el.statAttempts.textContent = attempts.total;
    el.statWon.textContent = attempts.won;
    el.statLost.textContent = attempts.lost;
    el.statCashed.textContent = attempts.cashed;
    renderAttempts(el.setupAttemptsList, el.setupAttempts, state.history);
  }

  function checkpointNotice(stake, target) {
    const list = checkpointsFor({ stake: stake > 0 ? stake : 1, moved: state.settings.moved }).filter((c) => !(target > 0) || c.threshold < target);
    if (list.length === 0) return 'Aucun seuil de retrait avant cet objectif.';
    const parts = list.slice(0, 3).map((c) => `${money(c.amount)} à ${money(c.threshold)}`);
    return `À chaque seuil, une somme est mise de côté automatiquement : ${parts.join(', ')}${list.length > 3 ? '…' : '.'}`;
  }

  function updateSetupHint() {
    const stake = parseNum(el.inputStake.value);
    const target = parseNum(el.inputTarget.value);
    el.setupCheckpoints.textContent = checkpointNotice(stake, target);
    if (stake > 0 && target > stake) {
      el.setupMult.textContent = `×${fmtOdds.format(target / stake)}`;
      el.setupHint.hidden = false;
    } else {
      el.setupHint.hidden = true;
    }
  }

  function stepRow(s) {
    const kind = kindOf(s);
    if (kind === 'secure') {
      return `<li class="secure"><span class="step-n">${LOCK}</span>` +
        `<span class="step-desc">Mise de départ récupérée</span>` +
        `<span class="step-payout">+${money(s.amount)}</span></li>`;
    }
    if (kind === 'checkpoint') {
      const detail = s.early ? `anticipé à ${money(s.at)} (seuil ${money(s.threshold)})` : `seuil ${money(s.threshold)} atteint`;
      return `<li class="checkpoint"><span class="step-n">${LOCK}</span>` +
        `<span class="step-desc">Retrait ${s.index + 1}<small>${detail}</small></span>` +
        `<span class="step-payout">+${money(s.amount)}</span></li>`;
    }
    if (kind === 'cashout') {
      const dir = s.payout >= s.stake ? 'up' : 'down';
      return `<li class="cashout"><span class="step-n">${s.n}</span>` +
        `<span class="step-desc"><b>${money(s.stake)}</b> <span class="step-tag">cashout</span>${withheldTag(s)}</span>` +
        `<span class="step-payout ${dir}">${money(s.payout)}</span></li>`;
    }
    return `<li><span class="step-n">${s.n}</span>` +
      `<span class="step-desc"><b>${money(s.stake)}</b> × ${odds(s.odds)}${withheldTag(s)}</span>` +
      `<span class="step-payout">${money(s.payout)}</span></li>`;
  }

  function withheldTag(s) {
    return s.withheld > 0 ? `<span class="step-withheld">${money(s.withheld)} mis de côté</span>` : '';
  }

  function renderHistory(listNode, wrapperNode, steps, { lostAt = null, pending = null, pendingStake = 0 } = {}) {
    const items = steps.map(stepRow);
    if (pending) {
      items.push(
        `<li class="pending"><span class="step-n">${tierCount(steps) + 1}</span>` +
        `<span class="step-desc"><b>${money(pendingStake)}</b> × ${odds(pending.odds)}</span>` +
        `<span class="step-payout">en attente</span></li>`
      );
    }
    if (lostAt) {
      const withOdds = lostAt.odds ? ` × ${odds(lostAt.odds)}` : '';
      items.push(
        `<li class="lost"><span class="step-n">${lostAt.n}</span>` +
        `<span class="step-desc"><b>${money(lostAt.stake)}</b>${withOdds} perdu</span>` +
        `<span class="step-payout">−${money(lostAt.stake)}</span></li>`
      );
    }
    listNode.innerHTML = items.join('');
    wrapperNode.hidden = items.length === 0;
  }

  function renderPlay() {
    const { run, settings } = state;
    const tiers = tierCount(run.steps);
    const entering = el.screens.play.hidden;
    const key = `${root.activeId}:${run.attempt}`;
    el.playStep.textContent = tiers + 1;
    el.playAttempt.textContent = `Tentative ${run.attempt}`;
    el.playLadder.textContent = state.name;
    setBankroll(run.bankroll, entering ? 0 : (key === shownKey ? shownAmount : null));
    shownKey = key;
    el.playStart.textContent = money(settings.stake);
    el.playTarget.textContent = money(settings.target);

    const total = totalOf(run);
    const pct = progressPercent(total, settings.stake, settings.target);
    el.playSecuredAmount.textContent = money(run.secured || 0);
    setRing(pct, entering);
    el.playProgress.setAttribute('aria-valuenow', String(Math.round(pct)));
    renderCheckpoints(run, settings);

    const pending = run.pending;
    el.screens.play.classList.toggle('has-pending', !!pending);
    el.oddsCard.hidden = !!pending;
    el.pendingCard.hidden = !pending;
    el.actionsPlace.hidden = !!pending;
    el.actionsResult.hidden = !pending;
    if (pending) {
      el.pendingStake.textContent = money(run.bankroll);
      el.pendingOdds.textContent = odds(pending.odds);
      el.pendingPayout.textContent = money(round2(run.bankroll * pending.odds));
    }

    // Le formulaire de cashout repart toujours fermé.
    el.cashoutForm.hidden = true;
    el.pendingHint.hidden = false;

    // Action secondaire : encaisser la série.
    const canCashIn = !pending && run.steps.length > 0;
    el.btnCashin.hidden = !canCashIn;
    el.btnCashin.textContent = `Encaisser · ${money(total)}`;
    el.sideActions.hidden = !canCashIn;

    renderHistory(el.playHistoryList, el.playHistory, run.steps, { pending, pendingStake: run.bankroll });
    // L'historique doit rester visible s'il n'y a que le bouton d'annulation à montrer.
    el.btnUndo.hidden = !!pending || run.steps.length === 0;
    const last = run.steps[run.steps.length - 1];
    el.btnUndo.textContent = last && kindOf(last) === 'secure'
      ? 'Annuler la récupération de la mise'
      : last && last.early ? 'Annuler le retrait anticipé' : 'Annuler le dernier palier';
    const hasPast = run.steps.length > 0 || !!pending;
    el.playHistoryTitle.hidden = !hasPast;
    el.playHistoryList.hidden = !hasPast;
    const proj = renderProjection(run, settings);
    el.playHistory.hidden = !hasPast && proj.count === 0;
    el.playAvg.textContent = proj.avg.source === 'default' ? '—' : odds(proj.avg.odds);
    const left = proj.p.tiers + (run.pending ? 1 : 0);
    el.playLeft.textContent = proj.p.reached ? `≈ ${left}` : `${PROJECTION_MAX_TIERS}+`;
    disarmEarly();
    updatePayout();
  }

  /** Cote utilisée pour projeter les paliers à venir tant qu'aucun pari n'a été joué. */
  const DEFAULT_PROJECTION_ODDS = 1.5;
  const PROJECTION_MAX_TIERS = 80;

  /** Cotes des paris gagnés ou soldés en cashout dans une liste de paliers. */
  function stepOdds(steps) {
    return (steps || []).filter((s) => {
      const k = kindOf(s);
      return (k === 'win' || k === 'cashout') && s.odds > 0;
    }).map((s) => s.odds);
  }

  /** Cotes des tentatives terminées de la montante, pari perdu compris. */
  function pastOdds(ladder) {
    const list = [];
    (ladder.history || []).forEach((h) => {
      list.push(...stepOdds(h.steps));
      if (h.status === 'lost' && h.lostAt && h.lostAt.odds > 0) list.push(h.lostAt.odds);
    });
    return list;
  }

  const average = (list) => Math.max(1.01, round2(list.reduce((a, b) => a + b, 0) / list.length));

  /** Cote de projection : moyenne des paris tranchés de la tentative en cours (le pari en attente
   *  n'y est pas). Avant le premier, moyenne des tentatives précédentes, sinon 1,50. */
  function projectionOdds(ladder) {
    const current = stepOdds(ladder.run.steps);
    if (current.length > 0) return { odds: average(current), count: current.length, source: 'run' };
    const past = pastOdds(ladder);
    if (past.length > 0) return { odds: average(past), count: past.length, source: 'past' };
    return { odds: DEFAULT_PROJECTION_ODDS, count: 0, source: 'default' };
  }

  /** Paliers théoriques restants jusqu'à l'objectif, retraits automatiques inclus.
   *  Un pari en attente est supposé gagné à sa cote réelle ; la suite est jouée à la cote moyenne. */
  function projectTiers(run, settings, avgOdds) {
    const sim = { bankroll: run.bankroll, secured: run.secured || 0, steps: run.steps.map((s) => ({ ...s })) };
    const out = [];
    let n = tierCount(sim.steps);
    let usePending = !!run.pending;
    let tiers = 0;
    while (totalOf(sim) < settings.target && sim.bankroll > 0 && tiers < PROJECTION_MAX_TIERS) {
      const o = usePending ? run.pending.odds : avgOdds;
      const stake = sim.bankroll;
      const payout = round2(stake * o);
      if (!(payout > stake)) break;
      n += 1;
      const before = sim.steps.length;
      const step = { kind: 'win', n, stake, odds: o, payout };
      sim.steps.push(step);
      sim.bankroll = payout;
      applyCheckpoints(sim, settings);
      // Le pari en attente a déjà sa ligne « en attente » : on ne montre que les retraits qu'il déclencherait.
      if (!usePending) { out.push(step); tiers += 1; }
      out.push(...sim.steps.slice(before + 1));
      usePending = false;
    }
    const reached = totalOf(sim) >= settings.target;
    if (reached) {
      const lastWin = [...out].reverse().find((s) => s.kind === 'win');
      if (lastWin) { lastWin.goal = true; lastWin.goalTotal = totalOf(sim); }
    }
    return { rows: out, tiers, reached, total: totalOf(sim), secured: sim.secured };
  }

  /** `early` : retrait que l'on peut prendre tout de suite ; sa ligne porte alors le bouton. */
  function projectedRow(s, early) {
    if (s.kind === 'checkpoint') {
      const takeable = !!early && early.index === s.index;
      const moved = s.threshold !== round2(state.settings.stake * s.mult);
      return `<li class="projected checkpoint${takeable ? ' takeable' : ''}" data-mult="${s.mult}"><span class="step-n">${LOCK}</span>` +
        `<span class="step-desc">Retrait ${s.index + 1}<small>au seuil de ${money(s.threshold)}${moved ? ' · déplacé' : ''}</small>` +
        `${takeable ? '<button type="button" class="btn-early" data-early></button>' : ''}</span>` +
        `<span class="step-payout">+${money(s.amount)}</span>` +
        `<button type="button" class="grip" aria-label="Déplacer le retrait ${s.index + 1}, flèches haut et bas au clavier">${GRIP}</button></li>`;
    }
    return `<li class="projected${s.goal ? ' goal' : ''}"${s.goal ? '' : ` data-tier="${s.n}"`}><span class="step-n">${s.n}</span>` +
      `<span class="step-desc"><b>${money(s.stake)}</b> × ${odds(s.odds)}${s.goal ? `<small>objectif atteint, total ${money(s.goalTotal)}</small>` : ''}</span>` +
      `<span class="step-payout">${money(s.payout)}</span></li>`;
  }

  /** Affiche la projection sous les paliers passés. Renvoie le nombre de lignes, la projection et la cote utilisée. */
  function renderProjection(run, settings) {
    const avg = projectionOdds(state);
    const p = projectTiers(run, settings, avg.odds);
    const early = earlyCheckpoint(run, settings);
    el.playProjection.hidden = p.rows.length === 0;
    el.projectionMoveHint.hidden = !p.rows.some((s) => s.kind === 'checkpoint');
    el.btnMovesReset.hidden = !pendingCheckpoints(run, settings).some((c) => c.moved);
    if (p.rows.length === 0) { el.playProjectionList.innerHTML = ''; return { count: 0, p, avg }; }
    const plural = p.tiers > 1 ? 's' : '';
    const lead = run.pending ? 'Si le pari en cours passe, encore' : 'Encore';
    const paris = (n) => `${n} pari${n > 1 ? 's' : ''}`;
    const source = avg.source === 'run'
      ? `ta cote moyenne de ${odds(avg.odds)} sur cette tentative (${paris(avg.count)})`
      : avg.source === 'past'
        ? `ta cote moyenne des tentatives précédentes, ${odds(avg.odds)} (${paris(avg.count)}), en attendant ton premier pari gagné`
        : `une cote moyenne de ${odds(avg.odds)}, en attendant tes premiers paris`;
    el.playProjectionHint.textContent = !p.reached
      ? `Projection à ${source}, limitée aux ${PROJECTION_MAX_TIERS} prochains paliers.`
      : p.tiers === 0
        ? "Si le pari en cours passe, l'objectif est atteint."
        : `${lead} ${p.tiers} palier${plural} gagné${plural} à ${source} pour atteindre l'objectif, avec ${money(p.secured)} mis de côté à l'arrivée.`;
    el.playProjectionList.innerHTML = p.rows.map((s) => projectedRow(s, early)).join('');
    return { count: p.rows.length, p, avg };
  }

  /** Repères des seuils de retrait sur l'anneau et libellé du prochain retrait. */
  function renderCheckpoints(run, settings) {
    const list = checkpointsFor(settings).filter((c) => c.threshold < settings.target);
    const waiting = new Set(pendingCheckpoints(run, settings).map((c) => c.mult));
    el.checkpointMarks.innerHTML = list.map((c) => {
      const a = (progressPercent(c.threshold, settings.stake, settings.target) / 100) * 2 * Math.PI;
      const x = round2(110 + RING_R * Math.cos(a));
      const y = round2(110 + RING_R * Math.sin(a));
      return `<circle class="ring-mark${waiting.has(c.mult) ? '' : ' done'}" cx="${x}" cy="${y}" r="5"><title>${money(c.amount)} à ${money(c.threshold)}</title></circle>`;
    }).join('');
    const next = list.find((c) => waiting.has(c.mult));
    el.nextCheckpointEl.innerHTML = next
      ? `Prochain retrait : <strong>${money(next.amount)}</strong> à ${money(next.threshold)}`
      : (list.length ? 'Tous les retraits sont passés.' : '');
    el.btnEarly.hidden = !earlyCheckpoint(run, settings);
  }

  // ---------- Retrait anticipé ----------
  /** Moment du premier appui ; 0 quand la confirmation n'est pas demandée. */
  let earlyArmedAt = 0;
  let earlyTimer = 0;
  const earlyButtons = () => [el.btnEarly, ...el.playProjectionList.querySelectorAll('[data-early]')];

  function disarmEarly() {
    clearTimeout(earlyTimer);
    earlyArmedAt = 0;
    earlyButtons().forEach((b) => { b.classList.remove('armed'); b.textContent = 'Retirer maintenant'; });
  }

  /** Premier appui : demande confirmation. Second appui : prend le prochain retrait avant son seuil. */
  function onEarly() {
    const { run, settings } = state;
    const next = earlyCheckpoint(run, settings);
    if (!next) { disarmEarly(); return; }
    if (!earlyArmedAt) {
      earlyArmedAt = Date.now();
      earlyButtons().forEach((b) => { b.classList.add('armed'); b.textContent = `Confirmer : retirer ${money(next.amount)}`; });
      earlyTimer = setTimeout(disarmEarly, 6000);
      return;
    }
    if (Date.now() - earlyArmedAt < 400) return; // double appui involontaire
    run.steps.push({ ...checkpointStep(next), early: true, at: run.bankroll });
    run.bankroll = round2(run.bankroll - next.amount);
    run.secured = round2((run.secured || 0) + next.amount);
    save();
    renderPlay();
    if (navigator.vibrate) navigator.vibrate(15);
    restartClass(el.playHistoryList.lastElementChild, 'rise');
    restartClass(el.playSecured, 'bump');
    showToast(`${money(next.amount)} mis de côté`, `Retrait ${next.index + 1} pris avant le seuil de ${money(next.threshold)}`);
  }

  function currentOdds() {
    const value = parseNum(el.inputOdds.value);
    return value >= 1.01 ? value : NaN;
  }

  function updatePayout() {
    const o = currentOdds();
    const valid = !Number.isNaN(o);
    el.playPayout.textContent = valid ? money(round2(state.run.bankroll * o)) : '—';
    el.btnPlace.disabled = !valid;
    el.playError.hidden = true;
    // Surligne le bouton rapide correspondant
    el.oddsQuick.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('active', valid && Number(b.dataset.odds) === o);
    });
  }

  const MAX_HISTORY = 100;

  /** Archive la tentative qui vient de se terminer (gagnée ou perdue), la plus récente en tête. */
  function archiveRun() {
    const { run, settings } = state;
    const lost = run.status === 'lost';
    state.history.unshift({
      attempt: run.attempt,
      status: run.status,
      stake: settings.stake,
      target: settings.target,
      steps: run.steps.map((s) => ({ ...s })),
      lostAt: run.lostAt ? { ...run.lostAt } : null,
      finalBankroll: lost && run.lostAt ? run.lostAt.stake : run.bankroll,
      secured: run.secured || 0,
      endedAt: Date.now(),
    });
    if (state.history.length > MAX_HISTORY) state.history.length = MAX_HISTORY;
    checkLossCap();
  }

  const CHEVRON = '<svg class="attempt-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

  /** Liste dépliable des tentatives terminées, chacune avec le détail de ses paliers. */
  function renderAttempts(listNode, wrapperNode, history) {
    wrapperNode.hidden = history.length === 0;
    if (history.length === 0) { listNode.innerHTML = ''; return; }
    listNode.innerHTML = '';
    history.forEach((h) => {
      const status = h.status;
      const lost = status === 'lost';
      const secured = h.secured || 0;
      const passed = tierCount(h.steps);
      const lostStep = h.lostAt ? h.lostAt.n : passed + 1;
      const titles = { won: 'Objectif atteint', cashed: 'Série encaissée', lost: `Perdu au palier ${lostStep}` };
      const title = titles[status] || titles.lost;
      const sub = `Tentative ${h.attempt} · ${passed} palier${passed > 1 ? 's' : ''} passé${passed > 1 ? 's' : ''} · départ ${money(h.stake)}` +
        (lost && secured > 0 ? ` · ${money(secured)} gardés` : '');
      const amount = lost ? `${money(h.finalBankroll)} max` : money(round2(h.finalBankroll + secured));

      const details = document.createElement('details');
      details.className = `attempt ${status}`;
      details.innerHTML =
        `<summary><span class="attempt-dot" aria-hidden="true"></span>` +
        `<span class="attempt-main"><span class="attempt-title">${title}</span><span class="attempt-sub">${sub}</span></span>` +
        `<span class="attempt-amount">${amount}</span>${CHEVRON}</summary>` +
        `<div class="attempt-body"><ol class="history-list"></ol></div>`;
      const ol = details.querySelector('ol');
      renderHistory(ol, details.querySelector('.attempt-body'), h.steps, { lostAt: lost ? h.lostAt : null });
      listNode.appendChild(details);
    });
  }

  function renderEnd() {
    const { run, settings, attempts } = state;
    const status = run.status;
    const won = status === 'won';
    const cashed = status === 'cashed';
    const lost = status === 'lost';
    const secured = run.secured || 0;
    const tiers = tierCount(run.steps);
    const plural = tiers > 1 ? 's' : '';
    // En cas de perte, il ne reste que ce qui a été mis de côté.
    const total = lost ? secured : totalOf(run);
    const net = round2(total - settings.stake);

    el.screens.end.classList.toggle('screen-won', won);
    el.screens.end.classList.toggle('screen-cashed', cashed);
    el.screens.end.classList.toggle('screen-lost', lost);
    el.endBadge.innerHTML = won ? ICON_GOAL : cashed ? ICON_CASH : ICON_LOST;
    el.endTitle.textContent = won
      ? 'Objectif atteint'
      : cashed ? 'Série encaissée' : `Perdu au palier ${run.lostAt ? run.lostAt.n : tiers + 1}`;
    const lostStake = run.lostAt ? run.lostAt.stake : run.bankroll;
    const prefix = root.ladders.length > 1 ? `${state.name} : ` : '';
    el.endSub.textContent = prefix + (won
      ? `Tu es passé de ${money(settings.stake)} à ${money(total)} en ${tiers} palier${plural}.`
      : cashed
        ? `Tu as encaissé ${money(total)} après ${tiers} palier${plural}.`
        : secured >= settings.stake
          ? `Tu avais ${money(lostStake)} en jeu. Ta mise de départ était déjà à l'abri : tu gardes ${money(secured)}.`
          : secured > 0
            ? `Tu avais ${money(lostStake)} en jeu. Il te reste ${money(secured)} mis de côté.`
            : `Tu avais ${money(lostStake)} en jeu. La mise perdue reste ta mise de départ : ${money(settings.stake)}.`);

    el.endFinal.textContent = net > 0 ? `+${money(net)}` : net < 0 ? `−${money(-net)}` : money(0);
    el.endFinal.classList.toggle('pos', net > 0);
    el.endFinal.classList.toggle('neg', net < 0);
    el.endFinal.classList.toggle('zero', net === 0);
    el.endTotal.textContent = money(total);
    el.endSecuredRow.hidden = !(secured > 0);
    el.endSecured.textContent = money(secured);
    el.endStake.textContent = money(settings.stake);
    el.endTarget.textContent = money(settings.target);
    el.endSteps.textContent = tiers;
    el.endMult.textContent = `×${fmtOdds.format(total / settings.stake)}`;

    renderHistory(el.endHistoryList, el.endHistory, run.steps, { lostAt: lost ? run.lostAt : null });

    el.endAttempts.textContent = attempts.total;
    el.endWon.textContent = attempts.won;
    el.endLost.textContent = attempts.lost;
    el.endCashed.textContent = attempts.cashed;
    const paused = isPaused();
    el.endCapBanner.hidden = !paused;
    el.btnReplay.hidden = paused;
    el.btnSeeBalance.hidden = !paused;
    if (paused) {
      const loss = lossSince(state.guard.since);
      el.endCapBanner.textContent = `Plafond de perte atteint : −${money(loss)} depuis la dernière pause. Pause de 24 h proposée.`;
    }
    renderAttempts(el.endAttemptsList, el.endAttempts2, state.history);

    if (won) celebrateGoal();
  }

  // ---------- Actions ----------
  function startRun() {
    const { stake, target } = state.settings;
    state.attempts.total += 1;
    state.run = {
      status: 'playing',
      bankroll: stake,
      steps: [],
      attempt: state.attempts.total,
      lostAt: null,
      pending: null,
      secured: 0,
    };
    state.view = 'auto';
    state.abandoned = null;
    el.inputOdds.value = '';
    save();
    render();
    // Focus pratique sur mobile
    setTimeout(() => el.inputOdds.focus({ preventScroll: true }), 50);
  }

  function onSetupSubmit(event) {
    event.preventDefault();
    const stake = parseNum(el.inputStake.value);
    const target = parseNum(el.inputTarget.value);
    const capRaw = el.inputLossCap.value.trim();
    const cap = capRaw === '' ? null : parseNum(capRaw);
    let error = '';
    if (!(stake > 0)) error = 'Indique une mise de départ valide (supérieure à 0).';
    else if (!(target > 0)) error = 'Indique un objectif valide.';
    else if (target <= stake) error = "L'objectif doit être supérieur à la mise de départ.";
    else if (cap !== null && !(cap > 0)) error = 'Le plafond de perte doit être supérieur à 0, ou laissé vide.';
    if (error) {
      el.setupError.textContent = error;
      el.setupError.hidden = false;
      return;
    }
    el.setupError.hidden = true;
    state.settings = { ...state.settings, stake: round2(stake), target: round2(target), lossCap: cap === null ? null : round2(cap) };
    startRun();
  }

  /** Enregistre la cote du pari placé ; le résultat viendra plus tard. */
  function onPlace() {
    const o = currentOdds();
    if (Number.isNaN(o)) {
      el.playError.textContent = 'Entre la cote du pari (au moins 1,01) avant de le placer.';
      el.playError.hidden = false;
      el.inputOdds.focus();
      return;
    }
    state.run.pending = { odds: o };
    el.inputOdds.value = '';
    save();
    renderPlay();
    if (navigator.vibrate) navigator.vibrate(10);
  }

  /** Repasse en saisie, champ pré-rempli avec la cote du pari en cours. */
  function onEditOdds() {
    const { run } = state;
    if (!run.pending) return;
    el.inputOdds.value = odds(run.pending.odds);
    run.pending = null;
    save();
    renderPlay();
    setTimeout(() => el.inputOdds.focus({ preventScroll: true }), 50);
  }

  // ---------- Déplacement des retraits ----------
  /** Sans ce retrait : seuil repoussé hors d'atteinte. */
  const FAR_AWAY = 1e12;
  const withMoved = (settings, mult, value) => ({ ...settings, moved: { ...(settings.moved || {}), [mult]: value } });

  /** Palier après lequel tombe chaque retrait à venir, d'après la projection : { multiple: palier }. */
  function landings(rows, firstTier) {
    const out = {};
    let tier = firstTier;
    rows.forEach((s) => { if (s.kind === 'checkpoint') out[s.mult] = tier; else tier = s.n; });
    return out;
  }

  /** Montants ronds dans ]lo, hi], du plus rond au moins rond, puis du plus central au plus excentré. */
  function roundAmounts(lo, hi) {
    const mid = Math.sqrt(lo * hi);
    const found = new Set();
    for (let k = Math.floor(Math.log10(hi)); k >= -2 && found.size < 12; k -= 1) {
      [5, 2.5, 1].forEach((m) => {
        const step = m * 10 ** k;
        if (step < 0.01) return;
        const near = Math.round(mid / step);
        [near, near - 1, near + 1].map((i) => round2(i * step)).filter((v) => v > lo && v <= hi).forEach((v) => found.add(v));
      });
    }
    return [...found];
  }

  /** Seuil qui fait tomber ce retrait juste après le palier voulu : { threshold } ou { problem }. */
  function thresholdForTier(run, settings, cp, tier) {
    const avg = projectionOdds(state).odds;
    const first = tierCount(run.steps) + (run.pending ? 1 : 0);
    const without = projectTiers(run, withMoved(settings, cp.mult, FAR_AWAY), avg);
    const row = run.pending && tier === first
      ? { stake: run.bankroll, payout: round2(run.bankroll * run.pending.odds) }
      : without.rows.find((s) => s.kind === 'win' && s.n === tier);
    if (!row || row.goal) return { problem: "Trop loin : l'objectif est atteint avant" };
    // Il doit rester en jeu au moins autant que ce qu'on retire, comme pour les seuils d'origine.
    const least = round2(2 * cp.amount);
    if (row.payout < least) return { problem: `Trop tôt : il faut au moins ${money(least)} en jeu` };
    let best = null;
    roundAmounts(row.stake, row.payout).forEach((v) => {
      if (v < least || v >= settings.target) return;
      const lands = landings(projectTiers(run, withMoved(settings, cp.mult, v / settings.stake), avg).rows, first);
      if (lands[cp.mult] !== tier) return;
      // À rondeur égale ou non, on préfère le seuil qui retarde le moins les autres retraits.
      const others = Object.entries(lands).reduce((sum, [k, t]) => (Number(k) === cp.mult ? sum : sum + t), 0);
      if (!best || others < best.others) best = { threshold: v, others };
    });
    return best ? { threshold: best.threshold } : { problem: 'Impossible à ce palier' };
  }

  function moveCheckpoint(cp, threshold) {
    const { settings } = state;
    const moved = { ...(settings.moved || {}) };
    if (threshold === cp.origin) delete moved[cp.mult]; else moved[cp.mult] = threshold / settings.stake;
    settings.moved = moved;
    save();
    renderPlay();
    const li = el.playProjectionList.querySelector(`li[data-mult="${cp.mult}"]`);
    if (li) restartClass(li, 'rise');
    return li;
  }

  const movableCheckpoint = (mult) => pendingCheckpoints(state.run, state.settings).find((c) => c.mult === mult) || null;
  /** Palier actuel du retrait dans la projection affichée. */
  const shownTier = (li) => {
    let prev = li.previousElementSibling;
    while (prev && !prev.dataset.tier) prev = prev.previousElementSibling;
    return prev ? Number(prev.dataset.tier) : tierCount(state.run.steps) + (state.run.pending ? 1 : 0);
  };

  /** Glisser en cours, ou null. */
  let drag = null;
  const EDGE_TOP = 90;
  const EDGE_BOTTOM = 160; // au-dessus des boutons collés en bas de l'écran

  function onDragStart(e) {
    const grip = e.target.closest('.grip');
    if (!grip || drag || (e.button !== undefined && e.button > 0)) return;
    const li = grip.closest('li');
    const cp = movableCheckpoint(Number(li.dataset.mult));
    if (!cp) return;
    e.preventDefault();
    disarmEarly();
    grip.setPointerCapture(e.pointerId);
    li.classList.add('dragging'); // avant de mesurer : la ligne se compacte
    const top = window.scrollY;
    const rect = li.getBoundingClientRect();
    const box = el.playProjectionList.getBoundingClientRect();
    drag = {
      li, grip, cp,
      id: e.pointerId,
      key: runKey(),
      y: e.clientY,
      min: box.top - rect.top,
      max: box.bottom - rect.bottom,
      center: rect.top + top + rect.height / 2,
      from: shownTier(li),
      tier: null,
      result: null,
      cache: new Map(),
      detail: li.querySelector('small'),
      items: [...el.playProjectionList.children],
      gap: rect.height + 6,
      frame: 0,
    };
    drag.rows = drag.items.filter((n) => n.dataset.tier).map((node) => {
      const r = node.getBoundingClientRect();
      return { node, tier: Number(node.dataset.tier), mid: r.top + top + r.height / 2 };
    });
    updateDrag();
    if (navigator.vibrate) navigator.vibrate(10);
    drag.frame = requestAnimationFrame(dragScroll);
  }

  function onDragMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    drag.y = e.clientY;
    updateDrag();
  }

  /** Fait défiler la page quand le doigt approche du haut ou du bas. */
  function dragScroll() {
    if (!drag) return;
    const over = drag.y < EDGE_TOP ? drag.y - EDGE_TOP : Math.max(0, drag.y - (window.innerHeight - EDGE_BOTTOM));
    if (over) {
      window.scrollBy({ top: Math.max(-14, Math.min(14, over / 5)), behavior: 'instant' });
      updateDrag();
    }
    if (drag) drag.frame = requestAnimationFrame(dragScroll);
  }

  function updateDrag() {
    const d = drag;
    // La synchro a pu réafficher l'écran pendant le geste.
    if (!d.li.isConnected || d.key !== runKey()) { endDrag(); return; }
    const dy = Math.max(d.min, Math.min(d.max, d.y + window.scrollY - d.center));
    d.li.style.transform = `translateY(${dy}px) scale(1.02)`;
    const center = d.center + dy;
    const above = d.rows.filter((r) => r.mid < center).pop();
    const pendingTier = state.run.pending ? tierCount(state.run.steps) + 1 : null;
    const tier = above ? above.tier : (pendingTier || (d.rows[0] ? d.rows[0].tier : d.from));
    if (tier === d.tier) return;
    const firstTime = d.tier === null;
    d.tier = tier;
    // Les lignes entre le départ et l'arrivée s'écartent pour montrer la place.
    const start = d.items.indexOf(d.li);
    const end = tier === d.from ? start : d.items.findIndex((n) => Number(n.dataset.tier) === tier);
    d.items.forEach((n, i) => {
      if (n === d.li) return;
      const shift = i > start && i <= end ? -d.gap : i < start && i > end ? d.gap : 0;
      n.style.transform = shift ? `translateY(${shift}px)` : '';
    });
    if (!d.cache.has(tier)) {
      d.cache.set(tier, tier === d.from ? { threshold: d.cp.threshold } : thresholdForTier(state.run, state.settings, d.cp, tier));
    }
    d.result = d.cache.get(tier);
    d.li.classList.toggle('refused', !!d.result.problem);
    d.detail.textContent = d.result.problem || `après le palier ${tier}, au seuil de ${money(d.result.threshold)}`;
    if (!firstTime && navigator.vibrate) navigator.vibrate(6);
  }

  function endDrag() {
    if (!drag) return null;
    const d = drag;
    drag = null;
    cancelAnimationFrame(d.frame);
    d.li.classList.remove('dragging', 'refused');
    d.items.forEach((n) => { n.style.transform = ''; });
    return d;
  }

  function onDragEnd(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = endDrag();
    const usable = d.li.isConnected && d.key === runKey();
    if (!usable) return;
    if (e.type === 'pointerup' && d.result && !d.result.problem && d.tier !== d.from) {
      moveCheckpoint(d.cp, d.result.threshold);
      showToast(`Retrait ${d.cp.index + 1} déplacé`, `${money(d.cp.amount)} au seuil de ${money(d.result.threshold)}`);
      return;
    }
    renderPlay();
    if (e.type === 'pointerup' && d.result && d.result.problem) showToast('Retrait non déplacé', d.result.problem);
  }

  /** Au clavier : flèches haut et bas sur la poignée, en sautant les paliers impossibles. */
  function onGripKey(e) {
    if (e.key === 'Escape' && drag) { endDrag(); renderPlay(); return; }
    const grip = e.target.closest('.grip');
    if (!grip || drag || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const li = grip.closest('li');
    const cp = movableCheckpoint(Number(li.dataset.mult));
    if (!cp) return;
    const dir = e.key === 'ArrowDown' ? 1 : -1;
    const tiers = [...el.playProjectionList.querySelectorAll('li[data-tier]')].map((n) => Number(n.dataset.tier));
    if (state.run.pending) tiers.unshift(tierCount(state.run.steps) + 1);
    for (let t = shownTier(li) + dir; tiers.includes(t); t += dir) {
      const r = thresholdForTier(state.run, state.settings, cp, t);
      if (!r.problem) {
        const moved = moveCheckpoint(cp, r.threshold);
        if (moved) moved.querySelector('.grip').focus();
        return;
      }
    }
  }

  function onMovesReset() {
    if (!window.confirm("Remettre tous les retraits à venir à leur seuil d'origine ?")) return;
    state.settings.moved = {};
    save();
    renderPlay();
  }

  // ---------- Objectif modifié en cours de partie ----------
  /** Partie pour laquelle le dialogue est ouvert : la synchro peut en afficher une autre entre-temps. */
  let targetFor = '';
  const runKey = () => `${state.id}:${state.run.attempt}:${state.run.status}`;

  function onTargetOpen() {
    if (state.run.status !== 'playing') return;
    targetFor = runKey();
    el.inputNewTarget.value = String(state.settings.target).replace('.', ',');
    updateTargetHint();
    el.targetDialog.showModal();
    el.inputNewTarget.select();
  }

  /** L'objectif doit rester au-dessus du total déjà obtenu : sinon la partie serait finie, et c'est le rôle d'Encaisser. */
  function targetProblem(target) {
    const total = totalOf(state.run);
    if (!(target > 0)) return 'Indique un objectif valide.';
    if (target <= total) return `Tu as déjà ${money(total)} au total : choisis plus, ou utilise « Encaisser » pour arrêter là.`;
    return '';
  }

  function updateTargetHint() {
    el.targetError.hidden = true;
    const target = round2(parseNum(el.inputNewTarget.value));
    if (targetProblem(target)) { el.targetHint.textContent = `Total actuel : ${money(totalOf(state.run))}.`; return; }
    const { run, settings } = state;
    const avg = projectionOdds(state);
    const p = projectTiers(run, { ...settings, target }, avg.odds);
    const tiers = p.tiers + (run.pending ? 1 : 0);
    const left = p.rows.filter((s) => s.kind === 'checkpoint').length;
    const reach = p.reached ? `Environ ${tiers} palier${tiers > 1 ? 's' : ''} à gagner` : `Plus de ${PROJECTION_MAX_TIERS} paliers à gagner`;
    el.targetHint.textContent = `${reach} à la cote ${odds(avg.odds)}${run.pending ? ' (pari en cours compris)' : ''}, ${left > 0 ? left : 'aucun'} retrait${left > 1 ? 's' : ''} d'ici là.`;
  }

  function onTargetSubmit(event) {
    event.preventDefault();
    if (runKey() !== targetFor) { el.targetDialog.close(); return; }
    const target = round2(parseNum(el.inputNewTarget.value));
    const problem = targetProblem(target);
    if (problem) {
      el.targetError.textContent = problem;
      el.targetError.hidden = false;
      return;
    }
    el.targetDialog.close();
    if (target === state.settings.target) return;
    state.settings.target = target;
    el.inputTarget.value = ''; // l'accueil reprendra le nouvel objectif
    save();
    renderPlay();
  }

  /** Annule la dernière entrée : un palier (gagné ou soldé) redevient un pari en attente,
   *  une récupération de mise est remise en jeu. */
  function onUndo() {
    const { run } = state;
    if (run.pending || run.steps.length === 0) return;
    const lastStep = run.steps[run.steps.length - 1];
    // Un retrait anticipé s'annule seul, sans toucher au palier qui le précède.
    if (lastStep.early) {
      if (!window.confirm(`Annuler le retrait anticipé ? ${money(lastStep.amount)} seront remis en jeu.`)) return;
      run.steps.pop();
      run.bankroll = round2(run.bankroll + lastStep.amount);
      run.secured = round2((run.secured || 0) - lastStep.amount);
      save();
      renderPlay();
      return;
    }
    const trailing = kindOf(lastStep) === 'checkpoint';
    const previewKind = trailing ? 'win' : kindOf(lastStep);
    const message = previewKind === 'secure'
      ? 'Annuler la récupération de la mise ? Elle sera remise en jeu.'
      : trailing
        ? 'Annuler le dernier palier ? Le retrait qui a suivi sera remis en jeu et le palier redeviendra un pari en attente.'
        : 'Annuler le dernier palier ? Il redeviendra un pari en attente.';
    if (!window.confirm(message)) return;
    undoTrailingCheckpoints(run);
    const last = run.steps[run.steps.length - 1];
    if (!last) { save(); renderPlay(); return; }
    const kind = kindOf(last);
    run.steps.pop();
    if (kind === 'secure') {
      run.bankroll = round2(run.bankroll + last.amount);
      run.secured = round2((run.secured || 0) - last.amount);
    } else {
      run.bankroll = last.stake;
      run.secured = round2((run.secured || 0) - (last.withheld || 0));
      run.pending = { odds: last.odds };
    }
    save();
    renderPlay();
  }

  /** Avant d'annuler un palier, défait les retraits automatiques déclenchés juste après lui. */
  function undoTrailingCheckpoints(run) {
    while (run.steps.length && kindOf(run.steps[run.steps.length - 1]) === 'checkpoint') {
      const c = run.steps.pop();
      run.bankroll = round2(run.bankroll + c.amount);
      run.secured = round2((run.secured || 0) - c.amount);
    }
  }

  /** Après un palier validé : gerbe de particules depuis l'anneau, nouvelles lignes qui montent,
   *  notification et coffre qui rebondit si un retrait vient d'avoir lieu. */
  function celebrateTier(firstNewIndex, checkpoints) {
    if (navigator.vibrate) navigator.vibrate(15);
    const rows = el.playHistoryList.children;
    for (let i = firstNewIndex; i < rows.length; i += 1) restartClass(rows[i], 'rise');
    if (reducedMotion()) return;
    const r = el.playProgress.getBoundingClientRect();
    setTimeout(() => burst(48, r.left + r.width / 2, r.top + r.height / 2), 350);
    if (checkpoints.length) {
      const amount = round2(checkpoints.reduce((a, c) => a + c.amount, 0));
      const last = checkpoints[checkpoints.length - 1];
      setTimeout(() => showToast(`${money(amount)} mis de côté`, `Seuil de ${money(last.threshold)} franchi`), 700);
      setTimeout(() => restartClass(el.playSecured, 'bump'), 1300);
    }
  }

  /** Après un gain ou un cashout : victoire si le total atteint l'objectif, sinon palier suivant. */
  /** Met de côté les montants des seuils atteints par le montant en jeu. */
  function applyCheckpoints(run, settings) {
    let next = nextCheckpoint(run, settings);
    while (next && next.threshold < settings.target && run.bankroll >= next.threshold) {
      run.bankroll = round2(run.bankroll - next.amount);
      run.secured = round2((run.secured || 0) + next.amount);
      run.steps.push(checkpointStep(next));
      next = nextCheckpoint(run, settings);
    }
  }

  function afterTierSettled() {
    const before = state.run.steps.length;
    applyCheckpoints(state.run, state.settings);
    const added = state.run.steps.slice(before);
    if (totalOf(state.run) >= state.settings.target) {
      state.run.status = 'won';
      state.attempts.won += 1;
      archiveRun();
      save();
      render();
      return;
    }
    save();
    renderPlay();
    celebrateTier(before - 1, added);
  }

  function onWin() {
    const { run } = state;
    if (!run.pending) return;
    const o = run.pending.odds;
    const stake = run.bankroll;
    const payout = round2(stake * o);
    run.steps.push({ kind: 'win', n: tierCount(run.steps) + 1, stake, odds: o, payout });
    run.bankroll = payout;
    run.pending = null;
    afterTierSettled();
  }

  /** Cashout du bookmaker : le pari est soldé au montant proposé, qui devient la nouvelle mise. */
  function onCashoutOpen() {
    if (!state.run.pending) return;
    el.cashoutForm.hidden = false;
    el.pendingHint.hidden = true;
    el.cashoutError.hidden = true;
    el.inputCashout.value = '';
    setTimeout(() => el.inputCashout.focus({ preventScroll: true }), 50);
  }

  function onCashoutCancel() {
    el.cashoutForm.hidden = true;
    el.pendingHint.hidden = false;
  }

  function onCashoutSubmit(event) {
    event.preventDefault();
    const { run } = state;
    if (!run.pending) return;
    const amount = parseNum(el.inputCashout.value);
    if (!(amount > 0)) {
      el.cashoutError.textContent = 'Indique le montant proposé par le bookmaker.';
      el.cashoutError.hidden = false;
      el.inputCashout.focus();
      return;
    }
    const stake = run.bankroll;
    const payout = round2(amount);
    run.steps.push({ kind: 'cashout', n: tierCount(run.steps) + 1, stake, odds: run.pending.odds, payout });
    run.bankroll = payout;
    run.pending = null;
    afterTierSettled();
  }

  /** Arrête la série avant l'objectif et encaisse le total. */
  function onCashIn() {
    const { run } = state;
    if (run.pending || run.steps.length === 0) return;
    const total = totalOf(run);
    if (!window.confirm(`Encaisser ${money(total)} et arrêter la série ?`)) return;
    run.status = 'cashed';
    state.attempts.cashed += 1;
    archiveRun();
    save();
    render();
  }

  function onLose() {
    const { run } = state;
    if (!run.pending) return;
    run.lostAt = { n: tierCount(run.steps) + 1, stake: run.bankroll, odds: run.pending.odds };
    run.pending = null;
    run.status = 'lost';
    state.attempts.lost += 1;
    archiveRun();
    save();
    if (navigator.vibrate) navigator.vibrate([30, 40, 30]);
    if (reducedMotion() || el.screens.play.hidden) { render(); return; }
    // L'anneau vire au rouge et tremble un instant avant l'écran de fin.
    el.btnWin.disabled = true;
    el.btnLose.disabled = true;
    el.screens.play.classList.add('is-lost');
    setTimeout(() => {
      el.screens.play.classList.remove('is-lost');
      el.btnWin.disabled = false;
      el.btnLose.disabled = false;
      render();
    }, 700);
  }

  function onReplay() {
    if (isPaused()) { onEdit(); return; }
    startRun();
  }

  /** Lève la pause avant son terme, après confirmation, et réarme le compteur de pertes. */
  function onResume() {
    const loss = lossSince(state.guard.since);
    if (!window.confirm(`Tu as perdu ${money(loss)} depuis la dernière pause. Relancer quand même ?`)) return;
    state.guard.pausedUntil = null;
    state.guard.since = Date.now();
    save();
    render();
  }

  function onEdit() {
    state.run = defaultLadder(state.name).run;
    state.view = 'auto';
    el.inputStake.value = '';
    el.inputTarget.value = '';
    el.inputLossCap.value = '';
    save();
    render();
  }

  /** Flèche retour : on revient à l'accueil, la partie reste en cours. */
  function onBack() {
    state.view = 'home';
    save();
    render();
  }

  function onContinue() {
    state.view = 'auto';
    save();
    render();
  }

  /** Abandon confirmé : la partie ne compte ni gagnée ni perdue, mais reste restaurable. */
  function onAbandonConfirmed() {
    const { run } = state;
    state.abandoned = { run: JSON.parse(JSON.stringify(run)), attemptsTotalBefore: state.attempts.total, at: Date.now() };
    state.attempts.total = Math.max(0, state.attempts.total - 1);
    state.run = defaultLadder(state.name).run;
    state.view = 'auto';
    save();
    render();
  }

  function onRestore() {
    const { abandoned } = state;
    if (!abandoned || state.run.status === 'playing') return;
    state.run = abandoned.run;
    state.attempts.total = abandoned.attemptsTotalBefore;
    state.abandoned = null;
    state.view = 'home';
    save();
    render();
  }

  function onReset() {
    if (!window.confirm(`Effacer les paramètres et toutes les statistiques de « ${state.name} » ?`)) return;
    const fresh = defaultLadder(state.name);
    fresh.id = state.id;
    fresh.createdAt = state.createdAt;
    Object.keys(state).forEach((k) => { delete state[k]; });
    Object.assign(state, fresh);
    el.inputStake.value = '';
    el.inputTarget.value = '';
    el.inputLossCap.value = '';
    save();
    render();
  }

  // ---------- Animations ----------
  const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function restartClass(node, cls) {
    if (!node) return;
    node.classList.remove(cls);
    void node.offsetWidth; // relance l'animation
    node.classList.add(cls);
  }

  /** Montant en jeu qui défile jusqu'à sa nouvelle valeur. */
  let shownAmount = null;
  let shownKey = null;
  let amountTween = 0;
  function setBankroll(value, from) {
    const id = ++amountTween;
    shownAmount = value;
    if (from == null || from === value || reducedMotion()) { el.playBankroll.textContent = money(value); return; }
    const t0 = performance.now();
    const dur = from === 0 ? 900 : 1100;
    const tick = (now) => {
      if (id !== amountTween) return;
      const k = Math.min(1, (now - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      el.playBankroll.textContent = money(round2(from + (value - from) * e));
      if (k < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  /** Anneau de progression ; à l'ouverture de l'écran il se remplit depuis zéro. */
  const RING_R = 94;
  const RING_C = 2 * Math.PI * RING_R;
  function setRing(pct, fromZero) {
    const ring = el.playRing;
    ring.style.strokeDasharray = String(RING_C);
    ring.classList.toggle('empty', pct <= 0);
    if (fromZero && !reducedMotion()) {
      ring.style.transition = 'none';
      ring.style.strokeDashoffset = String(RING_C);
      void ring.getBoundingClientRect();
      ring.style.transition = '';
      requestAnimationFrame(() => { ring.style.strokeDashoffset = String(RING_C * (1 - pct / 100)); });
      return;
    }
    ring.style.strokeDashoffset = String(RING_C * (1 - pct / 100));
  }

  let toastTimer = 0;
  function showToast(title, sub) {
    el.toastTitle.textContent = title;
    el.toastSub.textContent = sub;
    el.toast.hidden = false;
    restartClass(el.toast, 'show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.toast.hidden = true; el.toast.classList.remove('show'); }, 2800);
  }

  /** Gerbe de particules sur un canvas plein écran. */
  let particles = [];
  function burst(n, x, y) {
    if (reducedMotion()) return;
    const canvas = el.burst;
    const ctx = canvas.getContext('2d');
    const start = particles.length === 0;
    if (start) {
      const ratio = window.devicePixelRatio || 1;
      canvas.width = window.innerWidth * ratio;
      canvas.height = window.innerHeight * ratio;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    }
    const colors = ['#8a90ff', '#494fdf', '#00c896', '#ffffff', '#57c1ff'];
    for (let i = 0; i < n; i += 1) {
      const a = Math.random() * Math.PI * 2;
      const v = 2 + Math.random() * 5;
      particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 1.5, life: 1, c: colors[i % colors.length], r: 1.5 + Math.random() * 2.5 });
    }
    if (!start) return;
    const frame = () => {
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      particles = particles.filter((p) => p.life > 0);
      particles.forEach((p) => {
        p.x += p.vx; p.y += p.vy; p.vy += 0.12; p.vx *= 0.985; p.life -= 0.016;
        ctx.globalAlpha = Math.max(0, p.life);
        ctx.fillStyle = p.c;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.globalAlpha = 1;
      if (particles.length) requestAnimationFrame(frame);
      else ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    };
    requestAnimationFrame(frame);
  }

  function celebrateGoal() {
    if (reducedMotion()) return;
    requestAnimationFrame(() => {
      const r = el.endBadge.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      setTimeout(() => burst(150, x, y), 250);
      setTimeout(() => burst(100, x, y + 120), 850);
    });
  }

  // ---------- Synchronisation ----------
  const SYNC_DELAY_MS = 1200;
  const SYNC_RETRY_MS = 5000;
  const SYNC_POLL_MS = 60000;
  const Sync = window.PyramidSync;

  function loadSync() {
    try {
      const s = JSON.parse(localStorage.getItem(SYNC_KEY));
      if (s && s.token && s.gistId) return { rev: 0, writeId: null, pending: null, lastAt: null, ...s, base: s.base || {} };
    } catch { /* réglages illisibles : synchro inactive */ }
    return null;
  }

  function saveSync() {
    try {
      if (sync) localStorage.setItem(SYNC_KEY, JSON.stringify(sync));
      else localStorage.removeItem(SYNC_KEY);
    } catch { /* stockage indisponible */ }
  }

  /** Montante venue d'ailleurs (GitHub ou fichier) : on n'accepte du texte que là où il est attendu,
   *  car les autres champs sont affichés comme des nombres. */
  function cleanForeign(raw, index) {
    const walk = (v, key) => {
      if (Array.isArray(v)) return v.map((x) => walk(x, ''));
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
      if (typeof v !== 'string') return v;
      if (key === 'name') return v;
      if (key === 'id') return /^[\w-]{1,64}$/.test(v) ? v : '';
      if (key === 'status' || key === 'kind' || key === 'view') return /^[a-z]{1,20}$/.test(v) ? v : '';
      return Number(v) || 0;
    };
    return normalizeLadder(walk(raw, ''), `Montante ${index + 1}`);
  }
  const cleanList = (list) => list.filter((l) => l && typeof l === 'object' && typeof l.id === 'string').map(cleanForeign);

  /** Montante créée d'office à la première ouverture et jamais utilisée. */
  const isBlank = (l) => l.settings.stake == null && l.attempts.total === 0 && l.history.length === 0 &&
    l.run.status === 'idle' && !l.abandoned && /^Montante \d+$/.test(l.name);

  /** Remplace la liste des montantes et réaffiche l'écran si ce qu'on voit a changé. */
  function applyLadders(ladders, store = true) {
    const before = state;
    const stamp = (l) => `${l.id}:${l.name}:${ladderStatus(l)}`;
    const tabsBefore = root.ladders.map(stamp).join('|');
    root.ladders = ladders.length ? ladders : [defaultLadder('Montante 1')];
    state = activeLadder();
    if (store) persist();
    const sameActive = Sync.canonical(before) === Sync.canonical(state);
    if (sameActive && root.ladders.map(stamp).join('|') === tabsBefore) return;
    if (!sameActive) {
      if (JSON.stringify(before.settings) !== JSON.stringify(state.settings)) {
        el.inputStake.value = '';
        el.inputTarget.value = '';
        el.inputLossCap.value = '';
      }
      abandonCtl.reset();
      deleteCtl.reset();
      disarmEarly();
      render();
    } else if (!el.screens.setup.hidden) {
      renderLadderTabs();
    }
  }

  /** Reprend ce qu'un autre onglet de cet appareil a enregistré. */
  function adoptStorage() {
    let raw = null;
    try { raw = localStorage.getItem(STORAGE_KEY); } catch { return; }
    if (localStorage.getItem(SYNC_KEY) !== (sync ? JSON.stringify(sync) : null)) {
      sync = loadSync();
      renderSync();
    }
    if (!raw || raw === lastRaw) return;
    const { activeId } = root;
    const views = new Map(root.ladders.map((l) => [l.id, l.view]));
    const loaded = load();
    loaded.ladders.forEach((l) => { if (views.has(l.id)) l.view = views.get(l.id); });
    root.activeId = activeId;
    lastRaw = raw;
    // Lecture seule : réenregistrer ici relancerait l'autre onglet, et pourrait écraser son dernier changement.
    applyLadders(loaded.ladders, false);
  }

  function scheduleSync(delay = SYNC_DELAY_MS) {
    if (!sync || syncBlocked) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => runSync(), delay);
    renderSync();
  }

  /** Une synchro à la fois, y compris entre plusieurs onglets de l'app. */
  async function runSync() {
    clearTimeout(syncTimer);
    syncTimer = null;
    if (!sync || syncBlocked) return;
    if (syncRunning) { syncAgain = true; return; }
    syncRunning = true;
    renderSync();
    try {
      if (navigator.locks) await navigator.locks.request('pyramid-sync', syncOnce);
      else await syncOnce();
      syncError = '';
    } catch (e) {
      onSyncFailure(e);
    } finally {
      syncRunning = false;
      if (syncAgain) { syncAgain = false; scheduleSync(); }
      renderSync();
    }
    if (conflicts.length && conflictKey(conflicts[0]) !== conflictPostponed) openConflict();
  }

  function onSyncFailure(e) {
    if (e.code === 'stale') { scheduleSync(SYNC_RETRY_MS); return; }
    if (e.code === 'network') { syncError = ''; if (sync) sync.offline = true; return; }
    syncError = e.code ? e.message : 'La synchro a échoué.';
    if (e.code === 'auth' || e.code === 'denied' || e.code === 'corrupt') {
      if (!syncBlocked) showToast('Synchro interrompue', e.message);
      syncBlocked = true;
    }
  }

  /** Lit GitHub, fusionne avec les montantes d'ici, puis renvoie le résultat s'il apporte quelque chose. */
  async function syncOnce() {
    adoptStorage();
    if (!sync) return;
    const { token } = sync;
    let doc;
    try {
      doc = await Sync.readGist(token, sync.gistId);
    } catch (e) {
      if (e.code !== 'missing') throw e;
      // Sauvegarde supprimée sur GitHub : on repart de ce que contient cet appareil.
      const id = await Sync.findGist(token) || await Sync.createGist(token, newDoc(0, root.ladders));
      if (!sync || sync.token !== token) return;
      Object.assign(sync, { gistId: id, rev: 0, writeId: null, pending: null, base: {} });
      saveSync();
      doc = await Sync.readGist(token, id);
    }
    if (!sync || sync.token !== token) return; // déconnecté entre-temps
    delete sync.offline;
    adoptStorage(); // un autre onglet a pu enregistrer pendant la lecture

    // GitHub peut servir un court instant une version plus ancienne que celle déjà vue ici.
    const rev = Number(doc.rev) || 0;
    if (rev < sync.rev) throw new Sync.SyncError('stale', 'GitHub est en retard.');
    let { base } = sync;
    if (sync.pending && sync.pending.writeId === doc.writeId) {
      base = sync.pending.base; // notre dernier envoi était bien arrivé, seule la réponse s'était perdue
    } else if (rev === sync.rev && sync.writeId && doc.writeId !== sync.writeId) {
      base = {}; // deux envois simultanés : on ne sait plus qui a changé quoi, en cas d'écart on demandera
    }
    // Remet la base au format de cette version de l'app, pour ne pas voir de faux changements.
    base = Object.fromEntries(Object.entries(base).map(([id, txt]) => [id, Sync.canonical(cleanForeign(JSON.parse(txt), 0))]));

    const remote = cleanList(doc.ladders);
    const local = remote.length && Object.keys(base).length === 0
      ? root.ladders.filter((l) => !isBlank(l) || remote.some((r) => r.id === l.id))
      : root.ladders;
    const merged = Sync.merge(local, remote, base);
    // L'écran affiché reste celui de cet appareil ; une montante qui arrive s'ouvre sur l'accueil.
    const views = new Map(root.ladders.map((l) => [l.id, l.view]));
    merged.ladders.forEach((l) => { if (merged.taken.includes(l.id)) l.view = views.get(l.id) || 'home'; });
    const hadOthers = merged.removed.length > 0 || merged.taken.some((id) => views.has(id));
    applyLadders(merged.ladders);
    conflicts = conflicts.filter((c) => c.fromFile).concat(merged.conflicts);
    Object.assign(sync, { base: merged.base, rev, writeId: doc.writeId || null, pending: null, lastAt: Date.now() });
    saveSync();
    if (hadOthers) showToast('Montantes à jour', 'Changements reçus de ton autre appareil');
    if (!merged.needsPush) return;

    const out = newDoc(rev, merged.push);
    // Une montante en conflit garde son ancienne base : le choix reste à faire.
    const pushedBase = Object.fromEntries(merged.push.map((l) => [l.id, Sync.canonical(l)]));
    merged.conflicts.forEach(({ id }) => {
      if (merged.base[id] === undefined) delete pushedBase[id]; else pushedBase[id] = merged.base[id];
    });
    sync.pending = { writeId: out.writeId, base: pushedBase };
    saveSync();
    await Sync.writeGist(token, sync.gistId, out);
    if (!sync || sync.token !== token) return;
    Object.assign(sync, { base: pushedBase, rev: out.rev, writeId: out.writeId, pending: null, lastAt: Date.now() });
    saveSync();
  }

  const newDoc = (rev, ladders) => ({
    app: 'pyramid',
    format: 1,
    rev: rev + 1,
    writeId: newId(),
    updatedAt: new Date().toISOString(),
    ladders: ladders.map(({ view, ...rest }) => rest),
  });

  async function onSyncConnect(event) {
    event.preventDefault();
    const token = el.inputSyncToken.value.trim();
    if (!/^[\x21-\x7e]{20,}$/.test(token)) {
      syncError = 'Colle la clé copiée sur GitHub, elle commence par « ghp_ ».';
      renderSync();
      return;
    }
    syncError = '';
    el.btnSyncConnect.disabled = true;
    el.btnSyncConnect.textContent = 'Connexion…';
    renderSync();
    try {
      let gistId = await Sync.findGist(token);
      const found = !!gistId;
      if (!found) {
        if (root.ladders.every(isBlank)) {
          syncError = "Aucune montante trouvée sur ce compte GitHub. Active d'abord la synchro sur l'appareil où se trouvent tes montantes.";
          return;
        }
        gistId = await Sync.createGist(token, newDoc(0, root.ladders));
      }
      sync = { token, gistId, rev: 0, writeId: null, pending: null, lastAt: null, base: {} };
      saveSync();
      syncBlocked = false;
      syncFormOpen = false;
      el.inputSyncToken.value = '';
      await runSync();
      if (!syncError && !conflicts.length && !sync.offline) {
        const n = root.ladders.length;
        showToast('Synchro activée', found ? `${n} montante${n > 1 ? 's' : ''} sur cet appareil` : "Active-la maintenant sur l'autre appareil");
      }
    } catch (e) {
      syncError = e.code ? e.message : 'La connexion a échoué.';
    } finally {
      el.btnSyncConnect.disabled = false;
      el.btnSyncConnect.textContent = 'Connecter';
      renderSync();
    }
  }

  function onSyncStop() {
    if (!window.confirm('Arrêter la synchro sur cet appareil ? Tes montantes restent ici et sur GitHub.')) return;
    clearTimeout(syncTimer);
    syncTimer = null;
    sync = null;
    syncBlocked = false;
    syncError = '';
    conflicts = conflicts.filter((c) => c.fromFile);
    saveSync();
    renderSync();
  }

  function renderSync() {
    el.syncOff.hidden = !!sync || syncFormOpen;
    el.syncForm.hidden = !!sync || !syncFormOpen;
    el.syncOn.hidden = !sync;
    el.syncError.hidden = !syncError;
    el.syncError.textContent = syncError;
    if (!sync) return;
    let text = 'Synchronisé';
    let cls = '';
    if (syncBlocked || syncError) { text = 'Synchro interrompue'; cls = 'failed'; }
    else if (syncRunning) { text = 'Synchronisation…'; cls = 'busy'; }
    else if (sync.offline) { text = 'Hors ligne, envoi au retour du réseau'; cls = 'waiting'; }
    else if (conflicts.some((c) => !c.fromFile)) { text = 'Un choix est à faire entre deux versions'; cls = 'waiting'; }
    else if (syncTimer) { text = 'Envoi en attente…'; cls = 'waiting'; }
    else if (sync.lastAt) {
      const d = new Date(sync.lastAt);
      const day = d.toDateString() === new Date().toDateString() ? '' : ` le ${d.toLocaleDateString('fr-FR')}`;
      text = `Synchronisé${day} à ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
    }
    el.syncStatus.textContent = text;
    el.syncStatus.className = `sync-status ${cls}`;
  }

  // ---------- Conflits, export et import ----------
  function describeLadder(l) {
    const { run } = l;
    const n = l.attempts.total;
    const count = `${n} tentative${n > 1 ? 's' : ''}`;
    if (run.status !== 'playing') {
      const ended = { won: 'Objectif atteint', cashed: 'Série encaissée', lost: `Perdu au palier ${run.lostAt ? run.lostAt.n : tierCount(run.steps) + 1}` };
      return [ended[run.status] || 'Pas de partie en cours', count];
    }
    const vault = run.secured > 0 ? ` · ${money(run.secured)} au coffre` : '';
    return [`Palier ${tierCount(run.steps) + 1} · ${money(run.bankroll)} en jeu${vault}`, `${run.pending ? `Pari en attente à ${odds(run.pending.odds)}` : 'Aucun pari en attente'} · ${count}`];
  }

  /** Les deux versions d'un conflit, telles qu'elles sont maintenant. */
  function conflictKey(c) {
    const mine = root.ladders.find((l) => l.id === c.id);
    return mine ? `${Sync.canonical(mine)}\n${Sync.canonical(c.remote)}` : '';
  }

  function openConflict() {
    const c = conflicts[0];
    if (c && el.conflictDialog.open && conflictKey(c) === conflictShown) return;
    if (el.conflictDialog.open) el.conflictDialog.close();
    if (!c) return;
    const mine = root.ladders.find((l) => l.id === c.id);
    if (!mine) { conflicts.shift(); openConflict(); return; }
    conflictShown = conflictKey(c);
    conflictPostponed = '';
    const fill = (btn, title, l) => {
      btn.innerHTML = `<strong>${title}</strong>${describeLadder(l).map((t) => `<span>${escapeHtml(t)}</span>`).join('')}`;
    };
    el.conflictTitle.textContent = `« ${mine.name} » : deux versions`;
    el.conflictText.textContent = c.fromFile
      ? 'Cette montante est différente dans le fichier. Laquelle garder ?'
      : 'Cette montante a été modifiée sur tes deux appareils. Laquelle garder ?';
    fill(el.btnConflictLocal, 'Garder celle de cet appareil', mine);
    fill(el.btnConflictOther, c.fromFile ? 'Prendre celle du fichier' : "Prendre celle de l'autre appareil", c.remote);
    el.conflictDialog.showModal();
  }

  function resolveConflict(choice) {
    const c = conflicts[0];
    el.conflictDialog.close();
    if (!c) return;
    const mine = root.ladders.find((l) => l.id === c.id);
    // Une des versions a bougé depuis l'affichage : on remontre la question à jour.
    if (conflictKey(c) !== conflictShown) { openConflict(); return; }
    conflicts.shift();
    // La version de l'autre appareil a été vue : elle devient la base, et la synchro enverra le choix.
    if (!c.fromFile && sync) { sync.base[c.id] = Sync.canonical(c.remote); saveSync(); }
    if (choice === 'other') {
      const other = { ...c.remote, view: mine ? mine.view : 'home' };
      applyLadders(root.ladders.map((l) => (l.id === c.id ? other : l)));
    }
    scheduleSync(0);
    renderSync();
    if (conflicts.length) openConflict();
  }

  function onExport() {
    const day = new Date().toISOString().slice(0, 10);
    const blob = new Blob([JSON.stringify(newDoc(0, root.ladders), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `pyramid-${day}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  /** Ajoute les montantes du fichier ; si l'une existe déjà ici en version différente, on demande. */
  async function onImport() {
    const file = el.inputImport.files[0];
    el.inputImport.value = '';
    if (!file) return;
    let incoming = [];
    try {
      const doc = JSON.parse(await file.text());
      if (doc.app === 'pyramid') incoming = cleanList(doc.ladders);
    } catch { /* traité juste après */ }
    if (!incoming.length) {
      showToast('Import impossible', "Ce fichier n'est pas une sauvegarde Pyramid");
      return;
    }
    const kept = root.ladders.filter((l) => !isBlank(l) || incoming.some((i) => i.id === l.id));
    const added = [];
    incoming.forEach((l) => {
      const mine = kept.find((k) => k.id === l.id);
      if (!mine) { l.view = 'home'; added.push(l); }
      else if (Sync.canonical(mine) !== Sync.canonical(l)) conflicts.push({ id: l.id, local: mine, remote: l, fromFile: true });
    });
    applyLadders(kept.concat(added));
    scheduleSync();
    if (conflicts.length) openConflict();
    else showToast('Import terminé', added.length ? `${added.length} montante${added.length > 1 ? 's' : ''} ajoutée${added.length > 1 ? 's' : ''}` : 'Tout était déjà à jour');
  }

  // ---------- Événements ----------
  el.setupForm.addEventListener('submit', onSetupSubmit);
  el.inputStake.addEventListener('input', updateSetupHint);
  el.inputTarget.addEventListener('input', updateSetupHint);
  el.btnReset.addEventListener('click', onReset);
  el.btnResume.addEventListener('click', onResume);
  el.ladderTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.action === 'add') { openLadderForm('create'); return; }
    if (btn.dataset.id && btn.dataset.id !== root.activeId) selectLadder(btn.dataset.id);
  });
  el.btnRename.addEventListener('click', () => openLadderForm('rename'));
  el.btnDelete.addEventListener('click', deleteCtl.click);
  el.btnLadderCancel.addEventListener('click', closeLadderForm);
  el.ladderForm.addEventListener('submit', onLadderSubmit);
  el.ladderSuggest.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-name]');
    if (!b) return;
    el.inputLadderName.value = b.dataset.name;
    el.ladderError.hidden = true;
    el.ladderSuggest.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
  });
  el.inputLadderName.addEventListener('input', () => {
    el.ladderSuggest.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x.dataset.name === el.inputLadderName.value));
  });
  el.btnSeeBalance.addEventListener('click', onEdit);

  el.inputOdds.addEventListener('input', updatePayout);
  el.inputOdds.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); onPlace(); }
  });
  el.oddsQuick.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-odds]');
    if (!btn) return;
    el.inputOdds.value = odds(Number(btn.dataset.odds));
    updatePayout();
  });
  el.btnPlace.addEventListener('click', onPlace);
  el.btnEditOdds.addEventListener('click', onEditOdds);
  el.btnUndo.addEventListener('click', onUndo);
  el.btnEarly.addEventListener('click', onEarly);
  el.playProjectionList.addEventListener('pointerdown', onDragStart);
  el.playProjectionList.addEventListener('pointermove', onDragMove);
  el.playProjectionList.addEventListener('pointerup', onDragEnd);
  el.playProjectionList.addEventListener('pointercancel', onDragEnd);
  el.playProjectionList.addEventListener('keydown', onGripKey);
  el.playProjectionList.addEventListener('contextmenu', (e) => { if (e.target.closest('.grip')) e.preventDefault(); });
  el.btnMovesReset.addEventListener('click', onMovesReset);
  el.btnTarget.addEventListener('click', onTargetOpen);
  el.btnTargetCancel.addEventListener('click', () => el.targetDialog.close());
  el.inputNewTarget.addEventListener('input', updateTargetHint);
  el.targetForm.addEventListener('submit', onTargetSubmit);
  el.playProjectionList.addEventListener('click', (e) => { if (e.target.closest('[data-early]')) onEarly(); });
  el.btnCashin.addEventListener('click', onCashIn);
  el.btnCashout.addEventListener('click', onCashoutOpen);
  el.btnCashoutCancel.addEventListener('click', onCashoutCancel);
  el.cashoutForm.addEventListener('submit', onCashoutSubmit);
  el.btnWin.addEventListener('click', onWin);
  el.btnLose.addEventListener('click', onLose);
  el.btnQuit.addEventListener('click', onBack);
  el.btnContinue.addEventListener('click', onContinue);
  el.btnAbandon.addEventListener('click', abandonCtl.click);
  el.btnRestore.addEventListener('click', onRestore);
  el.btnReplay.addEventListener('click', onReplay);
  el.btnEdit.addEventListener('click', onEdit);

  el.btnSyncSetup.addEventListener('click', () => {
    syncFormOpen = true;
    renderSync();
    el.inputSyncToken.focus({ preventScroll: true });
  });
  el.btnSyncCancel.addEventListener('click', () => {
    syncFormOpen = false;
    syncError = '';
    el.inputSyncToken.value = '';
    renderSync();
  });
  el.syncForm.addEventListener('submit', onSyncConnect);
  el.btnSyncNow.addEventListener('click', () => { syncBlocked = false; conflictPostponed = ''; runSync(); });
  el.btnSyncStop.addEventListener('click', onSyncStop);
  el.btnExport.addEventListener('click', onExport);
  el.btnImport.addEventListener('click', () => el.inputImport.click());
  el.inputImport.addEventListener('change', onImport);
  el.btnConflictLocal.addEventListener('click', () => resolveConflict('local'));
  el.btnConflictOther.addEventListener('click', () => resolveConflict('other'));
  el.btnConflictLater.addEventListener('click', () => { conflictPostponed = conflictShown; el.conflictDialog.close(); });
  el.conflictDialog.addEventListener('cancel', () => { conflictPostponed = conflictShown; });
  document.addEventListener('visibilitychange', () => {
    // À la fermeture on envoie ce qui attend ; au retour on relit.
    if (document.visibilityState === 'visible') conflictPostponed = '';
    if (document.visibilityState === 'visible' || syncTimer) runSync();
  });
  window.addEventListener('online', () => runSync());
  window.addEventListener('storage', (e) => { if (e.key === STORAGE_KEY || e.key === SYNC_KEY || e.key === null) adoptStorage(); });
  setInterval(() => { if (document.visibilityState === 'visible') runSync(); }, SYNC_POLL_MS);

  // ---------- Démarrage ----------
  el.appVersion.textContent = `Version ${APP_VERSION}`;
  render();
  runSync();

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    // Quand une nouvelle version prend la main, on recharge une fois pour l'afficher tout de suite.
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded) return;
      reloaded = true;
      window.location.reload();
    });
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
        .then((reg) => reg.update())
        .catch(() => { /* hors ligne ou non supporté */ });
    });
    // Au retour sur l'app (PWA restée en mémoire), on vérifie s'il y a une mise à jour.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      navigator.serviceWorker.getRegistration().then((reg) => reg && reg.update()).catch(() => {});
    });
  }
})();
