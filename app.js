/* ===== PWA: Service Worker registrieren ===== */
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./service-worker.js").catch(() => {});
  });
}

/* ====== Storage ====== */
const STORAGE_KEY = "abnehm_app_v2";

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function saveState(state) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

/* ====== Date Helpers ====== */
function toKey(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function fromKey(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, (m - 1), d);
}

function addDays(key, delta) {
  const d = fromKey(key);
  d.setDate(d.getDate() + delta);
  return toKey(d);
}

function todayKey() {
  return toKey(new Date());
}

/* ====== Initial State ====== */
const defaultState = {
  profile: { age: "", sex: "m", height: "", weight: "", pace: "normal" },
  settings: { stepsGoal: 8000 },
  days: {
    // "YYYY-MM-DD": { foods:[{id,name,qty,unit,kcal,ts}], steps:number, weight:number|null }
  },
  tipSeed: null
};

let state = loadState() || structuredClone(defaultState);

/* ====== UI Helpers ====== */
const $ = (id) => document.getElementById(id);

function fmtKcal(x) {
  if (!Number.isFinite(x)) return "–";
  return `${Math.round(x)} kcal`;
}

function fmtKg(x) {
  if (!Number.isFinite(x)) return "–";
  return `${x.toFixed(1).replace(".", ",")} kg`;
}

function getDayObj(key) {
  if (!state.days[key]) state.days[key] = { foods: [], steps: 0, weight: null };
  if (state.days[key].weight === undefined) state.days[key].weight = null;
  return state.days[key];
}

/* ====== Selected Day (Navigation) ====== */
let selectedKey = todayKey();

function setSelectedKey(key) {
  selectedKey = key;
  // date picker sync
  $("dayPicker").value = selectedKey;
  render();
}

/* ====== Calculations ====== */
function calcBMR(profile) {
  // Mifflin-St Jeor (Schätzung)
  const age = Number(profile.age);
  const h = Number(profile.height);
  const w = Number(profile.weight);
  if (!age || !h || !w) return null;

  const base = 10 * w + 6.25 * h - 5 * age;
  return profile.sex === "w" ? (base - 161) : (base + 5);
}

function deficitForPace(pace) {
  if (pace === "slow") return 275;
  if (pace === "fast") return 825;
  return 550;
}

function calcGoalKcalForKey(key) {
  const bmr = calcBMR(state.profile);
  if (!bmr) return null;

  const tdee = bmr * 1.2;

  const day = getDayObj(key);
  const steps = Number(day.steps || 0);
  const stepBurn = steps > 0 ? steps * 0.04 : 0;

  const deficit = deficitForPace(state.profile.pace);
  const goal = tdee + stepBurn - deficit;

  const minGoal = state.profile.sex === "w" ? 1200 : 1500;
  return Math.max(goal, minGoal);
}

function eatenKcalForKey(key) {
  const day = getDayObj(key);
  return (day.foods || []).reduce((sum, f) => sum + (Number(f.kcal) || 0), 0);
}

/* ====== Food Kcal Schätzung (offline) ====== */
const FOOD_DB = [
  { keys: ["döner", "doner"], per: "portion", kcal: 700 },
  { keys: ["hamburger"], per: "portion", kcal: 500 },
  { keys: ["cheeseburger"], per: "portion", kcal: 560 },
  { keys: ["pizza"], per: "portion", kcal: 900 },
  { keys: ["pommes", "fries"], per: "portion", kcal: 450 },
  { keys: ["cola"], per: "ml", kcalPerUnit: 0.42 }, // ~42 kcal / 100ml
  { keys: ["wasser"], per: "ml", kcalPerUnit: 0 },
  { keys: ["apfel"], per: "g", kcalPerUnit: 0.52 },
  { keys: ["banane"], per: "g", kcalPerUnit: 0.89 },
  { keys: ["reis"], per: "g", kcalPerUnit: 1.30 }, // gekocht
  { keys: ["hähnchen", "chicken"], per: "g", kcalPerUnit: 1.65 },
  { keys: ["brot"], per: "g", kcalPerUnit: 2.50 },
  { keys: ["käse", "kaese"], per: "g", kcalPerUnit: 3.50 },
  { keys: ["schokolade"], per: "g", kcalPerUnit: 5.30 },
];

