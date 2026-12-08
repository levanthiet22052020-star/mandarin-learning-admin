/* ============================================
   HSK Admin · AUDIO PREVIEW (nghe thử phát âm)
   Đọc chữ Hán bằng Web Speech API (zh-CN) để giáo
   viên kiểm tra phát âm ngay lúc soạn bài.
   An toàn tuyệt đối nếu trình duyệt thiếu TTS.
   ============================================ */
(function () {
  'use strict';

  let zhVoice = null;
  function pickVoice() {
    const voices = window.speechSynthesis ? window.speechSynthesis.getVoices() : [];
    if (!voices.length) return;
    const pref = [
      (v) => /zh[-_]CN/i.test(v.lang) && /xiaoxiao|yunxi|yunyang|yunne/i.test(v.name),
      (v) => /zh[-_]CN/i.test(v.lang) && /google/i.test(v.name),
      (v) => /zh[-_]CN/i.test(v.lang) && /tingting|meijia|sinji/i.test(v.name),
      (v) => /zh[-_]CN/i.test(v.lang),
      (v) => /^zh/i.test(v.lang),
    ];
    for (const p of pref) {
      const hit = voices.find(p);
      if (hit) { zhVoice = hit; return; }
    }
  }
  if (window.speechSynthesis) {
    pickVoice();
    window.speechSynthesis.addEventListener('voiceschanged', pickVoice);
    setTimeout(pickVoice, 500);
  }

  function speak(text, btn) {
    if (!text) return;
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
    try {
      window.speechSynthesis.cancel();
      document.querySelectorAll('.row-btn.playing').forEach((b) => b.classList.remove('playing'));
      const u = new SpeechSynthesisUtterance(String(text));
      u.lang = (zhVoice && zhVoice.lang) || 'zh-CN';
      if (zhVoice) u.voice = zhVoice;
      u.rate = 0.92;
      if (btn) btn.classList.add('playing');
      const done = () => { if (btn) btn.classList.remove('playing'); };
      u.onend = done;
      u.onerror = done;
      window.speechSynthesis.speak(u);
    } catch (_) {
      if (btn) btn.classList.remove('playing');
    }
  }

  window.AdminAudio = { speak };
})();
