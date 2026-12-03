// Routes /bot/claude — profil « Claude » dans la messagerie familiale (2026-12-03).
//
// Une session Claude sur le PC de Martin écrit à Martin dans le chat familial,
// dans une conversation privée Claude <-> Martin (personne d'autre n'y a accès).
//
// Sécurité :
//   - Jeton dédié CLAUDE_BOT_TOKEN (en-tête X-Claude-Bot-Token), comparé en temps
//     constant. Sans variable d'environnement : 503 (fonction désactivée).
//   - Le profil Claude est un utilisateur sans mot de passe utilisable (hash d'un
//     secret aléatoire jeté) et SANS accès à l'app messagerie : il n'apparaît pas
//     dans la liste « Nouvelle conversation » des autres membres.
//   - Le jeton ne permet QUE : écrire dans la conversation Claude <-> Martin et
//     lire cette conversation. Rien d'autre dans l'API.
//
//   POST /bot/claude/messages   { body }        -> message de Claude à Martin (+ push + SSE)
//   GET  /bot/claude/messages?after=<id>        -> messages de la conversation (texte seulement)
//   GET  /bot/claude/status                     -> ids + dernier passage de Martin (lastReadAt)

const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const rateLimit = require('express-rate-limit');
const { PrismaClient } = require('@prisma/client');
const pushModule = require('./push');
const sseModule = require('./messagerie-sse');

const prisma = new PrismaClient();
const router = express.Router();

const MARTIN_EMAIL = 'martin@logifox.io';
const BOT_EMAIL = 'claude-bot@my-mission-control.com';
const BOT_NAME = 'Claude';
const CONVO_SLUG = 'claude-martin';

const limiter = rateLimit({
  windowMs: 60_000,
  max: 20,
  keyGenerator: () => 'claude-bot',
  message: { erreur: 'Trop de messages du bot, ralentis.' },
  standardHeaders: true,
  legacyHeaders: false,
});

