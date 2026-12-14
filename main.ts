// Fastest Top-10 Word Frequency Sprint in Node.
//
// Reads the only file in /input (or $MAKEFUN_INPUT_DIR), counts lowercase
// a-z words separated by whitespace, and writes the ten most frequent
// words to /output/<id>.out (or $MAKEFUN_OUTPUT_DIR), highest count
// first, ties in ascending byte (lexicographic) order.
//
// Counting uses a custom open-addressing hash table directly over the
// raw input Buffer, so no per-word string is ever allocated:
//   - The first 12 letters of a word are packed injectively into two
//     32-bit integers (5 bits per letter, sentinel bit marking length),
//     so words of up to 12 letters are identified exactly by
//     (packed1, packed2, length) with no byte comparison needed.
//   - Longer words additionally store the offset of their first
//     occurrence and are confirmed by comparing the actual bytes past
//     the packed prefix, so hash collisions (including the crafted
//     FNV/djb2/Java/Murmur collision pairs) can never merge two words.
//   - Counts live in an Int32Array, so counts past 65,535 are exact,
//     and there is no plain-object prototype trap ("constructor").
//
// Selection finds the 10th-highest count, takes every word above it,
// and fills the remaining places with the lexicographically smallest
// words tied at that count (bounded insertion, so a test where tens of
// thousands of words tie never sorts them all).

const fs = require('node:fs');

const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';

const name = fs.readdirSync(inDir).find((f) => f.endsWith('.in')) ??
  fs.readdirSync(inDir)[0];
const buf = fs.readFileSync(inDir + '/' + name);
const n = buf.length;

// --- hash table -----------------------------------------------------------
let cap = 1024;
while (cap < n / 12) cap <<= 1;
let mask = cap - 1;
let k1 = new Int32Array(cap); // packed letters 1-6
let k2 = new Int32Array(cap); // packed letters 7-12
let off = new Int32Array(cap); // offset of first occurrence
let lenA = new Int32Array(cap); // word length
let cnt = new Int32Array(cap); // count (0 = empty slot)
let slots = []; // occupied slot indices, for selection
let distinct = 0;

function hashOf(p1, p2, L, start) {
  let h = 0;
  for (let j = 12; j < L; j++) h = (Math.imul(h, 31) + buf[start + j]) | 0;
  let x = (p1 ^ Math.imul(p2, 0x9e3779b1) ^ h ^ L) | 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  return x;
}

function grow() {
  const ok1 = k1, ok2 = k2, ooff = off, olen = lenA, ocnt = cnt;
  cap <<= 1;
  mask = cap - 1;
  k1 = new Int32Array(cap);
  k2 = new Int32Array(cap);
  off = new Int32Array(cap);
  lenA = new Int32Array(cap);
  cnt = new Int32Array(cap);
  slots = [];
  for (let s = 0; s < ocnt.length; s++) {
    const c = ocnt[s];
    if (c === 0) continue;
    let slot = hashOf(ok1[s], ok2[s], olen[s], ooff[s]) & mask;
    while (cnt[slot] !== 0) slot = (slot + 1) & mask;
    cnt[slot] = c;
    k1[slot] = ok1[s];
    k2[slot] = ok2[s];
    off[slot] = ooff[s];
    lenA[slot] = olen[s];
    slots.push(slot);
  }
}

// --- scan and count -------------------------------------------------------
// Whitespace bytes (tab 9, LF 10, CR 13, space 32) are all < 97 ('a'),
// and letters are 97..122, so one comparison separates them.
let i = 0;
while (i < n) {
  if (buf[i] < 97) {
    i++;
    continue;
  }
  const start = i;
  let p1 = 1;
  let p2 = 1;
  let h = 0;
  let L = 0;
  let b;
  while (i < n && (b = buf[i]) >= 97) {
    const c = b - 96; // 1..26
    if (L < 6) p1 = (p1 << 5) | c;
    else if (L < 12) p2 = (p2 << 5) | c;
    else h = (Math.imul(h, 31) + b) | 0;
    L++;
    i++;
  }
  let x = (p1 ^ Math.imul(p2, 0x9e3779b1) ^ h ^ L) | 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  let slot = x & mask;
  for (;;) {
    const c0 = cnt[slot];
    if (c0 === 0) {
      if ((distinct + 1) * 10 > cap * 7) {
        grow();
        slot = hashOf(p1, p2, L, start) & mask;
        while (cnt[slot] !== 0) {
          if (lenA[slot] === L && k1[slot] === p1 && k2[slot] === p2 &&
              (L <= 12 || bytesEqual(off[slot], start, L))) break;
          slot = (slot + 1) & mask;
        }
        if (cnt[slot] !== 0) {
          cnt[slot]++;
          break;
        }
      }
      cnt[slot] = 1;
      k1[slot] = p1;
      k2[slot] = p2;
      off[slot] = start;
      lenA[slot] = L;
      slots.push(slot);
      distinct++;
      break;
    }
    if (lenA[slot] === L && k1[slot] === p1 && k2[slot] === p2 &&
        (L <= 12 || bytesEqual(off[slot], start, L))) {
      cnt[slot] = c0 + 1;
      break;
    }
    slot = (slot + 1) & mask;
  }
}

function bytesEqual(o, start, L) {
  for (let j = 12; j < L; j++) {
    if (buf[o + j] !== buf[start + j]) return false;
  }
  return true;
}

// --- select top 10 --------------------------------------------------------
function cmpWord(a, b) {
  const oa = off[a];
  const ob = off[b];
  const la = lenA[a];
  const lb = lenA[b];
  const m = la < lb ? la : lb;
  for (let j = 0; j < m; j++) {
    const d = buf[oa + j] - buf[ob + j];
    if (d !== 0) return d;
  }
  return la - lb;
}

let result;
if (distinct <= 10) {
  result = slots.slice().sort((a, b) => cnt[b] - cnt[a] || cmpWord(a, b));
} else {
  const counts = new Uint32Array(distinct);
  for (let d = 0; d < distinct; d++) counts[d] = cnt[slots[d]];
  counts.sort();
  const threshold = counts[distinct - 10]; // 10th-highest count
  const definite = [];
  const tiedBest = []; // lexicographically smallest tied words, kept sorted
  let need = 10;
  for (let d = 0; d < distinct; d++) {
    if (cnt[slots[d]] > threshold) need--;
  }
  for (let d = 0; d < distinct; d++) {
    const s = slots[d];
    const c = cnt[s];
    if (c > threshold) {
      definite.push(s);
    } else if (c === threshold && need > 0) {
      // Bounded insertion into the sorted tiedBest (size <= need <= 10).
      if (tiedBest.length === need &&
          cmpWord(s, tiedBest[tiedBest.length - 1]) >= 0) {
        continue;
      }
      let pos = tiedBest.length;
      while (pos > 0 && cmpWord(s, tiedBest[pos - 1]) < 0) pos--;
      tiedBest.splice(pos, 0, s);
      if (tiedBest.length > need) tiedBest.pop();
    }
  }
  definite.sort((a, b) => cnt[b] - cnt[a] || cmpWord(a, b));
  result = definite.concat(tiedBest);
}

let out = '';
for (let d = 0; d < result.length; d++) {
  const s = result[d];
  out += buf.toString('latin1', off[s], off[s] + lenA[s]) + ' ' + cnt[s] + '\n';
}
const outPath = outDir + '/' + name.replace(/\.in$/, '.out');
try {
  fs.writeFileSync(outPath, out);
} catch {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(outPath, out);
}
