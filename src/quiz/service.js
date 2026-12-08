// Opérations du pop quiz sur la base : poser une question, répondre, pause, état.
const banques = require('./banques');
const moteur = require('./moteur');
const { juger, LETTRES } = require('./juge');
const { jourLocal, ajouterJours, instant } = require('./temps');

const PAR_JOUR = 5;

class Erreur extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function reglage(prisma, userId) {
  return prisma.quizReglage.upsert({ where: { userId }, update: {}, create: { userId, parJour: PAR_JOUR } });
}

function enPause(r, maintenant = new Date()) {
  return !!(r.enPause || (r.pauseJusqua && r.pauseJusqua > maintenant));
}

async function progresDe(prisma, userId) {
  const rows = await prisma.quizProgres.findMany({ where: { userId } });
  return new Map(rows.map((r) => [r.questionId, r]));
}

/** Choisit une question et crée l'envoi. Retourne null si tout a été posé aujourd'hui. */
async function poser(prisma, userId, source, maintenant = new Date()) {
  const jour = jourLocal(maintenant);
  const r = await reglage(prisma, userId);
  const q = moteur.choisir(banques.questions, await progresDe(prisma, userId), { jour, derniereCat: r.derniereCat });
  if (!q) return null;
  await prisma.quizProgres.upsert({
    where: { userId_questionId: { userId, questionId: q.id } },
    update: { poseeJour: jour },
    create: { userId, questionId: q.id, poseeJour: jour },
  });
  await prisma.quizReglage.update({ where: { userId }, data: { derniereCat: q.cat } });
  const envoi = await prisma.quizEnvoi.create({ data: { userId, questionId: q.id, jour, source, creeA: maintenant } });
  return { envoi, question: q };
}

/** Envoi vu par le client : la bonne réponse n'est incluse qu'une fois la question répondue. */
function vueEnvoi(envoi) {
  const q = banques.questions.get(envoi.questionId);
  let feedback = null;
  if (envoi.feedback) {
    const { avant, ...reste } = envoi.feedback; // `avant` sert seulement à corriger un verdict
    feedback = reste;
  }
  return {
    id: envoi.id,
    creeA: envoi.creeA,
    cat: q ? q.cat : null,
    document: q ? q.docTitre : null,
    question: q ? q.q : 'Question retirée de la banque.',
    choix: q && q.choix ? q.choix : null,
    reponduA: envoi.reponduA,
    reponse: envoi.reponse,
    choisi: envoi.choix,
    verdict: envoi.verdict,
    feedback,
  };
}

async function progression(prisma, userId, q, etatQuestion, jour) {
  const b = moteur.bilan(banques.questions, await progresDe(prisma, userId));
  const cat = b.categories.find((c) => c.doc === q.docId && c.cat === q.cat);
  return {
    boite: etatQuestion.boite,
    maitrisee: etatQuestion.boite >= moteur.MAITRISE,
    prochaine: moteur.prochaineRevision(etatQuestion, jour),
    total: b.total,
    maitrisees: b.maitrisees,
    vues: b.vues,
    categorie: cat ? { nom: cat.cat, total: cat.total, maitrisees: cat.maitrisees } : null,
  };
}

/** Applique un verdict à la progression et fige le feedback sur l'envoi. */
async function enregistrerVerdict(prisma, envoi, q, verdict, base, maintenant) {
  const jour = jourLocal(maintenant);
  const cle = { userId_questionId: { userId: envoi.userId, questionId: q.id } };
  // Correction d'un verdict : on repart de l'état d'avant la réponse (`base.avant`).
  let depart = base.avant;
  if (!depart) {
    const e = await prisma.quizProgres.findUnique({ where: cle });
    depart = e
      ? { boite: e.boite, vues: e.vues, bonnes: e.bonnes, repondueJour: e.repondueJour }
      : { boite: 1, vues: 0, bonnes: 0, repondueJour: null };
  }
  const apres = moteur.appliquer(depart, verdict, jour);
  const data = { boite: apres.boite, vues: apres.vues, bonnes: apres.bonnes, repondueJour: apres.repondueJour };
  await prisma.quizProgres.upsert({ where: cle, update: data, create: { userId: envoi.userId, questionId: q.id, ...data } });
  const feedback = { ...base, avant: depart, progression: await progression(prisma, envoi.userId, q, apres, jour) };
  return prisma.quizEnvoi.update({ where: { id: envoi.id }, data: { verdict, feedback } });
}

