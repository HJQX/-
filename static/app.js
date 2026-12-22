const APP_VERSION = "v1.4.0";
const SEED_VERSION = 2;
const GH_REPO_URL = "https://github.com/HJQX/ExamFlow";
const STORAGE_KEY = "examflow_offline_db_v1";
const SEED_VER_KEY = "examflow_seed_ver";
const PREFS_KEY = "examflow_settings_v1";
const LAST_Q_KEY = "examflow_last_q_v1";
const MASCOT_PREF_KEY = "examflow_mascot_pref_v1";
const MASCOT_IMG_KEY = "examflow_mascot_custom_img";
const MAX_POINTS_PER_PAGE = 20000;

const isOfflineMode = () => Boolean(window.__EXAMFLOW_OFFLINE__) || location.protocol === "file:";

const state = {
  view: "dashboard",
  overview: null,
  subjectId: null,
  chapters: [],
  practiceChapter: "",
  practiceType: "",
  practiceMode: "all",
  fcChapter: "",
  practiceQuestions: [],
  practiceIndex: 0,
  revealedSteps: 0,
  usedHint: false,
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
  mock: { questions: [], ratings: {}, timerId: null, deadline: 0, active: false },
};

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

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJsonParse(raw, fallback) {
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

function safeSetItem(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    showToast("本地存储空间不足，建议导出备份或清理自定义图片");
    return false;
  }
}

