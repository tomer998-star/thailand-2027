// מיזוג שלושה צדדים: מה שהיה, מה שיש כאן, ומה שיש בשרת. אותו כלל כמו ב-Sync.swift.
const same = (a, b) => {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const k = Object.keys(a);
  return k.length === Object.keys(b).length && k.every(x => x in b && same(a[x], b[x]));
};
const keyOf = x => x && typeof x === 'object' && !Array.isArray(x) ? x.id ?? x.day : undefined;
const keyed = a => Array.isArray(a) && a.every(x => keyOf(x) !== undefined);

function merge(base, local, remote) {
  if (same(local, remote) || same(base, remote)) return local;
  if (same(base, local)) return remote;
  if (keyed(local) && keyed(remote)) {
    const map = a => Object.fromEntries((keyed(a) ? a : []).map(x => [keyOf(x), x]));
    const b = map(base), l = map(local), r = map(remote), out = mergeKeys(b, l, r);
    const order = [...local, ...remote].map(keyOf).filter((k, i, all) => all.indexOf(k) === i);
    return order.filter(k => k in out).map(k => out[k]);
  }
  const plain = x => x && typeof x === 'object' && !Array.isArray(x);
  if (plain(local) && plain(remote)) return mergeKeys(plain(base) ? base : {}, local, remote);
  return local;
}

function mergeKeys(b, l, r) {
  const out = {};
  for (const k of new Set([...Object.keys(l), ...Object.keys(r)])) {
    const v = merge(b[k], l[k], r[k]);
    // נמחק בצד אחד ושונה בצד השני: השינוי נשאר
    const keep = v === undefined && !same(b[k], l[k] ?? r[k]) ? l[k] ?? r[k] : v;
    if (keep !== undefined) out[k] = keep;
  }
  return out;
}
