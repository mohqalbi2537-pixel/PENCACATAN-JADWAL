"use strict";

const STORAGE_KEYS = {
  schedules: "jadwalku_v1_schedules",
  categories: "jadwalku_v1_categories",
  theme: "jadwalku_v1_theme",
  notif: "jadwalku_v1_notif",
  notified: "jadwalku_v1_notified",
  snooze: "jadwalku_v1_snooze"
};

const REMINDER_META = {
  none: "Tanpa pengingat",
  "0": "Tepat waktu",
  "5": "5 menit sebelum",
  "15": "15 menit sebelum",
  "30": "30 menit sebelum",
  "60": "1 jam sebelum"
};

const DEFAULT_NOTIF_SETTINGS = {
  enabled: true,
  sound: true,
  defaultLead: "15"
};

const REMINDER_CHECK_MS = 15000;
const SNOOZE_MS = 5 * 60000;
const GRACE_WINDOW_MS = 15 * 60000;
const NOTIFIED_RETENTION_MS = 7 * 24 * 60 * 60000;

const DEFAULT_CATEGORIES = ["Kerja", "Belajar", "Pribadi", "Kesehatan"];

const PRIORITY_META = {
  high: { label: "Prioritas Tinggi", rank: 3, cls: "tag-high" },
  medium: { label: "Prioritas Sedang", rank: 2, cls: "tag-med" },
  low: { label: "Prioritas Rendah", rank: 1, cls: "tag-low" }
};

const REPEAT_META = {
  none: "",
  daily: "Harian",
  weekly: "Mingguan"
};

const MONTH_NAMES = [
  "Januari", "Februari", "Maret", "April", "Mei", "Juni",
  "Juli", "Agustus", "September", "Oktober", "November", "Desember"
];

const DAY_NAMES = [
  "Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"
];

const state = {
  schedules: [],
  categories: [...DEFAULT_CATEGORIES],
  activeTab: "all",
  activeCategory: "all",
  selectedDate: null,
  search: "",
  priority: "all",
  sort: "date_asc",
  calYear: new Date().getFullYear(),
  calMonth: new Date().getMonth(),
  theme: "light",
  notif: { ...DEFAULT_NOTIF_SETTINGS },
  notifiedMap: {},
  snoozeMap: {},
  reminderQueue: [],
  activeReminder: null,
  storageWarning: "",
  pendingConfirm: null,
  lastFocused: null
};

let toastTimer = null;
let reminderTimer = null;
let summaryTimer = null;
let audioCtx = null;

