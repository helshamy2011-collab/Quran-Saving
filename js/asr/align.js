// «الاستماع للكلمة المتوقعة»: نقيس صوت الجملة على كلمات المصحف اللي المفروض تيجي (محاذاة CTC)
// ونعرف لكل كلمة: الصوت ده فعلاً الكلمة دي؟ ولا حاجة تانية؟
//
// لكل كلمة متوقعة بنحسب «البعد»: كام الصوت في مكانها أبعد عن الكلمة دي من أحسن حاجة النموذج يقدر يكتبها
// في نفس اللحظات (متوسط لكل إطار). الكلمة اللي اتقالت فعلاً بعدها صغير؛ كلمة تانية مكانها بعدها كبير
// (الحروف مختلفة)، فتفضل بالحروف اللي النموذج كتبها فعلاً والمطابقة تحكم عليها زي الأول.
// بدون DOM: يتجرّب في Node
import { TOKENS } from './core.js';

const V = TOKENS.length;
const SEP = TOKENS.length - 1; // فاصل الكلمات
const ID = new Map(TOKENS.map((t, i) => [t, i]));

// كلمة من المصحف ← حروف النموذج (زي text.py في مستودع النموذج: من غير تشكيل وعلامات، والهمزات على ألف ← ا…)
const FOLD = { 'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ٱ': 'ا', 'ٲ': 'ا', 'ٳ': 'ا', 'ى': 'ي', 'ئ': 'ي', 'ے': 'ي', 'ی': 'ي', 'ؤ': 'و', 'ة': 'ه', 'ک': 'ك' };
export function modelSpelling(word) {
  let out = '';
  for (const c of word.normalize('NFC')) {
    const f = FOLD[c] || c;
    if (ID.has(f) && f !== ' ' && f !== '') out += f;
  }
  return out;
}

// أحسن قيمة في كل إطار (أعلى ما يقدر النموذج يوصله) وأحسن حرف
function frameMax(lp, T) {
  const best = new Float64Array(T);
  for (let t = 0; t < T; t++) {
    let m = -Infinity;
    for (let v = 0; v < V; v++) if (lp[t * V + v] > m) m = lp[t * V + v];
    best[t] = m;
  }
  return best;
}

