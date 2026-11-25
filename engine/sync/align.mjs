import { WEIGHT_TOL_KG } from './canonical.mjs';

/**
 * Exercise identity, alignment and the drift diff of the reconciliation design [SYN 2.3.4, 2.3.5]: ordinal keys with
 * similarity matching for repeated templates, the longest increasing run of matched exercises as anchors, swaps
 * paired inside the gaps between anchors, and the field-by-field diff items of Hevy's current routine `C` against the
 * baseline `B`. Pure: no clock, no I/O, inputs never modified.
 *
 * @typedef {import('./canonical.mjs').NRoutine} NRoutine
 * @typedef {{templateId: string | null, sets?: {type?: string | null, weightKg?: number | null,
 *   repRange?: {start: number, end: number | null} | null}[]}} Keyable
 *   anything with a template and sets: a routine exercise, a planned exercise or a workout exercise
 * @typedef {{kind: string, id: string, key?: string, set?: number, fields?: string[], from?: any, to?: any,
 *   bIndex?: number, cIndex?: number, templateId?: string | null}} DiffItem
 *   `key` is the exercise key on `B`'s side (`<templateId>#<k>`), or for an added exercise its `C` key
 *   (`<templateId>#new<q>`); `set` is the set index (in `B` for `setRemoved`, in `C` otherwise); `fields` lists the
 *   differing `VALUE_FIELDS` of a `value` item, with `from` and `to` holding those fields' values; a `swap` has `from`
 *   and `to` template ids. Routine-level items (`title`, `folder`, `routineNote`) carry no key.
 */

/** The value fields of a set [SYN 3]: weight and reps (H-APP-1), duration and distance (an unverified extension). */
export const VALUE_FIELDS = Object.freeze(['weightKg', 'reps', 'durationSeconds', 'distanceMeters']);

const SAME_SET_COUNT_POINTS = 2;
const FLOAT_SLACK_KG = 1e-9;
const NEW_KEY = '#new';

/**
 * Exercise keys [SYN 2.3.4]. The reference side is keyed ordinally (`<templateId>#<k>` for the k-th occurrence of the
 * template). An other-side occurrence takes the key of the reference occurrence it matches: by ordinal when both
 * sides hold the template equally often, otherwise by the order-preserving matching of size min(|r|, |o|) with the
 * highest total similarity (ties to the lexicographically smallest index tuple on the longer side). Unmatched
 * other-side occurrences are `<templateId>#new<q>`, numbered in other-side order.
 * @param {Keyable[]} ref
 * @param {Keyable[]} other
 * @returns {{refKeys: string[], otherKeys: string[]}}
 */
export function assignKeys(ref, other) {
  const refList = arrayOf(ref);
  const otherList = arrayOf(other);
  const refKeys = ordinalKeys(refList);
  const otherKeys = new Array(otherList.length).fill(null);
  const refIndexes = indexesByTemplate(refList);
  for (const [template, o] of indexesByTemplate(otherList)) {
    const r = refIndexes.get(template) ?? [];
    if (r.length > 0 && r.length === o.length) {
      o.forEach((j, q) => {
        otherKeys[j] = refKeys[r[q]];
      });
      continue;
    }
    if (r.length > 0) {
      for (const [i, j] of bestOrderPreservingMatching(r, o, refList, otherList)) otherKeys[j] = refKeys[i];
    }
    let q = 0;
    for (const j of o) {
      if (otherKeys[j] === null) {
        otherKeys[j] = `${template}${NEW_KEY}${q}`;
        q += 1;
      }
    }
  }
  return { refKeys, otherKeys };
}

/**
 * Aligns two exercise lists [SYN 2.3.4]. Matched other-side entries (their key is a reference key) form a sequence
 * of reference positions; its longest increasing run (the first predecessor reaching the maximum wins, and the run
 * ends at the first position with the maximal length) gives the anchors, and every other matched entry has moved.
 * Between consecutive anchors (with sentinels before the start and after the end), reference entries missing from the
 * other side and other-side entries new to it are paired in order as swaps; the leftovers stay removed or added.
 * @param {Keyable[]} ref
 * @param {Keyable[]} other
 * @returns {{refKeys: string[], otherKeys: string[], matched: number[], anchors: number[], moved: number[],
 *   swaps: [number, number][], removed: number[], added: number[]}} `matched`, `anchors`, `moved` and `added` are
 *   other-side indexes, `removed` reference indexes, and each swap is `[refIndex, otherIndex]`
 */
