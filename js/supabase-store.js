/* ============================================
   HSK Admin · Supabase Store
   ────────────────────────────────────────────
   KHI ĐÃ CẤU HÌNH SUPABASE_URL/KEY (js/config.js):
   thay thế toàn bộ Auth + Store (khai báo var trong
   storage.js) bằng nền Supabase — giữ nguyên interface
   nên toàn bộ UI của admin.js chạy không cần sửa.

   Bảng: profiles, centers, center_members, lessons,
   lesson_vocab, lesson_exercises, classes, enrollments,
   assignments, submissions (schema Supabase đã dựng).
   Phân quyền do RLS lo — anon key chỉ đủ quyền của
   người đang đăng nhập.

   API Express (API_BASE) còn phục vụ tính năng AI sinh
   bài (generate-lesson) — backend chạy trên Supabase,
   xác thực bằng JWT access_token của phiên này.
   ============================================ */

(function () {
  'use strict';

  // Cho phép override qua window (test headless / cấu hình động)
  const SB_URL = (typeof window.SUPABASE_URL === 'string' && window.SUPABASE_URL)
    || (typeof SUPABASE_URL === 'string' ? SUPABASE_URL : '');
  const SB_KEY = (typeof window.SUPABASE_ANON_KEY === 'string' && window.SUPABASE_ANON_KEY)
    || (typeof SUPABASE_ANON_KEY === 'string' ? SUPABASE_ANON_KEY : '');

  if (!SB_URL || !SB_KEY || typeof window.supabase === 'undefined' || !window.supabase.createClient) {
    console.info('[Store] Chưa cấu hình Supabase — dùng chế độ API Express cũ.');
    return;
  }

  const sb = window.supabase.createClient(SB_URL, SB_KEY);
  const USER_KEY = 'sb_admin_user';
  const SUPA_URL_LOG = SB_URL;

  /* ─── Mapping giữa shape UI cũ ↔ bảng Supabase ─── */
  // key cache UI → kind trong lesson_exercises ('vocab' xử lý riêng)
  const KIND_OF = {
    warmup: 'warmup', dialogs: 'dialog', fill: 'fill', sort: 'sort',
    match: 'match', mc: 'mc', convo: 'convo', grammar: 'grammar',
  };
  const LESSON_LINKED = ['vocab', 'warmup', 'dialogs', 'fill', 'sort', 'match', 'mc', 'convo', 'grammar'];

  const rowsToCacheLessons = (rows) => rows.map((r) => ({
    id: r.id,
    num: r.num,
    badge: 'Bài ' + r.num,
    zh: r.title_zh || '',
    py: r.title_py || '',
    vn: r.title_vn || '',
    chips: Array.isArray(r.chips) ? r.chips : [],
    hsk_level: Number(r.hsk_level) || 1,
    status: r.status || 'draft',
    visibility: r.visibility || 'private',
    center_id: r.center_id,
    owner_id: r.owner_id,
    updated_at: r.updated_at,
  }));

  const vocabRowToItem = (r) => {
    const examples = [];
    if (r.example_hanzi || r.example_pinyin || r.example_vn) {
      examples.push({ zh: r.example_hanzi || '', py: r.example_pinyin || '', vn: r.example_vn || '' });
    }
    (r.extra_examples || []).forEach((e) => { if (e && (e.zh || e.py || e.vn)) examples.push(e); });
    return {
      id: r.id, n: r.n, zh: r.hanzi, py: r.pinyin, pos: r.pos, vn: r.meaning_vn,
      em: r.emoji, lesson: r.group_no,
      ex_zh: r.example_hanzi || '', ex_py: r.example_pinyin || '', ex_vn: r.example_vn || '',
      examples,
      lessonId: r.lesson_id,
    };
  };

  const itemToVocabRow = (item, lessonId, n) => {
    const examples = Array.isArray(item.examples) && item.examples.length
      ? item.examples
      : (item.ex_zh || item.ex_py || item.ex_vn
        ? [{ zh: item.ex_zh || '', py: item.ex_py || '', vn: item.ex_vn || '' }]
        : []);
    const first = examples[0] || {};
    return {
      lesson_id: lessonId,
      n: n != null ? n : (item.n != null ? item.n : 0),
      hanzi: item.zh || '',
      pinyin: item.py || '',
      pos: item.pos || '',
      meaning_vn: item.vn || '',
      emoji: item.em || '',
      group_no: item.lesson != null ? Number(item.lesson) : 1,
      example_hanzi: first.zh || '',
      example_pinyin: first.py || '',
      example_vn: first.vn || '',
      extra_examples: examples.slice(1),
    };
  };

  const payloadOf = (item) => {
    const p = Object.assign({}, item);
    delete p.id; delete p.n; delete p.lessonId;
    return p;
  };

  /* ════════════════════════════════════════════
     AUTH — Supabase Auth (email + mật khẩu)
     ════════════════════════════════════════════ */
  var Auth = {
    MODE: 'supabase',
    TOKEN_KEY: 'sb_admin_token',
    USER_KEY: USER_KEY,

    getToken() { return localStorage.getItem(this.TOKEN_KEY) || ''; },

    /** Access token JWT của phiên hiện tại — server API xác thực bằng cái này. */
    async getAccessToken() {
      const { data } = await sb.auth.getSession();
      return (data && data.session && data.session.access_token) || '';
    },

    getUser() {
      try { return JSON.parse(localStorage.getItem(this.USER_KEY) || 'null'); }
      catch (_) { return null; }
    },
    isLoggedIn() { return !!this.getUser(); },

    async login(email, password) {
      const { data, error } = await sb.auth.signInWithPassword({
        email: String(email || '').trim(),
        password,
      });
      if (error) throw new Error(error.message === 'Invalid login credentials'
        ? 'Email hoặc mật khẩu không đúng.' : error.message);
      const user = await this._cacheUser(data.user);
      return user;
    },

    async logout() {
      try { await sb.auth.signOut(); } catch (_) {}
      this.clearLocal();
    },

    clearLocal() {
      localStorage.removeItem(this.TOKEN_KEY);
      localStorage.removeItem(this.USER_KEY);
    },

    /** Xác thực phiên hiện tại. Trả user hoặc null (chưa đăng nhập/hết hạn). */
    async me() {
      const { data } = await sb.auth.getSession();
      const su = data && data.session && data.session.user;
      if (!su) { this.clearLocal(); return null; }
      return this._cacheUser(su);
    },

    /** Lưu cache user dạng cũ {id, username, email, role} cho UI. */
    async _cacheUser(su) {
      let fullName = su.email ? su.email.split('@')[0] : 'user';
      try {
        const { data } = await sb.from('profiles').select('full_name').eq('id', su.id).single();
        if (data && data.full_name) fullName = data.full_name;
      } catch (_) {}
      const user = { id: su.id, username: fullName, email: su.email || '', role: 'teacher' };
      localStorage.setItem(this.USER_KEY, JSON.stringify(user));
      return user;
    },

    /* ─── Thành viên trung tâm (thay cho quản lý user cũ) ─── */
    async listUsers() {
      const centers = await this._myCenterIds();
      if (!centers.length) return [];
      const { data, error } = await sb.from('center_members')
        .select('user_id, role, joined_at, profiles(id, full_name, email), centers(name)')
        .in('center_id', centers)
        .order('joined_at', { ascending: true });
      if (error) throw new Error(error.message);
      return (data || []).map((m) => ({
        id: m.user_id,
        username: (m.profiles && m.profiles.full_name) || '(không tên)',
        email: (m.profiles && m.profiles.email) || '',
        role: m.role || 'student',
        centerName: m.centers && m.centers.name,
        createdAt: m.joined_at,
      }));
    },
    addUser() { throw new Error('Chế độ Supabase: tài khoản tự đăng ký trên web. Mời học viên bằng mã lớp.'); },
    async changePassword(id, password) {
      const me = this.getUser();
      if (!me || me.id !== id) throw new Error('Chỉ được đổi mật khẩu của chính mình.');
      const { error } = await sb.auth.updateUser({ password });
      if (error) throw new Error(error.message);
      return true;
    },
    deleteUser() { throw new Error('Chế độ Supabase: không xóa tài khoản từ admin.'); },

    async _myCenterIds() {
      const { data, error } = await sb.from('centers').select('id');
      if (error) throw new Error(error.message);
      return (data || []).map((c) => c.id);
    },
    async _myCenterId() {
      const ids = await this._myCenterIds();
      return ids[0] || null;
    },
  };

  /* ════════════════════════════════════════════
     STORE — nội dung + lớp học + giao bài
     ════════════════════════════════════════════ */
  var Store = {
    MODE: 'supabase',
    data: null,
    online: false,
    currentLessonId: null,
    classes: [],       // lớp của tôi (kèm enrollments + profiles)
    assignments: [],   // bài đã giao (kèm classes/lessons/submissions)

    async init() {
      const { data, error } = await sb.from('lessons')
        .select('*, lesson_vocab(*), lesson_exercises(*)')
        .order('num', { ascending: true })
        .order('n', { referencedTable: 'lesson_vocab', ascending: true })
        .order('position', { referencedTable: 'lesson_exercises', ascending: true });
      if (error) {
        console.warn('[Store] Lỗi load Supabase:', error.message);
        this.data = { lessons: [], vocab: [], warmup: [], dialogs: [], fill: [], sort: [], match: [], mc: [], convo: [], grammar: [] };
        this.online = false;
        return this.data;
      }
      const d = {
        lessons: [], vocab: [],
        warmup: [], dialogs: [], fill: [], sort: [], match: [], mc: [], convo: [], grammar: [],
      };
      (data || []).forEach((r) => {
        d.lessons.push(...rowsToCacheLessons([r]));
        (r.lesson_vocab || []).forEach((v) => d.vocab.push(vocabRowToItem(v)));
        (r.lesson_exercises || []).forEach((ex) => {
          const key = Object.keys(KIND_OF).find((k) => KIND_OF[k] === ex.kind);
          if (!key || !ex.payload) return;
          d[key].push(Object.assign({ id: ex.id, n: (ex.position || 0) + 1, lessonId: r.id }, ex.payload));
        });
      });
      this.data = d;
      this.online = true;
      if (d.lessons.length) this.currentLessonId = d.lessons[0].id;
      console.info('[Store] Đã load từ Supabase:', SUPA_URL_LOG);
      return this.data;
    },

    /** Load lớp học + giao bài (gọi sau init). */
    async loadTeaching() {
      try {
        const [cls, asg] = await Promise.all([
          sb.from('classes')
            .select('*, enrollments(student_id, joined_at, profiles(id, full_name, email))')
            .order('created_at', { ascending: true }),
          sb.from('assignments')
            .select('*, classes(name, code), lessons(num, title_zh), submissions(student_id, status, score, submitted_at, profiles(id, full_name))')
            .order('created_at', { ascending: false }),
        ]);
        if (cls.error) throw cls.error;
        if (asg.error) throw asg.error;
        this.classes = cls.data || [];
        this.assignments = asg.data || [];
      } catch (e) {
        console.warn('[Store] Lỗi load lớp/giao bài:', e.message);
        this.classes = this.classes || [];
        this.assignments = this.assignments || [];
      }
    },

    async refresh() {
      // Nguón nhỏ — load lại toàn bộ cho đơn giản, đúng bằng một query embed
      await this.init();
      if (window.onStoreChange) window.onStoreChange();
    },

    /* ─── Read (giữ nguyên semantics cũ) ─── */
    list(key, lessonId) {
      const arr = this.data[key] || [];
      const lid = (lessonId === undefined) ? this.currentLessonId : lessonId;
      if (key === 'lessons' || lid === null || lid === undefined) return arr;
      if (!LESSON_LINKED.includes(key)) return arr;
      return arr.filter((x) => String(x.lessonId) === String(lid));
    },
    get(key, id) { return (this.data[key] || []).find((x) => String(x.n || x.id) === String(id)); },

    listLessons() { return this.data.lessons || []; },
    getLesson(id) { return (this.data.lessons || []).find((l) => String(l.id) === String(id)); },
    currentLesson() { return this.getLesson(this.currentLessonId) || {}; },
    setCurrentLesson(id) { this.currentLessonId = id; },

    /* ─── Lessons CRUD ─── */
    async addLesson(lesson) {
      const centerId = await Auth._myCenterId();
      if (!centerId) throw new Error('Không tìm thấy workspace cá nhân. Hãy đăng xuất và đăng nhập lại.');
      let num = lesson.num;
      if (num == null && lesson.badge) { const m = String(lesson.badge).match(/(\d+)/); num = m ? Number(m[1]) : null; }
      if (num == null) num = (this.data.lessons || []).reduce((m, l) => Math.max(m, Number(l.num) || 0), 0) + 1;
      const me = Auth.getUser();
      const row = {
        owner_id: me ? me.id : null,
        center_id: centerId,
        num,
        title_zh: lesson.zh || '',
        title_py: lesson.py || '',
        title_vn: lesson.vn || '',
        chips: Array.isArray(lesson.chips) ? lesson.chips : [],
        hsk_level: Number(lesson.hsk_level != null ? lesson.hsk_level : lesson.hsk) || 1,
        status: lesson.status || 'draft',
        visibility: lesson.visibility || 'private',
      };
      const { data, error } = await sb.from('lessons').insert(row).select().single();
      if (error) throw new Error(error.message);
      this.data.lessons.push(...rowsToCacheLessons([data]));
      this.data.lessons.sort((a, b) => (Number(a.num) || 0) - (Number(b.num) || 0));
      return this.data.lessons.find((l) => String(l.id) === String(data.id));
    },

    async updateLesson(id, patch) {
      const db = {};
      if (patch.zh !== undefined) db.title_zh = patch.zh;
      if (patch.py !== undefined) db.title_py = patch.py;
      if (patch.vn !== undefined) db.title_vn = patch.vn;
      if (patch.chips !== undefined) db.chips = patch.chips;
      if (patch.status !== undefined) db.status = patch.status;
      if (patch.visibility !== undefined) db.visibility = patch.visibility;
      if (patch.hsk_level !== undefined || patch.hsk !== undefined) {
        db.hsk_level = Number(patch.hsk_level != null ? patch.hsk_level : patch.hsk) || 1;
      }
      if (patch.badge !== undefined || patch.num !== undefined) {
        const m = patch.num != null ? Number(patch.num) : String(patch.badge || '').match(/(\d+)/);
        const num = patch.num != null ? patch.num : (m ? Number(m[1]) : undefined);
        if (num != null) db.num = num;
      }
      const { error } = await sb.from('lessons').update(db).eq('id', id);
      if (error) throw new Error(error.message);
      const i = this.data.lessons.findIndex((l) => String(l.id) === String(id));
      if (i !== -1) this.data.lessons[i] = Object.assign({}, this.data.lessons[i], patch, db.num !== undefined ? { num: db.num } : {});
      return i !== -1 ? this.data.lessons[i] : null;
    },

    async deleteLesson(id /* cascade do FK ON DELETE lo */) {
      const { error } = await sb.from('lessons').delete().eq('id', id);
      if (error) throw new Error(error.message);
      this.data.lessons = this.data.lessons.filter((l) => String(l.id) !== String(id));
      LESSON_LINKED.forEach((k) => {
        this.data[k] = (this.data[k] || []).filter((x) => String(x.lessonId) !== String(id));
      });
      return true;
    },

    /* ─── Content CRUD (vocab + 8 loại bài tập) ─── */
    _nextN(key) {
      const arr = this.list(key);
      return arr.reduce((m, x) => Math.max(m, Number(x.n) || 0), 0) + 1;
    },

    async add(key, item) {
      if (LESSON_LINKED.includes(key) && this.currentLessonId && !item.lessonId) {
        item.lessonId = this.currentLessonId;
      }
      const lessonId = item.lessonId;
      if (!lessonId) throw new Error('Chưa chọn bài học để thêm nội dung.');

      if (key === 'vocab') {
        const row = itemToVocabRow(item, lessonId, this._nextN('vocab'));
        const { data, error } = await sb.from('lesson_vocab').insert(row).select().single();
        if (error) throw new Error(error.message);
        const cached = vocabRowToItem(data);
        this.data.vocab.push(cached);
        if (window.onStoreChange) window.onStoreChange();
        return cached;
      }

      const kind = KIND_OF[key];
      if (!kind) throw new Error('Loại nội dung không rõ: ' + key);
      const position = this.list(key).length; // cache của kind này đã lọc theo bài
      const { data, error } = await sb.from('lesson_exercises')
        .insert({ lesson_id: lessonId, kind, position, payload: payloadOf(item) })
        .select().single();
      if (error) throw new Error(error.message);
      const cached = Object.assign({ id: data.id, n: (data.position || 0) + 1, lessonId }, data.payload || {});
      this.data[key].push(cached);
      if (window.onStoreChange) window.onStoreChange();
      return cached;
    },

    async update(key, id, patch) {
      const arr = this.data[key] || [];
      const i = arr.findIndex((x) => String(x.n || x.id) === String(id));
      if (i === -1) return null;
      const target = arr[i];
      if (key === 'vocab') {
        const row = itemToVocabRow(Object.assign({}, target, patch), target.lessonId, target.n);
        const { error } = await sb.from('lesson_vocab').update(row).eq('id', target.id);
        if (error) throw new Error(error.message);
      } else {
        const { error } = await sb.from('lesson_exercises')
          .update({ payload: payloadOf(Object.assign({}, target, patch)) })
          .eq('id', target.id);
        if (error) throw new Error(error.message);
      }
      arr[i] = Object.assign({}, target, patch);
      if (window.onStoreChange) window.onStoreChange();
      return arr[i];
    },

    async remove(key, id) {
      const arr = this.data[key] || [];
      const target = arr.find((x) => String(x.n || x.id) === String(id));
      if (!target || !target.id) return true;
      const table = key === 'vocab' ? 'lesson_vocab' : 'lesson_exercises';
      const { error } = await sb.from(table).delete().eq('id', target.id);
      if (error) throw new Error(error.message);
      const i = arr.indexOf(target);
      if (i !== -1) arr.splice(i, 1);
      if (window.onStoreChange) window.onStoreChange();
      return true;
    },

    /* ─── Import data.js cũ vào Supabase ─── */
    setAll(key, items) { this.data[key] = items; },
    async reset() { throw new Error('Chế độ Supabase: không reset dữ liệu từ admin.'); },

    /**
     * Import toàn bộ dữ liệu (shape data.js / _export/all) vào Supabase.
     * lessons[] được tạo bài mới (giữ num/zh/py/vn/chips/hsk) rồi mọi item
     * nội dung được remap lessonId cũ → lesson mới. Item có lessonId cũ
     * không nằm trong lessons[] → gom vào một bài "(Đã nhập)" theo từng id cũ.
     * Trả về { lessons, counts theo key }.
     */
    async importAll(data) {
      data = data || {};
      const map = new Map();      // lessonId cũ (có trong lessons[]) → lesson mới
      const fallback = new Map(); // lessonId cũ lạ → bài gom tạm
      const ensureBucket = async (oldId) => {
        const k = String(oldId || '');
        if (map.has(k)) return map.get(k);
        if (fallback.has(k)) return fallback.get(k);
        const created = await this.addLesson({ zh: '(Đã nhập)', py: '', vn: '', chips: [] });
        if (k) fallback.set(k, created.id);
        return created.id;
      };

      // 1) lessons
      const lessonsIn = Array.isArray(data.lessons) ? data.lessons : [];
      for (const l of lessonsIn) {
        const num = l.num != null ? Number(l.num)
          : (l.badge ? ((String(l.badge).match(/(\d+)/) || [])[1] != null
            ? Number(String(l.badge).match(/(\d+)/)[1]) : undefined) : undefined);
        const created = await this.addLesson({
          num,
          zh: l.zh || '', py: l.py || '', vn: l.vn || '',
          chips: Array.isArray(l.chips) ? l.chips : [],
          status: l.status, visibility: l.visibility,
          hsk_level: l.hsk_level != null ? l.hsk_level : l.hsk,
        });
        map.set(String(l.id), created.id);
      }

      // 2) nội dung — set currentLessonId theo bài đích để n/position tự tính đúng
      const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const counts = {};
      for (const key of LESSON_LINKED) {
        const arr = Array.isArray(data[key]) ? data[key] : [];
        for (const item of arr) {
          const oldLid = String(item.lessonId || '');
          let lid;
          if (map.has(oldLid)) lid = map.get(oldLid);
          else if (UUID_RE.test(oldLid)) lid = oldLid; // lesson đã có sẵn trên Supabase
          else lid = await ensureBucket(oldLid);
          this.currentLessonId = lid;
          await this.add(key, Object.assign({}, item, { lessonId: lid }));
          counts[key] = (counts[key] || 0) + 1;
        }
      }
      return { lessons: map.size + fallback.size, counts };
    },

    exportJs() {
      const fmt = (arr) => JSON.stringify(arr, null, 2);
      const d = this.data;
      return `/* Tự sinh từ HSK Admin · ${new Date().toLocaleString('vi-VN')} */
const lessonsData = ${fmt(d.lessons || [])};

const vocabData = ${fmt(d.vocab)};

const wuData = ${fmt(d.warmup)};

const dialogData = ${fmt(d.dialogs)};

const fillData = ${fmt(d.fill)};

const sortData = ${fmt(d.sort)};

const matchData = ${fmt(d.match)};

const mcData = ${fmt(d.mc)};

const convoData = ${fmt(d.convo)};

const grammarData = ${fmt(d.grammar || [])};
`;
    },

    getExportUrl() { return API_BASE + '/api/_export/data.js'; },

    async checkHealth() {
      try {
        const { error } = await sb.from('lessons').select('id').limit(1);
        this.online = !error;
        return this.online;
      } catch (_) {
        this.online = false;
        return false;
      }
    },

    /* ════════════════════════════════════════════
       LỚP HỌC + GIAO BÀI (mới — chỉ có ở Supabase)
       ════════════════════════════════════════════ */
    async addClass(name) {
      const centerId = await Auth._myCenterId();
      if (!centerId) throw new Error('Không tìm thấy workspace cá nhân.');
      const me = Auth.getUser();
      const { data, error } = await sb.from('classes')
        .insert({ teacher_id: me ? me.id : null, center_id: centerId, name })
        .select('*, enrollments(joined_at, profiles(id, full_name, email))')
        .single();
      if (error) throw new Error(error.message);
      this.classes.push(data);
      if (window.onStoreChange) window.onStoreChange();
      return data;
    },

    async deleteClass(id) {
      const { error } = await sb.from('classes').delete().eq('id', id);
      if (error) throw new Error(error.message);
      this.classes = this.classes.filter((c) => String(c.id) !== String(id));
      this.assignments = this.assignments.filter((a) => String(a.class_id) !== String(id));
      if (window.onStoreChange) window.onStoreChange();
      return true;
    },

    async removeStudent(classId, studentId) {
      const { error } = await sb.from('enrollments')
        .delete()
        .eq('class_id', classId)
        .eq('student_id', studentId);
      if (error) throw new Error(error.message);
      const c = this.classes.find((x) => String(x.id) === String(classId));
      if (c) c.enrollments = (c.enrollments || []).filter((e) => e.student_id !== studentId);
      if (window.onStoreChange) window.onStoreChange();
      return true;
    },

    async addAssignment(classId, lessonId, dueAt) {
      const me = Auth.getUser();
      const { data, error } = await sb.from('assignments')
        .insert({
          class_id: classId,
          lesson_id: lessonId,
          teacher_id: me ? me.id : null,
          due_at: dueAt ? new Date(dueAt).toISOString() : null,
        })
        .select('*, classes(name, code), lessons(num, title_zh), submissions(status, score, submitted_at, profiles(id, full_name))')
        .single();
      if (error) throw new Error(error.message);
      this.assignments.unshift(data);
      if (window.onStoreChange) window.onStoreChange();
      return data;
    },

    async deleteAssignment(id) {
      const { error } = await sb.from('assignments').delete().eq('id', id);
      if (error) throw new Error(error.message);
      this.assignments = this.assignments.filter((a) => String(a.id) !== String(id));
      if (window.onStoreChange) window.onStoreChange();
      return true;
    },

    async setScore(assignmentId, studentId, score) {
      const { error } = await sb.from('submissions')
        .update({ score: score === '' || score == null ? null : Number(score) })
        .eq('assignment_id', assignmentId)
        .eq('student_id', studentId);
      if (error) throw new Error(error.message);
      const a = this.assignments.find((x) => String(x.id) === String(assignmentId));
      if (a) {
        const s = (a.submissions || []).find((s) => s.student_id === studentId);
        if (s) s.score = score === '' || score == null ? null : Number(score);
      }
      if (window.onStoreChange) window.onStoreChange();
      return true;
    },
  };

  // Thay thế Auth + Store của storage.js
  window.Auth = Auth;
  window.Store = Store;
})();
