// «نموذج القرآن»: سماع التلاوة بنموذج متدرّب على القرآن يشتغل على الجهاز نفسه، بدل التعرف الصوتي بتاع المتصفح
// النموذج: quran-asr-tiny (رخصة MIT، huggingface.co/Abdou/quran-asr-tiny) — 19 ميجا، بيكتب الحروف اللي اتقالت
// بدون ما يخمّن الكلمة (فما بيخبّيش الغلط). نفس واجهة Listener في speech.js: onWords(tokens, isFinal, key, alts, asr)
import { Segmenter } from './segmenter.js';
import { Resampler } from './resample.js';

const MODEL_URL = new URL('../../models/quran-asr-tiny/model.int8.onnx', import.meta.url).href;
const LOAD_TIMEOUT = 180000; // أول تحميل (~٣٠ ميجا) على نت بطيء

export const quranAsrSupported = typeof WebAssembly === 'object' && typeof Worker === 'function'
  && !!navigator.mediaDevices?.getUserMedia && typeof AudioWorkletNode === 'function';

let worker = null;
let ready = null;
// الصوت بيتفتح مرة واحدة من أول ضغطة ويفضل جاهز: سفاري ما بيسمحش يتفتح من غير ضغطة، والاستماع بيرجع
// لوحده بعد صوت القارئ في «حفّظني» و«كمّل الآية»؛ لما الاستماع يقف بنقفل الميكروفون بس
let audioCtx = null;
function getAudioContext() {
  if (!audioCtx || audioCtx.state === 'closed') audioCtx = new AudioContext();
  if (audioCtx.state !== 'running') audioCtx.resume?.().catch(() => {});
  return audioCtx;
}
let workletReady = null;
function getWorker() {
  if (!worker) {
    const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker = w;
    ready = new Promise((resolve, reject) => {
      let timer = 0;
      const done = (fn, arg) => {
        clearTimeout(timer);
        w.removeEventListener('message', onMsg);
        w.removeEventListener('error', onErr);
        w.removeEventListener('messageerror', onErr);
        fn(arg);
      };
      const onMsg = (e) => {
        if (e.data.type === 'ready') done(resolve);
        if (e.data.type === 'error' && e.data.id == null) done(reject, new Error(e.data.message));
      };
      // ملف الـ Worker ما اتحمّلش (من غير نت أول مرة، أو متصفح ما بيدعمش Worker من نوع module): بيوصل «error» مش رسالة
      const onErr = (e) => done(reject, new Error(e?.message || 'تعذر تشغيل ملف النموذج'));
      timer = setTimeout(() => done(reject, new Error('تحميل النموذج أخد وقت طويل')), LOAD_TIMEOUT);
      w.addEventListener('message', onMsg);
      w.addEventListener('error', onErr);
      w.addEventListener('messageerror', onErr);
    });
    ready.catch(() => { w.terminate(); if (worker === w) worker = null; });
    w.postMessage({ type: 'load', model: MODEL_URL });
  }
  return ready;
}

export class QuranListener {
  constructor({ onWords, onState, onError, onStatus }) {
    this.onWords = onWords;
    this.onState = onState || (() => {});
    this.onError = onError || (() => {});
    this.onStatus = onStatus || (() => {});
    this.active = false;
    this.session = 0;
    this.queue = [];
    this.busy = false;
    this.finished = new Set();
    this.revisesInterim = true; // كل نتيجة مؤقتة قراءة جديدة للجملة كلها (عرض بس في التسميع)
  }

  // لازم يتنادى من ضغطة المستخدم نفسها: سفاري بيسيب الصوت واقف لو اتفتح بعد أي انتظار
  start() {
    if (this.active) return;
    this.active = true;
    this.session++;
    const session = this.session;
    // الصوت بيتفتح دلوقتي حالاً (جوه الضغطة) بالسرعة العادية للجهاز، والتحويل لـ 16 kHz علينا (resample.js)
    let ctx = null;
    try { ctx = getAudioContext(); } catch { /* تحت: خطأ تشغيل */ }
    this.onState('listening');
    this.setup(session, ctx).catch((err) => {
      if (session !== this.session) return;
      this.active = false;
      this.cleanup();
      const denied = err?.name === 'NotAllowedError' || err?.name === 'SecurityError';
      // engine: النموذج نفسه ما اشتغلش (مش رفض الميكروفون) — speech.js يرجع ساعتها لسماع المتصفح
      this.onError(denied ? 'لم يُسمح باستخدام الميكروفون. اسمح للموقع بالوصول للميكروفون من إعدادات المتصفح.'
        : `تعذر تشغيل نموذج القرآن: ${err?.message || err}`, { engine: !denied });
      this.onState('stopped');
    });
  }