export function align(ref, other) {
  const refList = arrayOf(ref);
  const otherList = arrayOf(other);
  const { refKeys, otherKeys } = assignKeys(refList, otherList);
  const refPos = new Map(refKeys.map((key, i) => [key, i]));
  const matched = [];
  otherKeys.forEach((key, j) => {
    if (refPos.has(key)) matched.push(j);
  });
  const positions = matched.map((j) => refPos.get(otherKeys[j]));
  const run = longestIncreasingRun(positions);
  const anchorSet = new Set(run.map((t) => matched[t]));
  const moved = matched.filter((j) => !anchorSet.has(j));
  const present = new Set(matched.map((j) => otherKeys[j]));
  const missing = refKeys.flatMap((key, i) => (present.has(key) ? [] : [i]));
  const fresh = otherKeys.flatMap((key, j) => (refPos.has(key) ? [] : [j]));
  const bounds = [[-1, -1], ...run.map((t) => [positions[t], matched[t]]), [refList.length, otherList.length]];
  const swaps = [];
  const removed = [];
  const added = [];
  for (let g = 0; g + 1 < bounds.length; g += 1) {
    const [r0, o0] = bounds[g];
    const [r1, o1] = bounds[g + 1];
    const gone = missing.filter((i) => i > r0 && i < r1);
    const come = fresh.filter((j) => j > o0 && j < o1);
    const paired = Math.min(gone.length, come.length);
    for (let q = 0; q < paired; q += 1) swaps.push([gone[q], come[q]]);
    removed.push(...gone.slice(paired));
    added.push(...come.slice(paired));
  }
  return { refKeys, otherKeys, matched, anchors: [...anchorSet].sort((a, b) => a - b), moved, swaps, removed, added };
}

/**
 * The drift items of Hevy's current routine `C` against the baseline `B` [SYN 2.3.5]: routine-level `title`, `folder`
 * and `routineNote` (only when both sides can read it, R-09-031); per exercise `moved`, `swap` (taken whole: no field
 * items), `removed`, `added`, `rest` (null read as 0), `superset` (the partner set changed, a swapped-in partner named
 * by the key it replaced, so a renumbering is no drift) and `exerciseNote`; per set, by position below the shorter
 * length, `setType`, `repRange` and one `value` item listing every differing value field (weights equal within
 * `WEIGHT_TOL_KG`, null equal only to null); beyond it `setAdded` and `setRemoved`. `trackKey` and `updatedAt` are
 * never compared.
 * @param {NRoutine} B
 * @param {NRoutine} C
 * @returns {DiffItem[]} routine-level items first, then exercise items in `C`'s order, then removals in `B`'s order
 */
export function diffItems(B, C) {
  const items = [];
  if (textOf(B?.title) !== textOf(C?.title)) items.push(item({ kind: 'title', from: textOf(B?.title), to: textOf(C?.title) }));
  if ((B?.folderId ?? null) !== (C?.folderId ?? null)) {
    items.push(item({ kind: 'folder', from: B?.folderId ?? null, to: C?.folderId ?? null }));
  }
  if (B?.note?.readable === true && C?.note?.readable === true && (B.note.text ?? null) !== (C.note.text ?? null)) {
    items.push(item({ kind: 'routineNote', from: B.note.text ?? null, to: C.note.text ?? null }));
  }

  const bx = arrayOf(B?.exercises);
  const cx = arrayOf(C?.exercises);
  const al = align(bx, cx);
  const refPos = new Map(al.refKeys.map((key, i) => [key, i]));
  const swapOf = new Map(al.swaps.map(([i, j]) => [j, i]));
  const movedSet = new Set(al.moved);
  const addedSet = new Set(al.added);
  const bPartners = partnerNames(bx, (i) => al.refKeys[i]);
  const cPartners = partnerNames(cx, (j) => {
    if (refPos.has(al.otherKeys[j])) return al.otherKeys[j];
    if (swapOf.has(j)) return al.refKeys[swapOf.get(j)];
    return al.otherKeys[j];
  });

  for (let j = 0; j < cx.length; j += 1) {
    if (swapOf.has(j)) {
      const i = swapOf.get(j);
      items.push(item({ kind: 'swap', key: al.refKeys[i], from: bx[i]?.templateId ?? null, to: cx[j]?.templateId ?? null, bIndex: i, cIndex: j }));
      continue;
    }
    if (addedSet.has(j)) {
      items.push(item({ kind: 'added', key: al.otherKeys[j], templateId: cx[j]?.templateId ?? null, cIndex: j }));
      continue;
    }
    const key = al.otherKeys[j];
    const i = refPos.get(key);
    if (movedSet.has(j)) items.push(item({ kind: 'moved', key, from: i, to: j, bIndex: i, cIndex: j }));
    exerciseItems(items, key, i, j, bx[i] ?? {}, cx[j] ?? {}, bPartners[i], cPartners[j]);
  }
  for (const i of al.removed) {
    items.push(item({ kind: 'removed', key: al.refKeys[i], templateId: bx[i]?.templateId ?? null, bIndex: i }));
  }
  return items;
}

