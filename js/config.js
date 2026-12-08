/* ============================================
   HSK Admin · Config — nguồn dữ liệu
   ────────────────────────────────────────────
   1) SUPABASE (nền tảng mới — ưu tiên cao nhất):
      Điền URL + anon/publishable key từ
      Supabase Dashboard → Project Settings → API.
      Đã điền ⇒ toàn bộ nội dung, tài khoản, lớp học,
      giao bài chạy qua Supabase (Postgres + Auth + RLS).
      Để trống ⇒ chạy chế độ cũ qua API Express bên dưới.
   2) API Express cũ (AI sinh bài vẫn dùng route này):
      - Local:  http://localhost:4000
      - Render: https://mandarin-learning-api.onrender.com

   ⚠️ Anon key là key công khai (bảo mật do RLS lo),
   nhưng vẫn KHÔNG dùng service_role key ở đây.
   ============================================ */

const SUPABASE_URL = 'https://jfgaftmbacspcppfngsj.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_tb2k3Z65Nr2GDb6gB3R7kw_9UeaixF6';

const DEFAULT_API_BASE = 'https://mandarin-learning-api.onrender.com';

// URL web học (dành cho nút "Xem như học viên" trong trang Bài học).
// Đổi thành URL web đã deploy nếu có, ví dụ https://web-hsk-cua-ban.onrender.com
const WEB_BASE = 'http://127.0.0.1:8090/index.html';

const API_BASE = (function () {
  const u = new URL(location.href);
  const q = u.searchParams.get('api');
  if (q) return q.replace(/\/$/, '');
  return (window.API_BASE || DEFAULT_API_BASE).replace(/\/$/, '');
})();

window.API_BASE = API_BASE;
window.WEB_BASE = WEB_BASE;
