const STORAGE_KEY = "examflow_offline_db_v1";

const isOfflineMode = () => Boolean(window.__EXAMFLOW_OFFLINE__) || location.protocol === "file:";

const state = {
  view: "dashboard",
  overview: null,
  subjectId: null,
  chapters: [],
  practiceQuestions: [],
  practiceIndex: 0,
  revealedSteps: 0,
  showAnswer: false,
  selectedChoices: new Set(),
  gradedResult: null,
  mistakeMode: "mistakes",
  flashcards: [],
  fcIndex: 0,
  fcFlipped: false,
  importFormat: "json",
  locateResult: null,
  showLocateCandidates: false,
  mock: {
    questions: [],
    ratings: {},
    timerId: null,
    secondsLeft: 0,
  },
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatTextWithMath(text) {
  return esc(text).replace(/\n/g, "<br>");
}

function renderMath(el) {
  if (!el || typeof window.renderMathInElement !== "function") return;
  try {
    window.renderMathInElement(el, {
      delimiters: [
        { left: "$$", right: "$$", display: true },
        { left: "$", right: "$", display: false },
        { left: "\\(", right: "\\)", display: false },
        { left: "\\[", right: "\\]", display: true },
      ],
      throwOnError: false,
    });
  } catch {
    // 忽略单个公式渲染异常
  }
}

function showToast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => (el.hidden = true), 2600);
}

/* ---------------- 离线 localStorage 数据引擎（手机/平板免服务器） ---------------- */
function nowIso() {
  return new Date().toISOString().slice(0, 19) + "Z";
}

function daysUntil(dateStr) {
  if (!dateStr) return null;
  const target = new Date(dateStr.slice(0, 10) + "T00:00:00");
  if (Number.isNaN(target.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((target - today) / 86400000);
}

function computeNextSRS(prev, rating) {
  const cur = new Date();
  let reps = prev?.reps || 0;
  let lapses = prev?.lapses || 0;
  let ease = prev?.ease ?? 2.5;
  let interval = prev?.interval_days || 0;
  let isMistake = prev?.is_mistake ? 1 : 0;

  if (rating === "again") {
    reps = 0;
    lapses += 1;
    ease = Math.max(1.3, Number((ease - 0.2).toFixed(2)));
    interval = 0;
    cur.setMinutes(cur.getMinutes() + 10);
    isMistake = 1;
  } else if (rating === "hard") {
    reps = Math.max(1, reps);
    ease = Math.max(1.3, Number((ease - 0.1).toFixed(2)));
    interval = interval < 1 ? 1 : Math.min(30, Number((interval * 1.2).toFixed(1)));
    cur.setDate(cur.getDate() + interval);
  } else {
    reps += 1;
    ease = Math.min(3.2, Number((ease + 0.05).toFixed(2)));
    if (reps === 1) interval = 1;
    else if (reps === 2) interval = 3;
    else interval = Math.min(60, Number((Math.max(interval, 3) * ease).toFixed(1)));
    cur.setDate(cur.getDate() + interval);
    if (reps >= 2) isMistake = 0;
  }

  return {
    reps,
    lapses,
    ease,
    interval_days: interval,
    due_at: cur.toISOString().slice(0, 19) + "Z",
    last_rating: rating,
    is_mistake: Boolean(isMistake),
    note: prev?.note || "",
  };
}

function loadOfflineDB() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw) {
    try {
      return JSON.parse(raw);
    } catch {
      // 重建
    }
  }
  const db = {
    nextId: 1000,
    subjects: [],
    chapters: [],
    questions: [],
    flashcards: [],
    logs: [],
  };
  if (window.__EXAMFLOW_SEED__) {
    mergePayloadOffline(db, window.__EXAMFLOW_SEED__);
  }
  saveOfflineDB(db);
  return db;
}

function saveOfflineDB(db) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
}

function mergePayloadOffline(db, payload) {
  const subInfo = payload.subject || {};
  const subName = String(subInfo.name || payload.subject_name || "").trim();
  if (!subName) throw new Error("缺少科目名称（subject.name）");

  let sub = db.subjects.find((s) => s.name === subName);
  if (!sub) {
    sub = {
      id: db.nextId++,
      name: subName,
      code: subInfo.code || "",
      color: subInfo.color || "#4f46e5",
      exam_date: subInfo.exam_date || "",
      description: subInfo.description || "",
    };
    db.subjects.push(sub);
  } else if (subInfo.exam_date && !sub.exam_date) {
    sub.exam_date = subInfo.exam_date;
  }

  const getChapterId = (title) => {
    const clean = String(title || "综合练习").trim();
    let ch = db.chapters.find((c) => c.subject_id === sub.id && c.title === clean);
    if (!ch) {
      ch = {
        id: db.nextId++,
        subject_id: sub.id,
        title: clean,
        sort_order: db.chapters.filter((c) => c.subject_id === sub.id).length + 1,
      };
      db.chapters.push(ch);
    }
    return ch.id;
  };

  (payload.chapters || []).forEach((t) => getChapterId(t));

  let qa = 0, qu = 0, fa = 0;
  for (const q of payload.questions || []) {
    const stem = String(q.stem_md || q.stem || "").trim();
    if (!stem) continue;
    const chId = getChapterId(q.chapter || "综合练习");
    const extKey = q.external_key || `q-${stem.slice(0, 24)}`;
    const existing = db.questions.find((x) => x.subject_id === sub.id && x.external_key === extKey);
    const base = {
      chapter_id: chId,
      q_type: q.q_type || q.type || "解答题",
      difficulty: q.difficulty || 2,
      stem_md: stem,
      options: q.options || [],
      answer_md: q.answer_md || q.answer || "",
      steps: Array.isArray(q.steps) ? q.steps : [],
      tags: Array.isArray(q.tags) ? q.tags : [],
      source: q.source || "",
    };
    if (existing) {
      Object.assign(existing, base);
      qu += 1;
    } else {
      db.questions.push({
        id: db.nextId++,
        subject_id: sub.id,
        external_key: extKey,
        ...base,
        srs: { reps: 0, lapses: 0, ease: 2.5, interval_days: 0, due_at: "", last_rating: "", is_mistake: false, note: "" },
      });
      qa += 1;
    }
  }

  for (const fc of payload.flashcards || []) {
    const front = String(fc.front_md || fc.front || "").trim();
    const back = String(fc.back_md || fc.back || "").trim();
    if (!front || !back) continue;
    const chId = getChapterId(fc.chapter || "核心公式");
    const extKey = fc.external_key || `fc-${front.slice(0, 24)}`;
    const existing = db.flashcards.find((x) => x.subject_id === sub.id && x.external_key === extKey);
    if (existing) {
      Object.assign(existing, { chapter_id: chId, front_md: front, back_md: back, tips_md: fc.tips_md || "" });
    } else {
      db.flashcards.push({
        id: db.nextId++,
        subject_id: sub.id,
        chapter_id: chId,
        external_key: extKey,
        front_md: front,
        back_md: back,
        tips_md: fc.tips_md || "",
        reps: 0,
        ease: 2.5,
        interval_days: 0,
        due_at: "",
        last_rating: "",
      });
      fa += 1;
    }
  }

  return { subject_id: sub.id, subject_name: sub.name, questions_added: qa, questions_updated: qu, flashcards_added: fa };
}

function parseMarkdownClient(text, subjectName) {
  let ch = "综合练习";
  const chapters = [];
  const questions = [];
  let cur = null;
  let mode = "stem";
  const flush = () => {
    if (cur && cur.stem_md.trim()) {
      cur.stem_md = cur.stem_md.trim();
      cur.answer_md = cur.answer_md.trim();
      questions.push(cur);
    }
    cur = null;
  };
  for (const raw of text.split(/\r?\n/)) {
    const s = raw.trim();
    if (s.startsWith("## ") && !s.startsWith("### ")) {
      flush();
      ch = s.slice(3).trim();
      if (!chapters.includes(ch)) chapters.push(ch);
      continue;
    }
    if (s.startsWith("### ")) {
      flush();
      const m = s.slice(4).trim().match(/^\[([^\]]+)\]\s*(.*)$/);
      cur = { chapter: ch, q_type: m ? m[1] : "解答题", difficulty: 2, stem_md: m ? m[2] + "\n" : s.slice(4) + "\n", answer_md: "", steps: [], options: [] };
      mode = "stem";
      continue;
    }
    if (!cur) continue;
    const am = s.match(/^(?:\*\*)?(?:答案|标准答案)(?:\*\*)?[：:]\s*(.*)$/);
    const sm = s.match(/^(?:\*\*)?(?:解析|步骤)(?:\*\*)?[：:]\s*(.*)$/);
    if (am) { mode = "answer"; if (am[1]) cur.answer_md += am[1] + "\n"; continue; }
    if (sm) { mode = "steps"; if (sm[1]) cur.steps.push(sm[1]); continue; }
    if (mode === "stem") cur.stem_md += raw + "\n";
    else if (mode === "answer" && s) cur.answer_md += s + "\n";
    else if (mode === "steps" && s) cur.steps.push(s.replace(/^[-*\d.、\s]+/, ""));
  }
  flush();
  return { subject: { name: subjectName }, chapters, questions, flashcards: [] };
}

