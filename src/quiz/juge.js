// Correction d'un choix A-D : directe, sans IA. La bonne réponse et le contexte
// affichés viennent toujours tels quels de la banque.
// L'ordre des choix est mélangé à chaque envoi (stable pour un envoi donné), pour
// qu'on apprenne la réponse et non sa lettre. La base garde la position dans la banque.
const crypto = require('crypto');

const LETTRES = 'ABCD';

/** ordre[position affichée] = position dans la banque. */
function ordre(envoiId, q) {
  const h = crypto.createHash('sha256').update(`${envoiId}:${q.id}`).digest();
  const o = q.choix.map((_, i) => i);
  for (let i = o.length - 1; i > 0; i--) {
    const j = h[i] % (i + 1);
    [o[i], o[j]] = [o[j], o[i]];
  }
  return o;
}

/** `position` = lettre touchée (0 = A), ou null pour « Je ne sais pas ». */
function juger(q, envoiId, position) {
  const o = ordre(envoiId, q);
  const lettre = LETTRES[o.indexOf(q.bon)];
  const bonne = `${lettre}) ${q.choix[q.bon]}`;
  if (position === null) {
    return { verdict: 'mauvaise', choix: null, bonne, manque: `Tu ne le savais pas cette fois. La bonne réponse est ${lettre}.` };
  }
  const choix = o[position];
  const juste = choix === q.bon;
  return {
    verdict: juste ? 'bonne' : 'mauvaise',
    choix,
    bonne,
    manque: juste ? `Tu as choisi ${lettre} : c'est ça.` : `Tu as choisi ${LETTRES[position]}. La bonne réponse était ${lettre}.`,
  };
}

module.exports = { juger, ordre, LETTRES };