// كتابة النموذج الحرة لجزء من الجملة (فك CTC بالأعلى احتمالاً)
export function greedyText(lp, from, to) {
  let text = '';
  let prev = -1;
  for (let t = from; t < to; t++) {
    let b = 0;
    let bv = -Infinity;
    for (let v = 0; v < V; v++) if (lp[t * V + v] > bv) { bv = lp[t * V + v]; b = v; }
    if (b !== prev && b !== 0) text += TOKENS[b];
    prev = b;
  }
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * محاذاة الجملة على كلمات متوقعة (أول k منها، k نختارها بالأنسب للصوت)
 * lp: Float32Array [T*V] (log-probabilities)، words: حروف النموذج لكل كلمة متوقعة
 * ← { k, words: [{ from, to, gap }] } — gap: البعد المتوسط لكل إطار في مكان الكلمة (0 = مطابقة تامة)
 *    أو null لو الكلمات ما تنفعش (مثلاً الجملة أقصر من كلمة)
 */
// lead: لو رقم، الجملة ممكن تبدأ بكلام قبل الكلمة المتوقعة (إعادة آخر كلمتين، أو آخر كلمة من الجملة اللي قبلها
// اتقطعت): كل إطار من الكلام ده بيتحسب بأحسن قيمة ناقص lead، فالكلمة المتوقعة اللي اتقالت فعلاً (بعدها صغير)
// دايماً أرخص من إنها تتعدّى، والكلام اللي مش منها أرخص يتعدّى من إنه يتحشر فيها
export function alignWords(lp, T, words, { lead = null } = {}) {
  if (!words.length || T < 2) return null;
  // التسلسل: _ ح ر ف _ (▁) _ ح ر ف _ ... ؛ نعرف آخر موضع لكل كلمة
  const lab = [];
  const own = [];     // الكلمة اللي كل موضع تبعها (الفراغ قبل/بعد حروفها منها، والفاصل ‎-1)
  const ends = [];    // آخر حرف في كل كلمة
  words.forEach((w, i) => {
    if (i) { lab.push(0); own.push(i - 1); lab.push(SEP); own.push(-1); }
    for (const c of w) { lab.push(0); own.push(i); lab.push(ID.get(c)); own.push(i); }
    ends.push(lab.length - 1);
  });
  lab.push(0); own.push(words.length - 1);
  const S = lab.length;
  const NEG = -1e30;
  let prev = new Float64Array(S).fill(NEG);
  const back = new Uint8Array(T * S); // 0 نفس الموضع، 1 من قبله، 2 من قبله باتنين، 3 بعد كلام قبل المتوقع
  const top = frameMax(lp, T);
  const useLead = lead != null;
  let junk = useLead ? top[0] - lead : NEG; // كل الإطارات لحد دلوقتي كلام قبل المتوقع
  prev[0] = lp[lab[0]];
  if (S > 1) prev[1] = lp[lab[1]];
  for (let t = 1; t < T; t++) {
    const cur = new Float64Array(S).fill(NEG);
    for (let s = 0; s < S; s++) {
      let best = prev[s];
      let from = 0;
      if (s >= 1 && prev[s - 1] > best) { best = prev[s - 1]; from = 1; }
      if (s >= 2 && lab[s] !== 0 && lab[s] !== lab[s - 2] && prev[s - 2] > best) { best = prev[s - 2]; from = 2; }
      if (s <= 1 && useLead && junk > best) { best = junk; from = 3; }
      if (best <= NEG) continue;
      cur[s] = best + lp[t * V + lab[s]];
      back[t * S + s] = from;
    }
    prev = cur;
    if (useLead) junk += top[t] - lead;
  }
  // أنسب عدد كلمات: النهاية على آخر حرف في كلمة أو الفراغ بعده
  let bestK = -1;
  let bestEnd = -1;
  let bestScore = NEG;
  ends.forEach((e, i) => {
    for (const s of [e, e + 1]) if (s < S && prev[s] > bestScore) { bestScore = prev[s]; bestK = i + 1; bestEnd = s; }
  });
  if (bestK < 1) return null;
  // نرجع المسار: كل إطار في أنهي موضع
  const path = new Int32Array(T).fill(-1); // -1: كلام قبل المتوقع
  for (let t = T - 1, s = bestEnd; t >= 0; t--) {
    path[t] = s;
    if (!t) break;
    const b = back[t * S + s];
    if (b === 3) break;
    s -= b;
  }
  const best = top;
  // حدود كل كلمة والبعد فيها (إطارات الفاصل بين الكلمات مش محسوبة على حد)
  const out = [];
  for (let i = 0; i < bestK; i++) out.push({ from: -1, to: -1, deficit: 0 });
  let leadTo = 0; // آخر إطار من الكلام اللي قبل المتوقع
  while (leadTo < T && path[leadTo] < 0) leadTo++;
  for (let t = 0; t < T; t++) {
    if (path[t] < 0) continue;
    const w = own[path[t]];
    if (w < 0 || w >= bestK) continue;
    const o = out[w];
    if (o.from < 0) o.from = t;
    o.to = t + 1;
    o.deficit += best[t] - lp[t * V + lab[path[t]]];
  }
  return {
    k: bestK,
    score: bestScore,
    lead: leadTo, // عدد إطارات الكلام اللي قبل الكلمة المتوقعة
    words: out.map((o) => ({ from: o.from, to: o.to, gap: o.to > o.from ? o.deficit / (o.to - o.from) : Infinity })),
  };
}

/**
 * يبني كلمات الجملة للمطابقة: الكلمة المتوقعة اللي الصوت مطابق لها (gap ≤ maxGap، وأحسن من الكلمات المنافسة)
 * تتكتب زي ما هي، والباقي بحروف النموذج الحرة في نفس مكانها
 * expected: [{ spell, rivals: [spell] }] من أول الكلمة اللي المطابقة مستنياها
 * ← { tokens, verified: [bool لكل كلمة اتحاذت], k } أو null (نستخدم الكتابة الحرة)
 */
export function verifyPhrase(lp, T, expected, { maxGap, lead = null }) {
  const al = alignWords(lp, T, expected.map((e) => e.spell), { lead });
  if (!al) return null;
  const tokens = [];
  // الكلام اللي قبل الكلمة المتوقعة يتكتب زي ما النموذج سمعه (المطابقة بتتعامل معاه: تكرار، استعاذة…)
  if (al.lead) tokens.push(...greedyText(lp, 0, al.lead).split(' ').filter(Boolean));
  const verified = [];
  al.words.forEach((w, i) => {
    const e = expected[i];
    let ok = w.gap <= maxGap;
    // كلمة من آية متشابهة تنفع مكانها نفس الكفاءة أو أحسن؟ يبقى ما نحكمش بالسماع
    if (ok && e.rivals?.length) {
      for (const r of e.rivals) {
        const ra = alignWords(lp.subarray(w.from * V, w.to * V), w.to - w.from, [r]);
        if (ra && ra.k === 1 && ra.words[0].gap <= w.gap) { ok = false; break; }
      }
    }
    verified.push(ok);
    if (ok) tokens.push(e.spell);
    else tokens.push(...greedyText(lp, w.from, w.to).split(' ').filter(Boolean));
  });
  // اللي بعد آخر كلمة اتحاذت (لو فيه) يتكتب حر
  const last = al.words.at(-1).to;
  if (last < T) tokens.push(...greedyText(lp, last, T).split(' ').filter(Boolean));
  return { tokens, verified, k: al.k };
}
