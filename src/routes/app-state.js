// Routes /app-state — état JSON privé PAR UTILISATEUR pour les apps statiques
// (public/*.html) qui n'ont pas besoin d'un modèle de données dédié.
//
// Utilisé par (2026-12-02) :
//   - `formation-c2` : progression des modules, tentatives aux questionnaires, notes.
//   - `wargame`      : scénarios, sauvegardes, exercices (MSEL), rapports.
//
// Sécurité : JWT + l'app doit être dans UserApp (hasAccess) pour l'utilisateur.
// Les données sont isolées par userId : donner l'app à un autre membre lui ouvre
// SON espace vide, jamais celui de Martin.
//
//   GET    /app-state/:slug            -> { cles: [{ cle, taille, updatedAt }] }
//   GET    /app-state/:slug/:cle       -> { data, updatedAt } (data = null si absent)
//   PUT    /app-state/:slug/:cle       -> { data } (remplace ; 4 Mo max par clé)
//   DELETE /app-state/:slug/:cle       -> supprime la clé

const express = require('express');
const { PrismaClient } = require('@prisma/client');
const auth = require('../middleware/auth');

const prisma = new PrismaClient();
const router = express.Router();

const SLUGS = new Set(['formation-c2', 'wargame']);
const CLE_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const MAX_OCTETS = 4 * 1024 * 1024;
const MAX_CLES = 200;

async function acces(req, res, next) {
  try {
    const slug = req.params.slug;
    if (!SLUGS.has(slug)) return res.status(404).json({ erreur: 'App inconnue.' });
    if (!req.user || req.user.profile === 'GUEST') return res.status(403).json({ erreur: 'Accès réservé.' });
    const ua = await prisma.userApp.findFirst({
      where: { userId: req.user.id, hasAccess: true, app: { slug, isActive: true } },
      select: { id: true },
    });
    if (!ua) return res.status(403).json({ erreur: 'Accès réservé.' });
    next();
  } catch (e) {
    console.error('app-state acces', e);
    res.status(500).json({ erreur: 'Erreur serveur.' });
  }
}

function cleValide(req, res, next) {
  if (!CLE_RE.test(req.params.cle || '')) return res.status(400).json({ erreur: 'Clé invalide.' });
  next();
}

router.get('/:slug', auth, acces, async (req, res) => {
  try {
    const rows = await prisma.appState.findMany({
      where: { userId: req.user.id, appSlug: req.params.slug },
      select: { cle: true, taille: true, updatedAt: true },
      orderBy: { updatedAt: 'desc' },
    });
    res.json({ cles: rows });
  } catch (e) {
    console.error('app-state liste', e);
    res.status(500).json({ erreur: 'Erreur serveur.' });
  }
});

router.get('/:slug/:cle', auth, acces, cleValide, async (req, res) => {
  try {
    const row = await prisma.appState.findUnique({
      where: { userId_appSlug_cle: { userId: req.user.id, appSlug: req.params.slug, cle: req.params.cle } },
    });
    if (!row) return res.json({ data: null, updatedAt: null });
    res.json({ data: row.data, updatedAt: row.updatedAt });
  } catch (e) {
    console.error('app-state lecture', e);
    res.status(500).json({ erreur: 'Erreur serveur.' });
  }
});

router.put('/:slug/:cle', auth, acces, cleValide, async (req, res) => {
  try {
    const { data } = req.body || {};
    if (data === undefined || data === null || typeof data !== 'object') {
      return res.status(400).json({ erreur: 'Données invalides.' });
    }
    const taille = Buffer.byteLength(JSON.stringify(data), 'utf8');
    if (taille > MAX_OCTETS) return res.status(413).json({ erreur: 'Données trop volumineuses (4 Mo max).' });
    const where = { userId_appSlug_cle: { userId: req.user.id, appSlug: req.params.slug, cle: req.params.cle } };
    const existe = await prisma.appState.findUnique({ where, select: { id: true } });
    if (!existe) {
      const n = await prisma.appState.count({ where: { userId: req.user.id, appSlug: req.params.slug } });
      if (n >= MAX_CLES) return res.status(409).json({ erreur: 'Trop de sauvegardes : supprimes-en avant d\'en ajouter.' });
    }
    const row = await prisma.appState.upsert({
      where,
      update: { data, taille },
      create: { userId: req.user.id, appSlug: req.params.slug, cle: req.params.cle, data, taille },
    });
    res.json({ ok: true, updatedAt: row.updatedAt, taille });
  } catch (e) {
    console.error('app-state ecriture', e);
    res.status(500).json({ erreur: 'Erreur serveur.' });
  }
});

router.delete('/:slug/:cle', auth, acces, cleValide, async (req, res) => {
  try {
    await prisma.appState.deleteMany({
      where: { userId: req.user.id, appSlug: req.params.slug, cle: req.params.cle },
    });
    res.json({ ok: true });
  } catch (e) {
    console.error('app-state suppression', e);
    res.status(500).json({ erreur: 'Erreur serveur.' });
  }
});

module.exports = router;