function offlineApi(url, opts = {}) {
  const db = loadOfflineDB();
  const [path, qs] = url.split("?");
  const params = new URLSearchParams(qs || "");
  const method = (opts.method || "GET").toUpperCase();
  const body = opts.body ? JSON.parse(opts.body) : {};
  const now = nowIso();
  const today = now.slice(0, 10);

  if (method === "GET" && path === "/api/overview") {
    const subjectsOut = db.subjects.map((s) => {
      const qsList = db.questions.filter((q) => q.subject_id === s.id);
      const mastered = qsList.filter((q) => q.srs.reps >= 2 && !q.srs.is_mistake).length;
      const due = qsList.filter((q) => q.srs.due_at && q.srs.due_at <= now).length;
      const mistakes = qsList.filter((q) => q.srs.is_mistake).length;
      const fcCount = db.flashcards.filter((f) => f.subject_id === s.id).length;
      return {
        ...s,
        days_left: daysUntil(s.exam_date),
        total_questions: qsList.length,
        mastered_questions: mastered,
        due_questions: due,
        mistake_questions: mistakes,
        total_flashcards: fcCount,
        mastery_pct: qsList.length ? Number(((mastered / qsList.length) * 100).toFixed(1)) : 0,
      };
    });
    const reqSid = Number(params.get("subject_id")) || subjectsOut[0]?.id || null;
    const chStats = db.chapters
      .filter((c) => c.subject_id === reqSid)
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((c) => {
        const list = db.questions.filter((q) => q.chapter_id === c.id);
        const mastered = list.filter((q) => q.srs.reps >= 2 && !q.srs.is_mistake).length;
        return {
          id: c.id,
          title: c.title,
          total_questions: list.length,
          mastered_questions: mastered,
          mistake_questions: list.filter((q) => q.srs.is_mistake).length,
          due_questions: list.filter((q) => q.srs.due_at && q.srs.due_at <= now).length,
          mastery_pct: list.length ? Number(((mastered / list.length) * 100).toFixed(1)) : 0,
        };
      });
    const reviewedToday = db.logs.filter((l) => l.reviewed_at.startsWith(today)).length;
    const daySet = new Set(db.logs.map((l) => l.reviewed_at.slice(0, 10)));
    let streak = 0;
    const cursor = new Date();
    while (daySet.has(cursor.toISOString().slice(0, 10))) {
      streak += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
    return { subjects: subjectsOut, active_subject_id: reqSid, chapter_stats: chStats, reviewed_today: reviewedToday, streak_days: streak, lan_url: "" };
  }

  const mCh = path.match(/^\/api\/subjects\/(\d+)\/chapters$/);
  if (method === "GET" && mCh) {
    const sid = Number(mCh[1]);
    return { chapters: db.chapters.filter((c) => c.subject_id === sid).sort((a, b) => a.sort_order - b.sort_order) };
  }

  if (method === "GET" && path === "/api/questions") {
    let list = [...db.questions];
    const sid = Number(params.get("subject_id"));
    const cid = Number(params.get("chapter_id"));
    const qt = params.get("q_type");
    const mode = params.get("mode");
    const search = (params.get("q") || "").trim().toLowerCase();
    if (sid) list = list.filter((q) => q.subject_id === sid);
    if (cid) list = list.filter((q) => q.chapter_id === cid);
    if (qt) list = list.filter((q) => q.q_type === qt);
    if (mode === "mistakes") list = list.filter((q) => q.srs.is_mistake);
    if (mode === "due") list = list.filter((q) => q.srs.due_at && q.srs.due_at <= now);
    if (mode === "unseen") list = list.filter((q) => !q.srs.last_rating);
    if (search) list = list.filter((q) => (q.stem_md + q.answer_md + (q.tags || []).join(" ")).toLowerCase().includes(search));
    const chMap = new Map(db.chapters.map((c) => [c.id, c.title]));
    return { questions: list.map((q) => ({ ...q, chapter_title: chMap.get(q.chapter_id) || "综合练习" })) };
  }

  const mRev = path.match(/^\/api\/questions\/(\d+)\/review$/);
  if (method === "POST" && mRev) {
    const q = db.questions.find((x) => x.id === Number(mRev[1]));
    if (!q) throw new Error("题目不存在");
    const next = computeNextSRS(q.srs, body.rating);
    next.note = body.note !== undefined ? body.note : q.srs.note;
    q.srs = next;
    db.logs.push({ subject_id: q.subject_id, question_id: q.id, rating: body.rating, mode: body.mode || "practice", reviewed_at: now });
    saveOfflineDB(db);
    return { ok: true, question_id: q.id, srs: next };
  }

  const mNote = path.match(/^\/api\/questions\/(\d+)\/note$/);
  if (method === "POST" && mNote) {
    const q = db.questions.find((x) => x.id === Number(mNote[1]));
    if (!q) throw new Error("题目不存在");
    if (body.note !== undefined) q.srs.note = body.note;
    if (body.is_mistake !== undefined) q.srs.is_mistake = Boolean(body.is_mistake);
    saveOfflineDB(db);
    return { ok: true, question_id: q.id, note: q.srs.note };
  }

  if (method === "GET" && path === "/api/flashcards") {
    let list = [...db.flashcards];
    const sid = Number(params.get("subject_id"));
    const cid = Number(params.get("chapter_id"));
    if (sid) list = list.filter((f) => f.subject_id === sid);
    if (cid) list = list.filter((f) => f.chapter_id === cid);
    const chMap = new Map(db.chapters.map((c) => [c.id, c.title]));
    return { flashcards: list.map((f) => ({ ...f, chapter_title: chMap.get(f.chapter_id) || "核心公式" })) };
  }

  const mFc = path.match(/^\/api\/flashcards\/(\d+)\/review$/);
  if (method === "POST" && mFc) {
    const f = db.flashcards.find((x) => x.id === Number(mFc[1]));
    if (!f) throw new Error("卡片不存在");
    const next = computeNextSRS(f, body.rating);
    Object.assign(f, { reps: next.reps, ease: next.ease, interval_days: next.interval_days, due_at: next.due_at, last_rating: next.last_rating });
    db.logs.push({ subject_id: f.subject_id, flashcard_id: f.id, rating: body.rating, mode: "flashcard", reviewed_at: now });
    saveOfflineDB(db);
    return { ok: true, id: f.id, interval_days: next.interval_days, due_at: next.due_at };
  }

  if (method === "POST" && path === "/api/mock-exam") {
    const pool = db.questions.filter((q) => !body.subject_id || q.subject_id === Number(body.subject_id));
    const shuffled = [...pool].sort(() => Math.random() - 0.5).slice(0, Number(body.count) || 10);
    const chMap = new Map(db.chapters.map((c) => [c.id, c.title]));
    return { questions: shuffled.map((q) => ({ ...q, chapter_title: chMap.get(q.chapter_id) || "综合练习" })) };
  }

  const mUpdExam = path.match(/^\/api\/subjects\/(\d+)\/exam-date$/);
  if (method === "POST" && mUpdExam) {
    const sid = Number(mUpdExam[1]);
    const sub = db.subjects.find((s) => s.id === sid);
    if (!sub) throw new Error("科目不存在");
    sub.exam_date = String(body.exam_date || "").slice(0, 10);
    saveOfflineDB(db);
    return { ok: true, subject_id: sid, exam_date: sub.exam_date, days_left: daysUntil(sub.exam_date) };
  }

  const mReset = path.match(/^\/api\/subjects\/(\d+)\/reset-progress$/);
  if (method === "POST" && mReset) {
    const sid = Number(mReset[1]);
    db.questions.forEach((q) => {
      if (q.subject_id === sid) {
        q.srs = { reps: 0, lapses: 0, ease: 2.5, interval_days: 0, due_at: "", last_rating: "", is_mistake: false, note: "" };
      }
    });
    db.logs = db.logs.filter((l) => l.subject_id !== sid);
    saveOfflineDB(db);
    return { ok: true, subject_id: sid };
  }

  if (method === "POST" && path === "/api/subjects") {
    const name = String(body.name || "").trim();
    if (!name) throw new Error("科目名称不能为空");
    const sub = { id: db.nextId++, name, code: body.code || "", color: body.color || "#0ea5e9", exam_date: body.exam_date || "", description: "" };
    db.subjects.push(sub);
    saveOfflineDB(db);
    return sub;
  }

  if (method === "POST" && path === "/api/import") {
    const payload = body.format === "markdown"
      ? parseMarkdownClient(body.content || "", body.subject_name || "未命名科目")
      : (typeof body.payload === "string" ? JSON.parse(body.payload) : body.payload);
    const res = mergePayloadOffline(db, payload);
    saveOfflineDB(db);
    return { ok: true, ...res };
  }

  throw new Error(`离线模式暂不支持接口: ${path}`);
}

async function api(url, opts = {}) {
  if (isOfflineMode()) {
    return offlineApi(url, opts);
  }
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

/* ---------------- 双皮肤主题（星空紫蓝玻璃风 ↔ 清爽活力马卡龙风） ---------------- */
function applyTheme(theme) {
  const normalized = theme === "macaron" || theme === "light" ? "macaron" : "starry";
  document.documentElement.setAttribute("data-theme", normalized);
  localStorage.setItem("examflow_theme", normalized);
  const isStarry = normalized === "starry";
  $("#themeIcon").textContent = isStarry ? "🍬" : "🌌";
  $("#themeLabel").textContent = isStarry ? "切到马卡龙风" : "切到星空玻璃风";
  $("#mobileThemeToggle").textContent = isStarry ? "🍬" : "🌌";
  const hubDesc = $("#hubThemeDesc");
  if (hubDesc) hubDesc.textContent = isStarry ? "当前：星空紫蓝玻璃风" : "当前：清爽活力马卡龙风";
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute("data-theme") || "starry";
  const next = cur === "starry" ? "macaron" : "starry";
  applyTheme(next);
  showToast(next === "starry" ? "已切换为 🌌 星空紫蓝玻璃风" : "已切换为 🍬 清爽活力马卡龙风");
}

function switchView(view) {
  state.view = view;
  const navHighlight = ["scratchpad", "mock", "import"].includes(view) ? "more" : view;
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${view}`));
  $$(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === navHighlight));
  $$(".m-nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === navHighlight));

  if (view === "dashboard" || view === "more") loadOverview();
  if (view === "practice") loadPractice();
  if (view === "mistakes") loadMistakes();
  if (view === "flashcards") loadFlashcards();
  if (view === "settings") renderSettingsView();
  if (view === "scratchpad") mainPad?.resize();
  const mw = $("#mascotWidget");
  if (mw) mw.classList.toggle("dimmed", view === "scratchpad");
}

/* ---------------- 总览页 ---------------- */
async function loadOverview() {
  const qs = state.subjectId ? `?subject_id=${state.subjectId}` : "";
  const data = await api(`/api/overview${qs}`);
  state.overview = data;
  if (!state.subjectId && data.active_subject_id) {
    state.subjectId = data.active_subject_id;
  }

  const optionsHtml = data.subjects
    .map((s) => `<option value="${s.id}" ${s.id === state.subjectId ? "selected" : ""}>${esc(s.name)}</option>`)
    .join("");
  $("#subjectSelect").innerHTML = optionsHtml || `<option value="">暂无科目</option>`;
  $("#mobileSubjectSelect").innerHTML = optionsHtml || `<option value="">暂无科目</option>`;

  if (isOfflineMode()) {
    $("#modeSubtitle").textContent = "离线随身版（进度存本机）";
    $("#lanHint").textContent = "离线模式已开启：可随时导出进度备份，外出断网也能刷题。";
  } else if (data.lan_url) {
    $("#lanHint").textContent = `手机同 Wi-Fi 访问：${data.lan_url}`;
  }

  const active = data.subjects.find((s) => s.id === state.subjectId) || data.subjects[0];
  const badge = $("#badgeMistakes");
  if (active && active.mistake_questions > 0) {
    badge.textContent = String(active.mistake_questions);
    badge.hidden = false;
  } else {
    badge.hidden = true;
  }

  if (active) {
    const daysText = active.days_left === null ? "未设" : active.days_left >= 0 ? `${active.days_left}天` : "已考";
    const daysSub = active.days_left === null ? "点击右上设置考试日" : active.days_left >= 0 ? `距离 ${active.exam_date} 考试` : "已完成考试";
    $("#heroCard").innerHTML = `
      <div>
        <div class="hero-title">${esc(active.name)}</div>
        <div class="hero-countdown">${daysText}</div>
        <div class="hero-subtitle">${daysSub}</div>
      </div>
      <button class="hero-cta" id="heroPracticeBtn">继续刷题 →</button>
    `;
    $("#heroPracticeBtn").onclick = () => switchView("practice");
  }

  $("#statsGrid").innerHTML = active
    ? `
      <div class="stat-card s1">
        <div class="stat-top"><span class="stat-icon">🏅</span><div class="stat-value">${active.mastery_pct}%</div></div>
        <div class="stat-label">掌握度</div>
      </div>
      <div class="stat-card s2">
        <div class="stat-top"><span class="stat-icon">✏️</span><div class="stat-value">${data.reviewed_today}</div></div>
        <div class="stat-label">今日已刷</div>
      </div>
      <div class="stat-card s3">
        <div class="stat-top"><span class="stat-icon">⏰</span><div class="stat-value">${active.due_questions}</div></div>
        <div class="stat-label">今日待复习</div>
      </div>
      <div class="stat-card s4">
        <div class="stat-top"><span class="stat-icon">🔥</span><div class="stat-value">${data.streak_days}天</div></div>
        <div class="stat-label">连续打卡</div>
      </div>
    `
    : "";

  const chStats = data.chapter_stats || [];
  $("#chapterStats").innerHTML = chStats.length
    ? chStats
        .map(
          (ch) => `
        <div class="chapter-row" data-ch="${ch.id}">
          <div class="chapter-top">
            <span>${esc(ch.title)}</span>
            <span class="muted">${ch.mastered_questions}/${ch.total_questions} 题 · ${ch.mistake_questions ? `错题 ${ch.mistake_questions}` : `${ch.mastery_pct}%`}</span>
          </div>
          <div class="progress-bar"><div class="progress-fill" style="width:${ch.mastery_pct}%"></div></div>
        </div>
      `
        )
        .join("")
    : `<div class="empty-state">当前科目还没有章节与题目</div>`;

  $$(".chapter-row").forEach((el) => {
    el.onclick = () => {
      $("#practiceChapter").value = el.dataset.ch;
      switchView("practice");
    };
  });

  $("#subjectCards").innerHTML = data.subjects
    .map(
      (s) => `
      <div class="subject-card ${s.id === state.subjectId ? "active" : ""}" data-sid="${s.id}">
        <div style="font-weight:700;margin-bottom:4px;">
          <span class="subject-dot" style="background:${esc(s.color)}"></span>${esc(s.name)}
        </div>
        <div class="muted">${s.total_questions} 题 · ${s.total_flashcards} 张公式卡</div>
        <div class="muted">掌握 ${s.mastery_pct}% ${s.exam_date ? `· 考试 ${esc(s.exam_date)}` : ""}</div>
      </div>
    `
    )
    .join("");
  $$(".subject-card").forEach((el) => {
    el.onclick = () => {
      state.subjectId = Number(el.dataset.sid);
      loadChapters().then(() => loadOverview());
    };
  });

  if (state.subjectId && !state.chapters.length) await loadChapters();
}

async function loadChapters() {
  if (!state.subjectId) {
    state.chapters = [];
    return;
  }
  const data = await api(`/api/subjects/${state.subjectId}/chapters`);
  state.chapters = data.chapters || [];
  const opts = `<option value="">全部章节</option>` + state.chapters.map((c) => `<option value="${c.id}">${esc(c.title)}</option>`).join("");
  const prevP = $("#practiceChapter").value;
  const prevF = $("#fcChapter").value;
  $("#practiceChapter").innerHTML = opts;
  $("#fcChapter").innerHTML = opts;
  if (state.chapters.some((c) => String(c.id) === prevP)) $("#practiceChapter").value = prevP;
  if (state.chapters.some((c) => String(c.id) === prevF)) $("#fcChapter").value = prevF;
}

/* ---------------- 刷题页（自动判分 + 计算步骤 + 悬浮草稿板） ---------------- */
function resetQuestionUIState() {
  state.showAnswer = false;
  state.revealedSteps = 0;
  state.selectedChoices = new Set();
  state.gradedResult = null;
}

function optionKey(opt, idx, qType) {
  if (qType === "判断题") return idx === 0 ? "√" : "×";
  const m = String(opt).trim().match(/^([A-D])[.、\s]/i);
  return m ? m[1].toUpperCase() : String.fromCharCode(65 + idx);
}

async function loadPractice() {
  if (!state.subjectId) return;
  const params = new URLSearchParams({ subject_id: String(state.subjectId) });
  const ch = $("#practiceChapter").value;
  const qt = $("#practiceType").value;
  const mode = $("#practiceMode").value;
  const q = $("#practiceSearch").value.trim();
  if (ch) params.set("chapter_id", ch);
  if (qt) params.set("q_type", qt);
  if (mode && mode !== "all") params.set("mode", mode);
  if (q) params.set("q", q);

  const data = await api(`/api/questions?${params.toString()}`);
  const fetched = data.questions || [];
  state.practiceQuestions = getPrefs().shuffleDefault ? [...fetched].sort(() => Math.random() - 0.5) : fetched;
  if (state.practiceIndex >= state.practiceQuestions.length) state.practiceIndex = 0;
  resetQuestionUIState();
  renderPracticeCard();
}

function renderPracticeCard() {
  const host = $("#practiceArea");
  const list = state.practiceQuestions;
  if (!list.length) {
    host.innerHTML = `<div class="empty-state">当前筛选条件下没有题目，换个筛选条件或去「导入与备份」添加吧。</div>`;
    return;
  }
  const q = list[state.practiceIndex];
  const srs = q.srs || {};
  const diffText = q.difficulty === 1 ? "基础" : q.difficulty === 3 ? "拔高" : "重点";
  const isChoice = (q.options || []).length > 0;
  const isMulti = q.q_type === "多选题";
  const correctSet = new Set(
    q.q_type === "判断题"
      ? [q.answer_md.trim().slice(0, 1)]
      : q.answer_md.toUpperCase().replace(/[^A-D]/g, "").split("").filter(Boolean)
  );

  const stepsHtml = (q.steps || []).slice(0, state.showAnswer ? q.steps.length : state.revealedSteps);
  const hasMoreSteps = (q.steps || []).length > state.revealedSteps && !state.showAnswer;

  host.innerHTML = `
    <div class="question-card" id="activeQuestionCard">
      ${renderLocateBannerHtml(q)}
      <div class="q-meta">
        <div class="pill-row">
          <span class="pill pill-primary">${esc(q.chapter_title)}</span>
          <span class="pill">${esc(q.q_type)}</span>
          <span class="pill">${diffText}</span>
          ${srs.is_mistake ? `<span class="pill pill-danger">错题 ×${srs.lapses}</span>` : ""}
          ${srs.reps >= 2 && !srs.is_mistake ? `<span class="pill pill-ok">已掌握</span>` : ""}
        </div>
        <div style="display:flex;align-items:center;gap:10px;">
          <button class="btn btn-ghost btn-sm" id="btnOpenPad">✏️ 打草稿</button>
          <span class="muted">${state.practiceIndex + 1} / ${list.length}</span>
        </div>
      </div>

      <div class="q-stem">${formatTextWithMath(q.stem_md)}</div>

      ${
        state.gradedResult
          ? `<div class="grade-banner ${state.gradedResult.correct ? "ok" : "err"}">${state.gradedResult.message}</div>`
          : ""
      }

      ${
        isChoice
          ? `<div class="q-options">
              ${q.options
                .map((opt, idx) => {
                  const key = optionKey(opt, idx, q.q_type);
                  const cls = ["q-option"];
                  if (state.selectedChoices.has(key)) cls.push("selected");
                  if (state.gradedResult) {
                    if (correctSet.has(key)) cls.push("correct");
                    else if (state.selectedChoices.has(key)) cls.push("wrong");
                  }
                  return `<button type="button" class="${cls.join(" ")}" data-opt-key="${esc(key)}">${formatTextWithMath(opt)}</button>`;
                })
                .join("")}
            </div>`
          : `<div class="search-locate-row" style="margin-bottom:14px;">
              <input type="text" id="fillBlankInput" placeholder="可在此输入你的答案再对照解析..." />
              <button class="btn btn-primary btn-sm" id="btnCheckBlank" type="button">比对答案</button>
            </div>`
      }

      <div class="btn-group">
        ${isMulti && !state.gradedResult ? `<button class="btn btn-primary btn-sm" id="btnSubmitMulti">提交多选答案</button>` : ""}
        ${hasMoreSteps ? `<button class="btn btn-ghost btn-sm" id="btnNextStep">提示下一步 (${state.revealedSteps}/${q.steps.length})</button>` : ""}
        <button class="btn btn-ghost btn-sm" id="btnToggleAns">${state.showAnswer ? "隐藏答案解析" : "直接看答案与计算步骤"}</button>
      </div>

      ${
        state.showAnswer || stepsHtml.length
          ? `
        <div class="solution-box">
          ${state.showAnswer && q.answer_md ? `<div class="answer-line">标准答案：${formatTextWithMath(q.answer_md)}</div>` : ""}
          ${stepsHtml.length ? `<div class="muted" style="margin-bottom:6px;font-weight:700;">计算步骤与解析：</div><ol class="steps-list">${stepsHtml.map((st) => `<li>${formatTextWithMath(st)}</li>`).join("")}</ol>` : ""}
        </div>
      `
          : ""
      }

      <div class="rating-bar">
        <button class="btn btn-danger" data-rate="again">😣 完全不会（入错题）</button>
        <button class="btn btn-warn" data-rate="hard">🤔 有点模糊（1天后）</button>
        <button class="btn btn-ok" data-rate="good">😎 已掌握（拉长间隔）</button>
      </div>

      <div class="note-box">
        <textarea id="qNoteInput" rows="2" placeholder="记录易错点或解题心得...">${esc(srs.note || "")}</textarea>
        <div style="margin-top:6px;display:flex;justify-content:flex-end;">
          <button class="btn btn-ghost btn-sm" id="btnSaveNote">保存笔记</button>
        </div>
      </div>

      <div class="practice-nav">
        <button class="btn btn-ghost btn-sm" id="btnPrevQ" ${state.practiceIndex === 0 ? "disabled" : ""}>← 上一题</button>
        <button class="btn btn-ghost btn-sm" id="btnNextQ" ${state.practiceIndex >= list.length - 1 ? "disabled" : ""}>下一题 →</button>
      </div>
    </div>
  `;

  renderMath($("#activeQuestionCard"));

  const btnToggleCand = $("#btnToggleLocateCand");
  if (btnToggleCand) {
    btnToggleCand.onclick = () => {
      state.showLocateCandidates = !state.showLocateCandidates;
      renderPracticeCard();
    };
  }
  const btnEditLoc = $("#btnEditLocateText");
  if (btnEditLoc) {
    btnEditLoc.onclick = () => openLocateModal(state.locateResult?.query || "");
  }
  const btnClearLoc = $("#btnClearLocate");
  if (btnClearLoc) {
    btnClearLoc.onclick = () => {
      state.locateResult = null;
      state.showLocateCandidates = false;
      renderPracticeCard();
    };
  }
  $$("[data-cand-qid]").forEach((btn) => {
    btn.onclick = () => {
      const targetId = Number(btn.dataset.candQid);
      const idx = state.practiceQuestions.findIndex((item) => item.id === targetId);
      if (idx >= 0) {
        state.practiceIndex = idx;
        state.showLocateCandidates = false;
        resetQuestionUIState();
        renderPracticeCard();
      }
    };
  });

  $("#btnOpenPad").onclick = () => {
    $("#padDrawer").hidden = false;
    drawerPad?.resize();
  };

  $$("[data-opt-key]").forEach((btn) => {
    btn.onclick = async () => {
      if (state.gradedResult) return;
      const key = btn.dataset.optKey;
      if (isMulti) {
        if (state.selectedChoices.has(key)) state.selectedChoices.delete(key);
        else state.selectedChoices.add(key);
        renderPracticeCard();
      } else {
        state.selectedChoices = new Set([key]);
        const isCorrect = correctSet.has(key);
        state.gradedResult = {
          correct: isCorrect,
          message: isCorrect ? `✅ 回答正确！答案是 ${q.answer_md}，下面查看完整计算步骤：` : `❌ 选错了（你选了 ${key}，正确答案是 ${q.answer_md}），已自动为你加入错题本！`,
        };
        state.showAnswer = true;
        if (!isCorrect) {
          const res = await api(`/api/questions/${q.id}/review`, {
            method: "POST",
            body: JSON.stringify({ rating: "again", mode: "practice" }),
          });
          q.srs = res.srs;
          mascotReact("cheer", "没关系～这道已收进错题本，看一眼下面步骤就会啦 ✨");
        } else {
          addMascotStar(1);
          spawnStarFx();
          mascotReact("happy", "太强啦！一次答对，星光 +1 🌟");
        }
        renderPracticeCard();
      }
    };
  });

  const btnMulti = $("#btnSubmitMulti");
  if (btnMulti) {
    btnMulti.onclick = async () => {
      if (!state.selectedChoices.size) {
        showToast("请至少勾选一个选项");
        return;
      }
      const picked = Array.from(state.selectedChoices).sort().join("");
      const expected = Array.from(correctSet).sort().join("");
      const isCorrect = picked === expected;
      state.gradedResult = {
        correct: isCorrect,
        message: isCorrect ? `✅ 全部选对！答案 ${expected}，下面是完整计算步骤：` : `❌ 你选了 ${picked}，正确答案是 ${expected}，已自动加入错题本！`,
      };
      state.showAnswer = true;
      if (!isCorrect) {
        const res = await api(`/api/questions/${q.id}/review`, {
          method: "POST",
          body: JSON.stringify({ rating: "again", mode: "practice" }),
        });
        q.srs = res.srs;
        mascotReact("cheer", "多选题差一点点，看看逐项辨析～下次稳拿！");
      } else {
        addMascotStar(2);
        spawnStarFx();
        mascotReact("happy", "全选对啦！星光 +2，彻底拿捏 🎉");
      }
      renderPracticeCard();
    };
  }

  const btnCheckBlank = $("#btnCheckBlank");
  if (btnCheckBlank) {
    btnCheckBlank.onclick = async () => {
      const userVal = $("#fillBlankInput").value;
      const smart = getPrefs().smartBlank;
      const norm = (v) => smart ? String(v || "").toLowerCase().replace(/\s+/g, "").replace(/[＋]/g, "+").replace(/[－—]/g, "-").replace(/[＝]/g, "=") : String(v || "").trim();
      const ok = norm(userVal) === norm(q.answer_md) && norm(userVal) !== "";
      state.gradedResult = {
        correct: ok,
        message: ok ? `✅ 答对了！标准答案：${q.answer_md}` : `❌ 不太一致（你填了「${userVal || "空"}」，标准答案：${q.answer_md}），快看下方步骤～`,
      };
      state.showAnswer = true;
      if (ok) {
        addMascotStar(1);
        spawnStarFx();
        mascotReact("happy", "填空也答对啦！太稳了 🌟");
      } else {
        const res = await api(`/api/questions/${q.id}/review`, { method: "POST", body: JSON.stringify({ rating: "again", mode: "practice" }) });
        q.srs = res.srs;
        mascotReact("cheer", "没关系～已加入错题本，看一眼步骤吧");
      }
      renderPracticeCard();
    };
  }

  const btnStep = $("#btnNextStep");
  if (btnStep) {
    btnStep.onclick = () => {
      state.revealedSteps += 1;
      renderPracticeCard();
    };
  }
  $("#btnToggleAns").onclick = () => {
    state.showAnswer = !state.showAnswer;
    renderPracticeCard();
  };
  $("#btnPrevQ").onclick = () => {
    if (state.practiceIndex > 0) {
      state.practiceIndex -= 1;
      resetQuestionUIState();
      renderPracticeCard();
    }
  };
  $("#btnNextQ").onclick = () => {
    if (state.practiceIndex < list.length - 1) {
      state.practiceIndex += 1;
      resetQuestionUIState();
      renderPracticeCard();
    }
  };
  $("#btnSaveNote").onclick = async () => {
    const note = $("#qNoteInput").value;
    await api(`/api/questions/${q.id}/note`, { method: "POST", body: JSON.stringify({ note }) });
    q.srs.note = note;
    showToast("笔记已保存");
  };
  $$("[data-rate]").forEach((btn) => {
    btn.onclick = async () => {
      const rating = btn.dataset.rate;
      const note = $("#qNoteInput").value;
      const res = await api(`/api/questions/${q.id}/review`, {
        method: "POST",
        body: JSON.stringify({ rating, mode: "practice", note }),
      });
      q.srs = res.srs;
      const label = rating === "again" ? "已加入错题本，10分钟后可重刷" : rating === "hard" ? `已安排 ${res.srs.interval_days} 天后复习` : `掌握 +1，${res.srs.interval_days} 天后复习`;
      showToast(label);
      if (rating === "good") mascotReact("happy", "棒棒哒！掌握 +1，稳步上分 ✨");
      else if (rating === "again") mascotReact("cheer", "加油呀，错题本帮你记住啦～");
      if (state.practiceIndex < list.length - 1) {
        state.practiceIndex += 1;
        resetQuestionUIState();
      }
      renderPracticeCard();
    };
  });
}

/* ---------------- 错题本 ---------------- */
async function loadMistakes() {
  if (!state.subjectId) return;
  const data = await api(`/api/questions?subject_id=${state.subjectId}&mode=${state.mistakeMode}`);
  const list = data.questions || [];
  const host = $("#mistakesList");
  if (!list.length) {
    host.innerHTML = `<div class="empty-state">${state.mistakeMode === "mistakes" ? "太棒了！目前没有活跃错题 🎉" : "当前没有到期需要复习的题目 🎉"}</div>`;
    return;
  }
  host.innerHTML = list
    .map(
      (q) => `
      <div class="question-card">
        <div class="q-meta">
          <div class="pill-row">
            <span class="pill pill-primary">${esc(q.chapter_title)}</span>
            <span class="pill">${esc(q.q_type)}</span>
            ${q.srs.is_mistake ? `<span class="pill pill-danger">错 ${q.srs.lapses} 次</span>` : ""}
          </div>
          <span class="muted">${q.srs.due_at ? `复习：${q.srs.due_at.replace("T", " ").slice(0, 16)}` : ""}</span>
        </div>
        <div class="q-stem">${formatTextWithMath(q.stem_md)}</div>
        ${q.srs.note ? `<div class="fc-tip" style="margin-bottom:10px;">笔记：${esc(q.srs.note)}</div>` : ""}
        <div class="btn-group">
          <button class="btn btn-primary btn-sm" data-drill="${q.id}">去重刷</button>
          <button class="btn btn-ok btn-sm" data-resolve="${q.id}">标为已掌握</button>
        </div>
      </div>
    `
    )
    .join("");
  renderMath(host);

  $$("[data-drill]").forEach((btn) => {
    btn.onclick = () => {
      $("#practiceMode").value = state.mistakeMode;
      switchView("practice");
    };
  });
  $$("[data-resolve]").forEach((btn) => {
    btn.onclick = async () => {
      const id = Number(btn.dataset.resolve);
      await api(`/api/questions/${id}/note`, { method: "POST", body: JSON.stringify({ is_mistake: false }) });
      showToast("已移出错题本");
      loadMistakes();
    };
  });
}

/* ---------------- 公式速查卡 ---------------- */
async function loadFlashcards() {
  if (!state.subjectId) return;
  const ch = $("#fcChapter").value;
  const qs = ch ? `?subject_id=${state.subjectId}&chapter_id=${ch}` : `?subject_id=${state.subjectId}`;
  const data = await api(`/api/flashcards${qs}`);
  state.flashcards = data.flashcards || [];
  if (state.fcIndex >= state.flashcards.length) state.fcIndex = 0;
  state.fcFlipped = false;
  renderFlashcard();
}

function renderFlashcard() {
  const host = $("#flashcardStage");
  const list = state.flashcards;
  if (!list.length) {
    $("#fcProgress").textContent = "0 / 0";
    host.innerHTML = `<div class="empty-state">当前科目还没有公式卡片</div>`;
    return;
  }
  const fc = list[state.fcIndex];
  $("#fcProgress").textContent = `第 ${state.fcIndex + 1} / ${list.length} 张 · 点击卡片翻转`;
  host.innerHTML = `
    <div class="flashcard-wrap">
      <div class="flashcard ${state.fcFlipped ? "flipped" : ""}" id="fcElement">
        <div class="fc-face">
          <div class="fc-label">${esc(fc.chapter_title)} · 正面</div>
          <div class="fc-body">${formatTextWithMath(fc.front_md)}</div>
          <div class="muted">点击翻转查看公式与要点</div>
        </div>
        <div class="fc-face fc-back">
          <div class="fc-label">答案 / 核心公式</div>
          <div class="fc-body">${formatTextWithMath(fc.back_md)}</div>
          ${fc.tips_md ? `<div class="fc-tip">💡 ${formatTextWithMath(fc.tips_md)}</div>` : ""}
        </div>
      </div>
    </div>
    <div class="fc-controls">
      <div class="rating-bar">
        <button class="btn btn-danger" data-fc-rate="again">再看一次</button>
        <button class="btn btn-warn" data-fc-rate="hard">有点模糊</button>
        <button class="btn btn-ok" data-fc-rate="good">已记住</button>
      </div>
      <div class="practice-nav">
        <button class="btn btn-ghost btn-sm" id="fcPrev">← 上一张</button>
        <button class="btn btn-ghost btn-sm" id="fcNext">下一张 →</button>
      </div>
    </div>
  `;
  renderMath(host);
  $("#fcElement").onclick = () => {
    state.fcFlipped = !state.fcFlipped;
    $("#fcElement").classList.toggle("flipped", state.fcFlipped);
  };
  $("#fcPrev").onclick = () => {
    state.fcIndex = (state.fcIndex - 1 + list.length) % list.length;
    state.fcFlipped = false;
    renderFlashcard();
  };
  $("#fcNext").onclick = () => {
    state.fcIndex = (state.fcIndex + 1) % list.length;
    state.fcFlipped = false;
    renderFlashcard();
  };
  $$("[data-fc-rate]").forEach((btn) => {
    btn.onclick = async () => {
      const rating = btn.dataset.fcRate;
      await api(`/api/flashcards/${fc.id}/review`, { method: "POST", body: JSON.stringify({ rating }) });
      showToast(rating === "good" ? "太棒了！已拉长记忆间隔" : "已安排近期重复记忆");
      state.fcIndex = (state.fcIndex + 1) % list.length;
      state.fcFlipped = false;
      renderFlashcard();
    };
  });
}

/* ---------------- 模拟自测 ---------------- */
function stopMockTimer() {
  if (state.mock.timerId) {
    clearInterval(state.mock.timerId);
    state.mock.timerId = null;
  }
}

function fmtClock(sec) {
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
}

async function startMockExam() {
  const count = Number($("#mockCount").value) || 10;
  const mins = Number($("#mockMinutes").value) || 30;
  const data = await api("/api/mock-exam", {
    method: "POST",
    body: JSON.stringify({ subject_id: state.subjectId, count }),
  });
  if (!data.questions.length) {
    showToast("当前科目还没有可抽取的题目");
    return;
  }
  stopMockTimer();
  state.mock.questions = data.questions;
  state.mock.ratings = {};
  state.mock.secondsLeft = mins * 60;

  $("#mockSetup").hidden = true;
  $("#mockResult").hidden = true;
  const box = $("#mockActive");
  box.hidden = false;
  box.innerHTML = `
    <div class="timer-banner">
      <span>正在自测（共 ${data.questions.length} 题）</span>
      <div style="display:flex;align-items:center;gap:10px;">
        <button class="btn btn-ghost btn-sm" id="mockOpenPad">✏️ 草稿</button>
        <span id="mockClock">${fmtClock(state.mock.secondsLeft)}</span>
      </div>
    </div>
    <div class="card-stack">
      ${data.questions
        .map(
          (q, idx) => `
          <div class="question-card">
            <div class="q-meta">
              <div class="pill-row">
                <span class="pill pill-primary">第 ${idx + 1} 题</span>
                <span class="pill">${esc(q.chapter_title)}</span>
                <span class="pill">${esc(q.q_type)}</span>
              </div>
            </div>
            <div class="q-stem">${formatTextWithMath(q.stem_md)}</div>
            ${q.options?.length ? `<div class="q-options">${q.options.map((o) => `<div class="q-option" style="cursor:default;">${formatTextWithMath(o)}</div>`).join("")}</div>` : ""}
            <details>
              <summary style="cursor:pointer;color:var(--primary);font-weight:600;margin-bottom:8px;">展开参考答案与计算步骤</summary>
              <div class="solution-box">
                <div class="answer-line">答案：${formatTextWithMath(q.answer_md)}</div>
                <ol class="steps-list">${(q.steps || []).map((st) => `<li>${formatTextWithMath(st)}</li>`).join("")}</ol>
              </div>
            </details>
            <div class="btn-group" style="margin-top:12px;">
              <button class="btn btn-ok btn-sm" data-mock-mark="${q.id}:good">做对了</button>
              <button class="btn btn-warn btn-sm" data-mock-mark="${q.id}:hard">半对/模糊</button>
              <button class="btn btn-danger btn-sm" data-mock-mark="${q.id}:again">做错了</button>
            </div>
          </div>
        `
        )
        .join("")}
    </div>
    <div style="margin-top:18px;display:flex;gap:10px;justify-content:flex-end;">
      <button class="btn btn-ghost" id="btnCancelMock">放弃退出</button>
      <button class="btn btn-primary" id="btnSubmitMock">交卷并生成诊断</button>
    </div>
  `;
  renderMath(box);
  $("#mockOpenPad").onclick = () => { $("#padDrawer").hidden = false; drawerPad?.resize(); };

  state.mock.timerId = setInterval(() => {
    state.mock.secondsLeft = Math.max(0, state.mock.secondsLeft - 1);
    const clk = $("#mockClock");
    if (clk) clk.textContent = fmtClock(state.mock.secondsLeft);
    if (state.mock.secondsLeft === 0) submitMockExam();
  }, 1000);

  $$("[data-mock-mark]").forEach((btn) => {
    btn.onclick = () => {
      const [qid, rating] = btn.dataset.mockMark.split(":");
      state.mock.ratings[qid] = rating;
      btn.closest(".btn-group").querySelectorAll("button").forEach((b) => (b.style.outline = "none"));
      btn.style.outline = "2px solid var(--primary)";
    };
  });
  $("#btnCancelMock").onclick = () => {
    stopMockTimer();
    $("#mockActive").hidden = true;
    $("#mockSetup").hidden = false;
  };
  $("#btnSubmitMock").onclick = submitMockExam;
}

async function submitMockExam() {
  stopMockTimer();
  let good = 0, hard = 0, again = 0;
  const weakChapters = new Map();
  for (const q of state.mock.questions) {
    const rating = state.mock.ratings[String(q.id)] || "again";
    if (rating === "good") good += 1;
    else if (rating === "hard") hard += 1;
    else again += 1;
    if (rating !== "good") weakChapters.set(q.chapter_title, (weakChapters.get(q.chapter_title) || 0) + 1);
    await api(`/api/questions/${q.id}/review`, { method: "POST", body: JSON.stringify({ rating, mode: "mock" }) });
  }
  const score = Math.round(((good + hard * 0.5) / state.mock.questions.length) * 100);
  $("#mockActive").hidden = true;
  const resEl = $("#mockResult");
  resEl.hidden = false;
  resEl.innerHTML = `
    <div class="panel">
      <h2>自测完成！得分 ${score} 分</h2>
      <p class="muted">做对 ${good} 题 · 模糊 ${hard} 题 · 错题/未作答 ${again} 题（已自动加入错题本）</p>
      ${weakChapters.size ? `<div style="margin:14px 0;"><strong>建议重点复习：</strong> ${Array.from(weakChapters.entries()).map(([k, v]) => `${esc(k)}（${v}题）`).join("、")}</div>` : `<div style="margin:14px 0;color:var(--ok);font-weight:700;">全部答对，状态极佳！</div>`}
      <div class="btn-group">
        <button class="btn btn-primary" id="btnMockRetry">再来一套</button>
        <button class="btn btn-ghost" id="btnMockMistakes">去错题本复盘</button>
      </div>
    </div>
  `;
  $("#btnMockRetry").onclick = () => { resEl.hidden = true; $("#mockSetup").hidden = false; };
  $("#btnMockMistakes").onclick = () => switchView("mistakes");
}

/* ---------------- 手写草稿板（支持手指 / 触控笔 / 鼠标） ---------------- */
function createScratchpad(canvasEl) {
  if (!canvasEl) return null;
  const ctx = canvasEl.getContext("2d");
  let color = "#111827";
  let eraser = false;
  let drawing = false;
  const strokes = [];
  let currentStroke = null;

  function redraw() {
    const rect = canvasEl.getBoundingClientRect();
    ctx.clearRect(0, 0, rect.width, rect.height);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const st of strokes) {
      if (st.points.length < 2) continue;
      ctx.save();
      ctx.globalCompositeOperation = st.eraser ? "destination-out" : "source-over";
      ctx.strokeStyle = st.color;
      ctx.lineWidth = st.width;
      ctx.beginPath();
      ctx.moveTo(st.points[0].x, st.points[0].y);
      for (let i = 1; i < st.points.length; i++) {
        ctx.lineTo(st.points[i].x, st.points[i].y);
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  function resize() {
    const rect = canvasEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvasEl.width = Math.round(rect.width * dpr);
    canvasEl.height = Math.round(rect.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    redraw();
  }

  function getPoint(e) {
    const rect = canvasEl.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  canvasEl.addEventListener("pointerdown", (e) => {
    canvasEl.setPointerCapture(e.pointerId);
    drawing = true;
    const pt = getPoint(e);
    currentStroke = { color, eraser, width: eraser ? 20 : (getPrefs().penWidth || 2.6), points: [pt] };
    strokes.push(currentStroke);
  });

  canvasEl.addEventListener("pointermove", (e) => {
    if (!drawing || !currentStroke) return;
    currentStroke.points.push(getPoint(e));
    redraw();
  });

  const end = () => { drawing = false; currentStroke = null; };
  canvasEl.addEventListener("pointerup", end);
  canvasEl.addEventListener("pointercancel", end);

  window.addEventListener("resize", resize);
  return {
    resize,
    setColor: (c) => { color = c; eraser = false; },
    toggleEraser: () => { eraser = !eraser; return eraser; },
    undo: () => { strokes.pop(); redraw(); },
    clear: () => { strokes.length = 0; redraw(); },
  };
}

let mainPad = null;
let drawerPad = null;

function bindEvents() {
  $("#themeToggle").onclick = toggleTheme;
  $("#mobileThemeToggle").onclick = toggleTheme;
  const hubTheme = $("#hubThemeCard");
  if (hubTheme) hubTheme.onclick = toggleTheme;
  $("#mobilePadBtn").onclick = () => { $("#padDrawer").hidden = false; drawerPad?.resize(); };

  $$("[data-view]").forEach((btn) => { btn.onclick = () => switchView(btn.dataset.view); });
  $$("[data-goto]").forEach((btn) => { btn.onclick = () => switchView(btn.dataset.goto); });

  const onSubjectChange = async (val) => {
    state.subjectId = Number(val);
    state.practiceIndex = 0;
    state.fcIndex = 0;
    await loadChapters();
    switchView(state.view);
  };
  $("#subjectSelect").onchange = (e) => onSubjectChange(e.target.value);
  $("#mobileSubjectSelect").onchange = (e) => onSubjectChange(e.target.value);

  $("#btnStartDue").onclick = () => { $("#practiceMode").value = "due"; switchView("practice"); };

  ["#practiceChapter", "#practiceType", "#practiceMode"].forEach((id) => {
    $(id).onchange = () => { state.practiceIndex = 0; loadPractice(); };
  });
  $("#practiceSearch").oninput = () => {
    clearTimeout(bindEvents._st);
    bindEvents._st = setTimeout(loadPractice, 220);
  };

  $("#fcChapter").onchange = () => { state.fcIndex = 0; loadFlashcards(); };

  $$("#mistakeFilter .seg-btn").forEach((btn) => {
    btn.onclick = () => {
      $$("#mistakeFilter .seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.mistakeMode = btn.dataset.mode;
      loadMistakes();
    };
  });

  $("#btnStartMock").onclick = startMockExam;

  // 草稿板绑定
  mainPad = createScratchpad($("#mainScratchCanvas"));
  drawerPad = createScratchpad($("#drawerScratchCanvas"));
  let bgMode = 0;
  const bgClasses = ["paper-grid", "paper-lined", ""];
  const bgNames = ["网格纸", "横线纸", "空白纸"];

  $$("[data-color]").forEach((btn) => {
    btn.onclick = () => {
      $$("[data-color]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      mainPad.setColor(btn.dataset.color);
      $("#mainPadEraser").classList.remove("btn-primary");
    };
  });
  $("#mainPadEraser").onclick = (e) => {
    const on = mainPad.toggleEraser();
    e.target.classList.toggle("btn-primary", on);
  };
  $("#mainPadBg").onclick = (e) => {
    bgMode = (bgMode + 1) % 3;
    const stage = $("#mainCanvasStage");
    stage.classList.remove("paper-grid", "paper-lined");
    if (bgClasses[bgMode]) stage.classList.add(bgClasses[bgMode]);
    e.target.textContent = bgNames[bgMode];
  };
  $("#mainPadUndo").onclick = () => mainPad.undo();
  $("#mainPadClear").onclick = () => mainPad.clear();

  $$("[data-drawer-color]").forEach((btn) => {
    btn.onclick = () => {
      $$("[data-drawer-color]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      drawerPad.setColor(btn.dataset.drawerColor);
    };
  });
  $("#drawerEraser").onclick = () => drawerPad.toggleEraser();
  $("#drawerUndo").onclick = () => drawerPad.undo();
  $("#drawerClear").onclick = () => drawerPad.clear();
  $("#drawerClose").onclick = () => { $("#padDrawer").hidden = true; };

  // 导入 & 备份
  $$("#importFormatTabs .seg-btn").forEach((btn) => {
    btn.onclick = () => {
      $$("#importFormatTabs .seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.importFormat = btn.dataset.fmt;
      $("#mdMetaFields").hidden = state.importFormat !== "markdown";
    };
  });

  $("#importFileInput").onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    $("#importContent").value = await file.text();
    if (file.name.endsWith(".md")) $$("#importFormatTabs .seg-btn").find((b) => b.dataset.fmt === "markdown")?.click();
    else $$("#importFormatTabs .seg-btn").find((b) => b.dataset.fmt === "json")?.click();
  };

  async function exportBackupAction() {
    const payload = isOfflineMode() ? loadOfflineDB() : await api(`/api/overview`);
    const text = JSON.stringify(payload, null, 2);
    const filename = `examflow-backup-${new Date().toISOString().slice(0, 10)}.json`;
    if (window.ExamFlowNative && typeof window.ExamFlowNative.shareBackupJson === "function") {
      window.ExamFlowNative.shareBackupJson(filename, text);
      showToast("已调起系统保存 / 分享菜单");
      return;
    }
    const blob = new Blob([text], { type: "application/json;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast("备份文件已导出");
  }
  $("#btnExportBackup").onclick = exportBackupAction;
  const setExport = $("#setExportBtn");
  if (setExport) setExport.onclick = exportBackupAction;

  async function importBackupFromInput(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (isOfflineMode() && parsed.subjects && parsed.questions) {
        saveOfflineDB(parsed);
        showToast("已恢复离线进度与题库");
        await loadChapters();
        await loadOverview();
      } else {
        showToast("备份格式不匹配");
      }
    } catch {
      showToast("备份文件解析失败");
    }
    e.target.value = "";
  }
  $("#importBackupInput").onchange = importBackupFromInput;
  const setImport = $("#setImportBackupInput");
  if (setImport) setImport.onchange = importBackupFromInput;

  $("#createSubjectForm").onsubmit = async (e) => {
    e.preventDefault();
    const res = await api("/api/subjects", {
      method: "POST",
      body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())),
    });
    state.subjectId = res.id;
    e.target.reset();
    showToast(`科目「${res.name}」已创建`);
    await loadChapters();
    await loadOverview();
  };

  $("#importForm").onsubmit = async (e) => {
    e.preventDefault();
    const content = $("#importContent").value.trim();
    if (!content) {
      showToast("请先输入或上传题库内容");
      return;
    }
    const resEl = $("#importResult");
    try {
      const payload = state.importFormat === "json"
        ? { format: "json", payload: content }
        : { format: "markdown", subject_name: $("#importSubjectName").value.trim() || "未命名科目", content };
      const res = await api("/api/import", { method: "POST", body: JSON.stringify(payload) });
      resEl.hidden = false;
      resEl.textContent = `导入成功：${res.subject_name} 新增 ${res.questions_added} 题、更新 ${res.questions_updated} 题、新增 ${res.flashcards_added} 张公式卡`;
      state.subjectId = res.subject_id;
      await loadChapters();
      await loadOverview();
    } catch (err) {
      showToast(err.message);
    }
  };
}

async function init() {
  applyAllPrefs();
  if (!isOfflineMode() && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
  bindEvents();
  bindSettingsEvents();
  bindLocateEvents();
  initMascot();
  await loadOverview();
  await loadChapters();
  renderSettingsView();
}

/* ---------------- ⚙️ 统一偏好设置（本地持久化） ---------------- */
const PREFS_KEY = "examflow_settings_v1";
const DEFAULT_PREFS = {
  fontScale: "normal",
  padPaper: "paper-grid",
  penWidth: 2.6,
  mascotSize: 82,
  mascotSound: true,
  mascotStars: 0,
  customQuotes: ["考前稳住心态，基础题全拿就赢一半！"],
  shuffleDefault: false,
  smartBlank: true,
};

function getPrefs() {
  try {
    return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function savePrefs(patch) {
  const next = { ...getPrefs(), ...patch };
  localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  applyAllPrefs();
  return next;
}

function applyAllPrefs() {
  const p = getPrefs();
  applyTheme(localStorage.getItem("examflow_theme") || "starry");
  const sizeMap = { compact: "15px", normal: "17px", large: "20px" };
  document.documentElement.style.setProperty("--stem-size", sizeMap[p.fontScale] || "17px");
  document.documentElement.style.setProperty("--mascot-size", `${Number(p.mascotSize) || 82}px`);
  const stage = $("#mainCanvasStage");
  if (stage) {
    stage.classList.remove("paper-grid", "paper-lined");
    if (p.padPaper) stage.classList.add(p.padPaper);
  }
}

function getMascotLevel(stars) {
  const tiers = [
    [0, "Lv.1 星芽"], [10, "Lv.2 微光"], [25, "Lv.3 流星"], [50, "Lv.4 星环"], [90, "Lv.5 银河学霸"],
  ];
  let cur = tiers[0][1];
  for (const [min, name] of tiers) if (stars >= min) cur = name;
  return cur;
}

function addMascotStar(n = 1) {
  const p = getPrefs();
  savePrefs({ mascotStars: (p.mascotStars || 0) + n });
  const badge = $("#mascotLevelBadge");
  if (badge) {
    const s = getPrefs().mascotStars;
    badge.textContent = `${getMascotLevel(s)} · ${s} 星光`;
  }
}

function renderSettingsView() {
  const p = getPrefs();
  const theme = document.documentElement.getAttribute("data-theme") || "starry";
  $$("[data-set-theme]").forEach((b) => b.classList.toggle("active", b.dataset.setTheme === theme));
  $$("[data-set-font]").forEach((b) => b.classList.toggle("active", b.dataset.setFont === p.fontScale));
  $$("[data-set-pen]").forEach((b) => b.classList.toggle("active", Number(b.dataset.setPen) === Number(p.penWidth)));
  $$("[data-set-size]").forEach((b) => b.classList.toggle("active", Number(b.dataset.setSize) === Number(p.mascotSize)));
  const pp = $("#setPadPaper");
  if (pp) pp.value = p.padPaper;
  const widget = $("#mascotWidget");
  const showBtn = $("#setMascotShowBtn");
  if (showBtn && widget) {
    const shown = !widget.hidden;
    showBtn.textContent = shown ? "已开启" : "已隐藏";
    showBtn.className = `btn btn-sm ${shown ? "btn-primary" : "btn-ghost"}`;
  }
  const sndBtn = $("#setMascotSoundBtn");
  if (sndBtn) {
    sndBtn.textContent = p.mascotSound ? "已开启" : "已静音";
    sndBtn.className = `btn btn-sm ${p.mascotSound ? "btn-primary" : "btn-ghost"}`;
  }
  const shufBtn = $("#setShuffleBtn");
  if (shufBtn) {
    shufBtn.textContent = p.shuffleDefault ? "已开启" : "已关闭";
    shufBtn.className = `btn btn-sm ${p.shuffleDefault ? "btn-primary" : "btn-ghost"}`;
  }
  const sbBtn = $("#setSmartBlankBtn");
  if (sbBtn) {
    sbBtn.textContent = p.smartBlank ? "已开启" : "已关闭";
    sbBtn.className = `btn btn-sm ${p.smartBlank ? "btn-primary" : "btn-ghost"}`;
  }
  const badge = $("#mascotLevelBadge");
  if (badge) badge.textContent = `${getMascotLevel(p.mascotStars || 0)} · ${p.mascotStars || 0} 星光`;
  const active = state.overview?.subjects?.find((s) => s.id === state.subjectId) || state.overview?.subjects?.[0];
  const dateInput = $("#setExamDate");
  if (dateInput && active) dateInput.value = active.exam_date || "";

  const qList = $("#customQuotesList");
  if (qList) {
    qList.innerHTML = (p.customQuotes || [])
      .map((qt, i) => `<span class="quote-chip">${esc(qt)} <button type="button" data-del-quote="${i}">×</button></span>`)
      .join("");
    $$("[data-del-quote]").forEach((btn) => {
      btn.onclick = () => {
        const arr = [...(getPrefs().customQuotes || [])];
        arr.splice(Number(btn.dataset.delQuote), 1);
        savePrefs({ customQuotes: arr });
        renderSettingsView();
      };
    });
  }
}

function bindSettingsEvents() {
  $$("[data-set-theme]").forEach((b) => {
    b.onclick = () => { applyTheme(b.dataset.setTheme); renderSettingsView(); };
  });
  $$("[data-set-font]").forEach((b) => {
    b.onclick = () => { savePrefs({ fontScale: b.dataset.setFont }); renderSettingsView(); showToast("字号已更新"); };
  });
  $$("[data-set-pen]").forEach((b) => {
    b.onclick = () => { savePrefs({ penWidth: Number(b.dataset.setPen) }); renderSettingsView(); showToast("默认画笔粗细已更新"); };
  });
  $$("[data-set-size]").forEach((b) => {
    b.onclick = () => { savePrefs({ mascotSize: Number(b.dataset.setSize) }); renderSettingsView(); showToast(`挂宠尺寸已设为 ${b.dataset.setSize}px`); };
  });
  const pp = $("#setPadPaper");
  if (pp) pp.onchange = () => { savePrefs({ padPaper: pp.value }); showToast("默认草稿纸已更新"); };
  $("#setMascotShowBtn").onclick = () => {
    const widget = $("#mascotWidget");
    if (widget.hidden) $("#mascotRestore").click();
    else $("#mascotCollapse").click();
    renderSettingsView();
  };
  $("#setMascotSoundBtn").onclick = () => {
    const p = getPrefs();
    savePrefs({ mascotSound: !p.mascotSound });
    renderSettingsView();
  };
  $("#btnTestSound").onclick = () => {
    playMascotTone("down", true);
    setTimeout(() => playMascotTone("up", true), 90);
  };
  $("#btnAddQuote").onclick = () => {
    const v = $("#newQuoteInput").value.trim();
    if (!v) return;
    const arr = [...(getPrefs().customQuotes || []), v];
    savePrefs({ customQuotes: arr });
    $("#newQuoteInput").value = "";
    renderSettingsView();
    showToast("已添加到挂宠气泡队列");
  };
  $("#btnChangeMascotImg").onclick = () => $("#mascotCustomFile").click();
  $("#btnResetMascotImg").onclick = () => {
    localStorage.removeItem(MASCOT_IMG_KEY);
    renderMascotAvatar("idle");
    showToast("已恢复默认蓝紫星光猫娘");
  };
  $("#btnResetMascotPos").onclick = () => {
    const cur = JSON.parse(localStorage.getItem(MASCOT_PREF_KEY) || "{}");
    delete cur.left; delete cur.top; cur.hidden = false;
    localStorage.setItem(MASCOT_PREF_KEY, JSON.stringify(cur));
    const widget = $("#mascotWidget");
    widget.hidden = false;
    widget.style.left = ""; widget.style.top = ""; widget.style.right = ""; widget.style.bottom = "";
    widget.classList.remove("flipped-x");
    $("#mascotRestore").hidden = true;
    renderSettingsView();
    showToast("已恢复右下角默认位置");
  };
  $("#btnSaveExamDate").onclick = async () => {
    const val = $("#setExamDate").value;
    if (!state.subjectId) return;
    await api(`/api/subjects/${state.subjectId}/exam-date`, { method: "POST", body: JSON.stringify({ exam_date: val }) });
    showToast("考试日期已更新，倒计时已刷新");
    await loadOverview();
  };
  $("#setShuffleBtn").onclick = () => { savePrefs({ shuffleDefault: !getPrefs().shuffleDefault }); renderSettingsView(); };
  $("#setSmartBlankBtn").onclick = () => { savePrefs({ smartBlank: !getPrefs().smartBlank }); renderSettingsView(); };
  $("#setResetProgressBtn").onclick = async () => {
    if (!state.subjectId) return;
    if (!window.confirm("确定要重置当前科目的刷题进度、错题和笔记吗？（题库本身不会删除）")) return;
    await api(`/api/subjects/${state.subjectId}/reset-progress`, { method: "POST" });
    showToast("当前科目刷题进度已重置");
    await loadOverview();
    if (state.view === "practice") await loadPractice();
  };
}

/* ---------------- 📷 拍题精准定位 & 智能数学题干匹配引擎 ---------------- */
function normalizeMathText(raw) {
  let s = String(raw || "").toLowerCase();
  // 去掉 LaTeX 分隔符与常见控制命令
  s = s.replace(/\$\$?/g, " ");
  s = s.replace(/\\(left|right|displaystyle|limits|cdot|times|quad|qquad|,|;|:)/g, " ");
  s = s.replace(/\\(frac|sqrt|lim|int|sum|begin|end|text|cases)/g, " $1 ");
  s = s.replace(/\\(sin|cos|tan|sec|csc|cot|ln|log|arcsin|arctan|infty|pi|to|ge|le|ne)/g, " $1 ");
  // 全角与常见符号统一
  s = s.replace(/[，。！？：；（）【】《》、]/g, " ")
    .replace(/[−–—]/g, "-")
    .replace(/√/g, "sqrt")
    .replace(/∫/g, "int")
    .replace(/∞/g, "infty")
    .replace(/→/g, "to")
    .replace(/[{}^_\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s;
}

function extractCjkBigrams(text) {
  const onlyCjk = (text.match(/[\u4e00-\u9fff]+/g) || []).join("");
  const set = new Set();
  for (let i = 0; i < onlyCjk.length - 1; i++) {
    set.add(onlyCjk.slice(i, i + 2));
  }
  if (onlyCjk.length === 1) set.add(onlyCjk);
  return set;
}

function extractMathTokens(text) {
  const norm = normalizeMathText(text);
  const tokens = norm.match(/[a-z]{2,}|\d+/g) || [];
  return new Set(tokens.filter((t) => !["frac", "left", "right", "text", "cases", "begin", "end"].includes(t)));
}

function setOverlap(a, b) {
  if (!a.size || !b.size) return 0;
  let hit = 0;
  for (const x of a) if (b.has(x)) hit += 1;
  return hit / Math.min(a.size, b.size);
}

function scoreQuestionMatch(queryText, question) {
  const qNorm = normalizeMathText(queryText);
  if (!qNorm) return 0;
  const stemNorm = normalizeMathText(question.stem_md || "");
  const optNorm = normalizeMathText((question.options || []).join(" "));

  const qBi = extractCjkBigrams(qNorm);
  const sBi = extractCjkBigrams(stemNorm);
  const cjkScore = qBi.size ? setOverlap(qBi, sBi) : 0;

  const qTok = extractMathTokens(qNorm);
  const sTok = extractMathTokens(stemNorm);
  const tokScore = qTok.size ? setOverlap(qTok, sTok) : 0;

  // 片段包含度（容忍只拍到半句）
  const parts = qNorm.split(/\s+/).filter((p) => p.length >= 2);
  let subHit = 0;
  for (const p of parts) {
    if (stemNorm.includes(p)) subHit += 1;
  }
  const subScore = parts.length ? subHit / parts.length : 0;

  // 选项辅助加分
  const oTok = extractMathTokens(optNorm);
  const optBonus = qTok.size && oTok.size ? Math.min(0.12, setOverlap(qTok, oTok) * 0.12) : 0;

  // 动态权重：若查询几乎全是中文或几乎全是公式，自适应分配权重
  let base = 0;
  if (qBi.size && qTok.size) base = cjkScore * 0.45 + tokScore * 0.30 + subScore * 0.25;
  else if (qBi.size) base = cjkScore * 0.65 + subScore * 0.35;
  else base = tokScore * 0.60 + subScore * 0.40;

  return Math.round(Math.min(100, (base + optBonus) * 100));
}

function findTopMatches(queryText, questions, topK = 5) {
  return questions
    .map((q) => ({ question: q, score: scoreQuestionMatch(queryText, q) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

function renderLocateBannerHtml(activeQ) {
  if (!state.locateResult || !state.locateResult.candidates.length) return "";
  const activeCand = state.locateResult.candidates.find((c) => c.question.id === activeQ.id) || state.locateResult.candidates[0];
  const moreCount = Math.max(0, state.locateResult.candidates.length - 1);
  return `
    <div class="locate-banner">
      <div class="locate-banner-top">
        <span>🎯 已精准定位（匹配度 ${activeCand.score}%）</span>
        <div class="locate-actions">
          ${moreCount > 0 ? `<button class="btn btn-ghost btn-sm" id="btnToggleLocateCand" type="button">${state.showLocateCandidates ? "收起候选" : `不是这题？查看其他候选 (${moreCount})`}</button>` : ""}
          <button class="btn btn-ghost btn-sm" id="btnEditLocateText" type="button">改字/重拍</button>
          <button class="btn btn-ghost btn-sm" id="btnClearLocate" type="button">✕</button>
        </div>
      </div>
      ${
        state.showLocateCandidates
          ? `<div class="locate-candidates">
              ${state.locateResult.candidates
                .map(
                  (c, idx) => `
                  <button class="locate-cand-item ${c.question.id === activeQ.id ? "active" : ""}" data-cand-qid="${c.question.id}" type="button">
                    <span>#${idx + 1} [${esc(c.question.q_type)}] ${esc(String(c.question.stem_md).replace(/\$+/g, "").slice(0, 36))}…</span>
                    <strong>${c.score}%</strong>
                  </button>
                `
                )
                .join("")}
            </div>`
          : ""
      }
    </div>
  `;
}

function openLocateModal(prefill = "") {
  const modal = $("#photoLocateModal");
  $("#locateTextInput").value = prefill;
  $("#btnNativePhotoAgain").hidden = !(window.ExamFlowOCR && typeof window.ExamFlowOCR.openPhotoSearch === "function");
  modal.hidden = false;
}

function triggerPhotoLocate() {
  if (window.ExamFlowOCR && typeof window.ExamFlowOCR.openPhotoSearch === "function") {
    window.ExamFlowOCR.openPhotoSearch();
  } else {
    openLocateModal("");
  }
}

async function runLocateByText(queryText) {
  const text = String(queryText || "").trim();
  if (!text) {
    showToast("请输入或识别题目关键词");
    return;
  }
  const sid = state.subjectId || state.overview?.active_subject_id;
  const data = await api(`/api/questions${sid ? `?subject_id=${sid}` : ""}`);
  const allQs = data.questions || [];
  const candidates = findTopMatches(text, allQs, 5);
  if (!candidates.length) {
    showToast("未匹配到相似题目，试试删掉多余符号或换几个关键词");
    openLocateModal(text);
    return;
  }
  // 切到刷题页并直接跳进匹配度第 1 的题目
  $("#photoLocateModal").hidden = true;
  state.practiceQuestions = allQs;
  const topQ = candidates[0].question;
  state.practiceIndex = Math.max(0, allQs.findIndex((q) => q.id === topQ.id));
  state.locateResult = { query: text, candidates };
  state.showLocateCandidates = false;
  resetQuestionUIState();
  state.showAnswer = true;
  state.view = "practice";
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === "view-practice"));
  $$(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === "practice"));
  $$(".m-nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === "practice"));
  renderPracticeCard();
  mascotReact("happy", `找到啦！匹配度 ${candidates[0].score}%，直接看解析～`);
}

window.__onPhotoSearchStatus = (msg) => {
  showToast(msg || "正在识别中...");
};

window.__onPhotoSearchResult = (payload) => {
  if (!payload || payload.error) {
    showToast(payload?.error || "识别失败，请重试");
    openLocateModal("");
    return;
  }
  runLocateByText(payload.text || "");
};

function bindLocateEvents() {
  const btn = $("#btnPhotoLocate");
  if (btn) btn.onclick = triggerPhotoLocate;
  const hubBtn = $("#hubPhotoLocateCard");
  if (hubBtn) hubBtn.onclick = triggerPhotoLocate;
  $("#btnCloseLocateModal").onclick = () => { $("#photoLocateModal").hidden = true; };
  $("#btnNativePhotoAgain").onclick = () => {
    $("#photoLocateModal").hidden = true;
    window.ExamFlowOCR?.openPhotoSearch();
  };
  $("#btnRunTextLocate").onclick = () => runLocateByText($("#locateTextInput").value);
}

/* ---------------- ✦ 蓝紫星光猫娘挂宠（使用用户 GPT 原图 + dsh 手感） ---------------- */
const MASCOT_PREF_KEY = "examflow_mascot_pref_v1";
const MASCOT_IMG_KEY = "examflow_mascot_custom_img";
let mascotBubbleIdx = 0;
let mascotBubbleTimer = null;
let mascotBubbleTarget = null;
let audioCtx = null;

function playMascotTone(kind = "down", force = false) {
  if (!force && !getPrefs().mascotSound) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = "sine";
    const now = audioCtx.currentTime;
    if (kind === "down") {
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(680, now + 0.06);
    } else {
      osc.frequency.setValueAtTime(660, now);
      osc.frequency.exponentialRampToValueAtTime(920, now + 0.08);
    }
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.12);
  } catch {
    // 静音降级
  }
}

function spawnStarFx() {
  const layer = $("#starFxLayer");
  if (!layer) return;
  const widget = $("#mascotWidget");
  const rect = widget ? widget.getBoundingClientRect() : { left: window.innerWidth - 70, top: window.innerHeight - 130, width: 60, height: 60 };
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 3;
  const symbols = ["✦", "★", "✨", "✧"];
  for (let i = 0; i < 8; i++) {
    const el = document.createElement("span");
    el.className = "star-particle";
    el.textContent = symbols[i % symbols.length];
    el.style.left = `${cx}px`;
    el.style.top = `${cy}px`;
    const angle = (Math.PI * 2 * i) / 8 + (Math.random() - 0.5) * 0.4;
    const dist = 36 + Math.random() * 44;
    el.style.setProperty("--tx", `${Math.cos(angle) * dist}px`);
    el.style.setProperty("--ty", `${Math.sin(angle) * dist - 22}px`);
    el.style.color = i % 2 === 0 ? "#fde047" : "#38bdf8";
    layer.appendChild(el);
    setTimeout(() => el.remove(), 950);
  }
}

function getDefaultMascotSrc() {
  return window.__EXAMFLOW_MASCOT_SRC__ || (location.protocol === "file:" ? "./mascot.png" : "/mascot.png");
}

function renderMascotAvatar() {
  const host = $("#mascotAvatar");
  if (!host) return;
  const src = localStorage.getItem(MASCOT_IMG_KEY) || getDefaultMascotSrc();
  host.innerHTML = `<img src="${src}" alt="Gemini猫娘挂宠" />`;
}

function showMascotBubble(text, ms = 3800, targetView = null) {
  const b = $("#mascotBubble");
  if (!b) return;
  mascotBubbleTarget = targetView;
  b.textContent = text;
  b.hidden = false;
  clearTimeout(mascotBubbleTimer);
  mascotBubbleTimer = setTimeout(() => { b.hidden = true; mascotBubbleTarget = null; }, ms);
}

function mascotReact(mood, text) {
  renderMascotAvatar();
  showMascotBubble(text, 3400, null);
  if (mood === "happy") playMascotTone("up");
}

function nextMascotStatusBubble() {
  const active = state.overview?.subjects?.find((s) => s.id === state.subjectId) || state.overview?.subjects?.[0];
  const custom = (getPrefs().customQuotes || []).map((t) => ({ text: t, target: null }));
  const queue = [
    { text: active?.days_left != null ? `距 ${active.name} 考试还有 ${active.days_left} 天，稳稳推进～` : "去设置页设定考试日期就能看倒计时哦！", target: "dashboard" },
    { text: `今天已刷 ${state.overview?.reviewed_today || 0} 题 · 掌握度 ${active?.mastery_pct || 0}% ✨`, target: "practice" },
    { text: active?.mistake_questions ? `还有 ${active.mistake_questions} 道活跃错题（点气泡直达）` : "错题本清空啦，太厉害了！", target: "mistakes" },
    { text: "高频公式：对称区间 [-a,a] 先看奇偶性（点气泡翻卡）", target: "flashcards" },
    { text: `${getMascotLevel(getPrefs().mascotStars || 0)} · 已积攒 ${getPrefs().mascotStars || 0} 颗星光 🌟`, target: "settings" },
    ...custom,
  ];
  const item = queue[mascotBubbleIdx % queue.length];
  mascotBubbleIdx += 1;
  showMascotBubble(item.text, 4000, item.target);
}

function initMascot() {
  const widget = $("#mascotWidget");
  const restore = $("#mascotRestore");
  const bubble = $("#mascotBubble");
  if (!widget || !restore) return;

  const pref = JSON.parse(localStorage.getItem(MASCOT_PREF_KEY) || "{}");
  if (pref.hidden) {
    widget.hidden = true;
    restore.hidden = false;
  }
  if (typeof pref.left === "number" && typeof pref.top === "number") {
    widget.style.left = `${pref.left}px`;
    widget.style.top = `${pref.top}px`;
    widget.style.right = "auto";
    widget.style.bottom = "auto";
    if (pref.left < window.innerWidth / 2 - 40) widget.classList.add("flipped-x");
  }

  renderMascotAvatar();

  if (bubble) {
    bubble.onclick = () => {
      if (mascotBubbleTarget) {
        switchView(mascotBubbleTarget);
        bubble.hidden = true;
      }
    };
  }

  let startX = 0, startY = 0, originX = 0, originY = 0, moved = false, dragging = false;
  const avatar = $("#mascotAvatar");
  avatar.addEventListener("pointerdown", (e) => {
    dragging = true;
    moved = false;
    startX = e.clientX;
    startY = e.clientY;
    const rect = widget.getBoundingClientRect();
    originX = rect.left;
    originY = rect.top;
    avatar.classList.add("pressed");
    playMascotTone("down");
    avatar.setPointerCapture(e.pointerId);
  });
  avatar.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.abs(dx) + Math.abs(dy) > 6) moved = true;
    if (!moved) return;
    const maxX = window.innerWidth - 78;
    const maxY = window.innerHeight - 92;
    const left = Math.max(6, Math.min(maxX, originX + dx));
    const top = Math.max(6, Math.min(maxY, originY + dy));
    widget.style.left = `${left}px`;
    widget.style.top = `${top}px`;
    widget.style.right = "auto";
    widget.style.bottom = "auto";
    widget.classList.toggle("flipped-x", left < window.innerWidth / 2 - 40);
  });
  avatar.addEventListener("pointerup", () => {
    if (!dragging) return;
    dragging = false;
    avatar.classList.remove("pressed");
    playMascotTone("up");
    if (moved) {
      const rect = widget.getBoundingClientRect();
      const cur = JSON.parse(localStorage.getItem(MASCOT_PREF_KEY) || "{}");
      localStorage.setItem(MASCOT_PREF_KEY, JSON.stringify({ ...cur, left: Math.round(rect.left), top: Math.round(rect.top) }));
    } else {
      nextMascotStatusBubble();
    }
  });
  avatar.addEventListener("pointercancel", () => {
    dragging = false;
    avatar.classList.remove("pressed");
  });

  $("#mascotCollapse").onclick = () => {
    widget.hidden = true;
    restore.hidden = false;
    const cur = JSON.parse(localStorage.getItem(MASCOT_PREF_KEY) || "{}");
    localStorage.setItem(MASCOT_PREF_KEY, JSON.stringify({ ...cur, hidden: true }));
  };

  restore.onclick = () => {
    widget.hidden = false;
    restore.hidden = true;
    const cur = JSON.parse(localStorage.getItem(MASCOT_PREF_KEY) || "{}");
    localStorage.setItem(MASCOT_PREF_KEY, JSON.stringify({ ...cur, hidden: false }));
    mascotReact("happy", "我回来陪你复习啦 ✨");
  };

  $("#mascotCustomFile").onchange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      localStorage.setItem(MASCOT_IMG_KEY, String(reader.result));
      renderMascotAvatar();
      showMascotBubble("新造型换好啦 ✨", 2600);
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  };
}

init();
