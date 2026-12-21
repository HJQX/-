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
  if (view === "scratchpad") mainPad?.resize();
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
  state.practiceQuestions = data.questions || [];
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
          : `<div style="margin-bottom:14px;">
              <input type="text" id="fillBlankInput" placeholder="可在此输入你的答案再对照解析..." />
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
    currentStroke = { color, eraser, width: eraser ? 20 : 2.6, points: [pt] };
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

  $("#btnExportBackup").onclick = async () => {
    const payload = isOfflineMode() ? loadOfflineDB() : await api(`/api/overview`);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `examflow-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    showToast("备份文件已导出");
  };

  $("#importBackupInput").onchange = async (e) => {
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
  };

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
  applyTheme(localStorage.getItem("examflow_theme") || "starry");
  if (!isOfflineMode() && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
  bindEvents();
  await loadOverview();
  await loadChapters();
}

init();