/**
 * The item id used in question ids and answers: the kind, the exercise key and the set index.
 * @param {{kind: string, key?: string, set?: number}} x
 * @returns {string}
 */
export function itemId(x) {
  if (x.key === undefined) return x.kind;
  return x.set === undefined ? `${x.kind}:${x.key}` : `${x.kind}:${x.key}:s${x.set}`;
}

/**
 * Whether two weights are the same load: null equals only null, numbers within `WEIGHT_TOL_KG` [SYN 2.3.1].
 * @param {number | null | undefined} a
 * @param {number | null | undefined} b
 * @returns {boolean}
 */
export function sameWeight(a, b) {
  const left = a ?? null;
  const right = b ?? null;
  if (left === null || right === null) return left === right;
  return Math.abs(left - right) <= WEIGHT_TOL_KG + FLOAT_SLACK_KG;
}

/**
 * Whether one value field holds the same value on two sets: weights within the tolerance, everything else exact,
 * null equal only to null.
 * @param {string} field one of `VALUE_FIELDS`
 * @param {any} a
 * @param {any} b
 * @returns {boolean}
 */
export function sameValue(field, a, b) {
  if (field === 'weightKg') return sameWeight(a, b);
  return (a ?? null) === (b ?? null);
}

/**
 * Whether two rep ranges are equal: null (or absent) equals only null; otherwise start and end (which may be null).
 * @param {{start: number, end: number | null} | null | undefined} a
 * @param {{start: number, end: number | null} | null | undefined} b
 * @returns {boolean}
 */
export function sameRange(a, b) {
  const left = a ?? null;
  const right = b ?? null;
  if (left === null || right === null) return left === right;
  return (left.start ?? null) === (right.start ?? null) && (left.end ?? null) === (right.end ?? null);
}

/**
 * The structure signature of a routine or workout [SYN 2.3.7]: the canonical text of `[[templateId, [set types]], ...]`
 * in order.
 * @param {{exercises?: Keyable[]}} x
 * @returns {string}
 */
export function signature(x) {
  return JSON.stringify(arrayOf(x?.exercises).map((e) => [e?.templateId ?? null, arrayOf(e?.sets).map((s) => s?.type ?? null)]));
}

function exerciseItems(items, key, i, j, b, c, bPartner, cPartner) {
  const at = { bIndex: i, cIndex: j };
  if ((b.restSeconds ?? 0) !== (c.restSeconds ?? 0)) {
    items.push(item({ kind: 'rest', key, from: b.restSeconds ?? 0, to: c.restSeconds ?? 0, ...at }));
  }
  if (bPartner.join(',') !== cPartner.join(',')) {
    items.push(item({ kind: 'superset', key, from: [...bPartner], to: [...cPartner], ...at }));
  }
  if ((b.note ?? null) !== (c.note ?? null)) {
    items.push(item({ kind: 'exerciseNote', key, from: b.note ?? null, to: c.note ?? null, ...at }));
  }
  const bs = arrayOf(b.sets);
  const cs = arrayOf(c.sets);
  for (let s = 0; s < Math.min(bs.length, cs.length); s += 1) {
    const bSet = bs[s] ?? {};
    const cSet = cs[s] ?? {};
    if ((bSet.type ?? null) !== (cSet.type ?? null)) {
      items.push(item({ kind: 'setType', key, set: s, from: bSet.type ?? null, to: cSet.type ?? null, ...at }));
    }
    if (!sameRange(bSet.repRange, cSet.repRange)) {
      items.push(item({ kind: 'repRange', key, set: s, from: rangeCopy(bSet.repRange), to: rangeCopy(cSet.repRange), ...at }));
    }
    const fields = VALUE_FIELDS.filter((field) => !sameValue(field, bSet[field], cSet[field]));
    if (fields.length > 0) {
      items.push(item({ kind: 'value', key, set: s, fields, from: pick(bSet, fields), to: pick(cSet, fields), ...at }));
    }
  }
  for (let s = bs.length; s < cs.length; s += 1) items.push(item({ kind: 'setAdded', key, set: s, ...at }));
  for (let s = cs.length; s < bs.length; s += 1) items.push(item({ kind: 'setRemoved', key, set: s, ...at }));
}

