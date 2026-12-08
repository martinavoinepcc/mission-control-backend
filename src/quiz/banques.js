// Banques de questions du pop quiz : un document = un fichier src/data/quiz/*.json.
// Chargées une fois au démarrage ; une banque mal formée fait échouer le démarrage
// (mieux qu'un quiz silencieusement faux).
const fs = require('fs');
const path = require('path');

const DOSSIER = path.join(__dirname, '..', 'data', 'quiz');

function charger(dossier = DOSSIER) {
  const questions = new Map();
  const documents = [];
  for (const nom of fs.readdirSync(dossier).filter((f) => f.endsWith('.json')).sort()) {
    const banque = JSON.parse(fs.readFileSync(path.join(dossier, nom), 'utf8'));
    const doc = banque.document;
    if (!doc || !doc.id || !doc.titre) throw new Error(`[quiz] ${nom} : bloc document incomplet`);
    documents.push({ id: doc.id, titre: doc.titre, source: doc.source || null, total: banque.questions.length });
    for (const q of banque.questions) {
      if (!q.id || !q.cat || !q.q || !q.r) throw new Error(`[quiz] ${nom} : question incomplète ${q.id || '?'}`);
      if (questions.has(q.id)) throw new Error(`[quiz] ${nom} : id en double ${q.id}`);
      if (q.choix && !(Number.isInteger(q.bon) && q.bon >= 0 && q.bon < q.choix.length)) {
        throw new Error(`[quiz] ${nom} : ${q.id} a des choix sans champ "bon" valide`);
      }
      questions.set(q.id, { ...q, docId: doc.id, docTitre: doc.titre, docSource: doc.source || null });
    }
  }
  return { questions, documents };
}

module.exports = { ...charger(), charger };
