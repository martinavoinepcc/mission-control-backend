// Opérations du pop quiz sur la base : poser une question, répondre, pause, état.
const banques = require('./banques');
const moteur = require('./moteur');
const { juger, ordre } = require('./juge');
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
    const { avant, juge, ...reste } = envoi.feedback; // anciens champs internes
    feedback = reste;
  }
  const o = q ? ordre(envoi.id, q) : null;
  return {
    id: envoi.id,
    creeA: envoi.creeA,
    cat: q ? q.cat : null,
    document: q ? q.docTitre : null,
    question: q ? q.q : 'Question retirée de la banque.',
    choix: o ? o.map((i) => q.choix[i]) : null,
    reponduA: envoi.reponduA,
    reponse: envoi.reponse,
    choisi: o && envoi.choix !== null && envoi.choix !== undefined ? o.indexOf(envoi.choix) : null,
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
  const e = await prisma.quizProgres.findUnique({ where: cle });
  const depart = e
    ? { boite: e.boite, vues: e.vues, bonnes: e.bonnes, repondueJour: e.repondueJour }
    : { boite: 1, vues: 0, bonnes: 0, repondueJour: null };
  const apres = moteur.appliquer(depart, verdict, jour);
  const data = { boite: apres.boite, vues: apres.vues, bonnes: apres.bonnes, repondueJour: apres.repondueJour };
  await prisma.quizProgres.upsert({ where: cle, update: data, create: { userId: envoi.userId, questionId: q.id, ...data } });
  const feedback = { ...base, progression: await progression(prisma, envoi.userId, q, apres, jour) };
  return prisma.quizEnvoi.update({ where: { id: envoi.id }, data: { verdict, feedback } });
}

/** `choix` = lettre touchée (0 = A) ; absent ou null = « Je ne sais pas ». */
async function repondre(prisma, userId, envoiId, { choix, reponse }, maintenant = new Date()) {
  const envoi = await prisma.quizEnvoi.findFirst({ where: { id: envoiId, userId } });
  if (!envoi) throw new Erreur(404, 'Question introuvable.');
  const q = banques.questions.get(envoi.questionId);
  if (!q) throw new Erreur(410, 'Cette question a été retirée de la banque.');
  const position = choix === undefined || choix === null ? null : choix;
  // Une ancienne page encore ouverte pourrait envoyer du texte : on ne l'enregistre pas.
  if ((position !== null && !(Number.isInteger(position) && position >= 0 && position < q.choix.length))
    || (position === null && reponse)) {
    throw new Erreur(400, 'Recharge la page, puis touche un des choix.');
  }
  const j = juger(q, envoi.id, position);
  // Verrou : une seule réponse par envoi, même si le bouton est touché deux fois.
  const pris = await prisma.quizEnvoi.updateMany({
    where: { id: envoi.id, reponduA: null },
    data: { reponduA: maintenant, reponse: null, choix: j.choix },
  });
  if (!pris.count) throw new Erreur(409, 'Tu as déjà répondu à cette question.');
  try {
    return await enregistrerVerdict(prisma, envoi, q, j.verdict, {
      manque: j.manque,
      bonneReponse: j.bonne,
      complet: q.r === q.choix[q.bon] ? '' : q.r,
      contexte: q.ctx || '',
      pages: q.p || null,
      document: q.docTitre,
      source: q.docSource,
    }, maintenant);
  } catch (e) {
    // Rien d'enregistré à moitié : la question redevient répondable.
    await prisma.quizEnvoi.updateMany({ where: { id: envoi.id, verdict: null }, data: { reponduA: null } });
    throw e;
  }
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

module.exports = { PAR_JOUR, Erreur, reglage, enPause, poser, vueEnvoi, repondre, changerPause, etat };