function fnv1aHash(str) {
  let h = 0x811c9dc5;
  const s = String(str || "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function formatTextWithMath(text) {
  return esc(text).replace(/\n/g, "<br>");
}

/* ---------------- #2 本地日期函数（不再按 UTC 切天） ---------------- */
function localDay(d = new Date()) {
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

/* ---------------- KaTeX 数学公式渲染（双保险防 $...$ 源码泄露） ---------------- */
function renderMath(el, retries = 0) {
  if (!el) return;
  if (typeof window.renderMathInElement !== "function") {
    if (retries < 25) setTimeout(() => renderMath(el, retries + 1), 120);
    return;
  }
  try {
    window.renderMathInElement(el, {
      delimiters: [
        { left: "$$", right: "$$", display: true },
        { left: "$", right: "$", display: false },
        { left: "\\(", right: "\\)", display: false },
        { left: "\\[", right: "\\]", display: true },
      ],
      throwOnError: false,
      strict: "ignore",
    });
  } catch { /* ignore */ }
}

window.addEventListener("load", () => {
  renderMath($("#activeQuestionCard"));
  renderMath($("#mistakesList"));
  renderMath($("#flashcardStage"));
});

function showToast(msg) {
  const el = $("#toast");
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { el.hidden = true; }, 2600);
}

/* ---------------- 统一偏好设置 ---------------- */
function getPrefs() {
  return { ...DEFAULT_PREFS, ...safeJsonParse(localStorage.getItem(PREFS_KEY), {}) };
}

function savePrefs(patch) {
  const next = { ...getPrefs(), ...patch };
  safeSetItem(PREFS_KEY, JSON.stringify(next));
  applyAllPrefs();
  return next;
}

function applyTheme(theme) {
  const normalized = theme === "starry" || theme === "dark" ? "starry" : "macaron";
  document.documentElement.setAttribute("data-theme", normalized);
  safeSetItem("examflow_theme", normalized);
  const isStarry = normalized === "starry";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", isStarry ? "#0f1021" : "#fffbf5");
  if ($("#themeIcon")) $("#themeIcon").textContent = isStarry ? "🍬" : "🌌";
  if ($("#themeLabel")) $("#themeLabel").textContent = isStarry ? "切到马卡龙风" : "切到星空玻璃风";
  if ($("#mobileThemeToggle")) $("#mobileThemeToggle").textContent = isStarry ? "🍬" : "🌌";
  if ($("#hubThemeDesc")) $("#hubThemeDesc").textContent = isStarry ? "当前：星空紫蓝玻璃风" : "当前：清爽活力马卡龙风";
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute("data-theme") || "macaron";
  const next = cur === "macaron" ? "starry" : "macaron";
  applyTheme(next);
  showToast(next === "macaron" ? "已切到 🍬 清爽活力马卡龙风" : "已切到 🌌 星空紫蓝玻璃风");
}

function paperLabel(val) {
  if (val === "paper-lined") return "横线纸";
  if (val === "paper-grid") return "网格纸";
  return "空白纸";
}

function applyAllPrefs() {
  const p = getPrefs();
  applyTheme(localStorage.getItem("examflow_theme") || "macaron");
  const sizeMap = { compact: "15px", normal: "17px", large: "20px" };
  document.documentElement.style.setProperty("--stem-size", sizeMap[p.fontScale] || "17px");
  document.documentElement.style.setProperty("--mascot-size", `${Number(p.mascotSize) || 82}px`);
  const stage = $("#mainCanvasStage");
  if (stage) {
    stage.classList.remove("paper-grid", "paper-lined");
    if (p.padPaper) stage.classList.add(p.padPaper);
  }
  if ($("#mainPadBg")) $("#mainPadBg").textContent = paperLabel(p.padPaper);
  if ($("#setPadPaperLabel")) $("#setPadPaperLabel").textContent = paperLabel(p.padPaper);
  clampMascotPos();
}

/* ---------------- #4 IndexedDB 草稿存储（脱离 5MB localStorage 配额） ---------------- */
const PAD_DB_NAME = "examflow_pads_idb";
const PAD_STORE = "pads";
let _padIdbPromise = null;

function openPadIdb() {
  if (_padIdbPromise) return _padIdbPromise;
  _padIdbPromise = new Promise((resolve, reject) => {
    if (!window.indexedDB) { reject(new Error("no idb")); return; }
    const req = indexedDB.open(PAD_DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(PAD_STORE)) req.result.createObjectStore(PAD_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return _padIdbPromise;
}

async function idbGetPad(key) {
  try {
    const db = await openPadIdb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(PAD_STORE, "readonly");
      const r = tx.objectStore(PAD_STORE).get(key);
      r.onsuccess = () => resolve(r.result || null);
      r.onerror = () => reject(r.error);
    });
  } catch {
    return safeJsonParse(localStorage.getItem(key), null);
  }
}

async function idbSetPad(key, val) {
  try {
    const db = await openPadIdb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(PAD_STORE, "readwrite");
      tx.objectStore(PAD_STORE).put(val, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch {
    showToast("草稿保存失败（存储不可用）");
    return false;
  }
}

/* ---------------- 自定义圆角 Bottom Sheet 选择器 ---------------- */
function openPickerSheet(title, options, currentValue, onSelect) {
  const backdrop = $("#pickerSheetBackdrop");
  const listEl = $("#pickerSheetOptions");
  $("#pickerSheetTitle").textContent = title;
  listEl.innerHTML = options.map((opt) => `
    <button class="sheet-opt ${String(opt.value) === String(currentValue) ? "selected" : ""}" data-sheet-val="${esc(opt.value)}" type="button">
      <span>${esc(opt.label)}</span>
      ${String(opt.value) === String(currentValue) ? "<span>✓</span>" : ""}
    </button>
  `).join("");
  backdrop.hidden = false;
  $$("[data-sheet-val]").forEach((btn) => {
    btn.onclick = () => { backdrop.hidden = true; onSelect(btn.dataset.sheetVal); };
  });
}

/* ---------------- 离线数据库引擎（#5 #12 #18 原生 filesDir 快照 + 校验 + SEED_VERSION） ---------------- */
function nowIso() {
  return new Date().toISOString().slice(0, 19) + "Z";
}

function daysUntil(dateStr) {
  if (!dateStr) return null;
  const target = new Date(dateStr.slice(0, 10) + "T00:00:00");
  if (Number.isNaN(target.getTime())) return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return Math.round((target - today) / 86400000);
}

// #12 hard 不递增 reps，真正做到「连续 2 次掌握才出错题本」
function computeNextSRS(prev, rating) {
  const cur = new Date();
  let reps = prev?.reps || 0;
  let lapses = prev?.lapses || 0;
  let ease = prev?.ease ?? 2.5;
  let interval = prev?.interval_days || 0;
  let isMistake = prev?.is_mistake ? 1 : 0;

  if (rating === "again") {
    reps = 0; lapses += 1; ease = Math.max(1.3, Number((ease - 0.2).toFixed(2)));
    interval = 0; cur.setMinutes(cur.getMinutes() + 10); isMistake = 1;
  } else if (rating === "hard") {
    ease = Math.max(1.3, Number((ease - 0.1).toFixed(2)));
    interval = interval < 1 ? 1 : Math.min(30, Number((interval * 1.2).toFixed(1)));
    cur.setDate(cur.getDate() + interval);
  } else {
    reps += 1; ease = Math.min(3.2, Number((ease + 0.05).toFixed(2)));
    interval = reps === 1 ? 1 : reps === 2 ? 3 : Math.min(60, Number((Math.max(interval, 3) * ease).toFixed(1)));
    cur.setDate(cur.getDate() + interval);
    if (reps >= 2) isMistake = 0;
  }

  return {
    reps, lapses, ease, interval_days: interval,
    due_at: cur.toISOString().slice(0, 19) + "Z",
    last_rating: rating, is_mistake: Boolean(isMistake), note: prev?.note || "",
  };
}

function normalizeOfflineDBShape(db) {
  if (!db || !Array.isArray(db.subjects) || !Array.isArray(db.questions)) return null;
  if (!Array.isArray(db.chapters)) db.chapters = [];
  if (!Array.isArray(db.flashcards)) db.flashcards = [];
  if (!Array.isArray(db.logs)) db.logs = [];
  let maxId = 999;
  for (const list of [db.subjects, db.chapters, db.questions, db.flashcards]) {
    for (const item of list) {
      if (typeof item?.id === "number" && item.id > maxId) maxId = item.id;
    }
  }
  if (typeof db.nextId !== "number" || db.nextId <= maxId) db.nextId = maxId + 1;
  return db;
}

let _nativeSaveTimer = null;
function saveOfflineDB(db) {
  normalizeOfflineDBShape(db);
  const serialized = JSON.stringify(db);
  safeSetItem(STORAGE_KEY, serialized);
  // #18 防抖写入原生 filesDir 快照
  if (window.ExamFlowStore && typeof window.ExamFlowStore.saveDbJson === "function") {
    clearTimeout(_nativeSaveTimer);
    _nativeSaveTimer = setTimeout(() => {
      try { window.ExamFlowStore.saveDbJson(serialized); } catch { /* ignore */ }
    }, 300);
  }
}

function loadOfflineDB() {
  // #18 优先尝试从原生 filesDir 快照恢复（防止清缓存丢进度）
  let raw = localStorage.getItem(STORAGE_KEY);
  if (!raw && window.ExamFlowStore && typeof window.ExamFlowStore.loadDbJson === "function") {
    try {
      const snap = window.ExamFlowStore.loadDbJson();
      if (snap) { raw = snap; safeSetItem(STORAGE_KEY, snap); }
    } catch { /* ignore */ }
  }
  // #5 只校验 subjects/questions 是数组，允许 0 题备份不被 seed 覆盖
  let db = normalizeOfflineDBShape(safeJsonParse(raw, null));
  if (!db) {
    db = { nextId: 1000, subjects: [], chapters: [], questions: [], flashcards: [], logs: [] };
    if (window.__EXAMFLOW_SEED__) mergePayloadOffline(db, window.__EXAMFLOW_SEED__);
    safeSetItem(SEED_VER_KEY, String(SEED_VERSION));
    saveOfflineDB(db);
    return db;
  }
  // #12 SEED_VERSION 增量 merge（保留用户进度，只补新版本 seed）
  const storedVer = Number(localStorage.getItem(SEED_VER_KEY) || "1");
  if (storedVer < SEED_VERSION && window.__EXAMFLOW_SEED__) {
    mergePayloadOffline(db, window.__EXAMFLOW_SEED__);
    safeSetItem(SEED_VER_KEY, String(SEED_VERSION));
    saveOfflineDB(db);
  }
  return db;
}

function mergePayloadOffline(db, payload) {
  normalizeOfflineDBShape(db);
  const subInfo = payload.subject || {};
  const subName = String(subInfo.name || payload.subject_name || "").trim();
  if (!subName) throw new Error("缺少科目名称（subject.name）");

  let sub = db.subjects.find((s) => s.name === subName);
  if (!sub) {
    sub = { id: db.nextId++, name: subName, code: subInfo.code || "", color: subInfo.color || "#ff7a59", exam_date: subInfo.exam_date || "", description: subInfo.description || "" };
    db.subjects.push(sub);
  } else if (subInfo.exam_date && !sub.exam_date) {
    sub.exam_date = subInfo.exam_date;
  }

  const getChapterId = (title) => {
    const clean = String(title || "综合练习").trim();
    let ch = db.chapters.find((c) => c.subject_id === sub.id && c.title === clean);
    if (!ch) {
      ch = { id: db.nextId++, subject_id: sub.id, title: clean, sort_order: db.chapters.filter((c) => c.subject_id === sub.id).length + 1 };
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
    // #12 FNV-1a 全串哈希防 external_key 碰撞
    const extKey = String(q.external_key || "").trim() || `q-${fnv1aHash(`${q.chapter || ""}|${stem}`)}`;
    const existing = db.questions.find((x) => x.subject_id === sub.id && x.external_key === extKey);
    const incomingSteps = Array.isArray(q.steps) ? q.steps : [];
    const incomingOpts = Array.isArray(q.options) ? q.options : [];
    if (existing) {
      existing.chapter_id = chId;
      existing.q_type = q.q_type || q.type || existing.q_type || "解答题";
      existing.difficulty = q.difficulty || existing.difficulty || 2;
      existing.stem_md = stem;
      if (incomingOpts.length) existing.options = incomingOpts;
      if (q.answer_md || q.answer) existing.answer_md = q.answer_md || q.answer;
      // #12 不用空 steps 覆盖已有解析
      if (incomingSteps.length) existing.steps = incomingSteps;
      if (Array.isArray(q.tags) && q.tags.length) existing.tags = q.tags;
      if (q.source) existing.source = q.source;
      qu += 1;
    } else {
      db.questions.push({
        id: db.nextId++, subject_id: sub.id, external_key: extKey,
        chapter_id: chId, q_type: q.q_type || q.type || "解答题", difficulty: q.difficulty || 2,
        stem_md: stem, options: incomingOpts, answer_md: q.answer_md || q.answer || "",
        steps: incomingSteps, tags: Array.isArray(q.tags) ? q.tags : [], source: q.source || "",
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
    const extKey = String(fc.external_key || "").trim() || `fc-${fnv1aHash(`${fc.chapter || ""}|${front}`)}`;
    const existing = db.flashcards.find((x) => x.subject_id === sub.id && x.external_key === extKey);
    if (existing) Object.assign(existing, { chapter_id: chId, front_md: front, back_md: back, tips_md: fc.tips_md || existing.tips_md || "" });
    else {
      db.flashcards.push({ id: db.nextId++, subject_id: sub.id, chapter_id: chId, external_key: extKey, front_md: front, back_md: back, tips_md: fc.tips_md || "", reps: 0, ease: 2.5, interval_days: 0, due_at: "", last_rating: "" });
      fa += 1;
    }
  }
  return { subject_id: sub.id, subject_name: sub.name, questions_added: qa, questions_updated: qu, flashcards_added: fa };
}

// #12 Markdown 解析补全选项 A-D
function parseMarkdownClient(text, subjectName) {
  let ch = "综合练习";
  const chapters = [], questions = [];
  let cur = null, mode = "stem";
  const flush = () => {
    if (cur && cur.stem_md.trim()) { cur.stem_md = cur.stem_md.trim(); cur.answer_md = cur.answer_md.trim(); questions.push(cur); }
    cur = null;
  };
  for (const raw of String(text || "").split(/\r?\n/)) {
    const s = raw.trim();
    if (s.startsWith("## ") && !s.startsWith("### ")) { flush(); ch = s.slice(3).trim(); if (!chapters.includes(ch)) chapters.push(ch); continue; }
    if (s.startsWith("### ")) {
      flush();
      const m = s.slice(4).trim().match(/^\[([^\]]+)\]\s*(.*)$/);
      cur = { chapter: ch, q_type: m ? m[1] : "解答题", difficulty: 2, stem_md: m ? m[2] + "\n" : s.slice(4) + "\n", answer_md: "", steps: [], options: [] };
      mode = "stem"; continue;
    }
    if (!cur) continue;
    const am = s.match(/^(?:\*\*)?(?:答案|标准答案)(?:\*\*)?[：:]\s*(.*)$/);
    const sm = s.match(/^(?:\*\*)?(?:解析|步骤)(?:\*\*)?[：:]\s*(.*)$/);
    const optM = s.match(/^([A-D])[.、)）]\s*(.+)$/i);
    if (am) { mode = "answer"; if (am[1]) cur.answer_md += am[1].trim() + "\n"; continue; }
    if (sm) { mode = "steps"; if (sm[1]) cur.steps.push(sm[1].trim()); continue; }
    if (mode === "stem" && optM) { cur.options.push(`${optM[1].toUpperCase()}. ${optM[2].trim()}`); continue; }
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
  const todayLocal = localDay(new Date());

  if (method === "GET" && path === "/api/overview") {
    const subjectsOut = db.subjects.map((s) => {
      const qsList = db.questions.filter((q) => q.subject_id === s.id);
      const mastered = qsList.filter((q) => q.srs.reps >= 2 && !q.srs.is_mistake).length;
      return {
        ...s, days_left: daysUntil(s.exam_date),
        total_questions: qsList.length, mastered_questions: mastered,
        due_questions: qsList.filter((q) => q.srs.due_at && q.srs.due_at <= now).length,
        mistake_questions: qsList.filter((q) => q.srs.is_mistake).length,
        total_flashcards: db.flashcards.filter((f) => f.subject_id === s.id).length,
        mastery_pct: qsList.length ? Number(((mastered / qsList.length) * 100).toFixed(1)) : 0,
      };
    });
    const rawSid = Number(params.get("subject_id"));
    // #5 不存在旧 subject_id 时自动回退第一个科目
    const activeSub = subjectsOut.find((s) => s.id === rawSid) || subjectsOut[0] || null;
    const activeSid = activeSub ? activeSub.id : null;
    const chStats = db.chapters
      .filter((c) => c.subject_id === activeSid)
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((c) => {
        const list = db.questions.filter((q) => q.chapter_id === c.id);
        const mastered = list.filter((q) => q.srs.reps >= 2 && !q.srs.is_mistake).length;
        return {
          id: c.id, title: c.title, total_questions: list.length, mastered_questions: mastered,
          mistake_questions: list.filter((q) => q.srs.is_mistake).length,
          due_questions: list.filter((q) => q.srs.due_at && q.srs.due_at <= now).length,
          mastery_pct: list.length ? Number(((mastered / list.length) * 100).toFixed(1)) : 0,
        };
      })
      .filter((ch) => ch.total_questions > 0); // 过滤掉纯公式卡章节

    // #2 本地日期 + 当前科目过滤 + 今天没刷从昨天起算连续打卡
    const subLogs = activeSid ? db.logs.filter((l) => l.subject_id === activeSid) : db.logs;
    const reviewedToday = subLogs.filter((l) => localDay(l.reviewed_at) === todayLocal).length;
    const daySet = new Set(subLogs.map((l) => localDay(l.reviewed_at)).filter(Boolean));
    let streak = 0;
    const cursor = new Date();
    if (!daySet.has(localDay(cursor))) cursor.setDate(cursor.getDate() - 1);
    while (daySet.has(localDay(cursor))) {
      streak += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
    return { subjects: subjectsOut, active_subject_id: activeSid, chapter_stats: chStats, reviewed_today: reviewedToday, streak_days: streak, lan_url: "" };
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
    // #12 搜索纳入选项
    if (search) list = list.filter((q) => (q.stem_md + " " + (q.options || []).join(" ") + " " + q.answer_md + " " + (q.tags || []).join(" ")).toLowerCase().includes(search));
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
    const count = Math.max(1, Math.min(30, Number(body.count) || 10));
    const pool = db.questions.filter((q) => !body.subject_id || q.subject_id === Number(body.subject_id));
    const shuffled = [...pool].sort(() => Math.random() - 0.5).slice(0, count);
    const chMap = new Map(db.chapters.map((c) => [c.id, c.title]));
    return { questions: shuffled.map((q) => ({ ...q, chapter_title: chMap.get(q.chapter_id) || "综合练习" })) };
  }

  const mUpdExam = path.match(/^\/api\/subjects\/(\d+)\/exam-date$/);
  if (method === "POST" && mUpdExam) {
    const sub = db.subjects.find((s) => s.id === Number(mUpdExam[1]));
    if (!sub) throw new Error("科目不存在");
    sub.exam_date = String(body.exam_date || "").slice(0, 10);
    saveOfflineDB(db);
    return { ok: true, subject_id: sub.id, exam_date: sub.exam_date, days_left: daysUntil(sub.exam_date) };
  }

  // #11 重置进度同时清空该科目 flashcards 的 SRS
  const mReset = path.match(/^\/api\/subjects\/(\d+)\/reset-progress$/);
  if (method === "POST" && mReset) {
    const sid = Number(mReset[1]);
    db.questions.forEach((q) => {
      if (q.subject_id === sid) q.srs = { reps: 0, lapses: 0, ease: 2.5, interval_days: 0, due_at: "", last_rating: "", is_mistake: false, note: "" };
    });
    db.flashcards.forEach((f) => {
      if (f.subject_id === sid) Object.assign(f, { reps: 0, ease: 2.5, interval_days: 0, due_at: "", last_rating: "" });
    });
    db.logs = db.logs.filter((l) => l.subject_id !== sid);
    saveOfflineDB(db);
    return { ok: true, subject_id: sid };
  }

  if (method === "POST" && path === "/api/subjects") {
    const name = String(body.name || "").trim();
    if (!name) throw new Error("科目名称不能为空");
    const sub = { id: db.nextId++, name, code: body.code || "", color: body.color || "#ff7a59", exam_date: body.exam_date || "", description: "" };
    db.subjects.push(sub); saveOfflineDB(db);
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
  if (isOfflineMode()) return offlineApi(url, opts);
  const res = await fetch(url, { headers: { "Content-Type": "application/json" }, ...opts });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}

/* ---------------- 导航与返回键 (#17) ---------------- */
function switchView(view, { targetQuestionId = null } = {}) {
  state.view = view;
  const navHighlight = ["scratchpad", "mock", "import", "settings", "feedback"].includes(view) ? "more" : view;
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${view}`));
  $$(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === navHighlight));
  $$(".m-nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === navHighlight));

  if (view === "dashboard" || view === "more") loadOverview();
  if (view === "practice") loadPractice({ autoFallback: !targetQuestionId, targetQuestionId });
  if (view === "mistakes") loadMistakes();
  if (view === "flashcards") loadFlashcards();
  if (view === "settings") renderSettingsView();
  if (view === "feedback") renderFeedbackView();
  if (view === "scratchpad") mainPad?.resize();
  const mw = $("#mascotWidget");
  if (mw) mw.classList.toggle("dimmed", view === "scratchpad");
}

// #17 原生返回键逐层关闭弹窗/分屏草稿/模拟考退出确认
window.__handleAndroidBack = () => {
  for (const id of ["pickerSheetBackdrop", "mascotMenuBackdrop", "photoLocateModal", "padDrawer"]) {
    const el = $(`#${id}`);
    if (el && !el.hidden) { el.hidden = true; return true; }
  }
  if (state.view === "mock" && state.mock.active) {
    if (window.confirm("正在模拟自测中，确定放弃并返回吗？")) {
      stopMockTimer(); state.mock.active = false;
      $("#mockActive").hidden = true; $("#mockSetup").hidden = false;
    }
    return true;
  }
  if (["scratchpad", "import", "settings", "feedback"].includes(state.view)) {
    switchView("more");
    return true;
  }
  return false;
};

function updateFilterLabels() {
  const chObj = state.chapters.find((c) => String(c.id) === String(state.practiceChapter));
  $("#chipChapterLabel").textContent = chObj ? chObj.title.replace(/（.*?）/, "") : "全部章节";
  $("#chipChapter").classList.toggle("active-filter", Boolean(state.practiceChapter));
  $("#chipTypeLabel").textContent = state.practiceType || "全部题型";
  $("#chipType").classList.toggle("active-filter", Boolean(state.practiceType));
  const modeMap = { all: "全部题目", unseen: "仅未刷过", due: "到期复习", mistakes: "仅错题" };
  $("#chipModeLabel").textContent = modeMap[state.practiceMode] || "全部题目";
  $("#chipMode").classList.toggle("active-filter", state.practiceMode !== "all");
  const fcObj = state.chapters.find((c) => String(c.id) === String(state.fcChapter));
  $("#chipFcChapterLabel").textContent = fcObj ? fcObj.title.replace(/（.*?）/, "") : "全部章节";
}

/* ---------------- 总览页 ---------------- */
async function loadOverview() {
  try {
    const qs = state.subjectId ? `?subject_id=${state.subjectId}` : "";
    const data = await api(`/api/overview${qs}`);
    state.overview = data;
    if (data.active_subject_id && (!state.subjectId || !data.subjects.some((s) => s.id === state.subjectId))) {
      state.subjectId = data.active_subject_id;
    }
    const active = data.subjects.find((s) => s.id === state.subjectId) || data.subjects[0];
    const subName = active ? active.name : "暂无科目";
    if ($("#desktopSubjectLabel")) $("#desktopSubjectLabel").textContent = subName;
    if ($("#mobileSubjectLabel")) $("#mobileSubjectLabel").textContent = subName;
    if (isOfflineMode()) {
      $("#modeSubtitle").textContent = "离线随身版（原生快照双保险）";
      $("#lanHint").textContent = "离线模式已开启 · 断网也能高清看公式与刷题。";
    } else if (data.lan_url) {
      $("#lanHint").textContent = `手机同 Wi-Fi 访问：${data.lan_url}`;
    }

    const badge = $("#badgeMistakes");
    if (active && active.mistake_questions > 0) { badge.textContent = String(active.mistake_questions); badge.hidden = false; }
    else badge.hidden = true;

    if (active) {
      const daysText = active.days_left === null ? "未设" : active.days_left >= 0 ? `${active.days_left}天` : "已考";
      const daysSub = active.days_left === null ? "可在设置里填写考试日期" : active.days_left >= 0 ? `距离 ${active.exam_date} 考试` : "已完成考试";
      $("#heroCard").innerHTML = `
        <div>
          <div class="hero-title">${esc(active.name)}</div>
          <div class="hero-countdown">${daysText}</div>
          <div class="hero-subtitle">${esc(daysSub)}</div>
        </div>
        <button class="hero-cta" id="heroPracticeBtn" type="button">继续刷题 →</button>
      `;
      $("#heroPracticeBtn").onclick = () => switchView("practice");
    }

    $("#statsGrid").innerHTML = active ? `
      <div class="stat-card s1"><div class="stat-top"><span class="stat-icon">🏅</span><div class="stat-value">${active.mastery_pct}%</div></div><div class="stat-label">掌握度</div></div>
      <div class="stat-card s2"><div class="stat-top"><span class="stat-icon">✏️</span><div class="stat-value">${data.reviewed_today}</div></div><div class="stat-label">今日已刷</div></div>
      <div class="stat-card s3"><div class="stat-top"><span class="stat-icon">⏰</span><div class="stat-value">${active.due_questions}</div></div><div class="stat-label">今日待复习</div></div>
      <div class="stat-card s4"><div class="stat-top"><span class="stat-icon">🔥</span><div class="stat-value">${data.streak_days}天</div></div><div class="stat-label">连续打卡</div></div>
    ` : "";

    const chStats = data.chapter_stats || [];
    $("#chapterStats").innerHTML = chStats.length ? chStats.map((ch) => `
      <div class="chapter-row" data-ch="${ch.id}">
        <div class="chapter-top">
          <span>${esc(ch.title)}</span>
          <span class="muted">${ch.mastered_questions}/${ch.total_questions} 题 · ${ch.mistake_questions ? `错题 ${ch.mistake_questions}` : `${ch.mastery_pct}%`}</span>
        </div>
        <div class="progress-bar"><div class="progress-fill" style="width:${ch.mastery_pct}%"></div></div>
      </div>
    `).join("") : `<div class="empty-state">当前科目还没有章节与题目</div>`;

    $$(".chapter-row").forEach((el) => {
      el.onclick = () => {
        state.practiceChapter = el.dataset.ch; state.practiceType = ""; state.practiceMode = "all"; state.locateResult = null;
        switchView("practice");
      };
    });

    $("#subjectCards").innerHTML = data.subjects.map((s) => `
      <div class="subject-card ${s.id === state.subjectId ? "active" : ""}" data-sid="${s.id}">
        <div style="font-weight:700;margin-bottom:4px;"><span class="subject-dot" style="background:${esc(s.color)}"></span>${esc(s.name)}</div>
        <div class="muted">${s.total_questions} 题 · ${s.total_flashcards} 张公式卡</div>
      </div>
    `).join("");
    $$(".subject-card").forEach((el) => {
      el.onclick = async () => {
        state.subjectId = Number(el.dataset.sid);
        state.practiceChapter = ""; state.fcChapter = ""; state.locateResult = null;
        await loadChapters(); await loadOverview();
      };
    });

    if (state.subjectId && !state.chapters.length) await loadChapters();
    updateFilterLabels();
  } catch (err) {
    showToast(`加载总览失败：${err.message}`);
  }
}

async function loadChapters() {
  if (!state.subjectId) { state.chapters = []; return; }
  const data = await api(`/api/subjects/${state.subjectId}/chapters`);
  state.chapters = data.chapters || [];
  updateFilterLabels();
}

/* ---------------- 刷题页（#1 #7 #8 #9 #13 全部修复） ---------------- */
function resetQuestionUIState() {
  state.showAnswer = false;
  state.revealedSteps = 0;
  state.usedHint = false;
  state.selectedChoices = new Set();
  state.gradedResult = null;
}

function optionKey(opt, idx, qType) {
  if (qType === "判断题") return idx === 0 ? "√" : "×";
  const m = String(opt).trim().match(/^([A-D])[.、\s]/i);
  return m ? m[1].toUpperCase() : String.fromCharCode(65 + idx);
}

async function loadPractice({ autoFallback = false, targetQuestionId = null } = {}) {
  try {
    if (!state.subjectId) await loadOverview();
    const sid = state.subjectId || state.overview?.active_subject_id;
    const params = new URLSearchParams();
    if (sid) params.set("subject_id", String(sid));
    if (state.practiceChapter) params.set("chapter_id", String(state.practiceChapter));
    if (state.practiceType) params.set("q_type", state.practiceType);
    if (state.practiceMode && state.practiceMode !== "all") params.set("mode", state.practiceMode);
    const q = $("#practiceSearch").value.trim();
    if (q) params.set("q", q);

    updateFilterLabels();
    let data = await api(`/api/questions?${params.toString()}`);
    let fetched = data.questions || [];

    // #8 autoFallback 只在确有 chapter/type 残留时清它们，绝不清 mode
    if (!fetched.length && autoFallback && !q && (state.practiceChapter || state.practiceType)) {
      state.practiceChapter = ""; state.practiceType = "";
      updateFilterLabels();
      const fbParams = new URLSearchParams();
      if (sid) fbParams.set("subject_id", String(sid));
      if (state.practiceMode && state.practiceMode !== "all") fbParams.set("mode", state.practiceMode);
      data = await api(`/api/questions?${fbParams.toString()}`);
      fetched = data.questions || [];
      if (fetched.length) showToast("当前章节/题型无匹配题，已为你展开该范围全部题目");
    }

    state.practiceQuestions = getPrefs().shuffleDefault && !targetQuestionId ? [...fetched].sort(() => Math.random() - 0.5) : fetched;
    if (targetQuestionId) {
      const idx = state.practiceQuestions.findIndex((item) => item.id === targetQuestionId);
      state.practiceIndex = idx >= 0 ? idx : 0;
    } else if (autoFallback && !q && !state.practiceChapter && !state.practiceType && state.practiceMode === "all" && sid) {
      const lastMap = safeJsonParse(localStorage.getItem(LAST_Q_KEY), {});
      const lastId = lastMap[String(sid)];
      const foundIdx = lastId ? state.practiceQuestions.findIndex((item) => item.id === lastId) : -1;
      state.practiceIndex = foundIdx >= 0 ? foundIdx : 0;
    } else if (state.practiceIndex >= state.practiceQuestions.length) {
      state.practiceIndex = 0;
    }
    resetQuestionUIState();
    renderPracticeCard();
  } catch (err) {
    $("#practiceArea").innerHTML = `<div class="empty-state">加载题目失败：${esc(err.message)}<br><button class="btn btn-primary btn-sm" id="btnRetryPractice" style="margin-top:12px;">重试加载</button></div>`;
    const r = $("#btnRetryPractice");
    if (r) r.onclick = () => loadPractice({ autoFallback: true });
  }
}

function renderPracticeCard() {
  const host = $("#practiceArea");
  const list = state.practiceQuestions;
  if (!list.length) {
    const labelMap = { due: "当前没有到期需要复习的题目", mistakes: "太棒了！当前没有活跃错题", unseen: "所有题目都已经刷过啦" };
    const tip = labelMap[state.practiceMode] || "当前筛选条件下没有题目";
    host.innerHTML = `
      <div class="empty-state">
        <div style="font-size:28px;margin-bottom:8px;">✨</div>
        <div>${esc(tip)}</div>
        <button class="btn btn-primary btn-sm" id="btnResetFilters" style="margin-top:14px;" type="button">重置筛选 · 查看全部题目</button>
      </div>
    `;
    const br = $("#btnResetFilters");
    if (br) br.onclick = () => {
      state.practiceChapter = ""; state.practiceType = ""; state.practiceMode = "all"; state.locateResult = null;
      $("#practiceSearch").value = ""; loadPractice();
    };
    return;
  }

  const q = list[state.practiceIndex];
  if (state.subjectId) {
    const lastMap = safeJsonParse(localStorage.getItem(LAST_Q_KEY), {});
    lastMap[String(state.subjectId)] = q.id;
    safeSetItem(LAST_Q_KEY, JSON.stringify(lastMap));
  }

  const srs = q.srs || {};
  const diffText = q.difficulty === 1 ? "基础" : q.difficulty === 3 ? "拔高" : "重点";
  const isChoice = (q.options || []).length > 0;
  const isMulti = q.q_type === "多选题";
  const isObjective = isChoice || q.q_type === "填空题";
  const correctSet = new Set(
    q.q_type === "判断题"
      ? [String(q.answer_md || "").trim().slice(0, 1)]
      : String(q.answer_md || "").toUpperCase().replace(/[^A-D]/g, "").split("").filter(Boolean)
  );
  const stepsHtml = (q.steps || []).slice(0, state.showAnswer ? q.steps.length : state.revealedSteps);
  const hasMoreSteps = (q.steps || []).length > state.revealedSteps && !state.showAnswer;
  // #1 客观题已自动作答评分后隐藏手动评分条，避免重复记账
  const showRatingBar = !isObjective || !state.gradedResult;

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
        <div style="display:flex;align-items:center;gap:8px;">
          <button class="btn btn-ghost btn-sm" id="btnOpenPad" type="button">✏️ 打草稿</button>
          <span class="muted">${state.practiceIndex + 1} / ${list.length}</span>
        </div>
      </div>

      <div class="q-stem">${formatTextWithMath(q.stem_md)}</div>

      ${state.gradedResult ? `<div class="grade-banner ${state.gradedResult.correct ? "ok" : "err"}">${esc(state.gradedResult.message)}</div>` : ""}

      ${
        isChoice
          ? `<div class="q-options">${q.options.map((opt, idx) => {
              const key = optionKey(opt, idx, q.q_type);
              const cls = ["q-option"];
              if (state.selectedChoices.has(key)) cls.push("selected");
              if (state.gradedResult) {
                if (correctSet.has(key)) cls.push("correct");
                else if (state.selectedChoices.has(key)) cls.push("wrong");
              }
              return `<button type="button" class="${cls.join(" ")}" data-opt-key="${esc(key)}">${formatTextWithMath(opt)}</button>`;
            }).join("")}</div>`
          : q.q_type === "填空题"
            ? `<div class="search-locate-row" style="margin-bottom:14px;">
                <input type="text" id="fillBlankInput" placeholder="可在此输入你的答案再对照解析..." />
                <button class="btn btn-primary btn-sm" id="btnCheckBlank" type="button">比对答案</button>
              </div>`
            : ""
      }

      <div class="btn-group">
        ${isMulti && !state.gradedResult ? `<button class="btn btn-primary btn-sm" id="btnSubmitMulti" type="button">提交多选答案</button>` : ""}
        ${hasMoreSteps ? `<button class="btn btn-ghost btn-sm" id="btnNextStep" type="button">提示下一步 (${state.revealedSteps}/${q.steps.length})</button>` : ""}
        <button class="btn btn-ghost btn-sm" id="btnToggleAns" type="button">${state.showAnswer ? "隐藏答案解析" : "直接看答案与计算步骤"}</button>
      </div>

      ${
        state.showAnswer || stepsHtml.length
          ? `<div class="solution-box">
              ${state.showAnswer && q.answer_md ? `<div class="answer-line">标准答案：${formatTextWithMath(q.answer_md)}</div>` : ""}
              ${stepsHtml.length ? `<div class="muted" style="margin-bottom:6px;font-weight:700;">计算步骤与解析：</div><ol class="steps-list">${stepsHtml.map((st) => `<li>${formatTextWithMath(st)}</li>`).join("")}</ol>` : ""}
            </div>`
          : ""
      }

      ${
        showRatingBar
          ? `<div class="rating-bar">
              <button class="btn btn-danger" data-rate="again" type="button">😣 不会（入错题）</button>
              <button class="btn btn-warn" data-rate="hard" type="button">🤔 模糊（1天后）</button>
              <button class="btn btn-ok" data-rate="good" type="button">😎 掌握（拉长间隔）</button>
            </div>`
          : `<div class="muted" style="margin-top:12px;text-align:center;">已自动记录本题复习进度 · 左滑或点「下一题」继续</div>`
      }

      <div class="note-box">
        <textarea id="qNoteInput" rows="2" placeholder="记录易错点或解题心得...">${esc(srs.note || "")}</textarea>
        <div style="margin-top:6px;display:flex;justify-content:flex-end;">
          <button class="btn btn-ghost btn-sm" id="btnSaveNote" type="button">保存笔记</button>
        </div>
      </div>

      <div class="practice-nav">
        <button class="btn btn-ghost btn-sm" id="btnPrevQ" type="button" ${state.practiceIndex === 0 ? "disabled" : ""}>← 上一题</button>
        <button class="btn btn-ghost btn-sm" id="btnNextQ" type="button" ${state.practiceIndex >= list.length - 1 ? "disabled" : ""}>下一题 →</button>
      </div>
    </div>
  `;

  renderMath($("#activeQuestionCard"));

  const btnToggleCand = $("#btnToggleLocateCand");
  if (btnToggleCand) btnToggleCand.onclick = () => { state.showLocateCandidates = !state.showLocateCandidates; renderPracticeCard(); };
  const btnEditLoc = $("#btnEditLocateText");
  if (btnEditLoc) btnEditLoc.onclick = () => openLocateModal(state.locateResult?.query || "");
  const btnClearLoc = $("#btnClearLocate");
  if (btnClearLoc) btnClearLoc.onclick = () => { state.locateResult = null; state.showLocateCandidates = false; renderPracticeCard(); };
  $$("[data-cand-qid]").forEach((btn) => {
    btn.onclick = () => {
      const idx = state.practiceQuestions.findIndex((item) => item.id === Number(btn.dataset.candQid));
      if (idx >= 0) { state.practiceIndex = idx; state.showLocateCandidates = false; resetQuestionUIState(); renderPracticeCard(); }
    };
  });

  $("#btnOpenPad").onclick = () => openSplitPad(q);

  const cardEl = $("#activeQuestionCard");
  if (cardEl) {
    let sx = 0, sy = 0;
    cardEl.addEventListener("touchstart", (e) => {
      if (e.touches.length !== 1 || e.target.closest("button, textarea, input")) { sx = 0; return; }
      sx = e.touches[0].clientX; sy = e.touches[0].clientY;
    }, { passive: true });
    cardEl.addEventListener("touchend", (e) => {
      if (!sx || !e.changedTouches.length) return;
      const dx = e.changedTouches[0].clientX - sx;
      const dy = e.changedTouches[0].clientY - sy;
      sx = 0;
      if (Math.abs(dx) > 72 && Math.abs(dx) > Math.abs(dy) * 1.6) {
        if (dx < 0 && state.practiceIndex < list.length - 1) { state.practiceIndex += 1; state.locateResult = null; resetQuestionUIState(); renderPracticeCard(); }
        else if (dx > 0 && state.practiceIndex > 0) { state.practiceIndex -= 1; state.locateResult = null; resetQuestionUIState(); renderPracticeCard(); }
      }
    }, { passive: true });
  }

  async function recordObjectiveResult(isCorrect, okMsg, errMsg, starReward = 1) {
    const rating = isCorrect ? (state.usedHint ? "hard" : "good") : "again";
    state.gradedResult = { correct: isCorrect, message: isCorrect ? okMsg : errMsg };
    state.showAnswer = true;
    try {
      const res = await api(`/api/questions/${q.id}/review`, { method: "POST", body: JSON.stringify({ rating, mode: "practice" }) });
      q.srs = res.srs;
    } catch (e) {
      showToast(`进度记录失败：${e.message}`);
    }
    renderPracticeCard();
    if (isCorrect) {
      try { addMascotStar(starReward); spawnStarFx(); mascotReact("happy", `太强啦！星光 +${starReward} 🌟`); } catch { /* ignore */ }
    } else {
      try { mascotReact("cheer", "没关系～已收进错题本，看一眼步骤就会啦 ✨"); } catch { /* ignore */ }
    }
  }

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
        const ok = correctSet.has(key);
        await recordObjectiveResult(
          ok,
          `✅ 回答正确！标准答案：${q.answer_md}`,
          `❌ 选错了（你选了 ${key}，正确答案是 ${q.answer_md}），已自动加入错题本`,
          1
        );
      }
    };
  });

  const btnMulti = $("#btnSubmitMulti");
  if (btnMulti) {
    btnMulti.onclick = async () => {
      if (!state.selectedChoices.size) { showToast("请至少勾选一个选项"); return; }
      const picked = Array.from(state.selectedChoices).sort().join("");
      const expected = Array.from(correctSet).sort().join("");
      await recordObjectiveResult(
        picked === expected,
        `✅ 全部选对！标准答案：${expected}`,
        `❌ 你选了 ${picked}，正确答案是 ${expected}，已加入错题本`,
        2
      );
    };
  }

  const btnCheckBlank = $("#btnCheckBlank");
  if (btnCheckBlank) {
    btnCheckBlank.onclick = async () => {
      const userVal = $("#fillBlankInput").value;
      const smart = getPrefs().smartBlank;
      const norm = (v) => smart ? String(v || "").toLowerCase().replace(/\s+/g, "").replace(/[＋]/g, "+").replace(/[－—]/g, "-").replace(/[＝]/g, "=") : String(v || "").trim();
      const ok = norm(userVal) === norm(q.answer_md) && norm(userVal) !== "";
      await recordObjectiveResult(
        ok,
        `✅ 答对了！标准答案：${q.answer_md}`,
        `❌ 不太一致（你填了「${userVal || "空"}」，标准答案：${q.answer_md}），已加入错题本`,
        1
      );
    };
  }

  const btnStep = $("#btnNextStep");
  if (btnStep) btnStep.onclick = () => { state.usedHint = true; state.revealedSteps += 1; renderPracticeCard(); };
  $("#btnToggleAns").onclick = () => { state.showAnswer = !state.showAnswer; renderPracticeCard(); };
  $("#btnPrevQ").onclick = () => { if (state.practiceIndex > 0) { state.practiceIndex -= 1; state.locateResult = null; resetQuestionUIState(); renderPracticeCard(); } };
  $("#btnNextQ").onclick = () => { if (state.practiceIndex < list.length - 1) { state.practiceIndex += 1; state.locateResult = null; resetQuestionUIState(); renderPracticeCard(); } };
  $("#btnSaveNote").onclick = async () => {
    const note = $("#qNoteInput").value;
    await api(`/api/questions/${q.id}/note`, { method: "POST", body: JSON.stringify({ note }) });
    q.srs.note = note; showToast("笔记已保存");
  };
  $$("[data-rate]").forEach((btn) => {
    btn.onclick = async () => {
      const rating = btn.dataset.rate;
      const note = $("#qNoteInput").value;
      const res = await api(`/api/questions/${q.id}/review`, { method: "POST", body: JSON.stringify({ rating, mode: "practice", note }) });
      q.srs = res.srs;
      showToast(rating === "again" ? "已加入错题本，10分钟后可重刷" : rating === "hard" ? `已安排 ${res.srs.interval_days} 天后复习` : `掌握 +1，${res.srs.interval_days} 天后复习`);
      if (state.practiceIndex < list.length - 1) { state.practiceIndex += 1; state.locateResult = null; resetQuestionUIState(); }
      renderPracticeCard();
      if (rating === "good") { try { addMascotStar(1); mascotReact("happy", "掌握 +1，稳步上分 ✨"); } catch { /* ignore */ } }
      else if (rating === "again") { try { mascotReact("cheer", "加油呀，错题本帮你记住啦～"); } catch { /* ignore */ } }
    };
  });
}

/* ---------------- 错题本 (#9 真正涨掌握度 + 精准直达题号) ---------------- */
async function loadMistakes() {
  if (!state.subjectId) return;
  const data = await api(`/api/questions?subject_id=${state.subjectId}&mode=${state.mistakeMode}`);
  const list = data.questions || [];
  const host = $("#mistakesList");
  if (!list.length) {
    host.innerHTML = `<div class="empty-state">${state.mistakeMode === "mistakes" ? "太棒了！目前没有活跃错题 🎉" : "当前没有到期需要复习的题目 🎉"}</div>`;
    return;
  }
  host.innerHTML = list.map((q) => `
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
        <button class="btn btn-primary btn-sm" data-drill="${q.id}" type="button">去重刷</button>
        <button class="btn btn-ok btn-sm" data-resolve="${q.id}" type="button">标为已掌握</button>
      </div>
    </div>
  `).join("");
  renderMath(host);
  // #8 & #9 去重刷：先清 chapter/type/搜索再跳到具体这道题
  $$("[data-drill]").forEach((btn) => {
    btn.onclick = () => {
      const qid = Number(btn.dataset.drill);
      state.practiceChapter = ""; state.practiceType = ""; $("#practiceSearch").value = "";
      state.practiceMode = state.mistakeMode; state.locateResult = null;
      switchView("practice", { targetQuestionId: qid });
    };
  });
  // #9 标为已掌握：调 2 次或写入良好 SRS（直接调 /review good 两次确保出队并涨掌握度）
  $$("[data-resolve]").forEach((btn) => {
    btn.onclick = async () => {
      const qid = Number(btn.dataset.resolve);
      await api(`/api/questions/${qid}/review`, { method: "POST", body: JSON.stringify({ rating: "good", mode: "resolve" }) });
      await api(`/api/questions/${qid}/review`, { method: "POST", body: JSON.stringify({ rating: "good", mode: "resolve" }) });
      showToast("已标为掌握并移出错题本"); loadMistakes();
    };
  });
}

/* ---------------- 公式速查卡 (#11 按 due_at 排序 + 显示待复习数) ---------------- */
async function loadFlashcards() {
  if (!state.subjectId) return;
  const qs = state.fcChapter ? `?subject_id=${state.subjectId}&chapter_id=${state.fcChapter}` : `?subject_id=${state.subjectId}`;
  const data = await api(`/api/flashcards${qs}`);
  const raw = data.flashcards || [];
  const now = nowIso();
  raw.sort((a, b) => {
    const ad = a.due_at || "9999";
    const bd = b.due_at || "9999";
    return ad.localeCompare(bd);
  });
  state.flashcards = raw;
  state.fcDueCount = raw.filter((f) => f.due_at && f.due_at <= now).length;
  state.fcIndex = 0;
  state.fcFlipped = false;
  renderFlashcard();
}

function renderFlashcard() {
  const host = $("#flashcardStage");
  const list = state.flashcards;
  if (!list.length) { $("#fcProgress").textContent = "0 / 0"; host.innerHTML = `<div class="empty-state">当前科目还没有公式卡片</div>`; return; }
  const fc = list[state.fcIndex];
  const dueText = state.fcDueCount ? ` · 待复习 ${state.fcDueCount} 张` : "";
  $("#fcProgress").textContent = `第 ${state.fcIndex + 1} / ${list.length} 张${dueText}`;
  host.innerHTML = `
    <div class="flashcard-wrap">
      <div class="flashcard ${state.fcFlipped ? "flipped" : ""}" id="fcElement">
        <div class="fc-face"><div class="fc-label">${esc(fc.chapter_title)} · 正面</div><div class="fc-body">${formatTextWithMath(fc.front_md)}</div><div class="muted">点击翻转查看公式与要点</div></div>
        <div class="fc-face fc-back"><div class="fc-label">答案 / 核心公式</div><div class="fc-body">${formatTextWithMath(fc.back_md)}</div>${fc.tips_md ? `<div class="fc-tip">💡 ${formatTextWithMath(fc.tips_md)}</div>` : ""}</div>
      </div>
    </div>
    <div class="fc-controls">
      <div class="rating-bar">
        <button class="btn btn-danger" data-fc-rate="again" type="button">再看一次</button>
        <button class="btn btn-warn" data-fc-rate="hard" type="button">有点模糊</button>
        <button class="btn btn-ok" data-fc-rate="good" type="button">已记住</button>
      </div>
      <div class="practice-nav">
        <button class="btn btn-ghost btn-sm" id="fcPrev" type="button">← 上一张</button>
        <button class="btn btn-ghost btn-sm" id="fcNext" type="button">下一张 →</button>
      </div>
    </div>
  `;
  renderMath(host);
  $("#fcElement").onclick = () => { state.fcFlipped = !state.fcFlipped; $("#fcElement").classList.toggle("flipped", state.fcFlipped); };
  $("#fcPrev").onclick = () => { state.fcIndex = (state.fcIndex - 1 + list.length) % list.length; state.fcFlipped = false; renderFlashcard(); };
  $("#fcNext").onclick = () => { state.fcIndex = (state.fcIndex + 1) % list.length; state.fcFlipped = false; renderFlashcard(); };
  $$("[data-fc-rate]").forEach((btn) => {
    btn.onclick = async () => {
      await api(`/api/flashcards/${fc.id}/review`, { method: "POST", body: JSON.stringify({ rating: btn.dataset.fcRate }) });
      showToast(btn.dataset.fcRate === "good" ? "太棒了！已拉长记忆间隔" : "已安排近期重复记忆");
      await loadFlashcards();
    };
  });
}

/* ---------------- 模拟自测 (#10 deadline 计时 + clamp + 自由草稿) ---------------- */
function stopMockTimer() { if (state.mock.timerId) { clearInterval(state.mock.timerId); state.mock.timerId = null; } }
function fmtClock(sec) { return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`; }

async function startMockExam() {
  const count = Math.max(1, Math.min(30, Number($("#mockCount").value) || 10));
  const mins = Math.max(5, Math.min(180, Number($("#mockMinutes").value) || 30));
  $("#mockCount").value = String(count);
  $("#mockMinutes").value = String(mins);
  const data = await api("/api/mock-exam", { method: "POST", body: JSON.stringify({ subject_id: state.subjectId, count }) });
  if (!data.questions.length) { showToast("当前科目还没有可抽取的题目"); return; }
  stopMockTimer();
  state.mock.questions = data.questions;
  state.mock.ratings = {};
  state.mock.deadline = Date.now() + mins * 60000;
  state.mock.active = true;
  $("#mockSetup").hidden = true; $("#mockResult").hidden = true;
  const box = $("#mockActive"); box.hidden = false;
  box.innerHTML = `
    <div class="timer-banner"><span>正在自测（共 ${data.questions.length} 题）</span><div style="display:flex;align-items:center;gap:10px;"><button class="btn btn-ghost btn-sm" id="mockOpenPad" type="button">✏️ 自由草稿</button><span id="mockClock">${fmtClock(mins * 60)}</span></div></div>
    <div class="card-stack">${data.questions.map((q, idx) => `
      <div class="question-card">
        <div class="q-meta"><div class="pill-row"><span class="pill pill-primary">第 ${idx + 1} 题</span><span class="pill">${esc(q.chapter_title)}</span><span class="pill">${esc(q.q_type)}</span></div></div>
        <div class="q-stem">${formatTextWithMath(q.stem_md)}</div>
        ${q.options?.length ? `<div class="q-options">${q.options.map((o) => `<div class="q-option" style="cursor:default;">${formatTextWithMath(o)}</div>`).join("")}</div>` : ""}
        <details><summary style="cursor:pointer;color:var(--primary);font-weight:700;margin-bottom:8px;">展开参考答案与计算步骤</summary><div class="solution-box"><div class="answer-line">答案：${formatTextWithMath(q.answer_md)}</div><ol class="steps-list">${(q.steps || []).map((st) => `<li>${formatTextWithMath(st)}</li>`).join("")}</ol></div></details>
        <div class="btn-group" style="margin-top:12px;">
          <button class="btn btn-ok btn-sm" data-mock-mark="${q.id}:good" type="button">做对了</button>
          <button class="btn btn-warn btn-sm" data-mock-mark="${q.id}:hard" type="button">模糊</button>
          <button class="btn btn-danger btn-sm" data-mock-mark="${q.id}:again" type="button">做错了</button>
        </div>
      </div>`).join("")}</div>
    <div style="margin-top:18px;display:flex;gap:10px;justify-content:flex-end;">
      <button class="btn btn-ghost" id="btnCancelMock" type="button">放弃退出</button>
      <button class="btn btn-primary" id="btnSubmitMock" type="button">交卷并生成诊断</button>
    </div>
  `;
  renderMath(box);
  $("#mockOpenPad").onclick = () => openSplitPad(null);
  state.mock.timerId = setInterval(() => {
    const left = Math.max(0, Math.ceil((state.mock.deadline - Date.now()) / 1000));
    const clk = $("#mockClock"); if (clk) clk.textContent = fmtClock(left);
    if (left === 0) submitMockExam();
  }, 1000);
  $$("[data-mock-mark]").forEach((btn) => {
    btn.onclick = () => {
      const [qid, rating] = btn.dataset.mockMark.split(":");
      state.mock.ratings[qid] = rating;
      btn.closest(".btn-group").querySelectorAll("button").forEach((b) => { b.style.outline = "none"; });
      btn.style.outline = "2px solid var(--primary)";
    };
  });
  $("#btnCancelMock").onclick = () => { stopMockTimer(); state.mock.active = false; $("#mockActive").hidden = true; $("#mockSetup").hidden = false; };
  $("#btnSubmitMock").onclick = submitMockExam;
}

async function submitMockExam() {
  stopMockTimer(); state.mock.active = false;
  let good = 0, hard = 0, again = 0; const weakChapters = new Map();
  for (const q of state.mock.questions) {
    const rating = state.mock.ratings[String(q.id)] || "again";
    if (rating === "good") good += 1; else if (rating === "hard") hard += 1; else again += 1;
    if (rating !== "good") weakChapters.set(q.chapter_title, (weakChapters.get(q.chapter_title) || 0) + 1);
    await api(`/api/questions/${q.id}/review`, { method: "POST", body: JSON.stringify({ rating, mode: "mock" }) });
  }
  const score = Math.round(((good + hard * 0.5) / state.mock.questions.length) * 100);
  $("#mockActive").hidden = true;
  const resEl = $("#mockResult"); resEl.hidden = false;
  resEl.innerHTML = `<div class="panel"><h2>自测完成！得分 ${score} 分</h2><p class="muted">做对 ${good} 题 · 模糊 ${hard} 题 · 错题/未作答 ${again} 题</p>${weakChapters.size ? `<div style="margin:14px 0;"><strong>建议重点复习：</strong>${Array.from(weakChapters.entries()).map(([k, v]) => `${esc(k)}（${v}题）`).join("、")}</div>` : `<div style="margin:14px 0;color:var(--ok);font-weight:700;">全部答对！</div>`}<div class="btn-group"><button class="btn btn-primary" id="btnMockRetry" type="button">再来一套</button><button class="btn btn-ghost" id="btnMockMistakes" type="button">去错题本复盘</button></div></div>`;
  $("#btnMockRetry").onclick = () => { resEl.hidden = true; $("#mockSetup").hidden = false; };
  $("#btnMockMistakes").onclick = () => switchView("mistakes");
}

/* ---------------- #4 多页 / 双指缩放 / IndexedDB / 删页 / 高度持久化草稿板 ---------------- */
function openSplitPad(q) {
  if (q) {
    $("#splitQMeta").textContent = `${q.q_type} · 第 ${state.practiceIndex + 1} 题`;
    const optsHtml = (q.options || []).length
      ? `<div class="split-q-opts">${q.options.map((o) => `<div class="split-q-opt">${formatTextWithMath(o)}</div>`).join("")}</div>`
      : "";
    $("#splitQBody").innerHTML = `${formatTextWithMath(q.stem_md)}${optsHtml}`;
    renderMath($("#splitQuestionPane"));
  } else {
    $("#splitQMeta").textContent = "自由草稿";
    $("#splitQBody").innerHTML = `<span class="muted">单指书写 · 双指自由缩放与拖动 · 笔迹自动保存至 IndexedDB</span>`;
  }
  $("#padDrawer").hidden = false;
  drawerPad?.resize();
}

function createScratchpad(canvasEl, { multiPage = false, zoomBtn = null, storageKey = "" } = {}) {
  if (!canvasEl) return null;
  const ctx = canvasEl.getContext("2d");
  let color = "#1e293b", eraser = false;
  let pages = [[]];
  let pageIdx = 0;
  let heightPx = 980;
  let scale = 1, panX = 0, panY = 0;

  if (storageKey) {
    idbGetPad(storageKey).then((saved) => {
      if (saved && Array.isArray(saved.pages) && saved.pages.length) {
        pages = saved.pages;
        pageIdx = Math.min(saved.pageIdx || 0, pages.length - 1);
        if (multiPage && typeof saved.heightPx === "number" && saved.heightPx >= 600) {
          heightPx = saved.heightPx;
          const stage = canvasEl.parentElement;
          if (stage) { stage.style.height = `${heightPx}px`; stage.style.minHeight = `${heightPx}px`; }
        }
        resize();
      }
    });
  }

  let saveTimer = null;
  const persist = () => {
    if (!storageKey) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { idbSetPad(storageKey, { pages, pageIdx, heightPx }); }, 320);
  };

  const activeStrokes = () => pages[pageIdx];
  const pagePointCount = () => activeStrokes().reduce((sum, st) => sum + (st.points?.length || 0), 0);
  const updateZoomLabel = () => { if (zoomBtn) zoomBtn.textContent = `${Math.round(scale * 100)}%`; };

  function redraw() {
    const rect = canvasEl.getBoundingClientRect();
    ctx.clearRect(0, 0, rect.width, rect.height);
    ctx.save();
    ctx.translate(panX, panY);
    ctx.scale(scale, scale);
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    for (const st of activeStrokes()) {
      if (!st.points || st.points.length < 2) continue;
      ctx.save();
      ctx.globalCompositeOperation = st.eraser ? "destination-out" : "source-over";
      ctx.strokeStyle = st.color; ctx.lineWidth = st.width;
      ctx.beginPath(); ctx.moveTo(st.points[0].x, st.points[0].y);
      for (let i = 1; i < st.points.length; i++) ctx.lineTo(st.points[i].x, st.points[i].y);
      ctx.stroke(); ctx.restore();
    }
    ctx.restore();
    if (multiPage && $("#mainPadPageLabel")) $("#mainPadPageLabel").textContent = `${pageIdx + 1} / ${pages.length}`;
    updateZoomLabel();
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

  const toWorld = (clientX, clientY) => {
    const rect = canvasEl.getBoundingClientRect();
    return { x: (clientX - rect.left - panX) / scale, y: (clientY - rect.top - panY) / scale };
  };

  const pointers = new Map();
  let currentStroke = null;
  let pinchState = null;

  canvasEl.addEventListener("pointerdown", (e) => {
    canvasEl.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      if (pagePointCount() > MAX_POINTS_PER_PAGE) {
        showToast("当前页笔迹已达上限，请点「+ 新页」继续书写");
        currentStroke = null; return;
      }
      currentStroke = { color, eraser, width: (eraser ? 22 : (getPrefs().penWidth || 2.6)) / scale, points: [toWorld(e.clientX, e.clientY)] };
      activeStrokes().push(currentStroke);
    } else if (pointers.size === 2) {
      if (currentStroke && currentStroke.points.length < 10) {
        const arr = activeStrokes();
        if (arr[arr.length - 1] === currentStroke) arr.pop();
      }
      currentStroke = null;
      const pts = Array.from(pointers.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
      const rect = canvasEl.getBoundingClientRect();
      pinchState = { dist, scale, panX, panY, midX: (pts[0].x + pts[1].x) / 2 - rect.left, midY: (pts[0].y + pts[1].y) / 2 - rect.top };
      redraw();
    }
  });
  canvasEl.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1 && currentStroke && !pinchState) {
      if (pagePointCount() < MAX_POINTS_PER_PAGE) currentStroke.points.push(toWorld(e.clientX, e.clientY));
      redraw();
    } else if (pointers.size >= 2 && pinchState) {
      const pts = Array.from(pointers.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
      const rect = canvasEl.getBoundingClientRect();
      const midX = (pts[0].x + pts[1].x) / 2 - rect.left, midY = (pts[0].y + pts[1].y) / 2 - rect.top;
      const nextScale = Math.max(0.6, Math.min(3.0, pinchState.scale * (dist / pinchState.dist)));
      const ratio = nextScale / pinchState.scale;
      panX = midX - (pinchState.midX - pinchState.panX) * ratio;
      panY = midY - (pinchState.midY - pinchState.panY) * ratio;
      scale = nextScale; redraw();
    }
  });
  const endPointer = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchState = null;
    if (pointers.size === 0) { if (currentStroke) persist(); currentStroke = null; }
  };
  canvasEl.addEventListener("pointerup", endPointer);
  canvasEl.addEventListener("pointercancel", endPointer);
  window.addEventListener("resize", resize);

  return {
    resize,
    setColor: (c) => { color = c; eraser = false; },
    toggleEraser: () => { eraser = !eraser; return eraser; },
    undo: () => { activeStrokes().pop(); redraw(); persist(); },
    clear: () => { pages[pageIdx] = []; redraw(); persist(); },
    resetZoom: () => { scale = 1; panX = 0; panY = 0; redraw(); },
    addPage: () => { pages.push([]); pageIdx = pages.length - 1; scale = 1; panX = 0; panY = 0; redraw(); persist(); showToast(`已新建第 ${pageIdx + 1} 页草稿`); },
    deletePage: () => {
      if (pages.length <= 1) { pages[0] = []; redraw(); persist(); showToast("已清空第 1 页"); return; }
      pages.splice(pageIdx, 1);
      pageIdx = Math.max(0, pageIdx - 1);
      scale = 1; panX = 0; panY = 0; redraw(); persist();
      showToast(`已删除当前页（剩余 ${pages.length} 页）`);
    },
    prevPage: () => { if (pageIdx > 0) { pageIdx -= 1; scale = 1; panX = 0; panY = 0; redraw(); persist(); } },
    nextPage: () => { if (pageIdx < pages.length - 1) { pageIdx += 1; scale = 1; panX = 0; panY = 0; redraw(); persist(); } },
    extendHeight: () => {
      heightPx = Math.min(4800, heightPx + 480);
      const stage = canvasEl.parentElement;
      if (stage) { stage.style.height = `${heightPx}px`; stage.style.minHeight = `${heightPx}px`; }
      resize(); persist(); showToast("草稿纸已向下加长");
    },
  };
}

let mainPad = null, drawerPad = null;

/* ---------------- 📷 拍题定位 (#7 置信阈值 + 自动重置筛选/chips) ---------------- */
function normalizeMathText(raw) {
  return String(raw || "").toLowerCase()
    .replace(/\$\$?/g, " ")
    .replace(/\\(left|right|displaystyle|limits|cdot|times|quad|qquad|,|;|:)/g, " ")
    .replace(/\\(frac|sqrt|lim|int|sum|begin|end|text|cases)/g, " $1 ")
    .replace(/\\(sin|cos|tan|sec|csc|cot|ln|log|arcsin|arctan|infty|pi|to|ge|le|ne)/g, " $1 ")
    .replace(/[，。！？：；（）【】《》、]/g, " ")
    .replace(/[−–—]/g, "-").replace(/√/g, "sqrt").replace(/∫/g, "int").replace(/∞/g, "infty").replace(/→/g, "to")
    .replace(/[{}^_\\]/g, " ").replace(/\s+/g, " ").trim();
}
function extractCjkBigrams(text) {
  const only = (text.match(/[\u4e00-\u9fff]+/g) || []).join("");
  const set = new Set();
  for (let i = 0; i < only.length - 1; i++) set.add(only.slice(i, i + 2));
  if (only.length === 1) set.add(only);
  return set;
}
function extractMathTokens(text) {
  const tokens = normalizeMathText(text).match(/[a-z]{2,}|\d+/g) || [];
  return new Set(tokens.filter((t) => !["frac", "left", "right", "text", "cases", "begin", "end"].includes(t)));
}
function setOverlap(a, b) {
  if (!a.size || !b.size) return 0;
  let hit = 0; for (const x of a) if (b.has(x)) hit += 1;
  return hit / Math.min(a.size, b.size);
}
function scoreQuestionMatch(queryText, question) {
  const qNorm = normalizeMathText(queryText); if (!qNorm) return 0;
  const stemNorm = normalizeMathText(question.stem_md || "");
  const optNorm = normalizeMathText((question.options || []).join(" "));
  const qBi = extractCjkBigrams(qNorm), sBi = extractCjkBigrams(stemNorm);
  const cjkScore = qBi.size ? setOverlap(qBi, sBi) : 0;
  const qTok = extractMathTokens(qNorm), sTok = extractMathTokens(stemNorm);
  const tokScore = qTok.size ? setOverlap(qTok, sTok) : 0;
  const parts = qNorm.split(/\s+/).filter((p) => p.length >= 2);
  const subScore = parts.length ? parts.filter((p) => stemNorm.includes(p)).length / parts.length : 0;
  const oTok = extractMathTokens(optNorm);
  const optBonus = qTok.size && oTok.size ? Math.min(0.12, setOverlap(qTok, oTok) * 0.12) : 0;
  const base = qBi.size && qTok.size ? cjkScore * 0.45 + tokScore * 0.30 + subScore * 0.25 : qBi.size ? cjkScore * 0.65 + subScore * 0.35 : tokScore * 0.60 + subScore * 0.40;
  return Math.round(Math.min(100, (base + optBonus) * 100));
}
function findTopMatches(queryText, questions, topK = 5) {
  return questions.map((q) => ({ question: q, score: scoreQuestionMatch(queryText, q) })).filter((i) => i.score > 0).sort((a, b) => b.score - a.score).slice(0, topK);
}

function renderLocateBannerHtml(activeQ) {
  if (!state.locateResult || !state.locateResult.candidates.length) return "";
  const activeCand = state.locateResult.candidates.find((c) => c.question.id === activeQ.id);
  if (!activeCand) return ""; // #7 横幅仅在当前题命中候选时显示
  const moreCount = Math.max(0, state.locateResult.candidates.length - 1);
  const label = state.locateResult.confident
    ? `🎯 已精准定位（匹配度 ${activeCand.score}%）`
    : `🔎 最相近的几道题（最高 ${activeCand.score}%）`;
  return `
    <div class="locate-banner">
      <div class="locate-banner-top">
        <span>${label}</span>
        <div class="locate-actions">
          ${moreCount > 0 ? `<button class="btn btn-ghost btn-sm" id="btnToggleLocateCand" type="button">${state.showLocateCandidates ? "收起" : `其他候选 (${moreCount})`}</button>` : ""}
          <button class="btn btn-ghost btn-sm" id="btnEditLocateText" type="button">改字/重拍</button>
          <button class="btn btn-ghost btn-sm" id="btnClearLocate" type="button">✕</button>
        </div>
      </div>
      ${state.showLocateCandidates ? `<div class="locate-candidates">${state.locateResult.candidates.map((c, i) => `<button class="locate-cand-item ${c.question.id === activeQ.id ? "active" : ""}" data-cand-qid="${c.question.id}" type="button"><span>#${i + 1} [${esc(c.question.q_type)}] ${esc(String(c.question.stem_md).replace(/\$+/g, "").slice(0, 34))}…</span><strong>${c.score}%</strong></button>`).join("")}</div>` : ""}
    </div>
  `;
}

function openLocateModal(prefill = "") {
  $("#locateTextInput").value = prefill;
  $("#btnNativePhotoAgain").hidden = !(window.ExamFlowOCR && typeof window.ExamFlowOCR.openPhotoSearch === "function");
  $("#photoLocateModal").hidden = false;
}
function triggerPhotoLocate() {
  if (window.ExamFlowOCR && typeof window.ExamFlowOCR.openPhotoSearch === "function") window.ExamFlowOCR.openPhotoSearch();
  else openLocateModal("");
}
async function runLocateByText(queryText) {
  const text = String(queryText || "").trim();
  if (!text) { showToast("请输入或识别题目关键词"); return; }
  const sid = state.subjectId || state.overview?.active_subject_id;
  // #7 定位前清空筛选条件并同步 chips
  state.practiceChapter = ""; state.practiceType = ""; state.practiceMode = "all";
  $("#practiceSearch").value = "";
  updateFilterLabels();

  const data = await api(`/api/questions${sid ? `?subject_id=${sid}` : ""}`);
  const allQs = data.questions || [];
  const candidates = findTopMatches(text, allQs, 5);
  if (!candidates.length) { showToast("未匹配到相似题目，换几个关键词试试"); openLocateModal(text); return; }
  const top1 = candidates[0].score;
  const top2 = candidates[1]?.score || 0;
  const confident = top1 >= 45 && (top1 - top2 >= 10);

  $("#photoLocateModal").hidden = true;
  state.practiceQuestions = allQs;
  state.practiceIndex = Math.max(0, allQs.findIndex((q) => q.id === candidates[0].question.id));
  state.locateResult = { query: text, candidates, confident };
  state.showLocateCandidates = !confident; // 低置信度默认展开候选
  resetQuestionUIState(); state.showAnswer = true;
  state.view = "practice";
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === "view-practice"));
  $$(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === "practice"));
  $$(".m-nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === "practice"));
  renderPracticeCard();
  try { mascotReact("happy", confident ? `找到啦！匹配度 ${top1}%～` : `帮你挑出最相近的 ${candidates.length} 题啦～`); } catch { /* ignore */ }
}
window.__onPhotoSearchStatus = (msg) => showToast(msg || "正在识别中...");
window.__onPhotoSearchResult = (payload) => {
  if (!payload || payload.error) { showToast(payload?.error || "识别失败，请重试"); openLocateModal(""); return; }
  runLocateByText(payload.text || "");
};

/* ---------------- ✦ 猫娘挂宠（Ya1/Ya2.mp3 + 图片压缩 + 贴边吸附 + 长按菜单） ---------------- */
let mascotBubbleIdx = 0, mascotBubbleTimer = null, mascotBubbleTarget = null;
let d1Audio = null, d2Audio = null;

function initDuckSounds() {
  const y1Src = window.__EXAMFLOW_AUDIO_Y1__ || (location.protocol === "file:" ? "./audio/Ya1.mp3" : "/assets/audio/Ya1.mp3");
  const y2Src = window.__EXAMFLOW_AUDIO_Y2__ || (location.protocol === "file:" ? "./audio/Ya2.mp3" : "/assets/audio/Ya2.mp3");
  try { d1Audio = new Audio(y1Src); d1Audio.preload = "auto"; d2Audio = new Audio(y2Src); d2Audio.preload = "auto"; } catch { /* ignore */ }
}
function playMascotSound(kind = "down", force = false) {
  if (!force && !getPrefs().mascotSound) return;
  const a = kind === "down" ? d1Audio : d2Audio;
  if (!a) return;
  try { a.currentTime = 0; a.volume = 0.7; a.play().catch(() => {}); } catch { /* ignore */ }
}
function spawnStarFx() {
  const layer = $("#starFxLayer"); if (!layer) return;
  const widget = $("#mascotWidget");
  const rect = widget ? widget.getBoundingClientRect() : { left: window.innerWidth - 70, top: window.innerHeight - 130, width: 60, height: 60 };
  const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 3;
  ["✦", "★", "✨", "✧"].forEach((sym, i) => {
    for (let k = 0; k < 2; k++) {
      const el = document.createElement("span"); el.className = "star-particle"; el.textContent = sym;
      el.style.left = `${cx}px`; el.style.top = `${cy}px`;
      const angle = (Math.PI * 2 * (i * 2 + k)) / 8 + (Math.random() - 0.5) * 0.35;
      const dist = 36 + Math.random() * 44;
      el.style.setProperty("--tx", `${Math.cos(angle) * dist}px`);
      el.style.setProperty("--ty", `${Math.sin(angle) * dist - 20}px`);
      el.style.color = k === 0 ? "#fde047" : "#ff7a59";
      layer.appendChild(el); setTimeout(() => el.remove(), 950);
    }
  });
}

function getMascotLevel(stars) {
  const tiers = [[0, "Lv.1 星芽"], [10, "Lv.2 微光"], [25, "Lv.3 流星"], [50, "Lv.4 星环"], [90, "Lv.5 银河学霸"]];
  let cur = tiers[0][1]; for (const [min, name] of tiers) if (stars >= min) cur = name; return cur;
}
function addMascotStar(n = 1) {
  try {
    savePrefs({ mascotStars: (getPrefs().mascotStars || 0) + n });
    const badge = $("#mascotLevelBadge");
    if (badge) { const s = getPrefs().mascotStars; badge.textContent = `${getMascotLevel(s)} · ${s} 星光`; }
  } catch { /* ignore */ }
}

function clampMascotPos() {
  const widget = $("#mascotWidget");
  if (!widget || widget.hidden || !widget.style.left) return;
  const w = Math.max(widget.offsetWidth || 82, Number(getPrefs().mascotSize) || 82);
  const h = Math.max(widget.offsetHeight || 82, Number(getPrefs().mascotSize) || 82);
  const pad = 8;
  const maxX = Math.max(pad, window.innerWidth - w - pad);
  const maxY = Math.max(pad, window.innerHeight - h - (window.innerWidth <= 900 ? 82 : 12));
  const nextLeft = Math.max(pad, Math.min(maxX, parseFloat(widget.style.left) || maxX));
  const nextTop = Math.max(pad, Math.min(maxY, parseFloat(widget.style.top) || maxY));
  widget.style.left = `${Math.round(nextLeft)}px`; widget.style.top = `${Math.round(nextTop)}px`;
  widget.classList.toggle("flipped-x", nextLeft + w / 2 < window.innerWidth / 2);
}

function renderMascotAvatar() {
  const host = $("#mascotAvatar"); if (!host) return;
  const src = localStorage.getItem(MASCOT_IMG_KEY) || window.__EXAMFLOW_MASCOT_SRC__ || (location.protocol === "file:" ? "./mascot.png" : "/mascot.png");
  host.innerHTML = `<img src="${src}" alt="Gemini猫娘挂宠" />`;
}
function showMascotBubble(text, ms = 3800, targetView = null) {
  const b = $("#mascotBubble"); if (!b) return;
  mascotBubbleTarget = targetView; b.textContent = text; b.hidden = false;
  clearTimeout(mascotBubbleTimer);
  mascotBubbleTimer = setTimeout(() => { b.hidden = true; mascotBubbleTarget = null; }, ms);
}
function mascotReact(mood, text) { renderMascotAvatar(); showMascotBubble(text, 3600, null); if (mood === "happy") playMascotSound("up"); }

function nextMascotStatusBubble() {
  const active = state.overview?.subjects?.find((s) => s.id === state.subjectId) || state.overview?.subjects?.[0];
  const custom = (getPrefs().customQuotes || []).map((t) => ({ text: t, target: null }));
  const queue = [
    { text: active?.days_left != null ? `距 ${active.name} 考试还有 ${active.days_left} 天～` : "去设置页设定考试日期吧！", target: "dashboard" },
    { text: `今天已刷 ${state.overview?.reviewed_today || 0} 题 · 掌握 ${active?.mastery_pct || 0}%`, target: "practice" },
    { text: active?.mistake_questions ? `还有 ${active.mistake_questions} 道错题（点气泡直达）` : "错题本清空啦！太强了", target: "mistakes" },
    { text: "公式提示：对称区间 [-a,a] 先看奇偶性（点气泡翻卡）", target: "flashcards" },
    { text: `${getMascotLevel(getPrefs().mascotStars || 0)} · ${getPrefs().mascotStars || 0} 星光 🌟`, target: "settings" },
    ...custom,
  ];
  const item = queue[mascotBubbleIdx % queue.length]; mascotBubbleIdx += 1;
  showMascotBubble(item.text, 5500, item.target);
}

function openMascotMenu() {
  const p = getPrefs();
  $("#mmSizeCycle").textContent = `📏 切换大小（当前 ${p.mascotSize}px）`;
  $("#mmToggleSound").textContent = p.mascotSound ? "🔇 静音小黄鸭音效" : "🔊 开启小黄鸭音效";
  $("#mascotMenuBackdrop").hidden = false;
}

// #3 压缩自定义挂宠图至最长边 256px JPEG(0.85)，防止撑爆 5MB localStorage
function compressImageToDataUrl(file, maxSide = 256, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("解析图片失败"));
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function initMascot() {
  initDuckSounds();
  const widget = $("#mascotWidget"), restore = $("#mascotRestore"), bubble = $("#mascotBubble");
  if (!widget || !restore) return;
  const pref = safeJsonParse(localStorage.getItem(MASCOT_PREF_KEY), {});
  if (pref.hidden) { widget.hidden = true; restore.hidden = false; }
  if (typeof pref.left === "number" && typeof pref.top === "number") {
    widget.style.left = `${pref.left}px`; widget.style.top = `${pref.top}px`;
    widget.style.right = "auto"; widget.style.bottom = "auto";
    clampMascotPos();
  }
  renderMascotAvatar();

  if (bubble) bubble.onclick = () => { if (mascotBubbleTarget) { switchView(mascotBubbleTarget); bubble.hidden = true; } };

  let startX = 0, startY = 0, originX = 0, originY = 0, moved = false, dragging = false, longPressTimer = null, longPressed = false;
  const avatar = $("#mascotAvatar");
  avatar.addEventListener("pointerdown", (e) => {
    dragging = true; moved = false; longPressed = false;
    startX = e.clientX; startY = e.clientY;
    const rect = widget.getBoundingClientRect(); originX = rect.left; originY = rect.top;
    avatar.classList.add("pressed"); playMascotSound("down");
    clearTimeout(longPressTimer);
    longPressTimer = setTimeout(() => {
      if (dragging && !moved) { longPressed = true; dragging = false; avatar.classList.remove("pressed"); openMascotMenu(); }
    }, 520);
    avatar.setPointerCapture(e.pointerId);
  });
  avatar.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX, dy = e.clientY - startY;
    if (Math.abs(dx) + Math.abs(dy) > 7) { moved = true; clearTimeout(longPressTimer); }
    if (!moved) return;
    const w = Math.max(avatar.offsetWidth || 82, Number(getPrefs().mascotSize) || 82);
    const h = Math.max(avatar.offsetHeight || 82, Number(getPrefs().mascotSize) || 82);
    const pad = 8;
    const maxX = Math.max(pad, window.innerWidth - w - pad);
    const maxY = Math.max(pad, window.innerHeight - h - (window.innerWidth <= 900 ? 82 : 12));
    const left = Math.max(pad, Math.min(maxX, originX + dx));
    const top = Math.max(pad, Math.min(maxY, originY + dy));
    widget.style.left = `${left}px`; widget.style.top = `${top}px`;
    widget.style.right = "auto"; widget.style.bottom = "auto";
    widget.classList.toggle("flipped-x", left + w / 2 < window.innerWidth / 2);
  });
  const finishPointer = () => {
    clearTimeout(longPressTimer);
    if (!dragging) return;
    dragging = false; avatar.classList.remove("pressed");
    if (longPressed) return;
    playMascotSound("up");
    if (moved) {
      const rect = widget.getBoundingClientRect();
      const w = Math.max(rect.width || 82, Number(getPrefs().mascotSize) || 82);
      const pad = 8;
      const snapRight = rect.left + w / 2 >= window.innerWidth / 2;
      const snappedLeft = snapRight ? Math.max(pad, window.innerWidth - w - pad) : pad;
      widget.classList.add("snapping");
      widget.style.left = `${Math.round(snappedLeft)}px`;
      widget.classList.toggle("flipped-x", !snapRight);
      setTimeout(() => widget.classList.remove("snapping"), 260);
      const cur = safeJsonParse(localStorage.getItem(MASCOT_PREF_KEY), {});
      safeSetItem(MASCOT_PREF_KEY, JSON.stringify({ ...cur, left: Math.round(snappedLeft), top: Math.round(rect.top) }));
    } else {
      nextMascotStatusBubble();
    }
  };
  avatar.addEventListener("pointerup", finishPointer);
  avatar.addEventListener("pointercancel", finishPointer);
  avatar.addEventListener("contextmenu", (e) => { e.preventDefault(); openMascotMenu(); });
  window.addEventListener("resize", clampMascotPos);

  const hideMascot = () => {
    widget.hidden = true; restore.hidden = false;
    const cur = safeJsonParse(localStorage.getItem(MASCOT_PREF_KEY), {});
    safeSetItem(MASCOT_PREF_KEY, JSON.stringify({ ...cur, hidden: true }));
  };
  const showMascot = () => {
    widget.hidden = false; restore.hidden = true;
    const cur = safeJsonParse(localStorage.getItem(MASCOT_PREF_KEY), {});
    safeSetItem(MASCOT_PREF_KEY, JSON.stringify({ ...cur, hidden: false }));
    clampMascotPos();
  };

  $("#mascotCollapse").onclick = hideMascot;
  restore.onclick = () => { showMascot(); mascotReact("happy", "我回来陪你复习啦 ✨"); };
  $("#mascotMenuClose").onclick = () => { $("#mascotMenuBackdrop").hidden = true; };
  $("#mascotMenuBackdrop").onclick = (e) => { if (e.target === $("#mascotMenuBackdrop")) $("#mascotMenuBackdrop").hidden = true; };
  $("#mmSizeCycle").onclick = () => {
    const order = [64, 82, 96];
    const next = order[(order.indexOf(Number(getPrefs().mascotSize)) + 1) % order.length];
    savePrefs({ mascotSize: next }); openMascotMenu(); showToast(`挂宠尺寸已切换为 ${next}px`);
  };
  $("#mmToggleSound").onclick = () => { savePrefs({ mascotSound: !getPrefs().mascotSound }); openMascotMenu(); };
  $("#mmChangeImg").onclick = () => { $("#mascotMenuBackdrop").hidden = true; $("#mascotCustomFile").click(); };
  $("#mmResetPos").onclick = () => { $("#mascotMenuBackdrop").hidden = true; $("#btnResetMascotPos").click(); };
  $("#mmOpenSettings").onclick = () => { $("#mascotMenuBackdrop").hidden = true; switchView("settings"); };
  $("#mmHide").onclick = () => { $("#mascotMenuBackdrop").hidden = true; hideMascot(); showToast("已隐藏，点右下角 ✦ 可随时召唤"); };

  $("#mascotCustomFile").onchange = async (e) => {
    const file = e.target.files?.[0]; if (!file) return;
    try {
      const compressed = await compressImageToDataUrl(file, 256, 0.85);
      if (safeSetItem(MASCOT_IMG_KEY, compressed)) {
        renderMascotAvatar();
        showMascotBubble("新造型换好啦 ✨（已自动压缩优化）", 2600);
      }
    } catch (err) {
      showToast(err.message || "换图失败");
    }
    e.target.value = "";
  };
}

/* ---------------- 设置页与反馈页 ---------------- */
function renderSettingsView() {
  const p = getPrefs();
  const theme = document.documentElement.getAttribute("data-theme") || "macaron";
  $$("[data-set-theme]").forEach((b) => b.classList.toggle("active", b.dataset.setTheme === theme));
  $$("[data-set-font]").forEach((b) => b.classList.toggle("active", b.dataset.setFont === p.fontScale));
  $$("[data-set-pen]").forEach((b) => b.classList.toggle("active", Number(b.dataset.setPen) === Number(p.penWidth)));
  $$("[data-set-size]").forEach((b) => b.classList.toggle("active", Number(b.dataset.setSize) === Number(p.mascotSize)));
  if ($("#setPadPaperLabel")) $("#setPadPaperLabel").textContent = paperLabel(p.padPaper);
  const toggleBtnStyle = (el, on, onText, offText) => { if (!el) return; el.textContent = on ? onText : offText; el.className = `btn btn-sm ${on ? "btn-primary" : "btn-ghost"}`; };
  toggleBtnStyle($("#setMascotShowBtn"), !$("#mascotWidget").hidden, "已开启", "已隐藏");
  toggleBtnStyle($("#setMascotSoundBtn"), p.mascotSound, "已开启", "已静音");
  toggleBtnStyle($("#setShuffleBtn"), p.shuffleDefault, "已开启", "已关闭");
  toggleBtnStyle($("#setSmartBlankBtn"), p.smartBlank, "已开启", "已关闭");
  if ($("#mascotLevelBadge")) $("#mascotLevelBadge").textContent = `${getMascotLevel(p.mascotStars || 0)} · ${p.mascotStars || 0} 星光`;
  const active = state.overview?.subjects?.find((s) => s.id === state.subjectId) || state.overview?.subjects?.[0];
  if ($("#setExamDate") && active) $("#setExamDate").value = active.exam_date || "";
  const qList = $("#customQuotesList");
  if (qList) {
    qList.innerHTML = (p.customQuotes || []).map((qt, i) => `<span class="quote-chip">${esc(qt)} <button type="button" data-del-quote="${i}">×</button></span>`).join("");
    $$("[data-del-quote]").forEach((btn) => { btn.onclick = () => { const arr = [...(getPrefs().customQuotes || [])]; arr.splice(Number(btn.dataset.delQuote), 1); savePrefs({ customQuotes: arr }); renderSettingsView(); }; });
  }
}

function renderFeedbackView() {
  const active = state.overview?.subjects?.find((s) => s.id === state.subjectId) || state.overview?.subjects?.[0];
  $("#diagPreview").textContent = [
    `ExamFlow: ${APP_VERSION}`,
    `Mode: ${isOfflineMode() ? "离线单文件/APK" : "Web服务"}`,
    `Theme: ${document.documentElement.getAttribute("data-theme")}`,
    `KaTeX: ${typeof window.renderMathInElement === "function" ? "已加载" : "未加载"}`,
    `OCR/原生快照: ${window.ExamFlowOCR ? "可用" : "无"} / ${window.ExamFlowStore ? "可用" : "无"}`,
    `科目/题量: ${active ? `${active.name} (${active.total_questions}题)` : "无"}`,
    `Screen: ${window.innerWidth}x${window.innerHeight}`,
  ].join("\n");
}

// #5 导出新格式 { version: 2, exportedAt, db }
async function exportBackupAction() {
  const dbObj = isOfflineMode() ? loadOfflineDB() : await api(`/api/overview`);
  const wrapper = isOfflineMode() ? { version: 2, exportedAt: nowIso(), db: dbObj } : dbObj;
  const text = JSON.stringify(wrapper, null, 2);
  const filename = `examflow-backup-${localDay(new Date())}.json`;
  if (window.ExamFlowNative && typeof window.ExamFlowNative.shareBackupJson === "function") {
    window.ExamFlowNative.shareBackupJson(filename, text);
    showToast("已调起系统保存 / 分享菜单"); return;
  }
  const blob = new Blob([text], { type: "application/json;charset=utf-8" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = filename; a.click(); URL.revokeObjectURL(a.href);
  showToast("备份文件已导出");
}

// #5 & #6 统一自动识别「备份」与「题库包」
async function handleUnifiedImportFile(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const trimmed = text.trim();
    const isJson = file.name.toLowerCase().endsWith(".json") || trimmed.startsWith("{");
    if (isJson) {
      const parsed = JSON.parse(text);
      const candidateDb = parsed && parsed.db && Array.isArray(parsed.db.subjects) ? parsed.db : parsed;
      const isBackup = Array.isArray(candidateDb?.subjects) && !candidateDb.subject && (Array.isArray(candidateDb.questions) || typeof candidateDb.nextId === "number");
      if (isBackup) {
        if (!isOfflineMode()) { showToast("当前为电脑服务模式，备份恢复仅限离线/APK模式"); return; }
        if (!window.confirm("检测到这是一个进度备份文件，确定用它覆盖恢复本地进度与题库吗？")) return;
        const normalized = normalizeOfflineDBShape(candidateDb);
        if (!normalized) { showToast("备份数据结构异常，已取消恢复"); return; }
        saveOfflineDB(normalized);
        state.subjectId = null; state.chapters = []; state.practiceIndex = 0; state.fcIndex = 0; state.locateResult = null;
        await loadOverview(); await loadChapters();
        const resEl = $("#importResult"); if (resEl) { resEl.hidden = false; resEl.textContent = `已从备份恢复：${normalized.subjects.length} 个科目、${normalized.questions.length} 道题`; }
        showToast("已恢复备份并刷新");
        return;
      }
      const res = await api("/api/import", { method: "POST", body: JSON.stringify({ format: "json", payload: parsed }) });
      const resEl = $("#importResult"); if (resEl) { resEl.hidden = false; resEl.textContent = `导入成功：${res.subject_name} 新增 ${res.questions_added} 题、更新 ${res.questions_updated} 题、新增 ${res.flashcards_added} 张公式卡`; }
      state.subjectId = res.subject_id; state.locateResult = null;
      await loadChapters(); await loadOverview(); showToast(`已导入 ${res.subject_name}`);
    } else {
      const res = await api("/api/import", { method: "POST", body: JSON.stringify({ format: "markdown", subject_name: file.name.replace(/\.(md|txt)$/i, "") || "新科目", content: text }) });
      const resEl = $("#importResult"); if (resEl) { resEl.hidden = false; resEl.textContent = `导入成功：${res.subject_name} 新增 ${res.questions_added} 题、更新 ${res.questions_updated} 题`; }
      state.subjectId = res.subject_id; state.locateResult = null;
      await loadChapters(); await loadOverview(); showToast(`已导入 ${res.subject_name}`);
    }
  } catch (err) {
    showToast(`导入失败：${err.message}`);
  }
}

function bindEvents() {
  $("#themeToggle").onclick = toggleTheme;
  $("#mobileThemeToggle").onclick = toggleTheme;
  $("#hubThemeCard").onclick = toggleTheme;
  $("#mobilePadBtn").onclick = () => openSplitPad(state.practiceQuestions[state.practiceIndex] || null);

  $$("[data-view]").forEach((btn) => { btn.onclick = () => switchView(btn.dataset.view); });
  $$("[data-goto]").forEach((btn) => { btn.onclick = () => switchView(btn.dataset.goto); });

  const openSubjectPicker = () => {
    const subs = state.overview?.subjects || [];
    if (!subs.length) return;
    openPickerSheet("选择复习科目", subs.map((s) => ({ value: s.id, label: `${s.name}（${s.total_questions}题）` })), state.subjectId, async (val) => {
      state.subjectId = Number(val); state.practiceChapter = ""; state.practiceType = ""; state.fcChapter = "";
      state.practiceIndex = 0; state.fcIndex = 0; state.locateResult = null;
      await loadChapters(); switchView(state.view);
    });
  };
  $("#desktopSubjectBtn").onclick = openSubjectPicker;
  $("#mobileSubjectBtn").onclick = openSubjectPicker;

  // #8 「复习到期题」先清 chapter/type/搜索再跳 due
  $("#btnStartDue").onclick = () => {
    state.practiceChapter = ""; state.practiceType = ""; $("#practiceSearch").value = "";
    state.practiceMode = "due"; state.locateResult = null;
    switchView("practice");
  };

  $("#chipChapter").onclick = () => {
    openPickerSheet("选择章节", [{ value: "", label: "全部章节" }, ...state.chapters.map((c) => ({ value: c.id, label: c.title }))], state.practiceChapter, (val) => {
      state.practiceChapter = val; state.practiceIndex = 0; state.locateResult = null; loadPractice();
    });
  };
  $("#chipType").onclick = () => {
    const types = ["", "判断题", "选择题", "填空题", "多选题", "解答题"];
    openPickerSheet("选择题型", types.map((t) => ({ value: t, label: t || "全部题型" })), state.practiceType, (val) => {
      state.practiceType = val; state.practiceIndex = 0; state.locateResult = null; loadPractice();
    });
  };
  $("#chipMode").onclick = () => {
    const modes = [["all", "全部题目"], ["unseen", "仅未刷过"], ["due", "到期应复习"], ["mistakes", "仅错题"]];
    openPickerSheet("筛选题目范围", modes.map(([v, l]) => ({ value: v, label: l })), state.practiceMode, (val) => {
      state.practiceMode = val; state.practiceIndex = 0; state.locateResult = null; loadPractice();
    });
  };
  $("#chipFcChapter").onclick = () => {
    openPickerSheet("公式卡章节", [{ value: "", label: "全部章节" }, ...state.chapters.map((c) => ({ value: c.id, label: c.title }))], state.fcChapter, (val) => {
      state.fcChapter = val; state.fcIndex = 0; loadFlashcards();
    });
  };
  $("#pickerSheetClose").onclick = () => { $("#pickerSheetBackdrop").hidden = true; };
  $("#pickerSheetBackdrop").onclick = (e) => { if (e.target === $("#pickerSheetBackdrop")) $("#pickerSheetBackdrop").hidden = true; };

  $("#practiceSearch").oninput = () => { clearTimeout(bindEvents._st); bindEvents._st = setTimeout(() => { state.locateResult = null; loadPractice(); }, 220); };

  $$("#mistakeFilter .seg-btn").forEach((btn) => {
    btn.onclick = () => { $$("#mistakeFilter .seg-btn").forEach((b) => b.classList.remove("active")); btn.classList.add("active"); state.mistakeMode = btn.dataset.mode; loadMistakes(); };
  });

  $("#btnStartMock").onclick = startMockExam;

  $("#btnPhotoLocate").onclick = triggerPhotoLocate;
  $("#hubPhotoLocateCard").onclick = triggerPhotoLocate;
  $("#btnCloseLocateModal").onclick = () => { $("#photoLocateModal").hidden = true; };
  $("#btnNativePhotoAgain").onclick = () => { $("#photoLocateModal").hidden = true; window.ExamFlowOCR?.openPhotoSearch(); };
  $("#btnRunTextLocate").onclick = () => runLocateByText($("#locateTextInput").value);

  mainPad = createScratchpad($("#mainScratchCanvas"), { multiPage: true, zoomBtn: $("#mainPadZoomReset"), storageKey: "examflow_pad_main_v1" });
  drawerPad = createScratchpad($("#drawerScratchCanvas"), { multiPage: false, zoomBtn: $("#drawerZoomReset"), storageKey: "examflow_pad_split_v1" });
  const bgClasses = ["paper-grid", "paper-lined", ""];
  $$("[data-color]").forEach((btn) => { btn.onclick = () => { $$("[data-color]").forEach((b) => b.classList.remove("active")); btn.classList.add("active"); mainPad.setColor(btn.dataset.color); $("#mainPadEraser").classList.remove("btn-primary"); }; });
  $("#mainPadBack").onclick = () => switchView("more");
  $("#mainPadEraser").onclick = (e) => e.target.classList.toggle("btn-primary", mainPad.toggleEraser());
  $("#mainPadUndo").onclick = () => mainPad.undo();
  $("#mainPadClear").onclick = () => mainPad.clear();
  $("#mainPadPrevPage").onclick = () => mainPad.prevPage();
  $("#mainPadNextPage").onclick = () => mainPad.nextPage();
  $("#mainPadAddPage").onclick = () => mainPad.addPage();
  if ($("#mainPadDelPage")) $("#mainPadDelPage").onclick = () => mainPad.deletePage();
  $("#mainPadZoomReset").onclick = () => mainPad.resetZoom();
  $("#mainPadExtend").onclick = () => mainPad.extendHeight();
  $("#mainPadBg").onclick = () => {
    const next = bgClasses[(bgClasses.indexOf(getPrefs().padPaper) + 1) % bgClasses.length];
    savePrefs({ padPaper: next });
  };

  $$("[data-drawer-color]").forEach((btn) => { btn.onclick = () => { $$("[data-drawer-color]").forEach((b) => b.classList.remove("active")); btn.classList.add("active"); drawerPad.setColor(btn.dataset.drawerColor); }; });
  $("#drawerEraser").onclick = () => drawerPad.toggleEraser();
  $("#drawerUndo").onclick = () => drawerPad.undo();
  $("#drawerClear").onclick = () => drawerPad.clear();
  $("#drawerZoomReset").onclick = () => drawerPad.resetZoom();
  $("#drawerExpand").onclick = () => { $("#padDrawer").hidden = true; switchView("scratchpad"); };
  $("#drawerClose").onclick = () => { $("#padDrawer").hidden = true; };

  const divider = $("#splitDivider"), qPane = $("#splitQuestionPane");
  if (divider && qPane) {
    let resizing = false;
    divider.addEventListener("pointerdown", (e) => { resizing = true; divider.setPointerCapture(e.pointerId); });
    divider.addEventListener("pointermove", (e) => {
      if (!resizing) return;
      const pct = Math.max(18, Math.min(66, (e.clientY / window.innerHeight) * 100));
      qPane.style.height = `${pct}%`; drawerPad?.resize();
    });
    const stopR = () => { resizing = false; drawerPad?.resize(); };
    divider.addEventListener("pointerup", stopR);
    divider.addEventListener("pointercancel", stopR);
  }

  // #6 两个导入入口统一识别
  $("#quickImportFile").onchange = (e) => { handleUnifiedImportFile(e.target.files?.[0]); e.target.value = ""; };
  $("#importBackupInput").onchange = (e) => { handleUnifiedImportFile(e.target.files?.[0]); e.target.value = ""; };
  $("#setImportBackupInput").onchange = (e) => { handleUnifiedImportFile(e.target.files?.[0]); e.target.value = ""; };
  $("#btnExportBackup").onclick = exportBackupAction;
  $("#setExportBtn").onclick = exportBackupAction;

  $$("#importFormatTabs .seg-btn").forEach((btn) => {
    btn.onclick = () => {
      $$("#importFormatTabs .seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active"); state.importFormat = btn.dataset.fmt;
      $("#mdMetaFields").hidden = state.importFormat !== "markdown";
    };
  });
  $("#createSubjectForm").onsubmit = async (e) => {
    e.preventDefault();
    const res = await api("/api/subjects", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(e.target).entries())) });
    state.subjectId = res.id; e.target.reset(); showToast(`科目「${res.name}」已创建`);
    await loadChapters(); await loadOverview();
  };
  $("#importForm").onsubmit = async (e) => {
    e.preventDefault();
    const content = $("#importContent").value.trim(); if (!content) { showToast("请先输入题库内容"); return; }
    try {
      const payload = state.importFormat === "json" ? { format: "json", payload: content } : { format: "markdown", subject_name: $("#importSubjectName").value.trim() || "未命名科目", content };
      const res = await api("/api/import", { method: "POST", body: JSON.stringify(payload) });
      const resEl = $("#importResult"); resEl.hidden = false;
      resEl.textContent = `导入成功：${res.subject_name} 新增 ${res.questions_added} 题、更新 ${res.questions_updated} 题、新增 ${res.flashcards_added} 张公式卡`;
      state.subjectId = res.subject_id; await loadChapters(); await loadOverview();
    } catch (err) { showToast(err.message); }
  };

  $$("[data-set-theme]").forEach((b) => { b.onclick = () => { applyTheme(b.dataset.setTheme); renderSettingsView(); }; });
  $$("[data-set-font]").forEach((b) => { b.onclick = () => { savePrefs({ fontScale: b.dataset.setFont }); renderSettingsView(); showToast("字号已更新"); }; });
  $$("[data-set-pen]").forEach((b) => { b.onclick = () => { savePrefs({ penWidth: Number(b.dataset.setPen) }); renderSettingsView(); showToast("画笔粗细已更新"); }; });
  $$("[data-set-size]").forEach((b) => { b.onclick = () => { savePrefs({ mascotSize: Number(b.dataset.setSize) }); renderSettingsView(); showToast(`挂宠尺寸已设为 ${b.dataset.setSize}px`); }; });
  $("#setPadPaperBtn").onclick = () => {
    openPickerSheet("默认草稿纸", [{ value: "paper-grid", label: "网格纸" }, { value: "paper-lined", label: "横线纸" }, { value: "", label: "空白纸" }], getPrefs().padPaper, (v) => {
      savePrefs({ padPaper: v }); renderSettingsView();
    });
  };
  $("#setMascotShowBtn").onclick = () => { if ($("#mascotWidget").hidden) $("#mascotRestore").click(); else $("#mascotCollapse").click(); renderSettingsView(); };
  $("#setMascotSoundBtn").onclick = () => { savePrefs({ mascotSound: !getPrefs().mascotSound }); renderSettingsView(); };
  $("#btnTestSound").onclick = () => { playMascotSound("down", true); setTimeout(() => playMascotSound("up", true), 120); };
  $("#btnAddQuote").onclick = () => {
    const v = $("#newQuoteInput").value.trim(); if (!v) return;
    savePrefs({ customQuotes: [...(getPrefs().customQuotes || []), v] }); $("#newQuoteInput").value = ""; renderSettingsView(); showToast("已添加到挂宠气泡");
  };
  $("#btnChangeMascotImg").onclick = () => $("#mascotCustomFile").click();
  $("#btnResetMascotImg").onclick = () => { localStorage.removeItem(MASCOT_IMG_KEY); renderMascotAvatar(); showToast("已恢复默认猫娘挂宠"); };
  $("#btnResetMascotPos").onclick = () => {
    const cur = safeJsonParse(localStorage.getItem(MASCOT_PREF_KEY), {}); delete cur.left; delete cur.top; cur.hidden = false;
    safeSetItem(MASCOT_PREF_KEY, JSON.stringify(cur));
    const w = $("#mascotWidget"); w.hidden = false; w.style.left = ""; w.style.top = ""; w.style.right = ""; w.style.bottom = ""; w.classList.remove("flipped-x");
    $("#mascotRestore").hidden = true; renderSettingsView(); showToast("已恢复右下角默认位置");
  };
  $("#btnSaveExamDate").onclick = async () => {
    if (!state.subjectId) return;
    await api(`/api/subjects/${state.subjectId}/exam-date`, { method: "POST", body: JSON.stringify({ exam_date: $("#setExamDate").value }) });
    showToast("考试日期已更新"); await loadOverview();
  };
  $("#setShuffleBtn").onclick = () => { savePrefs({ shuffleDefault: !getPrefs().shuffleDefault }); renderSettingsView(); };
  $("#setSmartBlankBtn").onclick = () => { savePrefs({ smartBlank: !getPrefs().smartBlank }); renderSettingsView(); };
  $("#setResetProgressBtn").onclick = async () => {
    if (!state.subjectId || !window.confirm("确定重置当前科目刷题进度、错题、公式卡和笔记吗？（题库本身不会删除）")) return;
    await api(`/api/subjects/${state.subjectId}/reset-progress`, { method: "POST" });
    showToast("刷题与卡片进度已重置"); await loadOverview();
  };

  $("#btnCopyDiag").onclick = async () => {
    try { await navigator.clipboard.writeText($("#diagPreview").textContent); showToast("诊断信息已复制"); }
    catch { showToast("请长按上方文字手动复制"); }
  };
  $("#btnCopyGhUrl").onclick = async () => {
    try { await navigator.clipboard.writeText(GH_REPO_URL); showToast("GitHub 地址已复制"); }
    catch { showToast(GH_REPO_URL); }
  };
}

async function init() {
  applyAllPrefs();
  if (!isOfflineMode() && "serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  bindEvents();
  // #13 initMascot 包 try/catch 防白屏
  try { initMascot(); } catch { /* ignore */ }
  await loadOverview();
  await loadChapters();
  renderSettingsView();
  renderFeedbackView();
}

init();
