// Routes /quiz — pop quiz à répétition espacée, PRIVÉ : compte de Martin seulement.
//
//   GET  /quiz/etat                     -> pause, questions en attente, historique, bilan
//   POST /quiz/question                 -> une question tout de suite (sans notification)
//   POST /quiz/envois/:id/reponse       -> { reponse } ou { choix } -> feedback complet
//   POST /quiz/envois/:id/verdict       -> { verdict } auto-évaluation / correction du jour
//   POST /quiz/pause                    -> { action: 'pause' | 'demain' | 'reprendre' }
//   POST /quiz/test-notification        -> pose une question et envoie la notification
const express = require('express');
const rateLimit = require('express-rate-limit');
const { PrismaClient } = require('@prisma/client');
const auth = require('../middleware/auth');
const { sendPushToUser } = require('./push');
const service = require('../quiz/service');
const { notification, PROPRIETAIRE } = require('../quiz/planificateur');
const { VERDICTS } = require('../quiz/juge');

const prisma = new PrismaClient();
const router = express.Router();

async function proprietaire(req, res, next) {
  try {
    const u = await prisma.user.findUnique({ where: { id: req.user.id }, select: { email: true } });
    if (!u || u.email !== PROPRIETAIRE) return res.status(403).json({ erreur: 'Accès réservé.' });
    next();
  } catch (e) {
    console.error('quiz acces', e);
    res.status(500).json({ erreur: 'Erreur serveur.' });
  }
}

const limiteur = (max) => rateLimit({
  windowMs: 60_000,
  max,
  keyGenerator: (req) => String(req.user.id),
  message: { erreur: 'Trop vite : attends une minute.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const gerer = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (e) {
    if (e instanceof service.Erreur) return res.status(e.status).json({ erreur: e.message });
    console.error(`${req.method} /quiz${req.path}`, e);
    res.status(500).json({ erreur: 'Erreur serveur.' });
  }
};

const idEnvoi = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0 || id > 2_000_000_000) throw new service.Erreur(400, 'Identifiant invalide.');
  return id;
};

router.use(auth, proprietaire);

router.get('/etat', gerer(async (req, res) => {
  res.json(await service.etat(prisma, req.user.id));
}));

router.post('/question', limiteur(10), gerer(async (req, res) => {
  const pose = await service.poser(prisma, req.user.id, 'manuel');
  if (!pose) throw new service.Erreur(409, 'Toutes les questions ont déjà été posées aujourd\'hui.');
  res.json({ envoi: service.vueEnvoi(pose.envoi) });
}));

router.post('/envois/:id/reponse', limiteur(30), gerer(async (req, res) => {
  const { reponse, choix } = req.body || {};
  const envoi = await service.repondre(prisma, req.user.id, idEnvoi(req), { reponse, choix });
  res.json({ envoi: service.vueEnvoi(envoi) });
}));

router.post('/envois/:id/verdict', limiteur(30), gerer(async (req, res) => {
  const { verdict } = req.body || {};
  if (!VERDICTS.includes(verdict)) throw new service.Erreur(400, 'Verdict invalide.');
  const envoi = await service.reevaluer(prisma, req.user.id, idEnvoi(req), verdict);
  res.json({ envoi: service.vueEnvoi(envoi) });
}));

router.post('/pause', limiteur(20), gerer(async (req, res) => {
  const { action } = req.body || {};
  if (!['pause', 'demain', 'reprendre'].includes(action)) throw new service.Erreur(400, 'Action invalide.');
  await service.changerPause(prisma, req.user.id, action);
  res.json(await service.etat(prisma, req.user.id));
}));

router.post('/test-notification', limiteur(3), gerer(async (req, res) => {
  const r = await service.reglage(prisma, req.user.id);
  if (service.enPause(r)) throw new service.Erreur(409, 'Le quiz est en pause.');
  const pose = await service.poser(prisma, req.user.id, 'manuel');
  if (!pose) throw new service.Erreur(409, 'Toutes les questions ont déjà été posées aujourd\'hui.');
  const push = await sendPushToUser(req.user.id, notification(pose.envoi, pose.question));
  await prisma.quizEnvoi.update({ where: { id: pose.envoi.id }, data: { notifie: push.sent || 0 } });
  res.json({ envoi: service.vueEnvoi(pose.envoi), push });
}));

module.exports = router;
