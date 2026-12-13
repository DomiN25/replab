// Zahlen deutsch formatieren (Dezimalkomma) – überall gleich.

/** Anteil 0..1 als „0,5 %“, „12 %“ (ab 10 % ohne Nachkommastelle). */
const PCT_FMT = new Map<number, Intl.NumberFormat>();
export function pct(x: number, digits?: number): string {
  const v = x * 100;
  const d = digits ?? (v >= 10 || v === 0 ? 0 : v >= 1 ? 1 : 1);
  let f = PCT_FMT.get(d);
  if (!f) PCT_FMT.set(d, (f = new Intl.NumberFormat('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d })));
  return `${f.format(v)} %`;
}
