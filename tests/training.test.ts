import { describe, it, expect } from 'vitest';
import { buildGraph, type GraphInput } from '../src/core/graph';
import { playSan, START_FEN } from '../src/core/chess';
import { newSrs } from '../src/core/srs';
import { budgetLeft, buildPool, duePriority, dueItems, eligibleNew, groupByLine, lineItems, newItems } from '../src/ui/training';
import { DEFAULT_SETTINGS, type Card, type Settings } from '../src/core/types';
import { endOfDay } from '../src/core/srs';
import { SETTINGS, explorer, keyAfter } from './helpers';

function entries(lines: string[][]): GraphInput['entries'] {
  const m: GraphInput['entries'] = new Map();
  for (const line of lines) {
    let fen = START_FEN;
    line.forEach((san, i) => {
      const p = playSan(fen, san)!;
      if (i % 2 === 0) m.set(keyAfter(line.slice(0, i)), { uci: p.uci, san: p.san });
      fen = p.fen;
    });
  }
  return m;
}

// Weiß: 1.e4; gegen 1…e5 (80 %) 2.Sf3, gegen 1…c5 (15 %) 2.Sf3, gegen 1…a6 (5 %) 2.d4
const ent = entries([['e4', 'e5', 'Nf3'], ['e4', 'c5', 'Nf3'], ['e4', 'a6', 'd4']]);
const g = buildGraph({
  color: 'white',
  entries: ent,
  marks: new Map(),
  explorer: new Map([explorer(['e4'], [['e5', 800], ['c5', 150], ['a6', 50]])].map((x) => [x.posKey, x])),
  engine: new Map(),
  settings: SETTINGS,
});
const cards: Card[] = [...ent.keys()].map((posKey, i) => ({ id: 'c' + i, repertoireId: 'r', posKey, uci: ent.get(posKey)!.uci, srs: newSrs(0), createdAt: 0, updatedAt: 0 }));
const settings = (srs: Partial<Settings['srs']>): Settings => ({ ...DEFAULT_SETTINGS, srs: { ...DEFAULT_SETTINGS.srs, ...srs } });
const sansOf = (posKey: string) => {
  const id = g.byPosKey.get(posKey)!;
  return g.nodes[id].san ?? 'Start';
};

describe('Neue Karten', () => {
  const pool = buildPool(cards, [], DEFAULT_SETTINGS, Date.now(), g);

  it('wichtigste zuerst: nach Erreichbarkeit, Eltern vor Kindern', () => {
    const items = newItems(pool, settings({ newOrder: 'reach', newPerDay: 10 }), g);
    expect(items.map((i) => sansOf(i.posKey))).toEqual(['Start', 'e5', 'c5', 'a6']);
  });

  it('wichtige Linien zuerst (neue und fällige Karten)', () => {
    const c5 = [...ent.keys()].find((k) => sansOf(k) === 'c5')!;
    const a6 = [...ent.keys()].find((k) => sansOf(k) === 'a6')!;
    const items = newItems(pool, settings({ newOrder: 'reach', newPerDay: 10 }), g, 0, new Set([c5, a6]));
    expect(items.slice(0, 2).map((i) => sansOf(i.posKey))).toEqual(['c5', 'a6']);
    const due = dueItems({ ...pool, due: cards, fresh: [] }, DEFAULT_SETTINGS, Date.now(), g, new Set([a6]));
    expect(sansOf(due[0].posKey)).toBe('a6');
  });

  it('Tageslimit und Extra-Runde', () => {
    expect(newItems(pool, settings({ newPerDay: 2 }), g)).toHaveLength(2);
    expect(newItems(pool, settings({ newPerDay: 2 }), g, 10)).toHaveLength(4);
  });

  it('Mindest-Erreichbarkeit stellt seltene Stellungen zurück', () => {
    const s = settings({ newMinReach: 0.1 });
    expect(eligibleNew(pool, s, g).map((c) => sansOf(c.posKey))).toEqual(expect.arrayContaining(['Start', 'e5', 'c5']));
    expect(eligibleNew(pool, s, g)).toHaveLength(3); // 1…a6 (5 %) wartet
    expect(newItems(pool, s, g).map((i) => sansOf(i.posKey))).not.toContain('a6');
  });
});

describe('Weniger wichtig, Linie üben, Linien zusammen', () => {
  const pool = buildPool(cards, [], DEFAULT_SETTINGS, Date.now(), g);
  const keyOf = (san: string) => [...ent.keys()].find((k) => sansOf(k) === san)!;

  it('weniger wichtige Karten kommen zuletzt (neu und fällig)', () => {
    const e5 = keyOf('e5');
    const items = newItems(pool, settings({ newOrder: 'reach', newPerDay: 10 }), g, 0, undefined, new Set([e5]));
    expect(sansOf(items[items.length - 1].posKey)).toBe('e5');
    const due = dueItems({ ...pool, due: cards, fresh: [] }, DEFAULT_SETTINGS, Date.now(), g, undefined, new Set([e5]));
    expect(sansOf(due[due.length - 1].posKey)).toBe('e5');
  });

  // kleiner deterministischer Zufall
  const lcg = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const count = (opts: Parameters<typeof lineItems>[3] = {}) => {
    const n: Record<string, number> = {};
    const rand = lcg(7);
    for (let i = 0; i < 600; i++) {
      const p = lineItems(cards, g, 0, { ...opts, rand });
      const opp = sansOf(p.items[1].posKey);
      n[opp] = (n[opp] ?? 0) + 1;
    }
    return n;
  };

  it('Linie üben: Hauptvariante am häufigsten, Linien über seltene Züge selten; ganze Linie in Zugfolge', () => {
    const p = lineItems(cards, g, 0, { rand: () => 0.5 });
    expect(p.items.map((i) => sansOf(i.posKey))[0]).toBe('Start');
    expect(p.items).toHaveLength(2);
    const n = count();
    expect(n.e5).toBeGreaterThan(n.c5);
    expect(n.c5).toBeGreaterThan(n.a6);
  });

  it('Linie üben: zuletzt geübte Linie seltener, wichtige öfter', () => {
    const e5End = lineItems(cards, g, 0, { rand: () => 0 });
    const base = count();
    const end = [...Array(50)].map(() => lineItems(cards, g, 0, { rand: Math.random })).find((p) => sansOf(p.items[1].posKey) === 'e5')!.endKey;
    expect(e5End.endKey).toBeTruthy();
    expect(count({ recent: [end] }).e5).toBeLessThan(base.e5);
    expect(count({ important: new Set([keyOf('a6')]) }).a6).toBeGreaterThan(base.a6);
  });

  it('Linien zusammen: Tiefensuche, häufige Gegnerzüge zuerst', () => {
    const items = cards.map((c, i) => ({ cardId: c.id, posKey: c.posKey, priority: i }));
    expect(groupByLine([...items].reverse(), g).map((i) => sansOf(i.posKey))).toEqual(['Start', 'e5', 'c5', 'a6']);
  });
});

