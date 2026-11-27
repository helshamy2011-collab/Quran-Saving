// اختبارات «نموذج القرآن»: خصائص الصوت، وفك CTC، وتقطيع الصوت بالوقفات — تشغيل: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fbank, numFrames, ctcGreedy, TOKENS } from '../js/asr/core.js';
import { Segmenter } from '../js/asr/segmenter.js';

const SR = 16000;
const tone = (sec, amp = 0.2, f = 220) => Float32Array.from({ length: Math.round(sec * SR) }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / SR));
const silence = (sec) => new Float32Array(Math.round(sec * SR)).map(() => (Math.random() - 0.5) * 0.002);
const join = (...parts) => { const n = parts.reduce((a, p) => a + p.length, 0); const out = new Float32Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

test('خصائص الصوت: ٨٠ شريط لكل ١٠ ms، والطاقة في الشريط الصح', () => {
  const w = tone(1, 0.3, 1000);
  const { data, frames } = fbank(w);
  assert.equal(frames, numFrames(w.length));
  assert.equal(frames, 100);
  assert.equal(data.length, frames * 80);
  assert.ok(data.every(Number.isFinite));
  // نغمة ١٠٠٠ هرتز: أعلى شريط في النص الأول من الأشرطة (مش في الأطراف)
  const mid = data.subarray(50 * 80, 51 * 80);
  const peak = mid.indexOf(Math.max(...mid));
  assert.ok(peak > 15 && peak < 35, `peak ${peak}`);
});

test('فك CTC: تكرار الحرف من غير فاصل = حرف واحد، والفراغ بيفصل الحروف المتكررة', () => {
  const V = TOKENS.length;
  const frames = (ids) => { const lp = new Float32Array(ids.length * V).fill(-10); ids.forEach((id, f) => { lp[f * V + id] = 0; }); return lp; };
  const id = (ch) => TOKENS.indexOf(ch);
  // «الله»: ل ل محتاجة فراغ CTC بينهم
  const seq = [id('ا'), id('ل'), id('ل'), 0, id('ل'), id('ه'), id(' '), id('ا'), id('ح'), id('د')];
  assert.equal(ctcGreedy(frames(seq), seq.length), 'الله احد');
});

test('تقطيع الصوت: جملة بين وقفتين = نتيجة نهائية واحدة، ومؤقتة وهي لسه بتتقال', () => {
  const s = new Segmenter();
  const ev = s.push(join(silence(1), tone(2), silence(1)));
  const finals = ev.filter((e) => e.type === 'final');
  assert.equal(finals.length, 1);
  assert.ok(ev.some((e) => e.type === 'interim'));
  // الجملة فيها الكلام كله وشوية قبله (أول الكلمة ما يتقصّش)
  assert.ok(finals[0].audio.length >= 2 * SR && finals[0].audio.length < 3 * SR);
});

test('تقطيع الصوت: كلام طويل من غير وقفة يتقسم، ومفيش صوت بيضيع', () => {
  const s = new Segmenter();
  // قراءة متصلة: كلمات (٤٠٠ ms) بفواصل صغيرة بينها (٨٠ ms) زي القراءة الحقيقية، ٣٩ ثانية من غير وقفة
  const words = []; for (let i = 0; i < 81; i++) words.push(tone(0.4), silence(0.08));
  const ev = [...s.push(join(silence(0.5), ...words)), ...s.flush()];
  const finals = ev.filter((e) => e.type === 'final');
  assert.ok(finals.length >= 2, `finals ${finals.length}`);
  assert.ok(finals.every((f) => f.audio.length <= 30 * SR));
  const total = finals.reduce((a, f) => a + f.audio.length, 0);
  assert.ok(total >= 38 * SR, `total ${total / SR}s`);
});

test('ملف النموذج هو نفسه بدون تعديل', async () => {
  const buf = await readFile(new URL('../models/quran-asr-tiny/model.int8.onnx', import.meta.url));
  assert.equal(createHash('sha256').update(buf).digest('hex'), '58de6db034bb4f6516b3bc1c68e7a0ac4e77abffe603a550ee87b39dcd0c7ac6');
});

// ---------- الاستماع للكلمة المتوقعة (align.js) ----------
import { alignWords, verifyPhrase, modelSpelling } from '../js/asr/align.js';

// احتمالات مصطنعة: كل حرف ٣ إطارات واضحة، وفراغ بين الحروف، وفاصل بين الكلمات
function fakeProbs(text, { blur = 0 } = {}) {
  const V = TOKENS.length;
  const seq = [];
  for (const ch of text) { const id = TOKENS.indexOf(ch); seq.push(id, id, id, 0); }
  const lp = new Float32Array(seq.length * V).fill(-9);
  seq.forEach((id, t) => { lp[t * V + id] = -blur; lp[t * V + 0] = Math.max(lp[t * V + 0], -4); });
  return { lp, T: seq.length };
}

test('حروف النموذج: من غير تشكيل، والألف الخنجرية بتتشال، والتاء المربوطة هاء (زي تدريب النموذج)', () => {
  assert.equal(modelSpelling('ٱلسَّمَٰوَٰتِ'), 'السموت');
  assert.equal(modelSpelling('وَٱلۡمَلَٰٓئِكَةُ'), 'والمليكه');
  assert.equal(modelSpelling('فَلۡيَنظُرِ'), 'فلينظر');
});

test('المحاذاة: بتلاقي عدد الكلمات اللي اتقالت فعلاً، والكلمة المطابقة بعدها صغير', () => {
  const { lp, T } = fakeProbs('فلينظر الانسن مم');
  const al = alignWords(lp, T, ['فلينظر', 'الانسن', 'مم', 'خلق', 'خلق']);
  assert.equal(al.k, 3);
  assert.ok(al.words.every((w) => w.gap < 0.3), JSON.stringify(al.words));
});

test('الكلمة اللي اتقالت هي المتوقعة: تتكتب زي ما هي', () => {
  const { lp, T } = fakeProbs('فلينظر الانسن');
  const v = verifyPhrase(lp, T, [{ spell: 'فلينظر' }, { spell: 'الانسن' }], { maxGap: 0.3 });
  assert.deepEqual(v.tokens, ['فلينظر', 'الانسن']);
  assert.deepEqual(v.verified, [true, true]);
});

test('كلمة غير المتوقعة اتقالت: ما تتكتبش كأنها المتوقعة (تفضل بالحروف اللي اتسمعت)', () => {
  const { lp, T } = fakeProbs('فانظر الانسن');
  const v = verifyPhrase(lp, T, [{ spell: 'فلينظر' }, { spell: 'الانسن' }], { maxGap: 0.3 });
  assert.equal(v.verified[0], false);
  assert.notEqual(v.tokens[0], 'فلينظر');
  assert.equal(v.verified[1], true);
});

test('كلمة من آية متشابهة تنفع بنفس الدرجة: ما نحكمش بالسماع', () => {
  const { lp, T } = fakeProbs('وكلوا');
  const v = verifyPhrase(lp, T, [{ spell: 'فكلوا', rivals: ['وكلوا'] }], { maxGap: 0.3 });
  assert.equal(v.verified[0], false);
  assert.deepEqual(v.tokens, ['وكلوا']);
});

// ---------- تحويل الصوت لـ 16 kHz (resample.js) ----------
import { Resampler } from '../js/asr/resample.js';

const sine = (rate, f, sec, amp = 0.5) => Float32Array.from({ length: Math.round(rate * sec) }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / rate));
const rmsOf = (x) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);
function pushChunks(rs, x, size) { const parts = []; for (let i = 0; i < x.length; i += size) parts.push(rs.push(x.subarray(i, i + size))); return join(...parts); }

