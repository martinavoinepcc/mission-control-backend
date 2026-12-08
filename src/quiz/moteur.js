// Répétition espacée (boîtes de Leitner). Fonctions pures : aucune base de données ici.
// Logique de référence : quiz-pop/quiz.py (poste de Martin).
const { ajouterJours, instant } = require('./temps');

const INTERVALLES = { 1: 0, 2: 1, 3: 3, 4: 7, 5: 14 }; // jours avant de revoir, selon la boîte
const MAITRISE = 4; // boîte à partir de laquelle une question est « maîtrisée »
const DEBUT_MIN = 8 * 60; // 8 h 00
const FIN_MIN = 20 * 60; // 20 h 00

const hasard = (liste, rnd) => liste[Math.floor(rnd() * liste.length)];

/**
 * Choisit la prochaine question.
 * Priorité : ratées dues, puis neuves, puis autres dues, sinon la moins récemment revue.
 * Jamais la même question deux fois le même jour ; on alterne les catégories.
 * Retourne null si toutes les questions ont déjà été posées aujourd'hui.
 */
function choisir(questions, progres, { jour, derniereCat, rnd = Math.random } = {}) {
  const ratees = [];
  const neuves = [];
  const autres = [];
  const reste = [];
  for (const q of questions.values()) {
    const e = progres.get(q.id);
    if (e && (e.poseeJour === jour || e.repondueJour === jour)) continue;
    if (!e || !e.vues) { neuves.push(q); continue; }
    reste.push(q);
    if (ajouterJours(e.repondueJour, INTERVALLES[e.boite]) > jour) continue;
    (e.boite === 1 ? ratees : autres).push(q);
  }
  let groupe = [ratees, neuves, autres].find((g) => g.length);
  if (!groupe) {
    if (!reste.length) return null;
    const plusVieux = reste.map((q) => progres.get(q.id).repondueJour).sort()[0];
    groupe = reste.filter((q) => progres.get(q.id).repondueJour === plusVieux);
  }
  const varie = groupe.filter((q) => q.cat !== derniereCat);
  return hasard(varie.length ? varie : groupe, rnd);
}

/** Applique un verdict à l'état d'une question. Une réponse partielle ne change pas de boîte. */
function appliquer(etat, verdict, jour) {
  const e = { boite: 1, vues: 0, bonnes: 0, ...etat };
  e.vues += 1;
  e.repondueJour = jour;
  if (verdict === 'bonne') { e.bonnes += 1; e.boite = Math.min(5, e.boite + 1); }
  else if (verdict === 'mauvaise') e.boite = 1;
  return e;
}

/** Jour de la prochaine révision (au plus tôt demain : jamais deux fois le même jour). */
function prochaineRevision(etat, jour) {
  return ajouterJours(jour, Math.max(1, INTERVALLES[etat.boite]));
}

/** Maîtrise totale, par document et par catégorie. */
function bilan(questions, progres) {
  const total = { total: 0, vues: 0, maitrisees: 0 };
  const par = new Map();
  for (const q of questions.values()) {
    const cle = `${q.docId}|${q.cat}`;
    if (!par.has(cle)) par.set(cle, { doc: q.docId, docTitre: q.docTitre, cat: q.cat, total: 0, vues: 0, maitrisees: 0 });
    const e = progres.get(q.id);
    for (const t of [total, par.get(cle)]) {
      t.total += 1;
      if (e && e.vues) t.vues += 1;
      if (e && e.boite >= MAITRISE) t.maitrisees += 1;
    }
  }
  const categories = [...par.values()].sort((a, b) => a.doc.localeCompare(b.doc) || a.cat.localeCompare(b.cat, 'fr'));
  return { ...total, categories };
}

/**
 * Heures d'envoi d'un jour : la plage 8 h - 20 h est découpée en `n` tranches égales,
 * une heure au hasard dans chacune (les 15 dernières minutes de la tranche restent
 * libres pour garder un écart entre deux questions).
 */
function horaireDuJour(jour, n, rnd = Math.random) {
  const tranche = (FIN_MIN - DEBUT_MIN) / n;
  return Array.from({ length: n }, (_, i) =>
    instant(jour, Math.floor(DEBUT_MIN + i * tranche + rnd() * Math.max(1, tranche - 15))));
}

module.exports = { INTERVALLES, MAITRISE, choisir, appliquer, prochaineRevision, bilan, horaireDuJour };