function $(id) {
  return document.getElementById(id);
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function todayISO() {
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

function nowTimeHM() {
  const now = new Date();
  return `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
}

function addDaysISO(iso, days) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

function formatDateID(iso, includeDay = true) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  const base = `${d} ${MONTH_NAMES[m - 1]} ${y}`;
  return includeDay ? `${DAY_NAMES[dt.getDay()]}, ${base}` : base;
}

function generateId() {
  return "sch_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
}

function isOverdue(item) {
  if (item.done) return false;
  const today = todayISO();
  if (item.date < today) return true;
  if (item.date === today) {
    const compareTime = item.endTime || item.startTime;
    if (compareTime && compareTime < nowTimeHM()) return true;
  }
  return false;
}

function parseLocalDateTime(iso, hm) {
  if (!iso || !hm) return null;
  const [y, m, d] = iso.split("-").map(Number);
  const [hh, mm] = hm.split(":").map(Number);
  if ([y, m, d, hh, mm].some((n) => Number.isNaN(n))) return null;
  return new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
}

function getReminderLead(value) {
  const key = String(value ?? "none");
  return Object.prototype.hasOwnProperty.call(REMINDER_META, key) ? key : "none";
}

function reminderTriggerKey(item) {
  const lead = getReminderLead(item.reminder);
  return `${item.id}|${item.date}|${item.startTime}|${lead}`;
}

function clearItemReminderState(itemId) {
  let changed = false;
  Object.keys(state.notifiedMap).forEach((k) => {
    if (k.startsWith(`${itemId}|`)) {
      delete state.notifiedMap[k];
      changed = true;
    }
  });
  if (changed) saveNotifiedMap();

  if (Object.prototype.hasOwnProperty.call(state.snoozeMap, itemId)) {
    delete state.snoozeMap[itemId];
    saveSnoozeMap();
  }

  state.reminderQueue = state.reminderQueue.filter((r) => r.scheduleId !== itemId);
  if (state.activeReminder && state.activeReminder.scheduleId === itemId) {
    showNextReminder();
  }
}

function loadStorage() {
  try {
    const rawSchedules = localStorage.getItem(STORAGE_KEYS.schedules);
    if (rawSchedules) {
      const parsed = JSON.parse(rawSchedules);
      if (Array.isArray(parsed)) state.schedules = parsed;
    }
    const rawCats = localStorage.getItem(STORAGE_KEYS.categories);
    if (rawCats) {
      const parsed = JSON.parse(rawCats);
      if (Array.isArray(parsed) && parsed.length > 0) {
        state.categories = parsed.filter((c) => typeof c === "string" && c.trim());
      }
    }
    const savedTheme = localStorage.getItem(STORAGE_KEYS.theme);
    if (savedTheme === "dark" || savedTheme === "light") {
      state.theme = savedTheme;
    }
    const rawNotif = localStorage.getItem(STORAGE_KEYS.notif);
    if (rawNotif) {
      const parsed = JSON.parse(rawNotif);
      if (parsed && typeof parsed === "object") {
        state.notif = {
          enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : DEFAULT_NOTIF_SETTINGS.enabled,
          sound: typeof parsed.sound === "boolean" ? parsed.sound : DEFAULT_NOTIF_SETTINGS.sound,
          defaultLead: getReminderLead(parsed.defaultLead ?? DEFAULT_NOTIF_SETTINGS.defaultLead)
        };
      }
    }
    const rawNotified = localStorage.getItem(STORAGE_KEYS.notified);
    if (rawNotified) {
      const parsed = JSON.parse(rawNotified);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const cutoff = Date.now() - NOTIFIED_RETENTION_MS;
        Object.entries(parsed).forEach(([k, ts]) => {
          if (typeof ts === "number" && ts >= cutoff) state.notifiedMap[k] = ts;
        });
      }
    }
    const rawSnooze = localStorage.getItem(STORAGE_KEYS.snooze);
    if (rawSnooze) {
      const parsed = JSON.parse(rawSnooze);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        state.snoozeMap = parsed;
      }
    }
  } catch (err) {
    state.storageWarning = "Penyimpanan browser tidak dapat diakses. Data mungkin tidak tersimpan setelah halaman ditutup.";
  }
}

function saveSchedules() {
  try {
    localStorage.setItem(STORAGE_KEYS.schedules, JSON.stringify(state.schedules));
  } catch (err) {
    showToast("Gagal menyimpan data ke browser.");
  }
}

function saveCategories() {
  try {
    localStorage.setItem(STORAGE_KEYS.categories, JSON.stringify(state.categories));
  } catch (err) {
    showToast("Gagal menyimpan kategori.");
  }
}

function saveNotifSettings() {
  try {
    localStorage.setItem(STORAGE_KEYS.notif, JSON.stringify(state.notif));
  } catch (_) {
    showToast("Gagal menyimpan pengaturan notifikasi.");
  }
}

function saveNotifiedMap() {
  try {
    localStorage.setItem(STORAGE_KEYS.notified, JSON.stringify(state.notifiedMap));
  } catch (_) {
    /* ignore */
  }
}

function saveSnoozeMap() {
  try {
    localStorage.setItem(STORAGE_KEYS.snooze, JSON.stringify(state.snoozeMap));
  } catch (_) {
    /* ignore */
  }
}

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.setAttribute("data-theme", theme);
  const btn = $("btnTheme");
  const label = $("themeLabel");
  if (btn && label) {
    btn.setAttribute("aria-pressed", theme === "dark" ? "true" : "false");
    label.textContent = theme === "dark" ? "Terang" : "Gelap";
  }
  try {
    localStorage.setItem(STORAGE_KEYS.theme, theme);
  } catch (_) {
    /* ignore */
  }
}

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
}

function showAlert(msg) {
  const banner = $("alertBanner");
  if (!msg) {
    banner.hidden = true;
    banner.textContent = "";
    return;
  }
  banner.textContent = msg;
  banner.hidden = false;
}

function renderSummary() {
  const today = todayISO();
  const todayItems = state.schedules.filter((s) => s.date === today);
  const doneToday = todayItems.filter((s) => s.done).length;
  const remainingToday = todayItems.length - doneToday;
  const overdueCount = state.schedules.filter((s) => isOverdue(s)).length;
  const totalDone = state.schedules.filter((s) => s.done).length;
  const pct = todayItems.length ? Math.round((doneToday / todayItems.length) * 100) : 0;

  $("todayDateLabel").textContent = formatDateID(today);
  $("heroRemaining").textContent = String(remainingToday);
  $("heroCaption").textContent =
    todayItems.length === 0
      ? "belum ada jadwal untuk hari ini"
      : remainingToday === 0
      ? "semua jadwal hari ini selesai"
      : "jadwal belum selesai hari ini";

  $("progressText").textContent = `${doneToday} dari ${todayItems.length} selesai`;
  $("progressPct").textContent = `${pct}%`;
  $("todayProgressFill").style.width = `${pct}%`;
  $("todayProgressBar").setAttribute("aria-valuenow", String(pct));

  $("statDone").textContent = String(totalDone);
  $("statOverdue").textContent = String(overdueCount);

  if (state.storageWarning && overdueCount > 0) {
    showAlert(`${state.storageWarning} Ada juga ${overdueCount} jadwal yang sudah melewati waktu.`);
  } else if (state.storageWarning) {
    showAlert(state.storageWarning);
  } else if (overdueCount > 0) {
    showAlert(`Ada ${overdueCount} jadwal yang sudah melewati waktu. Silakan periksa tab Terlewat.`);
  } else {
    showAlert("");
  }

  // Update tab counts
  const weekEnd = addDaysISO(today, 6);
  $("countAll").textContent = String(state.schedules.length);
  $("countToday").textContent = String(todayItems.length);
  $("countWeek").textContent = String(
    state.schedules.filter((s) => !s.done && s.date >= today && s.date <= weekEnd).length
  );
  $("countOverdue").textContent = String(overdueCount);
  $("countDone").textContent = String(totalDone);
}

function renderCalendar() {
  const { calYear, calMonth } = state;
  $("calMonthLabel").textContent = `${MONTH_NAMES[calMonth]} ${calYear}`;

  const grid = $("calGrid");
  grid.innerHTML = "";

  const firstDay = new Date(calYear, calMonth, 1);
  // Senin = 0, Minggu = 6
  const startOffset = (firstDay.getDay() + 6) % 7;
  const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
  const prevMonthDays = new Date(calYear, calMonth, 0).getDate();
  const today = todayISO();

  const datesWithItems = new Set(state.schedules.map((s) => s.date));
  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;

  for (let i = 0; i < totalCells; i++) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cal-day";

    let dayNum;
    let cellYear = calYear;
    let cellMonth = calMonth;

    if (i < startOffset) {
      dayNum = prevMonthDays - startOffset + i + 1;
      cellMonth -= 1;
      if (cellMonth < 0) {
        cellMonth = 11;
        cellYear -= 1;
      }
      btn.classList.add("is-other");
    } else if (i >= startOffset + daysInMonth) {
      dayNum = i - (startOffset + daysInMonth) + 1;
      cellMonth += 1;
      if (cellMonth > 11) {
        cellMonth = 0;
        cellYear += 1;
      }
      btn.classList.add("is-other");
    } else {
      dayNum = i - startOffset + 1;
    }

    const iso = `${cellYear}-${pad2(cellMonth + 1)}-${pad2(dayNum)}`;
    btn.dataset.date = iso;
    btn.setAttribute("aria-label", formatDateID(iso));

    if (iso === today) btn.classList.add("is-today");
    if (iso === state.selectedDate) {
      btn.classList.add("is-selected");
      btn.setAttribute("aria-pressed", "true");
    } else {
      btn.setAttribute("aria-pressed", "false");
    }

    const numSpan = document.createElement("span");
    numSpan.textContent = String(dayNum);
    btn.appendChild(numSpan);

    if (datesWithItems.has(iso)) {
      const dot = document.createElement("span");
      dot.className = "cal-dot";
      dot.setAttribute("aria-hidden", "true");
      btn.appendChild(dot);
    }

    btn.addEventListener("click", () => {
      if (state.selectedDate === iso) {
        state.selectedDate = null;
      } else {
        state.selectedDate = iso;
        state.activeTab = "all";
        updateTabButtons();
      }
      renderCalendar();
      renderList();
    });

    grid.appendChild(btn);
  }

  const info = $("calSelectedInfo");
  const resetBtn = $("btnResetDate");
  if (state.selectedDate) {
    info.textContent = formatDateID(state.selectedDate);
    resetBtn.hidden = false;
  } else {
    info.textContent = "Menampilkan semua tanggal";
    resetBtn.hidden = true;
  }
}

function renderCategories() {
  const wrap = $("categoryChips");
  wrap.innerHTML = "";

  const allBtnWrap = document.createElement("div");
  allBtnWrap.className = "chip-wrap" + (state.activeCategory === "all" ? " active" : "");
  const allBtn = document.createElement("button");
  allBtn.type = "button";
  allBtn.className = "chip-btn";
  allBtn.textContent = "Semua Kategori";
  allBtn.setAttribute("aria-pressed", state.activeCategory === "all" ? "true" : "false");
  allBtn.addEventListener("click", () => {
    state.activeCategory = "all";
    renderCategories();
    renderList();
  });
  allBtnWrap.appendChild(allBtn);
  wrap.appendChild(allBtnWrap);

  state.categories.forEach((cat) => {
    const chipWrap = document.createElement("div");
    chipWrap.className = "chip-wrap" + (state.activeCategory === cat ? " active" : "");

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip-btn";
    btn.textContent = cat;
    btn.setAttribute("aria-pressed", state.activeCategory === cat ? "true" : "false");
    btn.addEventListener("click", () => {
      state.activeCategory = cat;
      renderCategories();
      renderList();
    });
    chipWrap.appendChild(btn);

    if (!DEFAULT_CATEGORIES.includes(cat)) {
      const del = document.createElement("button");
      del.type = "button";
      del.className = "chip-del";
      del.textContent = "×";
      del.setAttribute("aria-label", `Hapus kategori ${cat}`);
      del.addEventListener("click", () => {
        openConfirm(`Hapus kategori "${cat}"? Jadwal yang memakai kategori ini akan dipindah ke "Pribadi".`, () => {
          state.categories = state.categories.filter((c) => c !== cat);
          state.schedules.forEach((s) => {
            if (s.category === cat) s.category = "Pribadi";
          });
          if (state.activeCategory === cat) state.activeCategory = "all";
          saveCategories();
          saveSchedules();
          renderAll();
          showToast(`Kategori "${cat}" dihapus.`);
        });
      });
      chipWrap.appendChild(del);
    }

    wrap.appendChild(chipWrap);
  });

  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.className = "chip-add";
  addBtn.textContent = "+ Kategori";
  addBtn.addEventListener("click", openCategoryModal);
  wrap.appendChild(addBtn);

  // Sync select inside schedule form
  const select = $("fieldCategory");
  const currentVal = select.value;
  select.innerHTML = "";
  state.categories.forEach((cat) => {
    const opt = document.createElement("option");
    opt.value = cat;
    opt.textContent = cat;
    select.appendChild(opt);
  });
  if (state.categories.includes(currentVal)) {
    select.value = currentVal;
  }
}

function getFilteredSchedules() {
  const today = todayISO();
  const weekEnd = addDaysISO(today, 6);
  const query = state.search.trim().toLowerCase();

  let list = state.schedules.filter((item) => {
    if (state.selectedDate && item.date !== state.selectedDate) return false;

    if (!state.selectedDate) {
      if (state.activeTab === "today" && item.date !== today) return false;
      if (state.activeTab === "week" && (item.done || item.date < today || item.date > weekEnd)) return false;
      if (state.activeTab === "overdue" && !isOverdue(item)) return false;
      if (state.activeTab === "done" && !item.done) return false;
    }

    if (state.activeCategory !== "all" && item.category !== state.activeCategory) return false;
    if (state.priority !== "all" && item.priority !== state.priority) return false;

    if (query) {
      const hay = `${item.title} ${item.notes || ""} ${item.category}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }

    return true;
  });

  list.sort((a, b) => {
    if (state.sort === "date_asc") {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      return (a.startTime || "").localeCompare(b.startTime || "");
    }
    if (state.sort === "date_desc") {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      return (b.startTime || "").localeCompare(a.startTime || "");
    }
    if (state.sort === "priority") {
      const ra = PRIORITY_META[a.priority]?.rank || 0;
      const rb = PRIORITY_META[b.priority]?.rank || 0;
      if (rb !== ra) return rb - ra;
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      return (a.startTime || "").localeCompare(b.startTime || "");
    }
    return (b.createdAt || 0) - (a.createdAt || 0);
  });

  return list;
}