async function repondre(prisma, userId, envoiId, { reponse, choix }, maintenant = new Date(), correcteur = juger) {
  const envoi = await prisma.quizEnvoi.findFirst({ where: { id: envoiId, userId } });
  if (!envoi) throw new Erreur(404, 'Question introuvable.');
  const q = banques.questions.get(envoi.questionId);
  if (!q) throw new Erreur(410, 'Cette question a été retirée de la banque.');
  const texte = typeof reponse === 'string' ? reponse.trim().slice(0, 2000) : '';
  const index = q.choix && Number.isInteger(choix) && choix >= 0 && choix < q.choix.length ? choix : null;
  // Verrou : une seule réponse par envoi, même si le bouton est touché deux fois.
  const pris = await prisma.quizEnvoi.updateMany({
    where: { id: envoi.id, reponduA: null },
    data: { reponduA: maintenant, reponse: texte || null, choix: index },
  });
  if (!pris.count) throw new Erreur(409, 'Tu as déjà répondu à cette question.');
  try {
    const j = await correcteur(q, { reponse: texte, choix: index });
    const base = {
      manque: j.manque,
      juge: j.juge,
      bonneReponse: q.choix ? `${LETTRES[q.bon]}) ${q.r}` : q.r,
      contexte: q.ctx || '',
      pages: q.p || null,
      document: q.docTitre,
      source: q.docSource,
    };
    if (!j.verdict) {
      return await prisma.quizEnvoi.update({ where: { id: envoi.id }, data: { feedback: base } });
    }
    return await enregistrerVerdict(prisma, envoi, q, j.verdict, base, maintenant);
  } catch (e) {
    // Rien d'enregistré à moitié : la question redevient répondable.
    await prisma.quizEnvoi.updateMany({ where: { id: envoi.id, verdict: null }, data: { reponduA: null } });
    throw e;
  }
}

/** Martin s'évalue (correcteur en panne) ou corrige le verdict, le jour même de la réponse. */
async function reevaluer(prisma, userId, envoiId, verdict, maintenant = new Date()) {
  const envoi = await prisma.quizEnvoi.findFirst({ where: { id: envoiId, userId } });
  if (!envoi || !envoi.reponduA || !envoi.feedback) throw new Erreur(404, 'Réponse introuvable.');
  const q = banques.questions.get(envoi.questionId);
  if (!q) throw new Erreur(410, 'Cette question a été retirée de la banque.');
  // Une réponse jamais évaluée (correcteur en panne) peut l'être n'importe quand.
  if (envoi.verdict && jourLocal(envoi.reponduA) !== jourLocal(maintenant)) {
    throw new Erreur(409, 'On ne peut corriger un verdict que le jour même.');
  }
  const plusRecent = await prisma.quizEnvoi.findFirst({
    where: { userId, questionId: q.id, id: { gt: envoi.id }, verdict: { not: null } },
  });
  if (plusRecent) throw new Erreur(409, 'Une réponse plus récente existe pour cette question.');
  return enregistrerVerdict(prisma, envoi, q, verdict, { ...envoi.feedback }, maintenant);
}

/** action : 'pause' | 'demain' | 'reprendre' */
async function changerPause(prisma, userId, action, maintenant = new Date()) {
  await reglage(prisma, userId);
  let data = { enPause: false, pauseJusqua: null };
  if (action === 'pause') data = { enPause: true, pauseJusqua: null };
  if (action === 'demain') data = { enPause: false, pauseJusqua: instant(ajouterJours(jourLocal(maintenant), 1), 0) };
  return prisma.quizReglage.update({ where: { userId }, data });
}

async function etat(prisma, userId, maintenant = new Date()) {
  const r = await reglage(prisma, userId);
  const jour = jourLocal(maintenant);
  const [attente, repondues, creneaux, progres, abonnements] = await Promise.all([
    prisma.quizEnvoi.findMany({ where: { userId, reponduA: null }, orderBy: { id: 'desc' }, take: 10 }),
    prisma.quizEnvoi.findMany({ where: { userId, reponduA: { not: null } }, orderBy: { reponduA: 'desc' }, take: 15 }),
    prisma.quizCreneau.findMany({ where: { userId, jour }, orderBy: { rang: 'asc' } }),
    progresDe(prisma, userId),
    prisma.pushSubscription.count({ where: { userId } }),
  ]);
  const pause = enPause(r, maintenant);
  return {
    pause: { active: pause, jusqua: pause && !r.enPause ? r.pauseJusqua : null },
    parJour: r.parJour,
    aujourdhui: {
      envoyees: creneaux.filter((c) => c.statut === 'envoye').length,
      // L'heure exacte reste une surprise : on dit seulement combien il en reste.
      restantes: creneaux.filter((c) => c.statut === 'prevu').length,
    },
    abonnements,
    attente: attente.map(vueEnvoi),
    repondues: repondues.map(vueEnvoi),
    bilan: moteur.bilan(banques.questions, progres),
    documents: banques.documents,
  };
}

module.exports = { PAR_JOUR, Erreur, reglage, enPause, poser, vueEnvoi, repondre, reevaluer, changerPause, etat };