function estimateKcal(name, qty, unit) {
  const text = (name || "").trim().toLowerCase();
  if (!text) return { kcal: null, note: "Bitte Lebensmittel eingeben." };
  if (!Number.isFinite(qty) || qty <= 0) return { kcal: null, note: "Bitte eine Menge > 0 eingeben." };

  const found = FOOD_DB.find(entry => entry.keys.some(k => text.includes(k)));
  if (!found) {
    if (unit === "portion") return { kcal: Math.round(400 * qty), note: "Schätzung (Standard-Portion) – offline." };
    if (unit === "g") return { kcal: Math.round(2.0 * qty), note: "Schätzung (≈200 kcal/100g) – offline." };
    if (unit === "ml") return { kcal: Math.round(0.2 * qty), note: "Schätzung (≈20 kcal/100ml) – offline." };
    return { kcal: Math.round(300 * qty), note: "Schätzung – offline." };
  }

  if (found.per === "portion" && unit === "portion") {
    return { kcal: Math.round(found.kcal * qty), note: "Wert aus Offline-Liste." };
  }

  if (found.kcalPerUnit != null) {
    if (unit === "g" || unit === "ml") {
      return { kcal: Math.round(found.kcalPerUnit * qty), note: "Wert aus Offline-Liste (pro g/ml)." };
    }
    if (unit === "portion") {
      const base = found.per === "ml" ? 330 : 250;
      return { kcal: Math.round(found.kcalPerUnit * base * qty), note: "Schätzung (Portion aus Offline-Liste)." };
    }
  }

  return { kcal: Math.round((found.kcal || 400) * qty), note: "Schätzung aus Offline-Liste." };
}

/* ====== Tipps ====== */
const TIPS = [
  "Iss langsam: 15–20 Minuten pro Mahlzeit. Sättigung kommt verzögert.",
  "Trink vor dem Essen ein Glas Wasser – oft ist es Durst statt Hunger.",
  "Wenn du Lust auf Süßes hast: erst Protein (z.B. Joghurt) – dann prüfen, ob’s noch nötig ist.",
  "Plane 1–2 feste Snack-Optionen (z.B. Obst/Quark), damit du nicht spontan irgendwas nimmst.",
  "Spaziergang nach dem Essen (10 Minuten) hilft, den Kopf frei zu bekommen – zählt auch als Schritte.",
  "Mach es leicht: gesunde Standard-Mahlzeiten wiederholen ist okay – Konsistenz schlägt Perfektion."
];

function tipOfTheDay() {
  const key = todayKey();
  let seed = state.tipSeed;
  if (!seed) {
    seed = Math.floor(Math.random() * 1000000);
    state.tipSeed = seed;
    saveState(state);
  }
  const n = [...key].reduce((a,c)=>a + c.charCodeAt(0), seed);
  return TIPS[n % TIPS.length];
}

