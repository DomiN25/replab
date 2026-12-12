// Lastsimulation für das Training (FSRS): Wie viele Abfragen pro Trainingstag entstehen bei welcher Strategie?
// Aufruf: npx vite-node scripts/sim-workload.ts [Karten] [Trainingswahrscheinlichkeit pro Tag]
// Annahmen (vereinfacht, ehrlich): Das FSRS-Modell ist kalibriert (Trefferchance = vorhergesagte Erinnerung R),
// richtig = „Gut“, falsch = „Nochmal“; eine Karte höchstens einmal pro Tag. Tiefe (Halbzug) dient als Ersatz für die
// Erreichwahrscheinlichkeit (flache Stellungen kommen öfter aufs Brett). Echte Bewertungen „Leicht“ senken die Last eher.
import fs from 'node:fs';
import { createEmptyCard, fsrs, generatorParameters, Rating, type Card } from 'ts-fsrs';
import { planImport } from '../src/core/pgn';
import { plyOfFen } from '../src/core/chess';

const DAY = 86400_000;

function seedCards(): number[] {
  const plies: number[] = [];
  for (const [file, color] of [['public/seed/repertoire_weiss.pgn', 'white'], ['public/seed/repertoire_schwarz.pgn', 'black']] as const) {
    if (!fs.existsSync(file)) continue;
    const plan = planImport(fs.readFileSync(file, 'utf8'), color, new Map());
    for (const e of plan.entries.values()) plies.push(plyOfFen(e.fen));
  }
  return plies;
}

interface Strategy {
  name: string;
  retention: (ply: number) => number;
  newPerDay: number;
  /** höchstens so viele Wiederholungen pro Trainingstag (Rest bleibt fällig) */
  cap: number;
  /** Neue Karten nur, solange das Tagespensum (cap) nach den fälligen noch Platz hat */
  newFillsBudget?: boolean;
  /** Reihenfolge bei Kappung: höhere Zahl zuerst */
  priority?: (c: SimCard, now: number) => number;
}

interface SimCard {
  ply: number;
  card?: Card;
  sched: ReturnType<typeof fsrs>;
}

function simulate(plies: number[], st: Strategy, pTrain: number, days = 180, seed = 1) {
  let s = seed;
  const rand = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const scheds = new Map<number, ReturnType<typeof fsrs>>();
  const schedFor = (r: number) => {
    const k = Math.round(r * 1000);
    if (!scheds.has(k)) scheds.set(k, fsrs(generatorParameters({ request_retention: r, enable_fuzz: false, enable_short_term: false })));
    return scheds.get(k)!;
  };
  // flache zuerst lernen (wie „wichtigste zuerst“)
  const cards: SimCard[] = [...plies].sort((a, b) => a - b).map((ply) => ({ ply, sched: schedFor(st.retention(ply)) }));
  const t0 = Date.UTC(2027, 0, 1, 12);
  const perDay: number[] = [];
  let reviews = 0;
  let correct = 0;
  let nextNew = 0;
  for (let d = 0; d < days; d++) {
    const now = t0 + d * DAY;
    if (rand() > pTrain) continue; // heute nicht trainiert
    let due = cards.filter((c) => c.card && c.card.due.getTime() <= now);
    if (st.priority) due.sort((a, b) => st.priority!(b, now) - st.priority!(a, now));
    due = due.slice(0, st.cap);
    let n = 0;
    for (const c of due) {
      const r = c.sched.get_retrievability(c.card!, new Date(now), false) as number;
      const ok = rand() < r;
      c.card = c.sched.next(c.card!, new Date(now), ok ? Rating.Good : Rating.Again).card;
      n++;
      if (d >= 60) {
        reviews++;
        if (ok) correct++;
      }
    }
    const newToday = st.newFillsBudget ? Math.max(0, Math.min(st.newPerDay, st.cap - n)) : st.newPerDay;
    for (let k = 0; k < newToday && nextNew < cards.length; k++, nextNew++) {
      const c = cards[nextNew];
      c.card = c.sched.next(createEmptyCard(new Date(now)), new Date(now), Rating.Good).card;
      n++;
    }
    if (d >= 60) perDay.push(n);
  }
  // Wissensstand am Ende: mittlere Erinnerung, gewichtet nach Wichtigkeit (flach = wichtiger)
  const end = t0 + days * DAY;
  let wSum = 0;
  let rSum = 0;
  for (const c of cards) {
    if (!c.card) continue;
    const w = Math.pow(0.8, c.ply / 2);
    wSum += w;
    rSum += w * (c.sched.get_retrievability(c.card, new Date(end), false) as number);
  }
  perDay.sort((a, b) => a - b);
  const avg = perDay.reduce((a, b) => a + b, 0) / (perDay.length || 1);
  return {
    name: st.name,
    avg: Math.round(avg),
    p90: perDay[Math.floor(perDay.length * 0.9)] ?? 0,
    max: perDay[perDay.length - 1] ?? 0,
    hit: reviews ? Math.round((correct / reviews) * 100) : 0,
    learned: nextNew,
    know: wSum ? Math.round((rSum / wSum) * 100) : 0,
  };
}