test('التحويل لـ 16 kHz: الصوت العادي زي ما هو، والطول صح، والدفعات ما بتقطّعش', () => {
  for (const rate of [48000, 44100]) {
    const x = sine(rate, 1000, 1);
    const whole = new Resampler(rate).push(x);
    const chunked = pushChunks(new Resampler(rate), x, 2048);
    assert.ok(Math.abs(whole.length - 16000) < 40, `${rate}: ${whole.length}`);
    assert.equal(chunked.length, whole.length);
    let maxd = 0; for (let i = 0; i < whole.length; i++) maxd = Math.max(maxd, Math.abs(whole[i] - chunked[i]));
    assert.ok(maxd < 1e-4, `chunks differ ${maxd}`);
    const mid = whole.subarray(2000, 14000);
    assert.ok(Math.abs(rmsOf(mid) - 0.5 / Math.SQRT2) < 0.02, `${rate}: rms ${rmsOf(mid)}`);
  }
});

test('التحويل لـ 16 kHz: الترددات فوق اللي النموذج بيسمعه بتتشال (ما تتقلبش تشويش)', () => {
  const out = new Resampler(48000).push(sine(48000, 12000, 1));
  assert.ok(rmsOf(out.subarray(2000, 14000)) < 0.01, `rms ${rmsOf(out.subarray(2000, 14000))}`);
});

test('تقطيع آية طويلة من غير وقفة: القطع بين كلمتين، مش جوه كلمة عند سكتة الهمزة', () => {
  // كل كلمة ٥٠٠ ms فيها سكتة قصيرة (٣٠ ms، زي همزة «جَآءَتۡهُمُ») في نصها، وبين الكلمات ٩٠ ms سكوت
  const parts = [silence(0.5)];
  const wordStarts = [];
  let t = 0.5;
  for (let i = 0; i < 80; i++) {
    wordStarts.push(t);
    parts.push(tone(0.235), silence(0.03), tone(0.235), silence(0.09));
    t += 0.59;
  }
  const s = new Segmenter();
  const ev = s.push(join(...parts));
  const long = ev.find((e) => e.type === 'final' && e.reason === 'long');
  assert.ok(long, 'آية أطول من ٣٠ ثانية اتقفلت عند الحد');
  const cutSec = long.audio.length / SR + 0.5 - 0.3; // بداية الجملة = أول كلام ناقص ٣٠٠ ms قبله
  // القطع لازم يقع في السكوت بين كلمتين (آخر ٩٠ ms من كل ٥٩٠)، مش في سكتة النص
  const inWord = (cutSec - 0.5) % 0.59;
  assert.ok(inWord > 0.49, `القطع جوه الكلمة: ${inWord.toFixed(3)} ثانية من أولها`);
});

test('الجملة بتبدأ بكلام قبل الكلمة المتوقعة (إعادة كلمة): الكلمات المتوقعة تتعرف، والكلام اللي قبلها يتكتب زي ما اتسمع', () => {
  const { lp, T } = fakeProbs('ما جاءتهم البينه');
  const expected = [{ spell: 'جاءتهم' }, { spell: 'البينه' }];
  // من غير مرونة: «ما» بتتحشر في «جاءتهم» فما تتعرفش
  assert.equal(verifyPhrase(lp, T, expected, { maxGap: 0.3 }).verified[0], false);
  const v = verifyPhrase(lp, T, expected, { maxGap: 0.3, lead: 1 });
  assert.deepEqual(v.verified, [true, true]);
  assert.deepEqual(v.tokens, ['ما', 'جاءتهم', 'البينه']);
});
