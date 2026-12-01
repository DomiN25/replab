// Gründliche Bewertung einer Stellung fürs Training: Vorrat (deepEvals) → Lichess-Cloud → lokal mit Stockfish.
import { useEffect, useState } from 'react';
import type { DeepEval } from '../core/types';
import { cachedDeep, cloudEval, deepEvalEnabled } from '../services/deepEval';
import { effectiveDepth } from '../services/engine';
import { repo } from '../data/repo';
import { engine } from './store';
import { useInert } from './inert';

/** So tief rechnet der lokale Rückfall (am Handy automatisch höchstens 14). */
const LOCAL_DEPTH = 22;

export interface DeepEvalState {
  data?: DeepEval;
  running: boolean;
}

export function useDeepEval(fen: string | undefined, enabled: boolean): DeepEvalState {
  const [st, setSt] = useState<DeepEvalState>({ running: false });
  const inert = useInert();
  useEffect(() => {
    setSt({ running: false });
    if (!fen || !enabled || inert || !deepEvalEnabled()) return;
    let alive = true;
    let cancel: (() => void) | undefined;
    setSt({ running: true });
    void (async () => {
      const have = (await cachedDeep(fen)) ?? (await cloudEval(fen, true));
      if (!alive) return;
      if (have) return setSt({ data: have, running: false });
      // Cloud kennt die Stellung nicht (oder offline): lokal rechnen, Zwischenstände anzeigen
      const h = engine().analyse(fen, { depth: effectiveDepth(LOCAL_DEPTH), multipv: 1 }, (lines, depth) => {
        if (alive && lines.length) setSt({ data: { posKey: '', depth, lines, analysedAt: Date.now(), source: 'local' }, running: true });
      });
      cancel = h.cancel;
      const res = await h.done;
      if (res && res.depth >= 12) await repo.putDeepEval({ ...res, source: 'local' });
      if (alive) setSt((s) => ({ data: res ? { ...res, source: 'local' } : s.data, running: false }));
    })();
    return () => {
      alive = false;
      cancel?.();
    };
  }, [fen, enabled, inert]);
  return st;
}