function item(fields) {
  return { kind: fields.kind, id: itemId(fields), ...fields };
}

function partnerNames(exercises, nameOf) {
  const members = new Map();
  exercises.forEach((exercise, i) => {
    const group = exercise?.supersetId ?? null;
    if (group === null) return;
    if (!members.has(group)) members.set(group, []);
    members.get(group).push(i);
  });
  return exercises.map((exercise, i) => {
    const group = exercise?.supersetId ?? null;
    if (group === null) return [];
    return members.get(group).filter((k) => k !== i).map(nameOf).sort();
  });
}

function bestOrderPreservingMatching(r, o, refList, otherList) {
  const refShorter = r.length <= o.length;
  const short = refShorter ? r : o;
  const long = refShorter ? o : r;
  const score = (s, l) => (refShorter ? similarity(refList[s], otherList[l]) : similarity(refList[l], otherList[s]));
  const m = short.length;
  const n = long.length;
  const best = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(-Infinity));
  for (let c = 0; c <= n; c += 1) best[m][c] = 0;
  for (let k = m - 1; k >= 0; k -= 1) {
    for (let c = n - 1; c >= 0; c -= 1) {
      if (n - c < m - k) continue;
      best[k][c] = Math.max(best[k][c + 1], score(short[k], long[c]) + best[k + 1][c + 1]);
    }
  }
  const pairs = [];
  let from = 0;
  for (let k = 0; k < m; k += 1) {
    for (let c = from; c < n; c += 1) {
      if (n - c < m - k) break;
      if (score(short[k], long[c]) + best[k + 1][c + 1] === best[k][from]) {
        pairs.push(refShorter ? [short[k], long[c]] : [long[c], short[k]]);
        from = c + 1;
        break;
      }
    }
  }
  return pairs;
}

function similarity(a, b) {
  const as = arrayOf(a?.sets);
  const bs = arrayOf(b?.sets);
  let points = as.length === bs.length ? SAME_SET_COUNT_POINTS : 0;
  for (let j = 0; j < Math.min(as.length, bs.length); j += 1) {
    const x = as[j] ?? {};
    const y = bs[j] ?? {};
    if ((x.type ?? null) === (y.type ?? null)) points += 1;
    if (sameRange(x.repRange, y.repRange)) points += 1;
    if (sameWeight(x.weightKg, y.weightKg)) points += 1;
  }
  return points;
}

function longestIncreasingRun(p) {
  const len = [];
  const prev = [];
  for (let i = 0; i < p.length; i += 1) {
    len[i] = 1;
    prev[i] = -1;
    for (let j = 0; j < i; j += 1) {
      if (p[j] < p[i] && len[j] + 1 > len[i]) {
        len[i] = len[j] + 1;
        prev[i] = j;
      }
    }
  }
  let end = -1;
  let best = 0;
  for (let i = 0; i < p.length; i += 1) {
    if (len[i] > best) {
      best = len[i];
      end = i;
    }
  }
  const out = [];
  for (let i = end; i !== -1; i = prev[i]) out.push(i);
  return out.reverse();
}

function ordinalKeys(list) {
  const seen = new Map();
  return list.map((exercise) => {
    const template = templateOf(exercise);
    const k = seen.get(template) ?? 0;
    seen.set(template, k + 1);
    return `${template}#${k}`;
  });
}

function indexesByTemplate(list) {
  const map = new Map();
  list.forEach((exercise, i) => {
    const template = templateOf(exercise);
    if (!map.has(template)) map.set(template, []);
    map.get(template).push(i);
  });
  return map;
}

function templateOf(exercise) {
  return String(exercise?.templateId ?? null);
}

function pick(set, fields) {
  return Object.fromEntries(fields.map((field) => [field, set[field] ?? null]));
}

function rangeCopy(range) {
  return range === null || range === undefined ? null : { start: range.start ?? null, end: range.end ?? null };
}

function textOf(value) {
  return typeof value === 'string' ? value : null;
}

function arrayOf(value) {
  return Array.isArray(value) ? value : [];
}