const arg = Number(process.argv[2]);
const pTrain = Number(process.argv[3] ?? 0.6);
let plies = seedCards();
if (arg > 0) plies = Array.from({ length: arg }, (_, i) => plies.length ? plies[i % plies.length] : 2 + (i % 20));
if (!plies.length) plies = Array.from({ length: 800 }, (_, i) => 1 + ((i * 7) % 30));

const byPly = (ply: number, base: number) => (ply <= 8 ? base : ply <= 16 ? base - 0.04 : base - 0.08);
const imp = (c: SimCard, now: number) => Math.pow(0.8, c.ply / 2) * (1 - (c.sched.get_retrievability(c.card!, new Date(now), false) as number) + 0.05);
const strategies: Strategy[] = [
  { name: 'heute: Ziel 90 %, 10 neu/Tag, max. 200', retention: () => 0.9, newPerDay: 10, cap: 200 },
  { name: 'Ziel 85 %', retention: () => 0.85, newPerDay: 10, cap: 200 },
  { name: 'Ziel nach Tiefe 90/86/82 %', retention: (p) => byPly(p, 0.9), newPerDay: 10, cap: 200 },
  { name: 'nach Tiefe + 5 neu/Tag', retention: (p) => byPly(p, 0.9), newPerDay: 5, cap: 200 },
  { name: 'nach Tiefe + Tagespensum 30 (wichtigste)', retention: (p) => byPly(p, 0.9), newPerDay: 5, cap: 30, priority: imp },
  { name: 'Pensum 30 gesamt, neue nur bei Platz', retention: () => 0.9, newPerDay: 10, cap: 30, newFillsBudget: true, priority: imp },
  { name: 'Pensum 20 gesamt, neue nur bei Platz', retention: () => 0.9, newPerDay: 10, cap: 20, newFillsBudget: true, priority: imp },
  { name: 'nach Tiefe + Tagespensum 30 (älteste)', retention: (p) => byPly(p, 0.9), newPerDay: 5, cap: 30, priority: (c) => -c.card!.due.getTime() },
];
console.log(`Karten: ${plies.length} · trainiert an ${Math.round(pTrain * 100)} % der Tage · Auswertung Tag 60–180`);
console.log('Strategie'.padEnd(44), 'Ø/Tag', 'p90', 'max', 'Treffer%', 'gelernt', 'Wissen%');
for (const st of strategies) {
  const r = simulate(plies, st, pTrain);
  console.log(r.name.padEnd(44), String(r.avg).padStart(5), String(r.p90).padStart(4), String(r.max).padStart(4), String(r.hit).padStart(8), String(r.learned).padStart(7), String(r.know).padStart(7));
}
