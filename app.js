(() => {
  "use strict";
  const DB_NAME = "mood-urge-tracker";
  const DB_VERSION = 1;
  const STORE = "daily-records";
  const $ = (id) => document.getElementById(id);
  const fields = {
    morningMood: { type: "mood", period: "morning", prop: "mood" },
    morningUrge: { type: "urge", period: "morning", prop: "urge" },
    eveningMood: { type: "mood", period: "evening", prop: "mood" },
    eveningUrge: { type: "urge", period: "evening", prop: "urge" }
  };
  let selectedDate = dateKey(new Date());
  let weekOffset = 0;
  let draft = blankRecord(selectedDate);
  let saveTimer = null;
  let pendingChanges = false;
  let saveQueue = Promise.resolve(true);
  let editVersion = 0;
  let loadRequest = 0;
  let renderRequest = 0;

  function dateKey(d) {
    const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, "0"), day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }
  function fromKey(key) { const [y,m,d] = key.split("-").map(Number); return new Date(y, m - 1, d, 12); }
  function shiftDate(key, amount) { const d = fromKey(key); d.setDate(d.getDate() + amount); return dateKey(d); }
  function fmt(key, options = { month: "numeric", day: "numeric", weekday: "short" }) { return fromKey(key).toLocaleDateString("ja-JP", options); }
  function blankRecord(date) {
    return { date, morning: { mood: null, urge: null }, evening: { mood: null, urge: null }, comment: "", updatedAt: null };
  }
  // Keep records and migration state in one atomic localStorage write.
  const storageKey = DB_NAME + ":days:v1";
  function readState() {
    const raw = localStorage.getItem(storageKey);
    if (raw === null) return { days: {}, migrated: false };
    const state = JSON.parse(raw);
    if (!state?.days || typeof state.days !== "object" || Array.isArray(state.days) ||
        typeof state.migrated !== "boolean") throw new Error("保存形式を確認できません。");
    return state;
  }
  function writeState(state) {
    localStorage.setItem(storageKey, JSON.stringify(state));
  }
  function getRecord(date) {
    return readState().days[date] || blankRecord(date);
  }
  function getAllRecords() {
    return Object.values(readState().days).filter(Boolean);
  }
  function putRecords(records) {
    const state = readState();
    for (const record of records) state.days[record.date] = record;
    writeState(state);
  }
  function deleteRecord(date) {
    const state = readState();
    // Remember intentional clears until the legacy store becomes readable.
    if (state.migrated) delete state.days[date];
    else state.days[date] = null;
    writeState(state);
  }
  function legacyRecords() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout")), 3000);
      const fail = () => { clearTimeout(timer); reject(new Error("旧記録を読み込めません。")); };
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onerror = req.onblocked = fail;
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "date" });
      req.onsuccess = () => {
        const db = req.result;
        try {
          const request = db.transaction(STORE, "readonly").objectStore(STORE).getAll();
          request.onsuccess = () => { clearTimeout(timer); resolve(request.result); };
          request.onerror = fail;
        } catch { fail(); }
        finally { db.close(); }
      };
    });
  }
  async function prepareStorage() {
    const initial = readState();
    if (initial.migrated) return;
    const notice = document.createElement("p");
    notice.className = "status";
    notice.setAttribute("role", "status");
    $("saveStatus").after(notice);
    notice.textContent = "旧版の記録を確認中…";
    let records;
    try {
      records = await legacyRecords();
    } catch {
      notice.textContent = "旧版の記録は確認できません。表示・CSV出力は新版の記録のみです。旧版を読み取れる環境で再度開くと、未記入の日を移行します。";
      return;
    }
    const state = readState();
    if (state.migrated) { notice.remove(); return; }
    let added = 0;
    for (const record of records) {
      if (Object.hasOwn(state.days, record.date)) continue;
      state.days[record.date] = record;
      added++;
    }
    for (const date of Object.keys(state.days)) {
      if (!state.days[date]) delete state.days[date];
    }
    state.migrated = true;
    try {
      writeState(state);
    } catch {
      notice.textContent = "旧記録を移行できませんでした。旧版のデータは残っています。表示・CSV出力は新版の記録のみです。";
      return;
    }
    if (!records.length) notice.remove();
    else notice.textContent = "旧版から" + added + "日分を移行しました。同じ日付は新版を優先し、旧版の原本も残しています。";
  }
  function valueLabel(value, type) {
    if (value === null || value === undefined || value === "") return "—";
    return type === "mood" && Number(value) > 0 ? `+${value}` : String(value);
  }
  function setField(period, type, value) {
    const prop = type === "mood" ? "mood" : "urge";
    draft[period][prop] = value;
    renderInputs();
    scheduleSave();
  }
  function renderScale(id, type, period) {
    const container = $(id);
    container.replaceChildren();
    const values = type === "mood" ? [-3,-2,-1,0,1,2,3] : [0,1,2,3];
    values.forEach(v => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = v > 0 && type === "mood" ? `+${v}` : String(v);
      b.setAttribute("aria-pressed", String(draft[period][type] === v));
      if (type === "mood" && v < 0) b.classList.add("negative");
      if (type === "mood" && v > 0) b.classList.add("positive");
      b.addEventListener("click", () => setField(period, type, v));
      container.appendChild(b);
    });
  }
  function renderInputs() {
    renderScale("morningMoodChoices", "mood", "morning");
    renderScale("morningUrgeChoices", "urge", "morning");
    renderScale("eveningMoodChoices", "mood", "evening");
    renderScale("eveningUrgeChoices", "urge", "evening");
    $("morningMoodOutput").textContent = valueLabel(draft.morning.mood, "mood");
    $("morningUrgeOutput").textContent = valueLabel(draft.morning.urge, "urge");
    $("eveningMoodOutput").textContent = valueLabel(draft.evening.mood, "mood");
    $("eveningUrgeOutput").textContent = valueLabel(draft.evening.urge, "urge");
    $("dailyComment").value = draft.comment || "";
    $("commentCount").textContent = `${(draft.comment || "").length} / 500`;
    $("dateHeading").textContent = selectedDate === dateKey(new Date()) ? "今日の記録" : fmt(selectedDate, { year:"numeric", month:"long", day:"numeric" });
    $("recordDate").value = selectedDate;
    $("morningSaved").textContent = hasPeriodData(draft.morning) ? "記録あり" : "未記録";
    $("eveningSaved").textContent = hasPeriodData(draft.evening) ? "記録あり" : "未記録";
    $("morningSaved").classList.toggle("done", hasPeriodData(draft.morning));
    $("eveningSaved").classList.toggle("done", hasPeriodData(draft.evening));
  }
  function hasPeriodData(p) { return p.mood !== null || p.urge !== null; }
  async function loadDate(key) {
    const request = ++loadRequest;
    if (!(await flushSave())) {
      $("recordDate").value = selectedDate;
      $("saveStatus").textContent = "保存に失敗したため、日付を切り替えませんでした。";
      return false;
    }
    try {
      const record = await getRecord(key);
      if (request !== loadRequest) return false;
      selectedDate = key;
      draft = record;
      draft.morning ||= { mood: null, urge: null };
      draft.evening ||= { mood: null, urge: null };
      draft.comment ||= "";
      renderInputs();
      $("saveStatus").textContent = "記録はこのiPhone内に保存されます。";
      return true;
    } catch (error) {
      $("saveStatus").textContent = "記録を読み込めませんでした。";
      console.error(error);
      return false;
    }
  }
  function scheduleSave() {
    pendingChanges = true;
    editVersion++;
    $("saveStatus").textContent = "変更を保存中…";
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { void saveDraft(false); }, 350);
  }
  async function saveDraft(showMessage = true) {
    clearTimeout(saveTimer);
    saveTimer = null;
    draft.comment = $("dailyComment").value.slice(0, 500);
    const snapshot = structuredClone(draft);
    const version = editVersion;
    const empty = !hasPeriodData(snapshot.morning) && !hasPeriodData(snapshot.evening) && !snapshot.comment.trim();
    pendingChanges = false;
    const job = saveQueue.then(async () => {
      if (empty) {
        deleteRecord(snapshot.date);
      } else {
        snapshot.updatedAt = new Date().toISOString();
        putRecords([snapshot]);
      }
      return true;
    });
    saveQueue = job.catch(error => {
      console.error(error);
      return false;
    });
    const ok = await saveQueue;
    if (!ok) {
      if (selectedDate === snapshot.date) {
        pendingChanges = true;
        $("saveStatus").textContent = "未保存です。端末の空き容量と保存設定を確認し、再度「保存」を押してください。";
      }
      return false;
    }
    if (selectedDate === snapshot.date && editVersion === version && !pendingChanges) {
      draft.updatedAt = empty ? null : snapshot.updatedAt;
      $("saveStatus").textContent = showMessage ? "保存しました。" : "変更を保存しました。";
    }
    await renderWeek();
    return true;
  }
  async function flushSave() {
    if (saveTimer || pendingChanges) return saveDraft(false);
    return saveQueue;
  }
  function dayCell(v, type) {
    return v === null || v === undefined ? "—" : valueLabel(v, type);
  }
  function escapeHTML(s) {
    return String(s ?? "").replace(/[&<>"']/g, ch => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[ch]));
  }
async function renderWeek() {
  const today = new Date();
  const daysSinceWednesday = (today.getDay() - 3 + 7) % 7;
  const startDate = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() - daysSinceWednesday + weekOffset * 7,
    12
  );
  const start = dateKey(startDate);
  const end = shiftDate(start, 6);
  const request = ++renderRequest;
  const all = await getAllRecords();
  if (request !== renderRequest) return;
  $("weekRange").textContent = `${fmt(start)} 〜 ${fmt(end)}（水〜火）`;
    const map = new Map(all.map(r => [r.date, r]));
    const rows = [];
    for (let i = 0; i < 7; i++) {
      const key = shiftDate(start, i);
      const r = map.get(key) || blankRecord(key);
      const todayClass = key === dateKey(new Date()) ? "today-row" : "";
      rows.push(`<tr class="${todayClass}"><td><button class="date-link" data-date="${key}" type="button">${escapeHTML(fmt(key))}</button></td><td>${dayCell(r.morning?.mood, "mood")} / ${dayCell(r.morning?.urge, "urge")}</td><td>${dayCell(r.evening?.mood, "mood")} / ${dayCell(r.evening?.urge, "urge")}</td><td class="note-cell">${escapeHTML(r.comment || "")}</td></tr>`);
    }
    $("weekTable").innerHTML = rows.join("");
    $("weekTable").querySelectorAll("[data-date]").forEach(b => b.addEventListener("click", () => loadDate(b.dataset.date)));
    drawChart("moodChart", Array.from({length:7},(_,i)=>map.get(shiftDate(start,i)) || blankRecord(shiftDate(start,i))), "mood");
    drawChart("urgeChart", Array.from({length:7},(_,i)=>map.get(shiftDate(start,i)) || blankRecord(shiftDate(start,i))), "urge");
  }
  function drawChart(canvasId, records, type) {
    const canvas = $(canvasId);
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const cssHeight = canvasId === "moodChart" ? 180 : 160;
    canvas.width = Math.max(280, Math.round(rect.width * dpr));
    canvas.height = Math.round(cssHeight * dpr);
    canvas.style.height = `${cssHeight}px`;
    let ctx;
    try { ctx = canvas.getContext("2d"); } catch { /* Keep the weekly table available. */ }
    if (!ctx) { canvas.hidden = true; return; }
    ctx.scale(dpr, dpr);
    const w = canvas.width / dpr, h = cssHeight;
    const left = 28, right = 12, top = 16, bottom = 28;
    const plotW = w - left - right, plotH = h - top - bottom;
    const min = type === "mood" ? -3 : 0, max = type === "mood" ? 3 : 3;
    const y = v => top + (max - v) / (max - min) * plotH;
    const x = i => left + (records.length === 1 ? plotW/2 : i * plotW/(records.length-1));
    ctx.clearRect(0,0,w,h);
    ctx.font = "10px -apple-system, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let v=min; v<=max; v++) {
      const yy=y(v);
      ctx.strokeStyle = v === 0 ? "#c4cbc5" : "#e9ebe7";
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(left,yy); ctx.lineTo(w-right,yy); ctx.stroke();
      ctx.fillStyle = "#737a76"; ctx.fillText(type === "mood" && v > 0 ? `+${v}` : `${v}`, left-8, yy);
    }
    const series = [
      { key:"morning", color:"#477d72" },
      { key:"evening", color:"#b77b58" }
    ];
    series.forEach(s => {
      ctx.strokeStyle=s.color; ctx.fillStyle=s.color; ctx.lineWidth=2; ctx.lineJoin="round";
      let started = false;
      ctx.beginPath();
      records.forEach((r, i) => {
        const val = r[s.key]?.[type];
        if (!Number.isFinite(val)) {
          if (started) ctx.stroke();
          ctx.beginPath();
          started = false;
          return;
        }
        if (!started) {
          ctx.moveTo(x(i), y(val));
          started = true;
        } else {
          ctx.lineTo(x(i), y(val));
        }
      });
      if (started) ctx.stroke();
      records.forEach((r,i) => {
        const val = r[s.key]?.[type];
        if (val === null || val === undefined) return;
        ctx.beginPath(); ctx.arc(x(i),y(val),3.5,0,Math.PI*2); ctx.fill();
      });
    });
    ctx.textAlign="center"; ctx.textBaseline="top"; ctx.fillStyle="#737a76";
    records.forEach((r,i) => ctx.fillText(fmt(r.date,{month:"numeric",day:"numeric"}), x(i), h-bottom+8));
    ctx.textAlign="left";
    ctx.fillStyle="#477d72"; ctx.fillRect(left,3,8,8); ctx.fillStyle="#505653"; ctx.fillText("午前",left+12,2);
    ctx.fillStyle="#b77b58"; ctx.fillRect(left+55,3,8,8); ctx.fillStyle="#505653"; ctx.fillText("午後",left+67,2);
  }
  function csvEscape(value) {
    const s = String(value ?? "");
    return `"${s.replace(/"/g, '""')}"`;
  }
  async function exportCSV() {
    if (!(await flushSave())) {
      $("dataStatus").textContent = "未保存の変更があるため、CSV書き出しを中止しました。";
      return;
    }
    const records = (await getAllRecords()).sort((a,b)=>a.date.localeCompare(b.date));
    const header = ["date","morning_mood","morning_urge","evening_mood","evening_urge","comment","updated_at"];
    const lines = [header.map(csvEscape).join(",")];
    records.forEach(r => lines.push([
      r.date, r.morning?.mood ?? "", r.morning?.urge ?? "",
      r.evening?.mood ?? "", r.evening?.urge ?? "", r.comment ?? "", r.updatedAt ?? ""
    ].map(csvEscape).join(",")));
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], {type:"text/csv;charset=utf-8"});
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `mood-urge-records-${dateKey(new Date())}.csv`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    $("dataStatus").textContent = `${records.length}日分のCSVを書き出しました。`;
  }
  function parseCSV(text) {
    const rows=[]; let row=[], cell="", quoted=false;
    for(let i=0;i<text.length;i++){
      const c=text[i];
      if(quoted){
        if(c === '"' && text[i+1] === '"'){cell+='"';i++;}
        else if(c === '"') quoted=false;
        else cell+=c;
      } else {
        if(c === '"' && cell === "") quoted=true;
        else if(c === ","){row.push(cell);cell="";}
        else if(c === "\n"){row.push(cell.replace(/\r$/,""));rows.push(row);row=[];cell="";}
        else cell+=c;
      }
    }
    if(cell.length || row.length){row.push(cell.replace(/\r$/,""));rows.push(row);}
    return rows;
  }
  async function importCSV(file) {
    const text = (await file.text()).replace(/^\uFEFF/, "");
    const rows = parseCSV(text);
    if (rows.length < 2) throw new Error("CSVに読み込める記録がありません。");
    const headers = rows[0].map(s => s.trim());
    const required = ["date", "morning_mood", "morning_urge", "evening_mood", "evening_urge", "comment"];
    if (!required.every(h => headers.includes(h))) {
      throw new Error("CSVの列名が想定と異なります。アプリから書き出したCSVを選んでください。");
    }
    const index = Object.fromEntries(headers.map((h, i) => [h, i]));
    const numberOrNull = (s, min, max) => {
      if (s === "" || s === undefined) return null;
      const n = Number(s);
      if (!Number.isInteger(n) || n < min || n > max) throw new Error("CSVに範囲外の数値があります。");
      return n;
    };
    const records = [];
    for (const row of rows.slice(1)) {
      if (row.every(cell => cell === "")) continue;
      if (row.length !== headers.length) throw new Error("CSVの列数が一致しません。");
      const date = row[index.date];
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || dateKey(fromKey(date)) !== date) {
        throw new Error("CSVに不正な日付があります。");
      }
      const comment = row[index.comment] || "";
      if (comment.length > 500) throw new Error("CSVに500文字を超えるコメントがあります。");
      records.push({
        date,
        morning: { mood: numberOrNull(row[index.morning_mood], -3, 3), urge: numberOrNull(row[index.morning_urge], 0, 3) },
        evening: { mood: numberOrNull(row[index.evening_mood], -3, 3), urge: numberOrNull(row[index.evening_urge], 0, 3) },
        comment,
        updatedAt: row[index.updated_at] || new Date().toISOString()
      });
    }
    if (!records.length) throw new Error("CSVに読み込める記録がありません。");
    if (!(await flushSave())) throw new Error("編集中の記録が保存できないため、CSVの読み込みを中止しました。");
    await putRecords(records);
    $("dataStatus").textContent = `${records.length}日分を読み込みました。同じ日付の記録はCSVの内容で上書きされます。`;
    await loadDate(selectedDate);
    await renderWeek();
  }
  function setupEvents() {
    $("recordDate").addEventListener("change", e => e.target.value && loadDate(e.target.value));
    $("prevDay").addEventListener("click", () => loadDate(shiftDate(selectedDate,-1)));
    $("nextDay").addEventListener("click", () => loadDate(shiftDate(selectedDate,1)));
    $("todayBtn").addEventListener("click", async () => { if (await loadDate(dateKey(new Date()))) { weekOffset = 0; await renderWeek(); } });
    $("dailyComment").addEventListener("input", () => { draft.comment = $("dailyComment").value.slice(0, 500); $("commentCount").textContent = `${draft.comment.length} / 500`; scheduleSave(); });
    $("saveBtn").addEventListener("click", () => saveDraft(true));
    $("weekPrev").addEventListener("click", async () => { weekOffset--; await renderWeek(); });
$("weekNext").addEventListener("click", async () => { weekOffset++; await renderWeek(); });
    $("exportBtn").addEventListener("click", () => exportCSV().catch(() => {
      $("dataStatus").textContent = "CSVを書き出せませんでした。";
    }));
    $("importBtn").addEventListener("click", () => $("importFile").click());
    $("importFile").addEventListener("change", async e => {
      const file=e.target.files?.[0]; if(!file) return;
      try { await importCSV(file); } catch(err) { $("dataStatus").textContent = err.message || "読み込みに失敗しました。"; }
      e.target.value="";
    });window.addEventListener("resize", () => renderWeek());
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    void flushSave();
  } else if (document.visibilityState === "visible") {
    void (async () => {
      if (await loadDate(dateKey(new Date()))) {
        weekOffset = 0;
        await renderWeek();
      }
    })();
  }
});
  }
  async function setupOffline() {
    try {
      if (!navigator.serviceWorker) throw new Error();
      const registration = await navigator.serviceWorker.register("./service-worker.js");
      await registration.update();
      $("offlineStatus").textContent = "オフライン機能：更新を確認しました。";
    } catch {
      $("offlineStatus").textContent = "オフライン起動を確認できません。次回はオンラインで開いてください。";
    }
  }
  async function main() {
    const mainArea = document.querySelector("main");
    mainArea.inert = true;
    void setupOffline();
    try {
      await prepareStorage();
      if (!await loadDate(dateKey(new Date()))) throw new Error();
      await renderWeek();
      setupEvents();
      mainArea.inert = false;
    } catch {
      mainArea.inert = false;
      mainArea.querySelectorAll("button, input, textarea").forEach(el => el.disabled = true);
      $("saveStatus").textContent = "端末内の記録を開けません。サイトデータは削除せず、保存設定を確認して再読み込みしてください。";
    }
  }
  main();
})();