  async setup(session, ctx) {
    if (!ctx) throw new Error('المتصفح ما فتحش الصوت');
    if (!worker) this.onStatus('بيتحمّل نموذج القرآن… (أول مرة بس، حوالي ٣٠ ميجا)');
    const [stream] = await Promise.all([
      navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }),
      getWorker(),
    ]);
    if (!this.active || session !== this.session) { stream.getTracks().forEach((t) => t.stop()); return; }
    this.stream = stream;
    if (!workletReady || workletReady.ctx !== ctx) {
      workletReady = { ctx, p: ctx.audioWorklet.addModule(new URL('./capture.js', import.meta.url)) };
      workletReady.p.catch(() => { workletReady = null; });
    }
    await workletReady.p;
    if (ctx.state !== 'running') await ctx.resume().catch(() => {});
    if (ctx.state !== 'running') throw new Error('المتصفح موقّف الصوت؛ اضغط على الميكروفون تاني');
    const src = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'quran-capture');
    this.nodes = [src, node];
    const seg = new Segmenter();
    const rs = new Resampler(ctx.sampleRate);
    this.seg = seg;
    node.port.onmessage = (e) => {
      if (!this.active || session !== this.session) return;
      for (const ev of seg.push(rs.push(e.data))) this.enqueue(ev, session);
    };
    src.connect(node);
    // لازم يتوصل بالسماعة عشان سفاري يشغّله (من غير صوت: الحجم صفر)
    const mute = ctx.createGain();
    mute.gain.value = 0;
    node.connect(mute).connect(ctx.destination);
    this.nodes.push(mute);
    this.onStatus('');
  }

  // الجمل الخلصانة تتفك بالترتيب؛ والمؤقتة بس لو المعالج فاضي (آخر نسخة بس)
  enqueue(ev, session) {
    ev.session = session;
    if (ev.type === 'final') this.queue = this.queue.filter((x) => !(x.type === 'interim' && x.id === ev.id && x.session === session));
    else this.queue = this.queue.filter((x) => x.type !== 'interim');
    this.queue.push(ev);
    this.pump();
  }

  pump() {
    if (this.busy || !this.queue.length || !worker) return;
    const ev = this.queue.shift();
    const key = `${ev.session}:${ev.id}`;
    // نتيجة مؤقتة لجملة اتقفلت أو لاستماع قديم: ما لهاش لازمة
    if (ev.type === 'interim' && (this.finished.has(key) || ev.session !== this.session || !this.active)) { this.pump(); return; }
    this.busy = true;
    const reqId = `${key}:${ev.type}:${Math.random()}`;
    const sec = ev.audio.length / 16000;
    const w = worker;
    const onMsg = (e) => {
      if (e.data.id !== reqId) return;
      w.removeEventListener('message', onMsg);
      this.busy = false;
      if (e.data.type === 'text') {
        const final = ev.type === 'final';
        if (final) this.finished.add(key);
        // الجملة الخلصانة بتوصل حتى لو الاستماع وقف أو اتعاد بعدها (كلامك قبل الوقفة ما يضيعش)
        if (final || (ev.session === this.session && !this.finished.has(key))) {
          const tokens = e.data.text.split(' ').filter(Boolean);
          const asr = e.data.probs ? { probs: e.data.probs, T: e.data.T, reason: ev.reason, sec } : null;
          if (tokens.length || final) this.onWords(tokens, final, key, [tokens], asr);
        }
      }
      this.pump();
    };
    w.addEventListener('message', onMsg);
    w.postMessage({ type: 'decode', id: reqId, audio: ev.audio, withProbs: ev.type === 'final' }, [ev.audio.buffer]);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    // آخر جملة (لو فيها كلام) تتفك قبل ما نقفل، وتوصل للتسميع بعدين
    if (this.seg) for (const ev of this.seg.flush()) this.enqueue(ev, this.session);
    this.cleanup();
    this.onState('stopped');
  }

  cleanup() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    for (const n of this.nodes || []) { try { n.disconnect(); } catch { /* اتفصل قبل كده */ } }
    if (this.nodes?.[1]) this.nodes[1].port.onmessage = null;
    this.nodes = null;
    this.seg = null;
  }
}