function tokenOk(req) {
  const attendu = process.env.CLAUDE_BOT_TOKEN;
  if (!attendu) return null;
  const a = Buffer.from(String(req.headers['x-claude-bot-token'] || ''));
  const b = Buffer.from(attendu);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Crée au besoin le profil Claude et la conversation privée avec Martin.
async function ensureSetup() {
  const martin = await prisma.user.findUnique({ where: { email: MARTIN_EMAIL }, select: { id: true } });
  if (!martin) throw new Error('Martin introuvable');

  let bot = await prisma.user.findUnique({ where: { email: BOT_EMAIL }, select: { id: true } });
  if (!bot) {
    const jete = crypto.randomBytes(32).toString('hex');
    bot = await prisma.user.create({
      data: {
        email: BOT_EMAIL,
        firstName: BOT_NAME,
        password: await bcrypt.hash(jete, 12),
        role: 'MEMBER',
        profile: 'ADULT',
      },
      select: { id: true },
    });
  }

  let convo = await prisma.conversation.findUnique({ where: { slug: CONVO_SLUG }, select: { id: true } });
  if (!convo) {
    convo = await prisma.conversation.create({
      data: {
        slug: CONVO_SLUG,
        title: null, // conversation à deux = affichée sous le nom « Claude »
        createdById: martin.id,
        // lastReadAt au passé : le premier message de Claude compte comme non lu.
        participants: { create: [{ userId: martin.id, lastReadAt: new Date(0) }, { userId: bot.id }] },
      },
      select: { id: true },
    });
  }
  return { martinId: martin.id, botId: bot.id, convoId: convo.id };
}

async function unreadFor(userId) {
  try {
    const rows = await prisma.$queryRaw`
      SELECT COUNT(m.id)::int AS n
      FROM "ConversationParticipant" cp
      JOIN "Message" m ON m."conversationId" = cp."conversationId"
      WHERE cp."userId" = ${userId}
        AND m."createdAt" > cp."lastReadAt"
        AND m."authorId" != ${userId}
        AND m."deletedAt" IS NULL
    `;
    return Number((rows && rows[0] && rows[0].n) || 0);
  } catch {
    return 0;
  }
}

router.use((req, res, next) => {
  const ok = tokenOk(req);
  if (ok === null) return res.status(503).json({ erreur: 'Bot non configuré (CLAUDE_BOT_TOKEN manquant).' });
  if (!ok) return res.status(401).json({ erreur: 'Jeton du bot invalide.' });
  next();
});

router.post('/messages', limiter, async (req, res) => {
  try {
    const body = String((req.body && req.body.body) || '').trim();
    if (!body) return res.status(400).json({ erreur: 'Message vide.' });
    if (body.length > 4000) return res.status(400).json({ erreur: 'Message trop long (max 4000 caractères).' });

    const { martinId, botId, convoId } = await ensureSetup();
    const now = new Date();
    const [msg] = await prisma.$transaction([
      prisma.message.create({
        data: { conversationId: convoId, authorId: botId, body, createdAt: now },
        select: { id: true, authorId: true, body: true, createdAt: true },
      }),
      prisma.conversation.update({ where: { id: convoId }, data: { lastMessageAt: now } }),
      prisma.conversationParticipant.update({
        where: { conversationId_userId: { conversationId: convoId, userId: botId } },
        data: { lastReadAt: now },
      }),
    ]);

    if (sseModule && typeof sseModule.broadcastToConversation === 'function') {
      sseModule.broadcastToConversation(convoId, 'message:new', {
        conversationId: convoId,
        message: {
          id: msg.id, authorId: botId, authorFirstName: BOT_NAME, body: msg.body,
          hasImage: false, imageWidth: null, imageHeight: null,
          hasAudio: false, audioType: null, audioName: null,
          replyTo: null, reactions: [], reads: [],
          createdAt: msg.createdAt, editedAt: null, deletedAt: null,
        },
      }, botId).catch(() => {});
    }

    let push = null;
    if (pushModule && typeof pushModule.sendPushToUser === 'function') {
      try {
        push = await pushModule.sendPushToUser(martinId, {
          title: BOT_NAME,
          body: body.length > 100 ? body.slice(0, 97) + '…' : body,
          url: `/apps/messagerie/thread/?id=${convoId}`,
          tag: `convo-${convoId}`,
          icon: '/icons/icon-192.png',
          badge: await unreadFor(martinId),
        });
      } catch (e) {
        console.warn('[claude-bot] push fail', e && e.message);
      }
    }

    return res.json({ ok: true, id: msg.id, conversationId: convoId, createdAt: msg.createdAt, push });
  } catch (err) {
    console.error('POST /bot/claude/messages error:', err);
    return res.status(500).json({ erreur: 'Erreur interne du serveur.' });
  }
});

router.get('/messages', async (req, res) => {
  try {
    const { convoId, botId } = await ensureSetup();
    const after = Number.parseInt(req.query.after, 10);
    let limit = Number.parseInt(req.query.limit, 10);
    if (!Number.isFinite(limit) || limit <= 0 || limit > 100) limit = 50;
    const where = { conversationId: convoId, deletedAt: null };
    if (Number.isFinite(after) && after > 0) where.id = { gt: after };
    const rows = await prisma.message.findMany({
      where,
      orderBy: { id: Number.isFinite(after) && after > 0 ? 'asc' : 'desc' },
      take: limit,
      select: { id: true, authorId: true, body: true, createdAt: true },
    });
    rows.sort((a, b) => a.id - b.id);
    return res.json({
      conversationId: convoId,
      messages: rows.map((m) => ({ ...m, fromBot: m.authorId === botId })),
    });
  } catch (err) {
    console.error('GET /bot/claude/messages error:', err);
    return res.status(500).json({ erreur: 'Erreur interne du serveur.' });
  }
});

router.get('/status', async (req, res) => {
  try {
    const { martinId, botId, convoId } = await ensureSetup();
    const part = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId: convoId, userId: martinId } },
      select: { lastReadAt: true },
    });
    const subs = await prisma.pushSubscription.count({ where: { userId: martinId } });
    return res.json({ botId, conversationId: convoId, martinLastReadAt: part && part.lastReadAt, martinPushSubscriptions: subs });
  } catch (err) {
    console.error('GET /bot/claude/status error:', err);
    return res.status(500).json({ erreur: 'Erreur interne du serveur.' });
  }
});

module.exports = router;