function renderList() {
  const container = $("scheduleList");
  const subtitle = $("scheduleSubtitle");
  const today = todayISO();

  if (state.selectedDate) {
    subtitle.textContent = `Jadwal pada ${formatDateID(state.selectedDate)}`;
  } else {
    const labels = {
      all: "Semua kegiatan yang sudah dicatat",
      today: `Jadwal hari ini (${formatDateID(today)})`,
      week: "Jadwal belum selesai untuk 7 hari ke depan",
      overdue: "Jadwal yang melewati waktu dan belum selesai",
      done: "Daftar kegiatan yang sudah diselesaikan"
    };
    subtitle.textContent = labels[state.activeTab] || labels.all;
  }

  const items = getFilteredSchedules();
  container.innerHTML = "";

  if (items.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";

    const title = document.createElement("p");
    title.className = "empty-title";
    title.textContent =
      state.schedules.length === 0
        ? "Belum ada jadwal yang dicatat"
        : "Tidak ada jadwal yang cocok";

    const desc = document.createElement("p");
    desc.className = "empty-desc";
    desc.textContent =
      state.schedules.length === 0
        ? "Mulai catat kegiatan harian Anda agar waktu lebih teratur."
        : "Coba ubah filter tanggal, kategori, atau kata kunci pencarian.";

    const actions = document.createElement("div");
    actions.className = "empty-actions";

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "btn btn-primary";
    addBtn.textContent = "+ Tambah Jadwal";
    addBtn.addEventListener("click", () => openScheduleModal());
    actions.appendChild(addBtn);

    if (state.schedules.length > 0) {
      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "btn";
      clearBtn.textContent = "Reset Filter";
      clearBtn.addEventListener("click", resetFilters);
      actions.appendChild(clearBtn);
    }

    empty.appendChild(title);
    empty.appendChild(desc);
    empty.appendChild(actions);
    container.appendChild(empty);
    return;
  }

  let lastDate = null;
  const shouldGroupByDate = state.sort === "date_asc" || state.sort === "date_desc";

  items.forEach((item) => {
    if (shouldGroupByDate && item.date !== lastDate) {
      lastDate = item.date;
      const grp = document.createElement("div");
      grp.className = "date-group-label";
      const suffix = item.date === today ? " (Hari Ini)" : item.date === addDaysISO(today, 1) ? " (Besok)" : "";
      grp.textContent = formatDateID(item.date) + suffix;
      container.appendChild(grp);
    }

    const overdue = isOverdue(item);
    const card = document.createElement("article");
    card.className = "sch-item" + (item.done ? " is-done" : overdue ? " is-overdue" : "");

    const checkBtn = document.createElement("button");
    checkBtn.type = "button";
    checkBtn.className = "check-btn";
    checkBtn.textContent = item.done ? "✓" : "";
    checkBtn.setAttribute("aria-pressed", item.done ? "true" : "false");
    checkBtn.setAttribute(
      "aria-label",
      item.done ? `Tandai "${item.title}" belum selesai` : `Tandai "${item.title}" selesai`
    );
    checkBtn.addEventListener("click", () => toggleDone(item.id));
    card.appendChild(checkBtn);

    const body = document.createElement("div");
    body.className = "sch-body";

    const top = document.createElement("div");
    top.className = "sch-top";

    const titleEl = document.createElement("h3");
    titleEl.className = "sch-title";
    titleEl.textContent = item.title;
    top.appendChild(titleEl);

    const timeEl = document.createElement("span");
    timeEl.className = "sch-time";
    timeEl.textContent = item.endTime ? `${item.startTime} - ${item.endTime}` : item.startTime;
    top.appendChild(timeEl);
    body.appendChild(top);

    if (item.notes) {
      const notesEl = document.createElement("p");
      notesEl.className = "sch-notes";
      notesEl.textContent = item.notes;
      body.appendChild(notesEl);
    }

    const meta = document.createElement("div");
    meta.className = "sch-meta";

    if (!shouldGroupByDate) {
      const dateTag = document.createElement("span");
      dateTag.className = "tag";
      dateTag.textContent = formatDateID(item.date, false);
      meta.appendChild(dateTag);
    }

    const catTag = document.createElement("span");
    catTag.className = "tag";
    catTag.textContent = item.category;
    meta.appendChild(catTag);

    const pMeta = PRIORITY_META[item.priority] || PRIORITY_META.medium;
    const pTag = document.createElement("span");
    pTag.className = `tag ${pMeta.cls}`;
    pTag.textContent = pMeta.label;
    meta.appendChild(pTag);

    if (item.repeat && REPEAT_META[item.repeat]) {
      const repTag = document.createElement("span");
      repTag.className = "tag";
      repTag.textContent = `Ulang: ${REPEAT_META[item.repeat]}`;
      meta.appendChild(repTag);
    }

    const remLead = getReminderLead(item.reminder);
    if (!item.done && remLead !== "none") {
      const remTag = document.createElement("span");
      remTag.className = "tag";
      remTag.textContent = `Pengingat: ${REMINDER_META[remLead]}`;
      meta.appendChild(remTag);
    }

    if (overdue) {
      const ovTag = document.createElement("span");
      ovTag.className = "tag tag-overdue";
      ovTag.textContent = "Terlewat";
      meta.appendChild(ovTag);
    }

    body.appendChild(meta);

    const actions = document.createElement("div");
    actions.className = "sch-actions";

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "btn btn-sm";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", () => openScheduleModal(item));
    actions.appendChild(editBtn);

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-sm btn-danger";
    delBtn.textContent = "Hapus";
    delBtn.addEventListener("click", () => {
      openConfirm(`Hapus jadwal "${item.title}"?`, () => {
        state.schedules = state.schedules.filter((s) => s.id !== item.id);
        clearItemReminderState(item.id);
        saveSchedules();
        renderAll();
        showToast("Jadwal dihapus.");
      });
    });
    actions.appendChild(delBtn);

    body.appendChild(actions);
    card.appendChild(body);
    container.appendChild(card);
  });
}

