// Envoi des pop quiz, entièrement côté serveur (service Render toujours allumé).
// Un passage par minute. L'horaire du jour est écrit en base (QuizCreneau) : un
// redémarrage ne perd rien et ne double rien — chaque créneau est « réclamé » par
// une mise à jour conditionnelle, même si deux instances tournent pendant un déploiement.
const moteur = require('./moteur');
const service = require('./service');
const { jourLocal } = require('./temps');

const RETARD_MAX_MS = 90 * 60 * 1000; // au-delà, le créneau est sauté (pas de rafale après une panne)
const PROPRIETAIRE = 'martin@logifox.io';

async function planifierJour(prisma, userId, maintenant) {
  const jour = jourLocal(maintenant);
  if (await prisma.quizCreneau.count({ where: { userId, jour } })) return;
  const r = await service.reglage(prisma, userId);
  await prisma.quizCreneau.createMany({
    data: moteur.horaireDuJour(jour, r.parJour).map((prevuA, rang) => ({
      userId, jour, rang, prevuA,
      statut: prevuA < maintenant ? 'saute' : 'prevu',
    })),
    skipDuplicates: true,
  });
}

// Adresse du site. Doit être absolue : c'est l'iPhone lui-même qui l'ouvre.
const SITE = 'https://my-mission-control.com';

function notification(envoi, question) {
  const title = `🧠 Pop quiz · ${question.cat}`;
  const body = `${question.q} (choix A à D)`;
  const url = `/pop-quiz.html?e=${envoi.id}`;
  const tag = `quiz-${envoi.id}`;
  return {
    // « Declarative Web Push » (iOS 18.4+) : le système ouvre lui-même `navigate`
    // quand on touche la notification, même si l'app est fermée.
    web_push: 8030,
    notification: { title, body, tag, navigate: SITE + url, lang: 'fr-CA', silent: false },
    // Champs lus par notre service worker (autres navigateurs, iOS plus ancien).
    title,
    body,
    url,
    tag,
    icon: '/icons/icon-192.png',
  };
}

/** Un passage. `envoyerPush(userId, payload)` retourne { sent, failed }. */
async function passage(prisma, userId, envoyerPush, maintenant = new Date()) {
  await planifierJour(prisma, userId, maintenant);
  const dus = await prisma.quizCreneau.findMany({
    where: { userId, statut: 'prevu', prevuA: { lte: maintenant } },
    orderBy: { prevuA: 'asc' },
  });
  for (const c of dus) {
    const reclamer = (statut) => prisma.quizCreneau.updateMany({ where: { id: c.id, statut: 'prevu' }, data: { statut } });
    const r = await service.reglage(prisma, userId);
    if (service.enPause(r, maintenant)) { await reclamer('pause'); continue; }
    if (maintenant - c.prevuA > RETARD_MAX_MS) { await reclamer('saute'); continue; }
    if (!(await reclamer('envoi')).count) continue;
    try {
      const pose = await service.poser(prisma, userId, 'auto', maintenant);
      if (!pose) {
        await prisma.quizCreneau.update({ where: { id: c.id }, data: { statut: 'saute' } });
        continue;
      }
      const push = await envoyerPush(userId, notification(pose.envoi, pose.question));
      await prisma.quizEnvoi.update({ where: { id: pose.envoi.id }, data: { notifie: push.sent || 0 } });
      await prisma.quizCreneau.update({
        where: { id: c.id },
        data: { statut: push.sent ? 'envoye' : 'echec', envoiId: pose.envoi.id },
      });
      console.log(`[quiz] ${c.jour} créneau ${c.rang} : question ${pose.question.id}, push ${push.sent || 0} envoyé(s)`);
    } catch (e) {
      console.error('[quiz] envoi impossible :', e.message);
      await prisma.quizCreneau.update({ where: { id: c.id }, data: { statut: 'echec' } }).catch(() => {});
    }
    break; // au plus une question par passage
  }
}

function demarrer() {
  if (process.env.QUIZ_PLANIFICATEUR === 'off') return;
  const { PrismaClient } = require('@prisma/client');
  const { sendPushToUser } = require('../routes/push');
  const prisma = new PrismaClient();
  let occupe = false;
  const tic = async () => {
    if (occupe) return;
    occupe = true;
    try {
      const u = await prisma.user.findUnique({ where: { email: PROPRIETAIRE }, select: { id: true } });
      if (u) await passage(prisma, u.id, sendPushToUser);
    } catch (e) {
      console.error('[quiz] passage impossible :', e.message);
    } finally {
      occupe = false;
    }
  };
  setTimeout(tic, 15_000);
  setInterval(tic, 60_000).unref();
  console.log('[quiz] planificateur démarré (un passage par minute)');
}

module.exports = { demarrer, passage, planifierJour, notification, PROPRIETAIRE };
