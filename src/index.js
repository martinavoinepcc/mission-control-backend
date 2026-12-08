// My Mission Control - API Express

require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const adminRoutes = require('./routes/admin');
const educatifRoutes = require('./routes/educatif');
const adminEducatifRoutes = require('./routes/admin-educatif');
const improvRoutes = require('./routes/improv');
const kazRoutes = require('./routes/kaz');
const weatherRoutes = require('./routes/weather');
const hubitatRoutes = require('./routes/hubitat');
const chantierRoutes = require('./routes/chantier');
const piecesRoutes = require('./routes/pieces');
const projetChaletRoutes = require('./routes/projet-chalet');
const budgetRoutes = require('./routes/budget');
const voyageRoutes = require('./routes/voyage');
const carriereRoutes = require('./routes/carriere');
const martinRoutes = require('./routes/martin');
const appStateRoutes = require('./routes/app-state');
const pushRoutes = require('./routes/push');
const messagerieRoutes = require('./routes/messagerie');
const messagerieSseRoutes = require('./routes/messagerie-sse');
const fridayRoutes = require('./routes/friday');
const fridayPullRouter = require('./routes/friday').pullRouter;
const heimdallRoutes = require('./routes/heimdall');
const heimdallInboundRouter = require('./routes/heimdall').inboundRouter;
const claudeBotRoutes = require('./routes/claude-bot');
const quizRoutes = require('./routes/quiz');
const quizPlanificateur = require('./quiz/planificateur');
const keepAlive = require('./keep-alive');

const app = express();
const PORT = process.env.PORT || 3000;

// V1.1 + V1.5 : endpoints binaires (avatars, images, audio messagerie) sont
// charges cross-origin par le frontend (my-mission-control.com -> api.my-mission-control.com).
// Le default helmet `cross-origin-resource-policy: same-origin` bloque le rendu
// du <img src="https://api.../..."> meme sur 200 OK. On passe en `cross-origin`
// (CORS reste strict en amont via la whitelist d'origines).
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));

// V1.5 : whitelist CORS stricte. Plus de wildcard *.onrender.com (les preview deploys
// devront passer par FRONTEND_URL env var si besoin).
const allowedOrigins = [
  process.env.FRONTEND_URL || 'https://my-mission-control.com',
  'https://my-mission-control.com',
  'https://www.my-mission-control.com',
  'https://app.my-mission-control.com',
  // Adresse Render de secours du static site : utilisée quand le réseau maison
  // de Martin bloque le domaine custom (filtre routeur, incident 2026-08-14).
  'https://mission-control-frontend-evdz.onrender.com',
  'http://localhost:3000',
];

app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      if (allowedOrigins.includes(origin)) return cb(null, true);
      return cb(new Error('Origine CORS non autorisee: ' + origin));
    },
    credentials: true,
  })
);

// Render est derrière un proxy Cloudflare — trust proxy pour que express-rate-limit
// lise X-Forwarded-For correctement (supprime le warning au boot).
app.set('trust proxy', 1);

// FRIDAY pull-mode : DOIT être monté AVANT express.json() global, sinon le
// middleware json consomme le body et express.raw() du pullRouter ne reçoit
// rien (req.body est l'objet parsé au lieu d'un Buffer → HMAC fail).
//   - GET  /api/friday/poll    : long-poll côté FRIDAY pour récupérer les messages user
//   - POST /api/friday/webhook : FRIDAY pousse sa réponse (avec pendingId) ou un message proactif
app.use('/api/friday', fridayPullRouter);

// HEIMDALL inbound : meme contrainte que FRIDAY, doit etre AVANT express.json()
// pour preserver le raw body (HMAC verification).
//   - POST /api/heimdall/drops/inbound : FRIDAY pousse un drop signe HMAC
app.use('/api/heimdall', heimdallInboundRouter);

// 8 MB : image webp ~1.5 MB + audio MP3 jusqu'a ~5 MB (base64 + overhead JSON).
app.use(express.json({ limit: '80mb' }));

app.get('/', (req, res) => {
  res.json({ service: 'mission-control-api', status: 'ok', version: '0.1.0' });
});
app.get('/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

app.use('/auth', authRoutes);
app.use('/users', userRoutes);
app.use('/admin', adminRoutes);
app.use('/educatif', educatifRoutes);
app.use('/admin/educatif', adminEducatifRoutes);
app.use('/improv', improvRoutes);
app.use('/kaz', kazRoutes);
app.use('/weather', weatherRoutes);
app.use('/hubitat', hubitatRoutes);
app.use('/chantier', chantierRoutes);
app.use('/pieces', piecesRoutes);
app.use('/projet-chalet', projetChaletRoutes); // app unifiée « Projet chalet » (2026-10-01)
app.use('/budget', budgetRoutes);
app.use('/voyage', voyageRoutes);
app.use('/carriere', carriereRoutes); // veille emploi + candidatures (privé Martin, 2026-10-07)
app.use('/app-state', appStateRoutes); // état privé par utilisateur : formation-c2, wargame (2026-12-02)
app.use('/api/martin', martinRoutes); // projets Martin + FRIDAY (lecture seule, toujours Martin seul)
app.use('/quiz', quizRoutes); // pop quiz à répétition espacée (privé Martin, 2026-12-08)
app.use('/push', pushRoutes);
app.use('/conversations', messagerieRoutes);
// V2.6 : SSE realtime stream pour la messagerie. Monté sur /messagerie pour
// exposer GET /messagerie/stream (EventSource client). Garde /conversations
// pour le reste de l'API REST messagerie (compat ascendante).
app.use('/messagerie', messagerieSseRoutes);
app.use('/friday', fridayRoutes);
app.use('/heimdall', heimdallRoutes);
app.use('/bot/claude', claudeBotRoutes); // profil Claude dans la messagerie, jeton X-Claude-Bot-Token (2026-12-03)

app.use((req, res) => {
  res.status(404).json({ erreur: 'Route introuvable.' });
});

app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ erreur: 'Erreur interne du serveur.' });
});

app.listen(PORT, () => {
  console.log('API demarree sur le port ' + PORT);
  keepAlive.start();
  quizPlanificateur.demarrer();
});
