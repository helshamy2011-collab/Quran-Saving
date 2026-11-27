// التصحيح الفوري بالصوت: لما تغلط في كلمة أو تسقطها أو تضغط «نسيتها» يقولها لك القارئ صح
// الميكروفون يفضل شغال: الكلمة اتعلّمت وعدّيناها، فلو سمعها من السماعة بتتجاهَل كتكرار،
// وكلامك بعدها ما يضيعش لو كمّلت على طول. صوت الكلمة بس (مش الآية كاملة): الآية فيها الكلمات اللي بعدها،
// والميكروفون كان هيسمعها من القارئ ويحسبها كأنك قلتها

import { Player, wordUrl } from './audio.js';

export function voiceFix(rec, { enabled }) {
  const player = new Player();

  function onMistake(indices) {
    if (!enabled() || !indices.length) return;
    const list = indices.slice(0, 3).map((i) => rec.words[i]);
    rec.heardEl.textContent = `الصح: ${list.map((w) => w.text).join(' ')}`;
    // صوت الكلمة بس؛ لو ما اتحمّلش الكلمة الصح مكتوبة قدامك
    player.play(list.map((w) => ({ urls: [wordUrl(w.g, w.w)] })));
  }

  return {
    onMistake,
    stop() { player.stop(); },
  };
}
