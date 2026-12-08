// Heure de l'Est (America/Toronto) sans dépendance : jours, instants et pauses.
const FUSEAU = 'America/Toronto';

const FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: FUSEAU, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function morceaux(date) {
  const p = Object.fromEntries(FMT.formatToParts(date).map((x) => [x.type, x.value]));
  return { an: +p.year, mois: +p.month, jour: +p.day, h: +p.hour, min: +p.minute };
}

const deux = (n) => String(n).padStart(2, '0');

/** Jour local « YYYY-MM-DD ». */
function jourLocal(date = new Date()) {
  const m = morceaux(date);
  return `${m.an}-${deux(m.mois)}-${deux(m.jour)}`;
}

/** Ajoute des jours à un jour « YYYY-MM-DD ». */
function ajouterJours(jour, n) {
  const d = new Date(`${jour}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Instant UTC correspondant à `jour` + `minutes` après minuit, heure de l'Est. */
function instant(jour, minutes) {
  const [an, mois, j] = jour.split('-').map(Number);
  const voulu = Date.UTC(an, mois - 1, j, Math.floor(minutes / 60), minutes % 60);
  let t = voulu;
  // Deux passes : suffisant pour absorber le décalage et le changement d'heure.
  for (let i = 0; i < 2; i++) {
    const m = morceaux(new Date(t));
    t += voulu - Date.UTC(m.an, m.mois - 1, m.jour, m.h, m.min);
  }
  return new Date(t);
}

module.exports = { FUSEAU, jourLocal, ajouterJours, instant };