/* ====== Chart (Canvas) ====== */
function drawWeightChart() {
  const canvas = $("weightChart");
  const ctx = canvas.getContext("2d");

  // HiDPI fix
  const cssW = canvas.clientWidth;
  const cssH = canvas.clientHeight;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // Hintergrund löschen
  ctx.clearRect(0, 0, cssW, cssH);

  // Daten sammeln (nur Gewichte)
  const rangeDays = Number($("chartRange").value || 30);
  const end = fromKey(selectedKey);
  const start = new Date(end);
  start.setDate(start.getDate() - (rangeDays - 1));

  const points = [];
  for (let i = 0; i < rangeDays; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const k = toKey(d);
    const w = Number(getDayObj(k).weight);
    if (Number.isFinite(w)) points.push({ i, w, k });
  }

  // Meta
  if (points.length === 0) {
    $("chartMeta").textContent = "Noch keine Gewichtsdaten.";
    // dezente Info-Linie
    ctx.globalAlpha = 0.8;
    ctx.fillStyle = "rgba(231,234,240,0.7)";
    ctx.font = "14px system-ui";
    ctx.fillText("Trage ein Gewicht ein, um den Verlauf zu sehen.", 14, 28);
    return;
  }

  const weights = points.map(p => p.w);
  const minW = Math.min(...weights);
  const maxW = Math.max(...weights);
  const span = Math.max(0.5, maxW - minW); // nicht zu flach

  // Trend
  const first = points[0].w;
  const last = points[points.length - 1].w;
  const diff = last - first;
  const sign = diff > 0 ? "+" : "";
  $("chartMeta").textContent = `${points.length} Einträge • ${sign}${diff.toFixed(1).replace(".", ",")} kg`;

  const padL = 14, padR = 14, padT = 12, padB = 18;
  const w = cssW - padL - padR;
  const h = cssH - padT - padB;

  // Grid
  ctx.strokeStyle = "rgba(255,255,255,0.10)";
  ctx.lineWidth = 1;

  for (let g = 0; g <= 4; g++) {
    const y = padT + (h * g / 4);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + w, y);
    ctx.stroke();
  }

  function xFor(i) {
    return padL + (w * (i / Math.max(1, rangeDays - 1)));
  }
  function yFor(weight) {
    const t = (weight - (minW - 0.2)) / (span + 0.4);
    return padT + (h * (1 - t));
  }

  // Linie
  ctx.strokeStyle = "rgba(94,234,212,0.95)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let idx = 0; idx < points.length; idx++) {
    const p = points[idx];
    const x = xFor(p.i);
    const y = yFor(p.w);
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // Punkte
  for (const p of points) {
    const x = xFor(p.i);
    const y = yFor(p.w);
    ctx.fillStyle = "rgba(94,234,212,1)";
    ctx.beginPath();
    ctx.arc(x, y, 3.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Labels min/max
  ctx.fillStyle = "rgba(231,234,240,0.65)";
  ctx.font = "12px system-ui";
  ctx.fillText(fmtKg(maxW), padL, padT + 12);
  ctx.fillText(fmtKg(minW), padL, padT + h);
}

/* ====== Render ====== */
function render() {
  // Header Datum (heute)
  const dNow = new Date();
  $("dateLabel").textContent = dNow.toLocaleDateString("de-DE", { weekday:"long", year:"numeric", month:"long", day:"numeric" });

  // Selected Day Title
  const dSel = fromKey(selectedKey);
  const isToday = selectedKey === todayKey();
  $("selectedDayTitle").textContent = dSel.toLocaleDateString("de-DE", { weekday:"long", day:"2-digit", month:"long", year:"numeric" });
  $("selectedDaySub").textContent = isToday ? "Heute" : "Vergangener Tag / anderer Tag";

  // Tip (tagesbasiert auf HEUTE, damit Motivation konstant bleibt)
  $("tipBox").textContent = tipOfTheDay();

  // Pills (für selectedKey)
  const goal = calcGoalKcalForKey(selectedKey);
  const eaten = eatenKcalForKey(selectedKey);
  $("goalKcal").textContent = fmtKcal(goal);
  $("eatenKcal").textContent = fmtKcal(eaten);
  $("leftKcal").textContent = goal ? fmtKcal(goal - eaten) : "–";

  // Profile inputs
  $("age").value = state.profile.age;
  $("sex").value = state.profile.sex;
  $("height").value = state.profile.height;
  $("weight").value = state.profile.weight;
  $("pace").value = state.profile.pace;

  // Steps inputs (selectedKey)
  const day = getDayObj(selectedKey);
  $("stepsInput").value = day.steps || "";
  $("stepsGoalInput").value = state.settings.stepsGoal ?? 8000;

  const steps = Number(day.steps || 0);
  const goalSteps = Number(state.settings.stepsGoal || 0);
  if (steps > 0 && goalSteps > 0) {
    const pct = Math.min(100, Math.round((steps / goalSteps) * 100));
    const burn = Math.round(steps * 0.04);
    $("stepsInfo").textContent = `Dieser Tag: ${steps.toLocaleString("de-DE")} Schritte (${pct}%). Grobe Schätzung: ~${burn} kcal.`;
  } else if (steps > 0) {
    $("stepsInfo").textContent = `Dieser Tag: ${steps.toLocaleString("de-DE")} Schritte.`;
  } else {
    $("stepsInfo").textContent = "";
  }

  // Weight input (selectedKey)
  const w = Number(day.weight);
  $("weightDayInput").value = Number.isFinite(w) ? String(w) : "";

  // Day list (selectedKey)
  const list = $("dayList");
  list.innerHTML = "";

  const foods = day.foods || [];
  if (foods.length === 0) {
    $("emptyDay").style.display = "block";
  } else {
    $("emptyDay").style.display = "none";
    for (const f of foods) {
      const el = document.createElement("div");
      el.className = "item";

      const left = document.createElement("div");
      left.className = "itemLeft";
      const nm = document.createElement("div");
      nm.className = "itemName";
      nm.textContent = f.name;

      const meta = document.createElement("div");
      meta.className = "itemMeta";
      meta.textContent = `${f.qty} ${f.unit}`;

      left.appendChild(nm);
      left.appendChild(meta);

      const right = document.createElement("div");
      right.className = "itemRight";

      const kcal = document.createElement("div");
      kcal.className = "kcal";
      kcal.textContent = fmtKcal(Number(f.kcal));

      const del = document.createElement("button");
      del.className = "del";
      del.textContent = "✕";
      del.title = "Eintrag löschen";
      del.addEventListener("click", () => deleteFood(selectedKey, f.id));

      right.appendChild(kcal);
      right.appendChild(del);

      el.appendChild(left);
      el.appendChild(right);
      list.appendChild(el);
    }
  }

  // Chart
  drawWeightChart();
}

/* ====== Actions ====== */
function addFood() {
  const name = $("foodText").value.trim();
  const qty = Number($("foodQty").value);
  const unit = $("foodUnit").value;

  const est = estimateKcal(name, qty, unit);
  if (!est.kcal) {
    $("foodInfo").textContent = est.note || "Bitte prüfen.";
    return;
  }

  const day = getDayObj(selectedKey);
  const item = {
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random(),
    name,
    qty,
    unit,
    kcal: est.kcal,
    ts: Date.now()
  };
  day.foods.unshift(item);
  saveState(state);

  $("foodText").value = "";
  $("foodQty").value = "1";
  $("foodUnit").value = "portion";
  $("foodInfo").textContent = `${fmtKcal(est.kcal)} hinzugefügt. ${est.note || ""}`.trim();
  render();
}

function deleteFood(key, id) {
  const day = getDayObj(key);
  day.foods = (day.foods || []).filter(x => x.id !== id);
  saveState(state);
  render();
}

function saveSteps() {
  const steps = Number($("stepsInput").value);
  const stepsGoal = Number($("stepsGoalInput").value);

  const day = getDayObj(selectedKey);
  day.steps = Number.isFinite(steps) && steps >= 0 ? Math.round(steps) : 0;

  if (Number.isFinite(stepsGoal) && stepsGoal > 0) {
    state.settings.stepsGoal = Math.round(stepsGoal);
  }

  saveState(state);
  $("stepsInfo").textContent = "Schritte gespeichert.";
  render();
}

function saveWeightDay() {
  const val = Number($("weightDayInput").value);
  const day = getDayObj(selectedKey);

  if (!Number.isFinite(val) || val <= 0) {
    day.weight = null;
    saveState(state);
    $("weightDayInfo").textContent = "Gewicht gelöscht (leer/ungültig).";
    render();
    return;
  }

  day.weight = Math.round(val * 10) / 10;
  saveState(state);
  $("weightDayInfo").textContent = `Gewicht gespeichert: ${fmtKg(day.weight)}`;
  render();
}

function saveProfile() {
  state.profile.age = $("age").value.trim();
  state.profile.sex = $("sex").value;
  state.profile.height = $("height").value.trim();
  state.profile.weight = $("weight").value.trim();
  state.profile.pace = $("pace").value;

  saveState(state);
  const goal = calcGoalKcalForKey(selectedKey);
  $("profileInfo").textContent = goal ? `Profil gespeichert. Ziel (für Schritte an diesem Tag): ${fmtKcal(goal)}.` : "Profil gespeichert. Bitte alle Werte ausfüllen für ein Ziel.";
  render();
}

function resetAll() {
  const ok = confirm("Wirklich ALLES löschen? (Alle Einträge & Profil)");
  if (!ok) return;
  state = structuredClone(defaultState);
  saveState(state);
  $("foodInfo").textContent = "";
  $("stepsInfo").textContent = "";
  $("profileInfo").textContent = "";
  $("weightDayInfo").textContent = "";
  selectedKey = todayKey();
  $("dayPicker").value = selectedKey;
  render();
}

/* ====== Navigation ====== */
function goPrevDay() {
  setSelectedKey(addDays(selectedKey, -1));
}
function goNextDay() {
  // nicht in die Zukunft springen (optional)
  const next = addDays(selectedKey, 1);
  if (fromKey(next) > new Date()) return;
  setSelectedKey(next);
}
function goToday() {
  setSelectedKey(todayKey());
}

/* ====== Events ====== */
$("addFoodBtn").addEventListener("click", addFood);
$("saveStepsBtn").addEventListener("click", saveSteps);
$("saveWeightDayBtn").addEventListener("click", saveWeightDay);
$("saveProfileBtn").addEventListener("click", saveProfile);
$("resetBtn").addEventListener("click", resetAll);

$("prevDayBtn").addEventListener("click", goPrevDay);
$("nextDayBtn").addEventListener("click", goNextDay);
$("goTodayBtn").addEventListener("click", goToday);

$("dayPicker").addEventListener("change", (e) => {
  const v = e.target.value;
  if (v) setSelectedKey(v);
});

$("chartRange").addEventListener("change", () => render());

// Enter im Essen-Feld
$("foodText").addEventListener("keydown", (e) => {
  if (e.key === "Enter") addFood();
});

// Responsive chart redraw
window.addEventListener("resize", () => drawWeightChart());

/* ====== Start ====== */
if (!$("dayPicker").value) $("dayPicker").value = selectedKey;
saveState(state);
render();
