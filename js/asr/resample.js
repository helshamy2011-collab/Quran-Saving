// تحويل صوت الميكروفون (48 أو 44.1 kHz عادةً) لـ 16 kHz اللي النموذج اتدرّب عليه
// فلتر sinc بنافذة (يشيل الترددات فوق 7.6 kHz قبل التحويل عشان ما تتقلبش تشويش) + استيفاء كسري،
// على دفعات متتالية من غير ما يقطع بين الدفعات. بدون DOM: يتجرّب في Node
const OUT = 16000;
const HALF = 16;          // عدد معاملات الفلتر على كل جانب (بمقياس الخرج)
const CUTOFF = 7600;      // نفس أعلى تردد في خصائص الصوت (core.js)

export class Resampler {
  constructor(inRate) {
    this.inRate = inRate;
    this.ratio = inRate / OUT;              // عينات دخل لكل عينة خرج
    this.fc = CUTOFF / inRate;              // القطع نسبةً لتردد الدخل
    this.half = Math.ceil(HALF * this.ratio); // نصف عرض الفلتر بعينات الدخل
    this.buf = new Float32Array(0);         // دخل لسه محتاجينه
    this.pos = this.half;                   // موضع عينة الخرج الجاية في buf
  }

  push(x) {
    if (this.inRate === OUT) return x;
    const buf = new Float32Array(this.buf.length + x.length);
    buf.set(this.buf);
    buf.set(x, this.buf.length);
    const out = [];
    const h = this.half;
    while (this.pos + h < buf.length) {
      const c = this.pos;
      const i0 = Math.floor(c);
      let s = 0;
      let wsum = 0;
      for (let i = i0 - h + 1; i <= i0 + h; i++) {
        const d = i - c;
        const a = 2 * Math.PI * this.fc * d;
        const sinc = d === 0 ? 1 : Math.sin(a) / a;
        const win = 0.42 + 0.5 * Math.cos((Math.PI * d) / h) + 0.08 * Math.cos((2 * Math.PI * d) / h); // Blackman
        const w = sinc * (Math.abs(d) < h ? win : 0);
        s += buf[i] * w;
        wsum += w;
      }
      out.push(s / wsum);
      this.pos += this.ratio;
    }
    // نحتفظ بآخر عينات تكفي الفلتر للدفعة الجاية
    const keep = Math.max(0, Math.floor(this.pos) - h);
    this.buf = buf.slice(keep);
    this.pos -= keep;
    return Float32Array.from(out);
  }
}