function updateTabButtons() {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    const active = btn.dataset.tab === state.activeTab;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

function resetFilters() {
  state.activeTab = "all";
  state.activeCategory = "all";
  state.selectedDate = null;
  state.search = "";
  state.priority = "all";
  $("searchInput").value = "";
  $("priorityFilter").value = "all";
  updateTabButtons();
  renderAll();
}

function toggleDone(id) {
  const item = state.schedules.find((s) => s.id === id);
  if (!item) return;

  item.done = !item.done;

  if (item.done) {
    clearItemReminderState(item.id);
  }

  // Jika jadwal berulang baru saja diselesaikan, buat jadwal berikutnya
  if (item.done && item.repeat && item.repeat !== "none" && !item.spawnedNext) {
    const nextDate = addDaysISO(item.date, item.repeat === "daily" ? 1 : 7);
    state.schedules.push({
      id: generateId(),
      title: item.title,
      date: nextDate,
      startTime: item.startTime,
      endTime: item.endTime,
      category: item.category,
      priority: item.priority,
      repeat: item.repeat,
      reminder: getReminderLead(item.reminder),
      notes: item.notes,
      done: false,
      spawnedNext: false,
      createdAt: Date.now()
    });
    item.spawnedNext = true;
    saveSchedules();
    renderAll();
    showToast(`Selesai! Jadwal berikutnya dibuat (${formatDateID(nextDate, false)}).`);
    return;
  }

  saveSchedules();
  renderAll();
  showToast(item.done ? "Jadwal ditandai selesai." : "Jadwal dikembalikan ke aktif.");
}

/* Modal Helpers */
function showModal(backdropId, focusElId) {
  state.lastFocused = document.activeElement;
  const el = $(backdropId);
  el.hidden = false;
  if (focusElId) {
    setTimeout(() => $(focusElId)?.focus(), 20);
  }
}

function hideModal(backdropId) {
  $(backdropId).hidden = true;
  if (state.lastFocused && typeof state.lastFocused.focus === "function") {
    state.lastFocused.focus();
  }
}

function openScheduleModal(item = null) {
  $("formWarn").hidden = true;
  $("formWarn").textContent = "";

  if (item) {
    $("scheduleModalTitle").textContent = "Edit Jadwal";
    $("btnSubmitSchedule").textContent = "Simpan Perubahan";
    $("editId").value = item.id;
    $("fieldTitle").value = item.title;
    $("fieldDate").value = item.date;
    $("fieldStart").value = item.startTime;
    $("fieldEnd").value = item.endTime || "";
    $("fieldCategory").value = state.categories.includes(item.category)
      ? item.category
      : state.categories[0];
    $("fieldPriority").value = item.priority || "medium";
    $("fieldRepeat").value = item.repeat || "none";
    $("fieldReminder").value = getReminderLead(item.reminder);
    $("fieldNotes").value = item.notes || "";
  } else {
    $("scheduleModalTitle").textContent = "Tambah Jadwal";
    $("btnSubmitSchedule").textContent = "Simpan Jadwal";
    $("editId").value = "";
    $("scheduleForm").reset();
    $("fieldDate").value = state.selectedDate || todayISO();
    $("fieldStart").value = "09:00";
    $("fieldEnd").value = "";
    $("fieldCategory").value = state.categories[0];
    $("fieldPriority").value = "medium";
    $("fieldRepeat").value = "none";
    $("fieldReminder").value = getReminderLead(state.notif.defaultLead);
  }

  showModal("scheduleModal", "fieldTitle");
}

function openCategoryModal() {
  $("catWarn").hidden = true;
  $("catWarn").textContent = "";
  $("fieldNewCat").value = "";
  showModal("categoryModal", "fieldNewCat");
}

function openConfirm(message, onConfirm) {
  $("confirmText").textContent = message;
  state.pendingConfirm = onConfirm;
  showModal("confirmModal", "btnAcceptConfirm");
}

function handleScheduleSubmit(e) {
  e.preventDefault();
  const warn = $("formWarn");
  warn.hidden = true;

  const title = $("fieldTitle").value.trim();
  const date = $("fieldDate").value;
  const startTime = $("fieldStart").value;
  const endTime = $("fieldEnd").value;
  const category = $("fieldCategory").value || state.categories[0];
  const priority = $("fieldPriority").value;
  const repeat = $("fieldRepeat").value;
  const reminder = getReminderLead($("fieldReminder").value);
  const notes = $("fieldNotes").value.trim();
  const editId = $("editId").value;

  if (!title) {
    warn.textContent = "Judul kegiatan wajib diisi.";
    warn.hidden = false;
    $("fieldTitle").focus();
    return;
  }
  if (!date) {
    warn.textContent = "Tanggal wajib dipilih.";
    warn.hidden = false;
    $("fieldDate").focus();
    return;
  }
  if (!startTime) {
    warn.textContent = "Jam mulai wajib diisi.";
    warn.hidden = false;
    $("fieldStart").focus();
    return;
  }
  if (endTime && endTime < startTime) {
    warn.textContent = "Jam selesai tidak boleh lebih awal dari jam mulai.";
    warn.hidden = false;
    $("fieldEnd").focus();
    return;
  }

  let savedMessage = "";
  if (editId) {
    const existing = state.schedules.find((s) => s.id === editId);
    if (existing) {
      const scheduleChanged =
        existing.date !== date ||
        existing.startTime !== startTime ||
        getReminderLead(existing.reminder) !== reminder;
      existing.title = title;
      existing.date = date;
      existing.startTime = startTime;
      existing.endTime = endTime;
      existing.category = category;
      existing.priority = priority;
      existing.repeat = repeat;
      existing.reminder = reminder;
      existing.notes = notes;
      if (scheduleChanged) {
        clearItemReminderState(existing.id);
      }
      savedMessage = "Jadwal diperbarui.";
    }
  } else {
    state.schedules.push({
      id: generateId(),
      title,
      date,
      startTime,
      endTime,
      category,
      priority,
      repeat,
      reminder,
      notes,
      done: false,
      spawnedNext: false,
      createdAt: Date.now()
    });
    savedMessage = "Jadwal baru ditambahkan.";
  }

  saveSchedules();
  hideModal("scheduleModal");
  renderAll();
  checkReminders();

  if (reminder !== "none" && state.notif.enabled && getNotificationPermission() === "default") {
    showToast(`${savedMessage} Klik Notifikasi jika ingin izin pop-up browser.`);
  } else if (savedMessage) {
    showToast(savedMessage);
  }
}

function handleCategorySubmit(e) {
  e.preventDefault();
  const warn = $("catWarn");
  warn.hidden = true;
  const name = $("fieldNewCat").value.trim();

  if (!name) {
    warn.textContent = "Nama kategori tidak boleh kosong.";
    warn.hidden = false;
    return;
  }
  const exists = state.categories.some((c) => c.toLowerCase() === name.toLowerCase());
  if (exists) {
    warn.textContent = "Kategori tersebut sudah ada.";
    warn.hidden = false;
    return;
  }

  state.categories.push(name);
  saveCategories();
  hideModal("categoryModal");
  renderCategories();
  showToast(`Kategori "${name}" ditambahkan.`);
}

function exportCSV() {
  if (state.schedules.length === 0) {
    showToast("Belum ada jadwal untuk diekspor.");
    return;
  }

  const escape = (val) => {
    const s = String(val ?? "").replace(/"/g, '""');
    return `"${s}"`;
  };

  const headers = ["Tanggal", "Jam Mulai", "Jam Selesai", "Judul", "Kategori", "Prioritas", "Pengulangan", "Pengingat", "Status", "Catatan"];
  const rows = [...state.schedules]
    .sort((a, b) => a.date.localeCompare(b.date) || (a.startTime || "").localeCompare(b.startTime || ""))
    .map((s) => [
      s.date,
      s.startTime,
      s.endTime || "",
      s.title,
      s.category,
      PRIORITY_META[s.priority]?.label || "Sedang",
      REPEAT_META[s.repeat] || "Sekali",
      REMINDER_META[getReminderLead(s.reminder)] || "Tanpa pengingat",
      s.done ? "Selesai" : isOverdue(s) ? "Terlewat" : "Aktif",
      s.notes || ""
    ]);

  const csv = "\uFEFF" + [headers, ...rows].map((r) => r.map(escape).join(",")).join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `jadwalku_${todayISO()}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast("File CSV berhasil diunduh.");
}

/* Notification & Reminder Engine */
function getNotificationPermission() {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "unsupported";
  }
  return Notification.permission;
}

function playChime() {
  if (!state.notif.sound) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!audioCtx) audioCtx = new AudioCtx();
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    const now = audioCtx.currentTime;
    const notes = [523.25, 659.25];
    notes.forEach((freq, idx) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.16);
      gain.gain.setValueAtTime(0.001, now + idx * 0.16);
      gain.gain.exponentialRampToValueAtTime(0.16, now + idx * 0.16 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.16 + 0.35);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + idx * 0.16);
      osc.stop(now + idx * 0.16 + 0.36);
    });
  } catch (_) {
    /* ignore audio errors (e.g. autoplay policy before gesture) */
  }
}

function updateNotifButton() {
  const btn = $("btnNotif");
  const label = $("notifBtnLabel");
  if (!btn || !label) return;
  const active = state.notif.enabled;
  btn.classList.toggle("btn-notif-on", active);
  label.textContent = active ? "Notifikasi: Aktif" : "Notifikasi";
  btn.setAttribute(
    "aria-label",
    active ? "Pengaturan notifikasi (pengingat aktif)" : "Pengaturan notifikasi (pengingat mati)"
  );
}

function renderNotifModal() {
  const perm = getNotificationPermission();
  const box = $("notifPermissionBox");
  const title = $("notifPermTitle");
  const desc = $("notifPermDesc");
  const reqBtn = $("btnRequestBrowserNotif");
  const isFileProtocol = window.location.protocol === "file:";

  box.className = "notif-status";
  reqBtn.hidden = true;

  if (perm === "granted") {
    box.classList.add("is-ok");
    title.textContent = "Notifikasi Browser: Diizinkan";
    desc.textContent = "Pop-up sistem akan muncul saat jadwal hampir dimulai selama tab JadwalKu masih terbuka.";
  } else if (perm === "denied") {
    box.classList.add("is-blocked");
    title.textContent = "Notifikasi Browser: Diblokir";
    desc.textContent = "Izinkan notifikasi dari pengaturan situs browser (ikon gembok/info di bilah alamat). Pengingat popup dalam halaman tetap aktif.";
  } else if (perm === "unsupported") {
    box.classList.add("is-warn");
    title.textContent = "Notifikasi Browser: Tidak Didukung";
    desc.textContent = "Browser ini tidak mendukung pop-up sistem di konteks saat ini. Pengingat popup dalam halaman dan suara tetap berjalan.";
  } else {
    box.classList.add("is-warn");
    title.textContent = "Notifikasi Browser: Belum Diizinkan";
    desc.textContent = isFileProtocol
      ? "Halaman dibuka via file:// sehingga beberapa browser membatasi pop-up sistem. Disarankan buka lewat http://localhost/PENCACATAN%20JADWAL/ di Laragon."
      : "Klik tombol di bawah agar browser menampilkan notifikasi sistem meski tab sedang di latar belakang.";
    reqBtn.hidden = false;
  }

  $("notifEnabled").checked = state.notif.enabled;
  $("notifSound").checked = state.notif.sound;
  $("notifDefaultLead").value = getReminderLead(state.notif.defaultLead);

  renderUpcomingReminders();
}

function renderUpcomingReminders() {
  const container = $("upcomingReminders");
  container.innerHTML = "";
  const now = Date.now();

  if (!state.notif.enabled) {
    const empty = document.createElement("p");
    empty.className = "upcoming-empty";
    empty.textContent = "Pengingat sedang dimatikan. Aktifkan di atas untuk menjadwalkan notifikasi.";
    container.appendChild(empty);
    return;
  }

  const upcoming = state.schedules
    .filter((s) => {
      if (s.done) return false;
      if (typeof state.snoozeMap[s.id] === "number") return true;
      if (getReminderLead(s.reminder) === "none") return false;
      return !state.notifiedMap[reminderTriggerKey(s)];
    })
    .map((s) => {
      const eventMs = parseLocalDateTime(s.date, s.startTime);
      if (eventMs === null) return null;
      const isSnoozed = typeof state.snoozeMap[s.id] === "number";
      const leadStr = getReminderLead(s.reminder);
      const triggerMs = isSnoozed
        ? state.snoozeMap[s.id]
        : eventMs - Number(leadStr) * 60000;
      if (triggerMs < now - GRACE_WINDOW_MS) return null;
      return { item: s, triggerMs, isSnoozed };
    })
    .filter(Boolean)
    .sort((a, b) => a.triggerMs - b.triggerMs)
    .slice(0, 5);

  if (upcoming.length === 0) {
    const empty = document.createElement("p");
    empty.className = "upcoming-empty";
    empty.textContent = "Belum ada pengingat terjadwal berikutnya.";
    container.appendChild(empty);
    return;
  }

  upcoming.forEach(({ item, triggerMs, isSnoozed }) => {
    const dt = new Date(triggerMs);
    const dIso = `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
    const tStr = `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;

    const row = document.createElement("div");
    row.className = "upcoming-item";

    const main = document.createElement("div");
    main.className = "upcoming-item-main";

    const t = document.createElement("div");
    t.className = "upcoming-item-title";
    t.textContent = item.title;
    main.appendChild(t);

    const sub = document.createElement("div");
    sub.className = "upcoming-item-sub";
    sub.textContent = isSnoozed
      ? `${formatDateID(item.date, false)} pukul ${item.startTime} (ditunda)`
      : `${formatDateID(item.date, false)} pukul ${item.startTime} (${REMINDER_META[getReminderLead(item.reminder)]})`;
    main.appendChild(sub);

    const when = document.createElement("span");
    when.className = "upcoming-item-time";
    when.textContent = dIso === todayISO() ? tStr : `${dt.getDate()}/${dt.getMonth() + 1} ${tStr}`;

    row.appendChild(main);
    row.appendChild(when);
    container.appendChild(row);
  });
}

function openNotifModal() {
  renderNotifModal();
  showModal("notifModal", "btnCloseNotifModal");
}

async function requestBrowserPermission() {
  const perm = getNotificationPermission();
  if (perm === "unsupported") {
    showToast("Browser ini tidak mendukung notifikasi sistem.");
    return;
  }
  try {
    const result = await Notification.requestPermission();
    if (result === "granted") {
      state.notif.enabled = true;
      saveNotifSettings();
      updateNotifButton();
      showToast("Notifikasi browser diaktifkan.");
      fireBrowserNotification("JadwalKu aktif", "Pengingat jadwal akan muncul seperti ini.", "jadwalku_welcome");
    } else if (result === "denied") {
      showToast("Izin notifikasi ditolak. Popup dalam halaman tetap aktif.");
    }
    renderNotifModal();
  } catch (_) {
    showToast("Tidak bisa meminta izin notifikasi di konteks ini.");
  }
}

function fireBrowserNotification(title, body, tag, onClickFn) {
  if (getNotificationPermission() !== "granted") return false;
  try {
    const n = new Notification(title, {
      body,
      tag: tag || undefined,
      requireInteraction: false
    });
    n.onclick = () => {
      window.focus();
      if (typeof onClickFn === "function") onClickFn();
      n.close();
    };
    return true;
  } catch (_) {
    return false;
  }
}

function enqueueReminder(payload) {
  const duplicate =
    (state.activeReminder && state.activeReminder.key === payload.key && !payload.isTest) ||
    state.reminderQueue.some((r) => r.key === payload.key && !payload.isTest);
  if (duplicate) return;

  state.reminderQueue.push(payload);
  if (!state.activeReminder) {
    showNextReminder();
  } else {
    updateReminderQueueInfo();
  }
}

function updateReminderQueueInfo() {
  const el = $("reminderQueueInfo");
  const remaining = state.reminderQueue.length;
  if (remaining > 0) {
    el.textContent = `+${remaining} pengingat lain`;
    el.hidden = false;
  } else {
    el.textContent = "";
    el.hidden = true;
  }
}

function showNextReminder() {
  const popup = $("reminderPopup");
  const next = state.reminderQueue.shift() || null;
  state.activeReminder = next;

  if (!next) {
    popup.hidden = true;
    return;
  }

  $("reminderBadge").textContent = next.isTest ? "Tes Notifikasi" : "Pengingat Jadwal";
  $("reminderTitle").textContent = next.title;
  $("reminderMeta").textContent = next.meta;
  $("reminderBody").textContent = next.body || "";

  $("btnReminderDone").hidden = Boolean(next.isTest || !next.scheduleId);
  $("btnReminderSnooze").hidden = Boolean(next.isTest || !next.scheduleId);
  updateReminderQueueInfo();
  popup.hidden = false;
}

function triggerReminder(item, key, isSnoozed = false) {
  const eventMs = parseLocalDateTime(item.date, item.startTime);
  const diffMin = eventMs ? Math.round((eventMs - Date.now()) / 60000) : 0;
  let timingLabel = "Dimulai sekarang";
  if (isSnoozed) {
    timingLabel = "Pengingat tunda";
  } else if (diffMin > 1) {
    timingLabel = `Dimulai sekitar ${diffMin} menit lagi`;
  } else if (diffMin < -1) {
    timingLabel = `Sudah dimulai ${Math.abs(diffMin)} menit lalu`;
  }

  const timeRange = item.endTime ? `${item.startTime} - ${item.endTime}` : item.startTime;
  const meta = `${formatDateID(item.date, false)}, ${timeRange} (${timingLabel})`;
  const body = item.notes || `Kategori: ${item.category}`;

  playChime();
  fireBrowserNotification(`Pengingat: ${item.title}`, `${meta}\n${body}`, key);
  enqueueReminder({
    key,
    scheduleId: item.id,
    title: item.title,
    meta,
    body,
    isTest: false
  });
}

function checkReminders() {
  if (!state.notif.enabled) return;
  const now = Date.now();
  let notifiedChanged = false;
  let snoozeChanged = false;

  state.schedules.forEach((item) => {
    if (item.done) return;

    // Cek pengingat yang sedang ditunda (snooze)
    const snoozeUntil = state.snoozeMap[item.id];
    if (typeof snoozeUntil === "number") {
      if (now >= snoozeUntil) {
        delete state.snoozeMap[item.id];
        snoozeChanged = true;
        triggerReminder(item, `${item.id}|snooze|${snoozeUntil}`, true);
      }
      return;
    }

    const leadStr = getReminderLead(item.reminder);
    if (leadStr === "none") return;

    const eventMs = parseLocalDateTime(item.date, item.startTime);
    if (eventMs === null) return;
    const endMs = item.endTime ? parseLocalDateTime(item.date, item.endTime) : null;
    const triggerMs = eventMs - Number(leadStr) * 60000;
    const windowEndMs = Math.max(endMs || eventMs, triggerMs) + GRACE_WINDOW_MS;

    const key = reminderTriggerKey(item);
    if (state.notifiedMap[key]) return;

    if (now >= triggerMs && now <= windowEndMs) {
      state.notifiedMap[key] = now;
      notifiedChanged = true;
      triggerReminder(item, key, false);
    }
  });

  if (notifiedChanged) saveNotifiedMap();
  if (snoozeChanged) saveSnoozeMap();
}

function testNotification() {
  playChime();
  const osShown = fireBrowserNotification(
    "Tes Notifikasi JadwalKu",
    "Jika pop-up ini terlihat, notifikasi browser Anda sudah aktif.",
    `jadwalku_test_${Date.now()}`
  );
  enqueueReminder({
    key: `test_${Date.now()}`,
    scheduleId: null,
    title: "Tes Notifikasi Berhasil",
    meta: osShown
      ? "Popup dalam halaman, suara (jika aktif), dan notifikasi browser dipicu."
      : "Popup dalam halaman dipicu. Untuk pop-up sistem, izinkan Notifikasi Browser.",
    body: "Seperti inilah tampilan pengingat saat jadwal Anda hampir dimulai.",
    isTest: true
  });
}

function renderAll() {
  updateNotifButton();
  renderSummary();
  renderCalendar();
  renderCategories();
  renderList();
  if (!$("notifModal").hidden) {
    renderUpcomingReminders();
  }
}

function bindEvents() {
  $("btnNotif").addEventListener("click", openNotifModal);
  $("btnCloseNotifModal").addEventListener("click", () => hideModal("notifModal"));
  $("btnDoneNotifModal").addEventListener("click", () => hideModal("notifModal"));
  $("btnRequestBrowserNotif").addEventListener("click", requestBrowserPermission);
  $("btnTestNotif").addEventListener("click", testNotification);

  $("notifEnabled").addEventListener("change", (e) => {
    state.notif.enabled = e.target.checked;
    saveNotifSettings();
    updateNotifButton();
    renderUpcomingReminders();
    if (state.notif.enabled) {
      checkReminders();
      showToast("Pengingat jadwal diaktifkan.");
    } else {
      showToast("Pengingat jadwal dimatikan.");
    }
  });

  $("notifSound").addEventListener("change", (e) => {
    state.notif.sound = e.target.checked;
    saveNotifSettings();
    if (state.notif.sound) playChime();
  });

  $("notifDefaultLead").addEventListener("change", (e) => {
    state.notif.defaultLead = getReminderLead(e.target.value);
    saveNotifSettings();
  });

  $("btnReminderDismiss").addEventListener("click", () => showNextReminder());

  $("btnReminderSnooze").addEventListener("click", () => {
    const active = state.activeReminder;
    if (active && active.scheduleId) {
      state.snoozeMap[active.scheduleId] = Date.now() + SNOOZE_MS;
      saveSnoozeMap();
      showToast("Pengingat ditunda 5 menit.");
    }
    showNextReminder();
    if (!$("notifModal").hidden) renderUpcomingReminders();
  });

  $("btnReminderDone").addEventListener("click", () => {
    const active = state.activeReminder;
    if (active && active.scheduleId) {
      toggleDone(active.scheduleId);
    } else {
      showNextReminder();
    }
  });

  $("btnTheme").addEventListener("click", () => {
    applyTheme(state.theme === "dark" ? "light" : "dark");
  });

  $("btnCsv").addEventListener("click", exportCSV);
  $("btnAddTop").addEventListener("click", () => openScheduleModal());
  $("btnDockAdd").addEventListener("click", () => openScheduleModal());

  $("btnDockToday").addEventListener("click", () => {
    state.selectedDate = null;
    state.activeTab = "today";
    updateTabButtons();
    renderAll();
    $("scheduleSection").scrollIntoView({ behavior: "smooth" });
  });

  $("btnDockCal").addEventListener("click", () => {
    $("calendarSection").scrollIntoView({ behavior: "smooth" });
  });

  $("btnPrevMonth").addEventListener("click", () => {
    state.calMonth -= 1;
    if (state.calMonth < 0) {
      state.calMonth = 11;
      state.calYear -= 1;
    }
    renderCalendar();
  });

  $("btnNextMonth").addEventListener("click", () => {
    state.calMonth += 1;
    if (state.calMonth > 11) {
      state.calMonth = 0;
      state.calYear += 1;
    }
    renderCalendar();
  });

  $("btnResetDate").addEventListener("click", () => {
    state.selectedDate = null;
    renderCalendar();
    renderList();
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeTab = btn.dataset.tab;
      state.selectedDate = null;
      updateTabButtons();
      renderCalendar();
      renderList();
    });
  });

  $("searchInput").addEventListener("input", (e) => {
    state.search = e.target.value;
    renderList();
  });

  $("priorityFilter").addEventListener("change", (e) => {
    state.priority = e.target.value;
    renderList();
  });

  $("sortSelect").addEventListener("change", (e) => {
    state.sort = e.target.value;
    renderList();
  });

  $("scheduleForm").addEventListener("submit", handleScheduleSubmit);
  $("categoryForm").addEventListener("submit", handleCategorySubmit);

  $("btnCloseScheduleModal").addEventListener("click", () => hideModal("scheduleModal"));
  $("btnCancelSchedule").addEventListener("click", () => hideModal("scheduleModal"));
  $("btnCloseCategoryModal").addEventListener("click", () => hideModal("categoryModal"));
  $("btnCancelCategory").addEventListener("click", () => hideModal("categoryModal"));
  $("btnCloseConfirmModal").addEventListener("click", () => hideModal("confirmModal"));
  $("btnCancelConfirm").addEventListener("click", () => hideModal("confirmModal"));

  $("btnAcceptConfirm").addEventListener("click", () => {
    const fn = state.pendingConfirm;
    state.pendingConfirm = null;
    hideModal("confirmModal");
    if (typeof fn === "function") fn();
  });

  // Klik di luar modal untuk menutup
  ["scheduleModal", "categoryModal", "confirmModal", "notifModal"].forEach((id) => {
    $(id).addEventListener("click", (e) => {
      if (e.target.id === id) hideModal(id);
    });
  });

  // Escape untuk menutup popup pengingat atau modal teratas yang aktif
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!$("reminderPopup").hidden) {
      showNextReminder();
      return;
    }
    const openModalId = ["confirmModal", "categoryModal", "notifModal", "scheduleModal"].find(
      (id) => !$(id).hidden
    );
    if (openModalId) {
      hideModal(openModalId);
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      renderSummary();
      renderList();
      checkReminders();
    }
  });
}

function init() {
  loadStorage();
  applyTheme(state.theme);
  bindEvents();
  renderAll();
  checkReminders();
  reminderTimer = setInterval(checkReminders, REMINDER_CHECK_MS);
  summaryTimer = setInterval(() => {
    renderSummary();
    renderList();
  }, 60000);
}

document.addEventListener("DOMContentLoaded", init);