describe('Tagespensum', () => {
  const pool = buildPool(cards, [], DEFAULT_SETTINGS, Date.now(), g);
  const many = { ...pool, due: cards, fresh: cards };

  it('fällige bis zum Pensum, heutige Abfragen zählen mit; 0 = unbegrenzt', () => {
    expect(dueItems(many, settings({ dailyBudget: 2 }), Date.now(), g)).toHaveLength(2);
    expect(dueItems({ ...many, reviewsToday: 1 }, settings({ dailyBudget: 2 }), Date.now(), g)).toHaveLength(1);
    expect(dueItems({ ...many, reviewsToday: 5 }, settings({ dailyBudget: 2 }), Date.now(), g, undefined, undefined, 20)).toHaveLength(4); // freiwillig mehr
    expect(dueItems(many, settings({ dailyBudget: 0 }), Date.now(), g)).toHaveLength(4);
    expect(budgetLeft({ ...many, reviewsToday: 3, newToday: 1 }, settings({ dailyBudget: 30 }))).toBe(26);
  });

  it('Lernbremse: neue Karten nur bei Platz nach den fälligen', () => {
    const s = settings({ dailyBudget: 5, newPerDay: 10, newOrder: 'reach' });
    expect(newItems(pool, s, g, 0, undefined, undefined, 3)).toHaveLength(2);
    expect(newItems(pool, s, g, 0, undefined, undefined, 5)).toHaveLength(0);
    expect(newItems(pool, s, g, 10, undefined, undefined, 5)).toHaveLength(4); // Extra-Runde bleibt möglich
  });

  it('Priorität: häufige Stellung vor seltener, stark überfällige vor knapp fälliger', () => {
    const now = Date.now();
    const card = (due: number, sched: number) => ({ ...cards[0], srs: { ...cards[0].srs, state: 2, due, scheduled_days: sched } });
    expect(duePriority(card(now, 5), 0.5, now)).toBeGreaterThan(duePriority(card(now, 5), 0.01, now));
    expect(duePriority(card(now - 10 * 86400_000, 2), 0.1, now)).toBeGreaterThan(duePriority(card(now - 10 * 86400_000, 90), 0.1, now));
  });
});

describe('Fällig am selben Tag', () => {
  it('heute schon abgefragte Karte (Lernschritt in Minuten) zählt erst morgen wieder', () => {
    const now = Date.now();
    const c = { ...cards[0], srs: { ...cards[0].srs, state: 3, due: now - 60_000, last_review: now - 11 * 60_000 } };
    const other = { ...cards[1], srs: { ...cards[1].srs, state: 2, due: now - 60_000, last_review: now - 5 * 86400_000 } };
    const p = buildPool([c, other], [], DEFAULT_SETTINGS, now, g);
    expect(p.due.map((x) => x.id)).toEqual([other.id]);
  });
});

describe('Fällig auf Tagesbasis', () => {
  it('heute später fällige Karte zählt schon morgens, morgen fällige nicht', () => {
    const now = new Date(2027, 0, 10, 8, 0).getTime(); // 8 Uhr
    const at = (h: number, dayOffset = 0) => new Date(2027, 0, 10 + dayOffset, h, 0).getTime();
    const mk = (i: number, due: number) => ({ ...cards[i], srs: { ...cards[i].srs, state: 2, due, last_review: now - 3 * 86400_000 } });
    const p = buildPool([mk(0, at(21)), mk(1, at(5, 1)), mk(2, at(12, 1))], [], DEFAULT_SETTINGS, now, g);
    // 21 Uhr heute → fällig; 5 Uhr und 12 Uhr morgen liegen nach der 4-Uhr-Grenze → noch nicht
    expect(p.due.map((x) => x.id)).toEqual([cards[0].id]);
  });
  it('endOfDay: nächste 4-Uhr-Grenze', () => {
    expect(new Date(endOfDay(new Date(2027, 0, 10, 8, 0).getTime())).getHours()).toBe(4);
    expect(new Date(endOfDay(new Date(2027, 0, 10, 8, 0).getTime())).getDate()).toBe(11);
    expect(new Date(endOfDay(new Date(2027, 0, 11, 2, 0).getTime())).getDate()).toBe(11); // 2 Uhr nachts gehört noch zum Vortag
  });
});
