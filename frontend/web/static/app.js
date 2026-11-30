const SETTINGS_KEY = "plano_ia_settings";
const THEME_KEY = "plano_ia_theme";
const SIDEBAR_KEY = "plano_ia_sidebar_collapsed";

const $ = (sel) => document.querySelector(sel);

let chats = [];
let currentChatId = null;
let attachedFile = null;
let previewObjectUrl = null;
let previewRequestId = 0;
let pendingPrompt = null;
let settings = { weights: "", ppm: 100, conf: 0.25, autoCalibrate: true, lastAuto: null };
let availableModels = [];
let modelReady = false;
let isLoading = false;
let attachPreviewLoading = false;
let ensureChatInFlight = null;
const filePreviewCache = new Map();

let currentToolMode = "default";
let isGuestMode = false;
window.getIsGuestMode = () => isGuestMode;
let guestTrial = null;

const GUEST_CHAT_ID = "guest-local";
const SESSION_CHAT_ID = "session-ephemeral";
const LAST_CHAT_KEY = "plano_ia_last_chat_id";
/** Persistencia de chats en servidor (historial en sidebar). */
const CHAT_PERSISTENCE_ENABLED = true;

/** Texto pendiente de reenviar tras fallo de red. */
let pendingAskRetry = null;
let connectionWatchBound = false;

const TOOL_MODES = new Set(["default", "errors", "doors", "measures"]);

const PLANO_EXTENSIONS = [
  ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff",
  ".pdf", ".dxf", ".dwg",
];
const PDF_EXTENSIONS = [".pdf"];
const CAD_EXTENSIONS = [".dxf", ".dwg"];
const FILE_INPUT_ACCEPT =
  "image/png,image/jpeg,image/webp,image/bmp,image/tiff,application/pdf,.pdf,.dxf,.dwg";

function getFileExt(name) {
  const n = (name || "").toLowerCase();
  const i = n.lastIndexOf(".");
  return i >= 0 ? n.slice(i) : "";
}

function isCadFile(file) {
  return CAD_EXTENSIONS.includes(getFileExt(file?.name || ""));
}

function isPlanoFile(file) {
  if (!file) return false;
  const ext = getFileExt(file.name);
  if (PLANO_EXTENSIONS.includes(ext)) return true;
  if (file.type?.startsWith("image/")) return true;
  return false;
}

function isPdfFile(file) {
  return (
    PDF_EXTENSIONS.includes(getFileExt(file.name)) ||
    file.type === "application/pdf"
  );
}

function needsServerPreview(file) {
  return isPdfFile(file) || isCadFile(file);
}

function pickPlanoFile(fileList) {
  if (!fileList?.length) return null;
  for (const f of fileList) {
    if (isPlanoFile(f)) return f;
  }
  return null;
}

function handlePlanoFile(file, autoSend = false) {
  if (!isPlanoFile(file)) {
    showToast("Formato no soportado: PNG, JPG, PDF, DXF o DWG");
    return;
  }
  setAttachment(file);
  if (pendingPrompt || autoSend) {
    const p = pendingPrompt;
    pendingPrompt = null;
    sendMessage(p || undefined);
  } else {
    const label = isPdfFile(file)
      ? "PDF listo"
      : isCadFile(file)
        ? "CAD listo"
        : "Plano listo";
    showToast(`${label} — pulsa enviar o escribe un comando`);
  }
}

function showToast(msg, optionsOrMs) {
  if (window.PlanoToast?.show) {
    window.PlanoToast.show(msg, optionsOrMs);
    return;
  }
  if (typeof window.showToast === "function" && window.showToast !== showToast) {
    window.showToast(msg, optionsOrMs);
  }
}

function setToolMode(mode) {
  currentToolMode = TOOL_MODES.has(mode) ? mode : "default";
}

function setNavActive(which) {
  document.querySelectorAll(".nav-item").forEach((n) => {
    const id = n.id;
    n.classList.toggle("active", which === "workspace" && id === "btnWorkspace");
    n.classList.toggle("active", which === "home-projects" && id === "btnHomeProjects");
    n.classList.toggle("active", which === "admin" && id === "btnAdmin");
    n.classList.toggle("active", which === "plans" && id === "btnPlans");
    n.classList.toggle("active", which === "settings" && id === "btnSettings");
  });
}
window.setNavActive = setNavActive;

function ensureEphemeralChat() {
  let chat = chats.find((c) => c.id === SESSION_CHAT_ID);
  if (!chat) {
    chat = {
      id: SESSION_CHAT_ID,
      title: "Sesión actual",
      messages: [],
      messageCount: 0,
      updatedAt: Date.now(),
    };
    chats = [chat];
  }
  currentChatId = SESSION_CHAT_ID;
  return chat;
}

function applyPreferences(s) {
  if (!s) return;
  document.body.classList.toggle("density-compact", s.density === "compact");
  document.documentElement.classList.toggle("reduced-motion", !!s.reducedMotion);
}

async function loadConfig() {
  try {
    const res = await fetch("/api/config");
    const cfg = await res.json();
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    availableModels = Array.isArray(cfg.available_models) ? cfg.available_models : [];
    const normalizedSaved = normalizeWeightsPath(saved.weights || "");
    const defaultWeights = normalizeWeightsPath(cfg.weights || "");
    settings = {
      weights: pickKnownWeights(normalizedSaved) || defaultWeights,
      ppm: saved.ppm ?? (cfg.default_ppm || 100),
      conf: saved.conf ?? (cfg.default_conf || 0.25),
      autoCalibrate:
        saved.autoCalibrate ?? cfg.auto_calibrate_default ?? true,
      lastAuto: saved.lastAuto || null,
      density: saved.density || "comfortable",
      reducedMotion: !!saved.reducedMotion,
      language: saved.language || "es-MX",
      aiTone: saved.aiTone || "technical",
      webSearch: saved.webSearch !== false,
      autoSuggestions: saved.autoSuggestions !== false,
      jurisdiction: saved.jurisdiction || "chiapas_tuxtla",
      units: saved.units || "metric",
      strictNorms: !!saved.strictNorms,
      desktopNotifs: saved.desktopNotifs !== false,
      soundEffects: !!saved.soundEffects,
      projectAlerts: saved.projectAlerts !== false,
    };
    applyPreferences(settings);
    renderModelPicker();
    $("#ppmInput").value = settings.ppm;
    $("#confInput").value = settings.conf;
    const autoEl = $("#autoCalibrate");
    if (autoEl) autoEl.checked = settings.autoCalibrate;
    syncCalibrationInputs();

    modelReady = cfg.weights_exists || availableModels.length > 0;
    const banner = $("#setupBanner");
    if (!modelReady) {
      banner.hidden = false;
      banner.innerHTML =
        '<strong class="font-semibold">Sin modelo entrenado.</strong> ' +
        "<span>Terminal: <code class=\"rounded bg-black/10 px-1\">python scripts/train_demo.py</code></span>";
      const statusEl = document.getElementById("systemStatusText");
      if (statusEl) statusEl.textContent = "SYSTEM WAIT: modelo no cargado";
    } else {
      banner.hidden = true;
      const statusEl = document.getElementById("systemStatusText");
      if (statusEl) statusEl.textContent = "SYSTEM READY: plano_ia_engine_v3.0";
    }
  } catch (_) {
    /* offline */
  }
}

function normalizeWeightsPath(raw) {
  if (!raw) return "";
  let p = String(raw).replace(/\\/g, "/");
  const marker = "/runs/detect/";
  const idx = p.toLowerCase().indexOf(marker.slice(1)); // runs/detect/
  if (idx >= 0) {
    p = p.slice(idx);
  }
  const absIdx = p.toLowerCase().indexOf("runs/detect/");
  if (absIdx >= 0) p = p.slice(absIdx);
  return p.replace(/^\/+/, "");
}

function pickKnownWeights(path) {
  if (!path || !availableModels.length) return path || "";
  const norm = normalizeWeightsPath(path).toLowerCase();
  const hit = availableModels.find((m) => {
    const mp = normalizeWeightsPath(m.path).toLowerCase();
    return mp === norm || norm.endsWith(mp) || mp.endsWith(norm) || norm.includes(`/${m.id}/`);
  });
  return hit ? hit.path : path;
}

function modelShortName(path) {
  const hit = availableModels.find(
    (m) => normalizeWeightsPath(m.path) === normalizeWeightsPath(path)
  );
  if (hit) return hit.label;
  const id = normalizeWeightsPath(path).split("/")[2] || path;
  return id || "Modelo";
}

function renderModelPicker() {
  const picker = $("#modelPicker");
  const select = $("#modelSelect");
  const hidden = $("#weightsPath");
  const currentLbl = $("#modelCurrentLabel");
  if (hidden) hidden.value = settings.weights || "";
  if (currentLbl) {
    currentLbl.textContent = settings.weights
      ? `Activo: ${modelShortName(settings.weights)}`
      : "Sin modelo seleccionado";
  }
  if (select) {
    select.innerHTML = "";
    if (!availableModels.length) {
      const opt = document.createElement("option");
      opt.value = settings.weights || "";
      opt.textContent = settings.weights ? modelShortName(settings.weights) : "Sin modelos";
      select.appendChild(opt);
    } else {
      availableModels.forEach((m) => {
        const opt = document.createElement("option");
        opt.value = m.path;
        opt.textContent = `${m.label}${m.recommended ? " · reciente" : ""}`;
        if (normalizeWeightsPath(m.path) === normalizeWeightsPath(settings.weights)) {
          opt.selected = true;
        }
        select.appendChild(opt);
      });
    }
  }
  if (picker) {
    picker.innerHTML = "";
    (availableModels.length ? availableModels : []).forEach((m) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "model-card";
      btn.setAttribute("role", "option");
      const active =
        normalizeWeightsPath(m.path) === normalizeWeightsPath(settings.weights);
      if (active) btn.classList.add("is-active");
      btn.innerHTML = `
        <span class="model-card-icon material-symbols-outlined" aria-hidden="true">psychology</span>
        <span class="model-card-body">
          <strong>${escapeHtml(m.label)}</strong>
          <small>${escapeHtml(m.id)} · ${m.size_mb} MB${m.recommended ? " · más reciente" : ""}</small>
        </span>
        <span class="model-card-check material-symbols-outlined" aria-hidden="true">${active ? "check_circle" : "radio_button_unchecked"}</span>`;
      btn.addEventListener("click", () => {
        settings.weights = m.path;
        if (hidden) hidden.value = m.path;
        if (select) select.value = m.path;
        renderModelPicker();
      });
      picker.appendChild(btn);
    });
    if (!availableModels.length) {
      picker.innerHTML = `<p class="model-picker-empty">No hay modelos .pt en <code>runs/detect</code>.</p>`;
    }
  }
}

function getTheme() {
  const t = localStorage.getItem(THEME_KEY);
  return t === "light" ? "light" : "dark";
}

function applyTheme(theme) {
  const next = theme === "dark" ? "dark" : "light";
  const root = document.documentElement;
  root.setAttribute("data-theme", next);
  root.classList.remove("light", "dark");
  root.classList.add(next);
  root.style.colorScheme = next;
  localStorage.setItem(THEME_KEY, next);

  document.querySelectorAll(".theme-option").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.theme === next);
  });
}

function updateLayoutMode() {
  const chat = getCurrentChat();
  const messagesEl = $("#messages");
  const welcomeEl = $("#welcome");
  const hasMessages = !!(chat && Array.isArray(chat.messages) && chat.messages.length > 0);
  const messagesVisible = !!(messagesEl && !messagesEl.hidden);
  const welcomeHidden = !!(welcomeEl && welcomeEl.hidden);
  const active = hasMessages || (messagesVisible && welcomeHidden);
  document.body.classList.toggle("chat-active", active);
  document.body.classList.toggle(
    "composer-centered",
    !active && !document.body.classList.contains("home-projects-mode"),
  );
  if (!active) {
    try {
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
      const area = $("#chatArea");
      if (area) area.scrollTop = 0;
    } catch {
      /* ignore */
    }
  }
}

function syncCalibrationInputs() {
  const auto = $("#autoCalibrate")?.checked ?? settings.autoCalibrate;
  settings.autoCalibrate = auto;
  const ppmEl = $("#ppmInput");
  const confEl = $("#confInput");
  if (ppmEl) ppmEl.disabled = auto;
  if (confEl) confEl.disabled = auto;
  const help = $("#autoCalHelp");
  if (help) {
    help.textContent = auto
      ? "Se estiman píxeles/m y confianza a partir de puertas y detecciones del plano."
      : "Desactivado: usa los valores manuales en cada análisis.";
  }
  const readout = $("#autoCalReadout");
  if (readout) {
    if (auto && settings.lastAuto) {
      readout.textContent = `Último plano: ${settings.lastAuto.ppm} px/m, confianza ${settings.lastAuto.conf}`;
      readout.classList.remove("hidden");
    } else {
      readout.classList.add("hidden");
    }
  }
}

function saveSettings() {
  const weightsEl = $("#weightsPath");
  const selectEl = $("#modelSelect");
  const picked = (weightsEl?.value || selectEl?.value || settings.weights || "").trim();
  settings.weights = normalizeWeightsPath(picked) || settings.weights;

  // General
  const activeDensity = document.querySelector(".settings-choice-card[data-density].active")?.dataset.density || "comfortable";
  settings.density = activeDensity;
  settings.reducedMotion = !!document.getElementById("settingReducedMotion")?.checked;
  settings.language = document.getElementById("settingLanguage")?.value || "es-MX";

  // AI Assistant
  const activeTone = document.querySelector(".settings-choice-card[data-ai-tone].active")?.dataset.aiTone || "technical";
  settings.aiTone = activeTone;
  settings.webSearch = document.getElementById("settingWebSearch")?.checked !== false;
  settings.autoSuggestions = document.getElementById("settingAutoSuggestions")?.checked !== false;

  // Normativa y unidades
  settings.jurisdiction = document.getElementById("settingJurisdiction")?.value || "chiapas_tuxtla";
  settings.units = document.getElementById("settingUnits")?.value || "metric";
  settings.strictNorms = !!document.getElementById("settingStrictNorms")?.checked;

  // Alertas y notificaciones
  settings.desktopNotifs = document.getElementById("settingDesktopNotifs")?.checked !== false;
  settings.soundEffects = !!document.getElementById("settingSoundEffects")?.checked;
  settings.projectAlerts = document.getElementById("settingProjectAlerts")?.checked !== false;

  const isAdmin = PlanoAuth.getUser()?.role === "admin";
  if (isAdmin) {
    settings.autoCalibrate = $("#autoCalibrate")?.checked ?? true;
    if (!settings.autoCalibrate) {
      settings.ppm = parseFloat($("#ppmInput").value) || 100;
      settings.conf = parseFloat($("#confInput").value) || 0.25;
    }
  }
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  applyPreferences(settings);
  renderModelPicker();
  showToast("Preferencias de configuración guardadas");
}

function syncSettingsAdminVisibility() {
  const block = document.getElementById("settingsAdminBlock");
  if (!block) return;
  const isAdmin = PlanoAuth.getUser()?.role === "admin";
  block.classList.toggle("hidden", !isAdmin);
  block.hidden = !isAdmin;
}

function rememberAutoCalibration(data) {
  const auto = data?.auto_calibration;
  if (!auto) return;
  settings.lastAuto = {
    ppm: Math.round(auto.pixels_per_meter),
    conf: Number(auto.confidence).toFixed(2),
  };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  syncCalibrationInputs();
}

const ISSUE_LABELS = {
  DOOR_WIDTH_MIN: "Ancho mínimo de puerta (acceso)",
  DOOR_HEIGHT_MIN: "Altura libre de vano / accesibilidad",
  DOOR_OFF_WALL: "Puerta sin muro de apoyo",
  DOOR_WINDOW_OVERLAP: "Puerta y ventana superpuestas",
  WINDOW_WIDTH_MIN: "Ancho mínimo de ventana",
  WINDOW_AREA_MIN: "Área mínima de ventana",
  WINDOW_LIGHT_RATIO: "Iluminación natural insuficiente (1/8)",
  ROOM_AREA_MIN: "Área mínima de pieza habitable",
  ROOM_DIMENSION_MIN: "Dimensión mínima de pieza (2.70 m)",
  ROOM_VENTILATION_OPENING: "Ventilación natural insuficiente",
  BUILDING_INCOMPLETE: "Plano sin recintos ni cerramiento",
  HABITABILITY_NO_WINDOWS: "Recintos sin ventanas",
  ROOM_NO_WINDOW: "Recinto sin ventana",
  ROOM_NO_DOOR_ACCESS: "Recinto sin acceso",
  WINDOW_PER_ROOM_LOW: "Pocas ventanas en el conjunto",
  DOOR_PER_ROOM_LOW: "Pocos accesos entre recintos",
  DWELLING_ROOM_COUNT: "Pocos recintos para vivienda",
  CORRIDOR_WIDTH_MIN: "Circulación estrecha",
  BATHROOM_VENTILATION: "Sanitario sin ventilación",
  KITCHEN_VENTILATION: "Cocina sin ventana",
  BEDROOM_LIGHTING: "Recámara sin iluminación",
  BUILT_AREA_MINOR_WORK: "Superficie / licencia de obra",
  WALL_COVERAGE_LOW: "Cerramiento insuficiente",
  CONSTRUCTION_MANUAL_REVIEW: "Revisión complementaria de proyecto",
};

function groupIssuesFromList(issues) {
  if (!issues?.length) return null;
  const map = new Map();
  for (const i of issues) {
    const prev = map.get(i.code);
    if (!prev) {
      map.set(i.code, {
        code: i.code,
        label: i.label || ISSUE_LABELS[i.code] || i.code,
        severity: i.severity,
        count: 1,
        sample_message: i.message,
        norm_ref: i.norm_ref || null,
      });
    } else {
      prev.count += 1;
    }
  }
  return [...map.values()].sort((a, b) => {
    const order = { error: 0, warning: 1, info: 2 };
    if (a.severity !== b.severity) {
      return (order[a.severity] ?? 9) - (order[b.severity] ?? 9);
    }
    return b.count - a.count;
  });
}

function groupDetectionsFromList(detections) {
  if (!detections?.length) return null;
  const labels = { door: "Puertas", window: "Ventanas", wall: "Muros", room: "Habitaciones" };
  const counts = {};
  for (const d of detections) {
    counts[d.class] = (counts[d.class] || 0) + 1;
  }
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([cls, count]) => ({ class: cls, label: labels[cls] || cls, count }));
}

function findLastAnalysisId(chat) {
  if (!chat) return null;
  if (chat.lastAnalysisId) return chat.lastAnalysisId;
  const msgs = chat.messages || [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    const aid = m?.analysisId || m?.content?.analysis_id || m?.content?.analysisId;
    if (aid) return aid;
  }
  return null;
}

function wantsPlanMeasures(text) {
  const p = (text || "").toLowerCase();
  return /medida|cota|dimensi[oó]n|ancho|alto|largo|metro|superficie|área|area|cu[aá]nto\s+mide|tamaño/i.test(p);
}

function looksLikeCorrection(text) {
  const t = (text || "").toLowerCase();
  if (t.length < 8) return false;
  return /no es|no hay|incorrecto|mal detect|equivocad|correg|corrige|en realidad|deber[ií]a ser|ahi hay|ah[ií] hay|falso positivo|aprende/.test(
    t,
  );
}

const CORRECTION_RELABEL_OPTIONS = [
  { class: "wall", label: "Es muro" },
  { class: "door", label: "Es puerta" },
  { class: "window", label: "Es ventana" },
  { class: "room", label: "Es recinto" },
];

function mapMessageFromApi(m) {
  const c = m.content || {};
  if (m.role === "assistant") {
    return {
      role: "assistant",
      text: c.text || "",
      steps: c.steps || null,
      imageUrl: c.image_base64 ? `data:image/jpeg;base64,${c.image_base64}` : null,
      stats: c.stats || null,
      issuesSummary: c.issues_summary || groupIssuesFromList(c.issues),
      detectionsSummary: c.detections_summary || groupDetectionsFromList(c.detections),
      scaleHint: c.scale_hint || null,
      autoCalibration: c.auto_calibration || null,
      constructionCoverage: c.construction_coverage || null,
      knowledgeReferences: c.knowledge_references || null,
      verdict: c.verdict || null,
      analysisIntent: c.analysis_intent || null,
      customFindings: c.custom_findings || null,
      measuresReport: c.measures_report || null,
      analysisId: c.analysis_id || m.analysis_id || null,
      localSources: c.local_sources || null,
      webSources: c.web_sources || null,
      thresholds: c.thresholds || null,
      municipality: c.municipality || null,
      llmUsed: !!c.llm_used,
      conversionNote: c.conversion_note || null,
      detectionsList: c.detections_list || c.detections || [],
      correctionsCount: c.corrections_count || 0,
      assistantMode: c.assistant_mode || null,
    };
  }
  const filename = c.filename || "";
  const ext = getFileExt(filename);
  return {
    role: "user",
    text: c.text || "",
    analysisId: c.analysis_id || m.analysis_id || null,
    imageUrl: null,
    attachment: filename
      ? {
          name: filename,
          extLabel: (ext.replace(".", "") || "archivo").toUpperCase(),
          sizeLabel: "",
          kind: ext === ".pdf" ? "pdf" : "image",
        }
      : null,
  };
}

let askCapabilities = null;

async function loadAskCapabilities() {
  try {
    const res = await fetch("/api/ask/status");
    if (!res.ok) return;
    askCapabilities = await res.json();
    applyAskCapabilitiesUI();
  } catch {
    /* offline */
  }
}

function applyAskCapabilitiesUI() {
  const aiOn = askCapabilities?.architect_ai_enabled !== false;
  const hasLibrary = askCapabilities?.architect_ai_ready || (askCapabilities?.knowledge_pages || 0) > 0;
  const input = $("#messageInput");
  if (input) {
    const short = window.matchMedia("(max-width: 640px)").matches;
    input.placeholder = short
      ? "Pregunta a ARCHITECT…"
      : "Pregunta sobre arquitectura, normativa u obra…";
  }
  const badge = $("#assistantModeBadge");
  if (badge) {
    badge.hidden = !aiOn;
    badge.textContent = hasLibrary ? "IA ARCHITECT activa" : "IA ARCHITECT (normas + web)";
  }
}

const WELCOME_HERO_LINES = [
  { text: "¿En qué te ayudamos hoy?", tone: "cyan" },
  { text: "¿Qué plano revisamos hoy?", tone: "ice" },
  { text: "Normativa, medidas u obra: pregunta", tone: "mint" },
  { text: "Sube un plano y lo revisamos juntos", tone: "lime" },
  { text: "Tu estudio de revisión con IA", tone: "aqua" },
  { text: "¿Listo para la siguiente revisión?", tone: "cyan" },
  { text: "Cuéntame qué necesitas revisar", tone: "mint" },
  { text: "Puertas, ventanas, normas… aquí estoy", tone: "ice" },
];

const WELCOME_SEQ_KEY = "plano_ia_welcome_seq";

function hashWelcomeIndex(seed) {
  const s = String(seed || "");
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % WELCOME_HERO_LINES.length;
}

function takeNextWelcomeIndex() {
  let seq = 0;
  try {
    seq = Number(sessionStorage.getItem(WELCOME_SEQ_KEY) || "0") || 0;
  } catch {
    seq = 0;
  }
  const idx = seq % WELCOME_HERO_LINES.length;
  try {
    sessionStorage.setItem(WELCOME_SEQ_KEY, String(seq + 1));
  } catch {
    /* ignore */
  }
  return idx;
}

function refreshWelcomeHero({ chatId = null, advance = false, animate = true } = {}) {
  const hero = $("#welcomeHero") || document.querySelector(".welcome-hero");
  const title = $("#welcomeHeroTitle") || hero?.querySelector("h2");
  if (!hero || !title) return;

  let idx;
  if (advance) idx = takeNextWelcomeIndex();
  else if (chatId) idx = hashWelcomeIndex(chatId);
  else {
    try {
      const seq = Number(sessionStorage.getItem(WELCOME_SEQ_KEY) || "0") || 0;
      idx = Math.max(0, (seq - 1 + WELCOME_HERO_LINES.length) % WELCOME_HERO_LINES.length);
    } catch {
      idx = 0;
    }
  }

  const line = WELCOME_HERO_LINES[idx] || WELCOME_HERO_LINES[0];
  hero.dataset.neon = line.tone;
  title.textContent = line.text;

  if (animate) {
    hero.classList.remove("is-animating");
    // reflow para reiniciar animación
    void hero.offsetWidth;
    hero.classList.add("is-animating");
    window.clearTimeout(hero._welcomeAnimTimer);
    hero._welcomeAnimTimer = window.setTimeout(() => {
      hero.classList.remove("is-animating");
    }, 800);
  }
}

function assistantModeLabel(mode) {
  if (mode === "architect" || mode === "rules" || mode === "architect_plan") return "IA ARCHITECT";
  if (mode === "llm") return "IA conversacional";
  return "";
}

function parseApiDetail(data, fallback) {
  if (!data) return fallback;
  const d = data.detail;
  if (typeof d === "string") return d;
  if (d && typeof d === "object" && d.message) return d.message;
  return fallback;
}

function isTrialExhaustedResponse(data, status) {
  return (
    status === 402 &&
    data?.detail &&
    typeof data.detail === "object" &&
    data.detail.code === "trial_exhausted"
  );
}

function showTrialEndedModal() {
  const loginUrl = trialLoginUrl();
  const loginLink = $("#trialLoginLink");
  const registerLink = $("#trialRegisterLink");
  if (loginLink) loginLink.href = loginUrl;
  if (registerLink) registerLink.href = `${loginUrl}${loginUrl.includes("?") ? "&" : "?"}tab=register`;
  const modal = $("#trialModal");
  if (modal?.showModal) modal.showModal();
  else showToast("Tu prueba terminó. Inicia sesión o crea una cuenta en /login");
}

function trialLoginUrl() {
  const next = encodeURIComponent(window.location.pathname + window.location.search);
  return `/login?next=${next}`;
}
window.showTrialEndedModal = showTrialEndedModal;

async function guestFetch(url, options = {}) {
  return fetch(url, { ...options, credentials: "include" });
}

function updateGuestTrialUI() {
  const bar = $("#guestTrialBar");
  const text = $("#guestTrialText");
  if (!guestTrial) return;
  if (bar) bar.hidden = false;
  const parts = [];
  if (guestTrial.analyses_remaining > 0) {
    parts.push(
      `${guestTrial.analyses_remaining} análisis de plano`,
    );
  }
  if (guestTrial.asks_remaining > 0) {
    parts.push(`${guestTrial.asks_remaining} pregunta sin plano`);
  }
  if (text) {
    if (parts.length) {
      text.textContent = `Prueba gratuita: te queda ${parts.join(" y ")}.`;
    } else {
      text.textContent = "Prueba gratuita agotada.";
    }
  }
  const badge = $("#planBadge");
  if (badge) badge.textContent = "PRUEBA";
  if (guestTrial.trial_exhausted) {
    showTrialEndedModal();
  }
}

async function loadGuestTrialStatus() {
  try {
    const res = await guestFetch("/api/guest/status");
    guestTrial = await res.json();
    updateGuestTrialUI();
  } catch {
    guestTrial = {
      analyses_remaining: 1,
      asks_remaining: 1,
      trial_exhausted: false,
    };
  }
}

function ensureGuestChat() {
  let chat = chats.find((c) => c.id === GUEST_CHAT_ID);
  if (!chat) {
    chat = {
      id: GUEST_CHAT_ID,
      title: "Prueba gratuita",
      messages: [],
      messageCount: 0,
      updatedAt: Date.now(),
    };
    chats = [chat];
  }
  currentChatId = GUEST_CHAT_ID;
  return chat;
}

function updateGuestUI() {
  $("#guestSidebarActions")?.classList.remove("hidden");
  $("#guestSidebarActions")?.classList.add("flex");
  $("#btnLogout")?.classList.add("hidden");
  $("#usageBar")?.classList.add("hidden");
  const av = document.getElementById("userAvatar");
  if (av) {
    av.classList.remove("has-photo");
    av.style.removeProperty("background-image");
    av.textContent = "?";
  }
  const nameEl = document.getElementById("userName");
  if (nameEl) nameEl.textContent = "Modo prueba";
  const roleEl = document.getElementById("userRole");
  if (roleEl) roleEl.textContent = "Sin cuenta";
  syncSidebarRail();
}

async function initGuestApp(skipWorkspace = false) {
  isGuestMode = true;
  bindConnectionWatch();
  updateGuestUI();
  await checkBackendHealth();
  await Promise.allSettled([loadConfig(), loadAskCapabilities()]);
  await loadGuestTrialStatus();
  ensureGuestChat();
  if (!skipWorkspace) await goToWorkspace({ restore: false });
  updateSendButton();
  updateConnectionBanner();
}

async function initAuthenticatedApp(skipWorkspace = false) {
  isGuestMode = false;
  bindConnectionWatch();
  await checkBackendHealth();
  try {
    await PlanoAuth.refreshMe();
  } catch (e) {
    console.warn("refreshMe:", e);
  }
  updateUserUI();
  const bootTasks = [loadConfig(), loadAskCapabilities()];
  if (CHAT_PERSISTENCE_ENABLED) {
    bootTasks.push(loadChats(), loadAnalysisHistory());
  } else {
    ensureEphemeralChat();
  }
  await Promise.allSettled(bootTasks);
  applyAskCapabilitiesUI();
  setAttachment(null);
  if (!skipWorkspace) {
    await goToWorkspace({ restore: true });
  } else {
    currentChatId = null;
  }
  updateSendButton();
  updateLayoutMode();
  updateConnectionBanner();
  measureLatency();
  setInterval(measureLatency, 15000);
}

function renderChatListSkeletons(count = 5) {
  const list = $("#chatList");
  const empty = $("#chatListEmpty");
  const panel = $("#sidebarChats");
  if (!list) return;
  if (panel) panel.hidden = false;
  if (empty) empty.hidden = true;
  list.innerHTML = Array.from({ length: count }, () => `
    <li class="skeleton-chat-item">
      <div class="skeleton skeleton-title" style="width: 75%; height: 14px; margin-bottom: 4px;"></div>
      <div class="skeleton skeleton-text" style="width: 45%; height: 11px;"></div>
    </li>
  `).join("");
}

function renderMessagesSkeleton() {
  const messages = $("#messages");
  if (!messages) return;
  messages.innerHTML = `
    <div class="skeleton-message-wrap">
      <div class="skeleton-message user">
        <div class="skeleton skeleton-message-bubble" style="width: 55%; max-width: 280px; height: 38px;"></div>
      </div>
      <div class="skeleton-message assistant">
        <div class="skeleton skeleton-avatar"></div>
        <div class="skeleton skeleton-message-bubble" style="width: 85%; max-width: 520px; height: 76px;"></div>
      </div>
      <div class="skeleton-message user">
        <div class="skeleton skeleton-message-bubble" style="width: 45%; max-width: 220px; height: 38px;"></div>
      </div>
      <div class="skeleton-message assistant">
        <div class="skeleton skeleton-avatar"></div>
        <div class="skeleton skeleton-message-bubble" style="width: 75%; max-width: 440px; height: 60px;"></div>
      </div>
    </div>
  `;
}

async function loadChats() {
  if (!CHAT_PERSISTENCE_ENABLED && !isGuestMode) {
    chats = [];
    ensureEphemeralChat();
    return;
  }
  if (isGuestMode) {
    chats = [];
    renderChatList();
    return;
  }
  renderChatListSkeletons(5);
  try {
    const res = await PlanoAuth.apiFetch("/api/chats");
    const rows = await res.json();
    chats = rows.map((c) => ({
      id: c.id,
      title: c.title,
      messages: [],
      messageCount: c.message_count || 0,
      updatedAt: new Date(c.updated_at).getTime() || Date.now(),
    }));
  } catch {
    chats = [];
  }
  renderChatList();
}

function saveChats() {
  renderChatList();
}

function previewCacheKey(file) {
  if (!file) return "";
  return `${file.name}|${file.size}|${file.lastModified}`;
}

async function ensureChat() {
  if (isGuestMode) return ensureGuestChat();
  if (!CHAT_PERSISTENCE_ENABLED) return ensureEphemeralChat();
  const existing = getCurrentChat();
  if (existing) return existing;
  if (ensureChatInFlight) return ensureChatInFlight;

  ensureChatInFlight = (async () => {
    const res = await PlanoAuth.apiFetch("/api/chats", {
      method: "POST",
      body: JSON.stringify({ title: "Nuevo chat" }),
    });
    if (!res.ok) throw new Error("No se pudo crear el chat");
    const c = await res.json();
    const chat = {
      id: c.id,
      title: c.title,
      messages: [],
      messageCount: 0,
      updatedAt: Date.now(),
    };
    chats.unshift(chat);
    currentChatId = chat.id;
    rememberActiveChat(chat.id);
    saveChats();
    return chat;
  })();

  try {
    return await ensureChatInFlight;
  } finally {
    ensureChatInFlight = null;
  }
}

async function newChat(showNotice = true) {
  if (!CHAT_PERSISTENCE_ENABLED && !isGuestMode) {
    chats = [];
    ensureEphemeralChat();
    $("#welcome").hidden = false;
    $("#messages").hidden = true;
    $("#messages").innerHTML = "";
    setAttachment(null);
    updateLayoutMode();
    initChatScrollListener();
    refreshWelcomeHero({ advance: true, animate: true });
    if (showNotice) showToast("Nueva sesión");
    return;
  }
  if (isGuestMode) {
    chats = [];
    ensureGuestChat();
    $("#welcome").hidden = false;
    $("#messages").hidden = true;
    $("#messages").innerHTML = "";
    setAttachment(null);
    updateLayoutMode();
    renderChatList();
    refreshWelcomeHero({ advance: true, animate: true });
    if (showNotice) showToast("Nueva prueba en este chat");
    return;
  }
  try {
    const res = await PlanoAuth.apiFetch("/api/chats", {
      method: "POST",
      body: JSON.stringify({ title: "Nuevo chat" }),
    });
    const c = await res.json();
    const chat = {
      id: c.id,
      title: c.title,
      messages: [],
      messageCount: 0,
      updatedAt: Date.now(),
    };
    chats.unshift(chat);
    currentChatId = chat.id;
    rememberActiveChat(chat.id);
    saveChats();
    $("#welcome").hidden = false;
    $("#messages").hidden = true;
    $("#messages").innerHTML = "";
    setAttachment(null);
    updateLayoutMode();
    renderChatList();
    refreshWelcomeHero({ advance: true, animate: true, chatId: chat.id });
    if (showNotice) showToast("Nuevo chat creado");
  } catch (err) {
    showToast(err.message || "Error al crear chat");
  }
}

function rememberActiveChat(chatId) {
  if (!CHAT_PERSISTENCE_ENABLED || isGuestMode) return;
  try {
    const url = new URL(window.location.href);
    if (chatId) {
      localStorage.setItem(LAST_CHAT_KEY, chatId);
      if (url.searchParams.get("chat") !== chatId) {
        url.searchParams.set("chat", chatId);
        window.history.replaceState({}, "", url.pathname + url.search);
      }
    } else {
      localStorage.removeItem(LAST_CHAT_KEY);
      if (url.searchParams.has("chat")) {
        url.searchParams.delete("chat");
        window.history.replaceState({}, "", url.pathname + url.search);
      }
    }
  } catch {
    /* storage/URL no disponible */
  }
}

function readRememberedChatId() {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("chat");
    if (fromUrl) return fromUrl;
    return localStorage.getItem(LAST_CHAT_KEY) || null;
  } catch {
    return null;
  }
}

function showWelcomeView() {
  const welcome = $("#welcome");
  const messages = $("#messages");
  if (welcome) welcome.hidden = false;
  if (messages) {
    messages.hidden = true;
    messages.innerHTML = "";
  }
  updateLayoutMode();
  refreshWelcomeHero({ chatId: currentChatId, animate: true });
}

async function goToWorkspace(options = {}) {
  const restore = options.restore !== false;
  window.HomeProjectsUI?.close?.();
  const url = new URL(window.location.href);
  url.searchParams.delete("home-projects");
  url.searchParams.delete("project");
  const next = url.pathname + url.search;
  if (window.location.pathname + window.location.search !== next) {
    window.history.replaceState({}, "", next);
  }
  setNavActive("workspace");
  setAttachment(null);
  pendingPrompt = null;
  setToolMode("default");

  if (restore && CHAT_PERSISTENCE_ENABLED && !isGuestMode) {
    const targetId = readRememberedChatId();
    const chat = targetId ? chats.find((c) => c.id === targetId) : null;
    if (chat) {
      await showChat(chat);
      return;
    }
    if (targetId) rememberActiveChat(null);
  }

  currentChatId = null;
  showWelcomeView();
  renderChatList();
}
window.goToWorkspace = goToWorkspace;

async function persistMessage(role, text) {
  const chat = await ensureChat();
  if (!CHAT_PERSISTENCE_ENABLED && !isGuestMode) {
    chat.messageCount = (chat.messageCount || 0) + 1;
    chat.updatedAt = Date.now();
    if (role === "user") {
      chat.title = text.slice(0, 120) || chat.title;
    }
    return { id: `local-${Date.now()}`, role, text };
  }
  const res = await PlanoAuth.apiFetch(`/api/chats/${chat.id}/messages`, {
    method: "POST",
    body: JSON.stringify({ role, text }),
  });
  if (!res.ok) return null;
  const msg = await res.json();
  chat.messageCount = (chat.messageCount || 0) + 1;
  chat.updatedAt = Date.now();
  if (role === "user" && chat.title === "Nuevo chat") {
    chat.title = text.slice(0, 120);
  }
  return msg;
}

function getCurrentChat() {
  return chats.find((c) => c.id === currentChatId);
}

async function showChat(chat) {
  currentChatId = chat.id;
  rememberActiveChat(chat.id);
  const welcome = $("#welcome");
  const messages = $("#messages");

  if (!CHAT_PERSISTENCE_ENABLED && !isGuestMode && chat.id === SESSION_CHAT_ID) {
    if (!chat.messages.length) {
      welcome.hidden = false;
      messages.hidden = true;
      messages.innerHTML = "";
      refreshWelcomeHero({ chatId: chat.id, animate: true });
    } else {
      welcome.hidden = true;
      messages.hidden = false;
      messages.innerHTML = "";
      chat.messages.forEach((m) => appendMessageDOM(m, false));
      scrollToBottom();
    }
    updateLayoutMode();
    return;
  }

  if (isGuestMode && chat.id === GUEST_CHAT_ID) {
    if (!chat.messages.length) {
      welcome.hidden = false;
      messages.hidden = true;
      messages.innerHTML = "";
      refreshWelcomeHero({ chatId: chat.id, animate: true });
    } else {
      welcome.hidden = true;
      messages.hidden = false;
      messages.innerHTML = "";
      chat.messages.forEach((m) => appendMessageDOM(m, false));
      scrollToBottom();
    }
    updateLayoutMode();
    renderChatList();
    return;
  }

  if (!chat.messages || !chat.messages.length) {
    welcome.hidden = true;
    messages.hidden = false;
    renderMessagesSkeleton();
  }

  try {
    const res = await PlanoAuth.apiFetch(`/api/chats/${chat.id}`);
    const data = await res.json();
    chat.title = data.chat.title;
    if (data.chat.last_analysis_id) {
      chat.lastAnalysisId = data.chat.last_analysis_id;
    }
    chat.messages = (data.messages || []).map(mapMessageFromApi);
    if (!chat.lastAnalysisId) {
      chat.lastAnalysisId = findLastAnalysisId(chat);
    }
    chat.updatedAt = new Date(data.chat.updated_at).getTime() || Date.now();
  } catch {
    chat.messages = chat.messages || [];
  }

  if (!chat.messages.length) {
    welcome.hidden = false;
    messages.hidden = true;
    messages.innerHTML = "";
    refreshWelcomeHero({ chatId: chat.id, animate: true });
  } else {
    welcome.hidden = true;
    messages.hidden = false;
    messages.innerHTML = "";
    chat.messages.forEach((m) => appendMessageDOM(m, false));
    scrollToBottom();
  }
  updateLayoutMode();
  renderChatList();
}

function inlineFormatHtml(text) {
  const safe = escapeHtml(text || "");
  return safe
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code class=\"msg-inline-code\">$1</code>");
}

function isBulletLine(line) {
  return /^([•\-\*\u2013\u2014]|\d+[.)])\s+/.test(line.trim());
}

function stripListMarker(line) {
  return line.trim().replace(/^([•\-\*\u2013\u2014]|\d+[.)])\s+/, "");
}

/** Renderiza respuestas del asistente con jerarquía: lead, listas, párrafos. */
function buildAssistantAnswerBlock(text) {
  const block = document.createElement("div");
  block.className = "msg-text msg-answer";

  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  let leadDone = false;

  const flushParagraph = (rawLines) => {
    const content = rawLines.map((l) => l.trim()).filter(Boolean).join(" ");
    if (!content) return;
    const p = document.createElement("p");
    if (content.startsWith("Escala automática:")) {
      p.className = "msg-answer-tech-note";
    } else if (!leadDone) {
      p.className = "msg-answer-lead";
      leadDone = true;
    }
    p.innerHTML = inlineFormatHtml(content);
    block.appendChild(p);
  };

  while (i < lines.length) {
    const raw = lines[i];
    if (!raw.trim()) {
      i += 1;
      continue;
    }

    if (isBulletLine(raw)) {
      const numbered = /^\d+[.)]\s+/.test(raw.trim());
      const list = document.createElement(numbered ? "ol" : "ul");
      list.className = numbered ? "msg-answer-ol" : "msg-answer-ul";
      while (i < lines.length && isBulletLine(lines[i])) {
        const li = document.createElement("li");
        li.innerHTML = inlineFormatHtml(stripListMarker(lines[i]));
        list.appendChild(li);
        i += 1;
        leadDone = true;
      }
      block.appendChild(list);
      continue;
    }

    // Encabezado corto tipo "Alcance:" o línea en negrita sola
    const trimmed = raw.trim();
    if (
      (/^.{2,48}:$/.test(trimmed) && !trimmed.includes("://")) ||
      (/^\*\*.+\*\*$/.test(trimmed) && trimmed.length < 80)
    ) {
      const h = document.createElement("p");
      h.className = "msg-answer-heading";
      h.innerHTML = inlineFormatHtml(trimmed.replace(/^\*\*(.+)\*\*$/, "$1"));
      block.appendChild(h);
      leadDone = true;
      i += 1;
      continue;
    }

    const para = [];
    while (i < lines.length && lines[i].trim() && !isBulletLine(lines[i])) {
      const t = lines[i].trim();
      if (/^.{2,48}:$/.test(t) && !t.includes("://")) break;
      if (/^\*\*.+\*\*$/.test(t) && t.length < 80) break;
      para.push(lines[i]);
      i += 1;
    }
    flushParagraph(para);
  }

  if (!block.childNodes.length) {
    const p = document.createElement("p");
    p.className = "msg-answer-lead";
    p.textContent = text || "";
    block.appendChild(p);
  }

  return block;
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text ?? "";
  return div.innerHTML;
}

const CHAT_SWIPE_OPEN = 76;
const CHAT_SWIPE_DELETE = 132;

async function deleteChat(chatId, listItem, { skipConfirm = false } = {}) {
  if (!listItem || listItem.classList.contains("is-removing")) return;
  if (
    !skipConfirm &&
    !(await PlanoDialog.confirm("¿Eliminar este chat y todo su historial?", {
      title: "Eliminar chat",
      variant: "danger",
      confirmLabel: "Eliminar",
    }))
  ) {
    resetChatSwipe(listItem);
    return;
  }

  const content = listItem.querySelector(".chat-swipe-content");
  if (content) {
    content.style.transition = "transform 0.22s ease";
    content.style.transform = `translateX(-${Math.max(listItem.clientWidth || 280, 280)}px)`;
  }
  listItem.classList.add("is-removing");
  listItem.style.pointerEvents = "none";

  let res;
  try {
    res = await PlanoAuth.apiFetch(`/api/chats/${encodeURIComponent(chatId)}`, {
      method: "DELETE",
    });
  } catch (err) {
    listItem.classList.remove("is-removing");
    listItem.style.pointerEvents = "";
    resetChatSwipe(listItem);
    showToast(err.message || "No se pudo eliminar el chat");
    return;
  }

  if (!res.ok && res.status !== 404) {
    let detail = "No se pudo eliminar el chat";
    try {
      const data = await res.json();
      detail = PlanoAuth.formatApiError(data, detail);
    } catch {
      /* sin cuerpo JSON */
    }
    listItem.classList.remove("is-removing");
    listItem.style.pointerEvents = "";
    resetChatSwipe(listItem);
    showToast(detail);
    return;
  }

  const wasCurrent = currentChatId === chatId;
  chats = chats.filter((c) => c.id !== chatId);
  saveChats();

  if (wasCurrent) {
    if (chats.length) {
      await showChat(chats[0]);
    } else {
      currentChatId = null;
      rememberActiveChat(null);
      showWelcomeView();
    }
  }

  renderChatList();
  await loadAnalysisHistory();
  showToast("Chat eliminado");
}

function setChatSwipeX(li, x, { animate = false } = {}) {
  const content = li.querySelector(".chat-swipe-content");
  const trash = li.querySelector(".chat-swipe-delete");
  if (!content) return;
  const clamped = Math.min(0, Math.max(-Math.max(li.clientWidth * 0.85, CHAT_SWIPE_DELETE + 40), x));
  li._swipeX = clamped;
  content.style.transition = animate ? "transform 0.22s cubic-bezier(0.25, 0.1, 0.25, 1)" : "none";
  content.style.transform = `translateX(${clamped}px)`;

  const progress = Math.min(1, Math.max(0, -clamped / CHAT_SWIPE_OPEN));
  if (trash) {
    trash.style.transition = animate
      ? "opacity 0.18s ease, transform 0.2s cubic-bezier(0.22, 1, 0.36, 1)"
      : "none";
    trash.style.opacity = String(progress);
    trash.style.transform = `scale(${0.55 + 0.45 * progress})`;
  }

  li.classList.toggle("is-swiped", clamped <= -CHAT_SWIPE_OPEN * 0.4);
}

function resetChatSwipe(li) {
  if (!li) return;
  setChatSwipeX(li, 0, { animate: true });
  li.classList.remove("is-swiped", "is-dragging");
}

function closeAllChatSwipes(except = null) {
  document.querySelectorAll(".chat-item.is-swiped, .chat-item.is-dragging").forEach((el) => {
    if (el === except) return;
    resetChatSwipe(el);
  });
}

function bindChatSwipe(li, chat) {
  const content = li.querySelector(".chat-swipe-content");
  const main = li.querySelector(".chat-swipe-main");
  const trash = li.querySelector(".chat-swipe-delete");
  if (!content || !main || !trash) return;

  li._swipeX = 0;
  setChatSwipeX(li, 0);

  let origin = 0;
  let moved = false;
  let suppressClick = false;

  const finishOpenOrClose = (x, velocityX = 0) => {
    li.classList.remove("is-dragging");
    // Flick fuerte a la izquierda → eliminar
    if (x <= -CHAT_SWIPE_DELETE || (x <= -CHAT_SWIPE_OPEN && velocityX < -0.65)) {
      deleteChat(chat.id, li);
      return;
    }
    if (x <= -CHAT_SWIPE_OPEN * 0.45 || (x < 0 && velocityX < -0.35)) {
      setChatSwipeX(li, -CHAT_SWIPE_OPEN, { animate: true });
      li.classList.add("is-swiped");
    } else {
      resetChatSwipe(li);
    }
  };

  if (typeof Hammer !== "undefined") {
    if (li._hammer) {
      try {
        li._hammer.destroy();
      } catch {
        /* ignore */
      }
    }
    const mc = new Hammer.Manager(content, {
      touchAction: "pan-y",
      recognizers: [[Hammer.Pan, { direction: Hammer.DIRECTION_HORIZONTAL, threshold: 6 }]],
    });
    li._hammer = mc;

    mc.on("panstart", () => {
      closeAllChatSwipes(li);
      origin = li._swipeX || 0;
      moved = false;
      suppressClick = false;
      li.classList.add("is-dragging");
      content.style.transition = "none";
    });

    mc.on("panmove", (ev) => {
      if (Math.abs(ev.deltaX) > 4) {
        moved = true;
        suppressClick = true;
      }
      setChatSwipeX(li, origin + ev.deltaX);
    });

    mc.on("panend pancancel", (ev) => {
      if (!moved && Math.abs(ev.deltaX) < 8) {
        li.classList.remove("is-dragging");
        return;
      }
      finishOpenOrClose(li._swipeX || 0, ev.velocityX || 0);
    });
  } else {
    // Fallback sin Hammer: pointer events
    let startX = 0;
    let startY = 0;
    let dragging = false;
    let axis = null;

    content.addEventListener("pointerdown", (e) => {
      if (e.button != null && e.button !== 0) return;
      if (e.target.closest(".chat-swipe-delete")) return;
      closeAllChatSwipes(li);
      startX = e.clientX;
      startY = e.clientY;
      origin = li._swipeX || 0;
      dragging = true;
      axis = null;
      moved = false;
      suppressClick = false;
      try {
        content.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    });

    content.addEventListener(
      "pointermove",
      (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (!axis) {
          if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
          axis = Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
          if (axis === "y") {
            dragging = false;
            return;
          }
          li.classList.add("is-dragging");
        }
        if (axis !== "x") return;
        moved = true;
        suppressClick = true;
        e.preventDefault();
        setChatSwipeX(li, origin + dx);
      },
      { passive: false },
    );

    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      if (!moved) {
        li.classList.remove("is-dragging");
        return;
      }
      finishOpenOrClose(li._swipeX || 0, 0);
    };
    content.addEventListener("pointerup", onUp);
    content.addEventListener("pointercancel", onUp);
  }

  trash.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    deleteChat(chat.id, li);
  });

  main.addEventListener("click", (e) => {
    if (suppressClick || moved || Math.abs(li._swipeX || 0) > 8) {
      e.preventDefault();
      e.stopPropagation();
      resetChatSwipe(li);
      suppressClick = false;
      moved = false;
      return;
    }
    showChat(chat);
  });
}

function renderChatList() {
  const list = $("#chatList");
  const empty = $("#chatListEmpty");
  const panel = $("#sidebarChats");
  if (!list) return;

  if (!CHAT_PERSISTENCE_ENABLED || isGuestMode) {
    if (panel) panel.hidden = true;
    list.innerHTML = "";
    if (empty) empty.hidden = true;
    return;
  }
  if (panel) panel.hidden = false;

  const q = ($("#searchChats")?.value || "").toLowerCase().trim();
  const filtered = chats.filter((c) => !q || (c.title || "").toLowerCase().includes(q));
  list.innerHTML = "";

  if (!filtered.length) {
    if (empty) {
      empty.hidden = false;
      empty.textContent = q
        ? "Ningún chat coincide con la búsqueda."
        : "Aún no hay chats. Escribe una pregunta o crea uno nuevo.";
    }
    return;
  }
  if (empty) empty.hidden = true;

  filtered.forEach((c, i) => {
    const li = document.createElement("li");
    li.className = "chat-item is-enter";
    li.dataset.chatId = c.id;
    li.style.animationDelay = `${Math.min(i, 10) * 35}ms`;
    if (c.id === currentChatId) li.classList.add("active");

    const when = c.updatedAt ? formatChatWhen(c.updatedAt) : "";
    const metaBits = [];
    if (c.messageCount > 0) {
      metaBits.push(`${c.messageCount} mensaje${c.messageCount === 1 ? "" : "s"}`);
    }
    if (when) metaBits.push(when);
    const meta = metaBits.length
      ? `<span class="chat-meta">${escapeHtml(metaBits.join(" · "))}</span>`
      : "";

    li.innerHTML = `
      <div class="chat-swipe-row">
        <div class="chat-swipe-actions">
          <button type="button" class="chat-swipe-delete" title="Eliminar chat" aria-label="Eliminar chat">
            <span class="material-symbols-outlined">delete</span>
          </button>
        </div>
        <div class="chat-swipe-content">
          <button type="button" class="chat-swipe-main">
            <span class="chat-name">${escapeHtml(c.title || "Chat")}</span>
            ${meta}
          </button>
        </div>
      </div>
    `;
    list.appendChild(li);
    bindChatSwipe(li, c);
  });
}

function formatChatWhen(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return "Ayer";
  }
  return d.toLocaleDateString("es-MX", { day: "numeric", month: "short" });
}

function buildResultsPanel(msg) {
  const panel = document.createElement("div");
  panel.className = "plan-audit-card";

  const errors = msg.stats?.errors ?? 0;
  const warnings = msg.stats?.warnings ?? 0;
  const detections = msg.stats?.detections ?? 0;
  const issues = msg.issuesSummary || [];
  const dets = msg.detectionsSummary || [];
  const auto = msg.autoCalibration || null;
  const measures = msg.measuresReport?.items || [];
  const analysisId = msg.analysisId;

  // 1. HEADER: Estado del análisis & Acciones rápidas (PDF, DXF)
  const header = document.createElement("div");
  header.className = "audit-header";

  const statusTone = errors > 0 ? "fail" : warnings > 0 ? "warn" : "ok";
  const statusIcon = errors > 0 ? "error" : warnings > 0 ? "warning" : "verified";
  const statusLabel = errors > 0
    ? "Requiere adecuaciones normativas"
    : warnings > 0
      ? "Observaciones de diseño"
      : "Cumplimiento normativo satisfactorio";

  const statusEl = document.createElement("div");
  statusEl.className = `audit-status audit-status--${statusTone}`;
  statusEl.innerHTML = `
    <span class="material-symbols-outlined text-[16px]">${statusIcon}</span>
    <span>${statusLabel}</span>
  `;
  header.appendChild(statusEl);

  if (analysisId) {
    const actions = document.createElement("div");
    actions.className = "audit-actions";

    const token = typeof PlanoAuth !== "undefined" ? PlanoAuth.getToken() : null;
    const pdfUrl = `/api/analyses/${analysisId}/dossier.pdf` + (token ? `?token=${encodeURIComponent(token)}` : "");
    const dxfUrl = `/api/analyses/${analysisId}/export.dxf` + (token ? `?token=${encodeURIComponent(token)}` : "");

    const btnPdf = document.createElement("a");
    btnPdf.href = pdfUrl;
    btnPdf.target = "_blank";
    btnPdf.className = "audit-action-btn";
    btnPdf.innerHTML = `<span class="material-symbols-outlined text-[15px]">picture_as_pdf</span><span>Dictamen PDF</span>`;
    btnPdf.onclick = async (e) => {
      e.preventDefault();
      try {
        btnPdf.classList.add("is-busy");
        showToast("Generando dictamen técnico oficial…");
        const res = await (typeof PlanoAuth !== "undefined" ? PlanoAuth.apiFetch(pdfUrl) : fetch(pdfUrl));
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.detail || "No se pudo generar el dictamen PDF");
        }
        const blob = await res.blob();
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = blobUrl;
        a.download = `Dictamen_ARCHITECT_${String(analysisId).padStart(6, "0")}.pdf`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
        showToast("Dictamen PDF descargado con éxito");
      } catch (err) {
        showToast(err.message || "Error al descargar dictamen PDF");
      } finally {
        btnPdf.classList.remove("is-busy");
      }
    };
    actions.appendChild(btnPdf);

    const btnDxf = document.createElement("a");
    btnDxf.href = dxfUrl;
    btnDxf.download = `plano_${analysisId}.dxf`;
    btnDxf.className = "audit-action-btn";
    btnDxf.innerHTML = `<span class="material-symbols-outlined text-[15px]">architecture</span><span>Exportar DXF</span>`;
    btnDxf.onclick = async (e) => {
      e.preventDefault();
      try {
        btnDxf.classList.add("is-busy");
        showToast("Exportando archivo vectorial CAD DXF…");
        const res = await (typeof PlanoAuth !== "undefined" ? PlanoAuth.apiFetch(dxfUrl) : fetch(dxfUrl));
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.detail || "No se pudo exportar el DXF");
        }
        const blob = await res.blob();
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = blobUrl;
        a.download = `Plano_CAD_${String(analysisId).padStart(6, "0")}.dxf`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
        showToast("Plano CAD DXF descargado con éxito");
      } catch (err) {
        showToast(err.message || "Error al exportar plano CAD");
      } finally {
        btnDxf.classList.remove("is-busy");
      }
    };
    actions.appendChild(btnDxf);

    header.appendChild(actions);
  }
  panel.appendChild(header);

  // 1.1 VEREDICTO TÉCNICO EJECUTIVO (Integrado en la tarjeta para evitar efecto sándwich)
  let verdictBlock = null;
  if (msg.text && String(msg.text).trim()) {
    verdictBlock = buildAssistantAnswerBlock(msg.text);
    verdictBlock.classList.add("audit-verdict");
    panel.appendChild(verdictBlock);
    panel._verdictBlock = verdictBlock;
  }

  // 2. RIBBON DE MÉTRICAS KPI (3 tarjetas limpias con tipografía tabular)
  if (msg.stats) {
    const kpis = document.createElement("div");
    kpis.className = "audit-kpis";
    kpis.innerHTML = `
      <div class="audit-kpi audit-kpi--fail">
        <span class="audit-kpi-val">${errors}</span>
        <span class="audit-kpi-lbl">Errores</span>
      </div>
      <div class="audit-kpi audit-kpi--warn">
        <span class="audit-kpi-val">${warnings}</span>
        <span class="audit-kpi-lbl">Avisos</span>
      </div>
      <div class="audit-kpi audit-kpi--info">
        <span class="audit-kpi-val">${detections}</span>
        <span class="audit-kpi-lbl">Detectados</span>
      </div>
    `;
    panel.appendChild(kpis);
  }

  // 3. PESTAÑAS SEGMENTADAS (Control interactivo sin amontonamiento)
  const tabsNav = document.createElement("div");
  tabsNav.className = "audit-tabs";

  const tabDefs = [];
  if (issues.length) {
    tabDefs.push({ id: "issues", label: `Incidencias (${issues.length})`, icon: "report_problem" });
  }
  if (dets.length) {
    tabDefs.push({ id: "spaces", label: `Espacios (${dets.length})`, icon: "meeting_room" });
  }
  if (auto && (auto.summary || auto.pixels_per_meter)) {
    tabDefs.push({ id: "calibration", label: "Calibración", icon: "tune" });
  }
  if (measures.length) {
    tabDefs.push({ id: "measures", label: `Medidas (${measures.length})`, icon: "straighten" });
  }

  let activeTabId = tabDefs[0]?.id || "issues";

  tabDefs.forEach((t, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `audit-tab-btn ${idx === 0 ? "is-active" : ""}`;
    btn.dataset.tab = t.id;
    btn.innerHTML = `<span class="material-symbols-outlined text-[14px]">${t.icon}</span><span>${escapeHtml(t.label)}</span>`;
    tabsNav.appendChild(btn);
  });
  if (tabDefs.length > 1) {
    panel.appendChild(tabsNav);
  }

  // 4. CONTENIDO DE LAS PESTAÑAS
  const panesContainer = document.createElement("div");
  panesContainer.className = "audit-panes";

  // Panel 1: Incidencias normativas
  if (issues.length) {
    const paneIssues = document.createElement("div");
    paneIssues.className = `audit-tab-pane ${activeTabId === "issues" ? "is-active" : ""}`;
    paneIssues.dataset.pane = "issues";

    const ranked = [...issues].sort((a, b) => {
      const rank = (s) => (s === "error" ? 0 : s === "warning" ? 1 : 2);
      return rank(a.severity) - rank(b.severity);
    });

    const visibleIssues = ranked.slice(0, 4);
    const hiddenIssues = ranked.slice(4);

    visibleIssues.forEach((g) => {
      paneIssues.appendChild(createAuditIssueCard(g));
    });

    if (hiddenIssues.length > 0) {
      const extraContainer = document.createElement("div");
      extraContainer.className = "audit-extra-issues hidden";
      hiddenIssues.forEach((g) => {
        extraContainer.appendChild(createAuditIssueCard(g));
      });
      paneIssues.appendChild(extraContainer);

      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "audit-toggle-issues-btn";
      toggleBtn.innerHTML = `
        <span class="material-symbols-outlined text-[16px] transition-transform">expand_more</span>
        <span class="toggle-text">Ver ${hiddenIssues.length} incidencias adicionales</span>
      `;
      toggleBtn.addEventListener("click", () => {
        const isHidden = extraContainer.classList.toggle("hidden");
        const icon = toggleBtn.querySelector(".material-symbols-outlined");
        const text = toggleBtn.querySelector(".toggle-text");
        if (isHidden) {
          icon.textContent = "expand_more";
          text.textContent = `Ver ${hiddenIssues.length} incidencias adicionales`;
        } else {
          icon.textContent = "expand_less";
          text.textContent = "Mostrar menos";
        }
      });
      paneIssues.appendChild(toggleBtn);
    }

    panesContainer.appendChild(paneIssues);
  }

  // Panel 2: Espacios detectados (Cuadrícula limpia con iconos arquitectónicos)
  if (dets.length) {
    const paneSpaces = document.createElement("div");
    paneSpaces.className = `audit-tab-pane ${activeTabId === "spaces" ? "is-active" : ""}`;
    paneSpaces.dataset.pane = "spaces";

    const grid = document.createElement("div");
    grid.className = "audit-spaces-grid";

    dets.forEach((d) => {
      const item = document.createElement("div");
      item.className = "audit-space-item";
      const icon = getSpaceIcon(d.class || d.label);
      item.innerHTML = `
        <span class="material-symbols-outlined text-[18px] audit-space-icon">${icon}</span>
        <div class="audit-space-info">
          <span class="audit-space-label">${escapeHtml(d.label || d.class)}</span>
          <span class="audit-space-count">${d.count || 0}</span>
        </div>
      `;
      grid.appendChild(item);
    });
    paneSpaces.appendChild(grid);

    const incN = (msg.constructionCoverage || []).filter((d) => d.status === "incidencias").length;
    if (incN > 0) {
      const note = document.createElement("p");
      note.className = "audit-spaces-note";
      note.textContent = `${incN} ámbito${incN === 1 ? "" : "s"} con incidencia en planta (ver marcas numeradas en el plano).`;
      paneSpaces.appendChild(note);
    }

    panesContainer.appendChild(paneSpaces);
  }

  // Panel 3: Calibración y Escala (Detalles técnicos discretos)
  if (auto && (auto.summary || auto.pixels_per_meter)) {
    const paneCalib = document.createElement("div");
    paneCalib.className = `audit-tab-pane ${activeTabId === "calibration" ? "is-active" : ""}`;
    paneCalib.dataset.pane = "calibration";

    const card = document.createElement("div");
    card.className = "audit-tech-card";
    card.innerHTML = `
      <div class="audit-tech-grid">
        <div class="audit-tech-item">
          <span class="audit-tech-lbl">Escala automática</span>
          <strong class="audit-tech-val">${auto.pixels_per_meter ? `${auto.pixels_per_meter} px/m` : "Estándar"}</strong>
        </div>
        <div class="audit-tech-item">
          <span class="audit-tech-lbl">Confianza del modelo</span>
          <strong class="audit-tech-val">${auto.confidence ? `${Math.round(auto.confidence * 100)}% (${auto.confidence})` : "Por defecto"}</strong>
        </div>
      </div>
      ${auto.ppm_note ? `<p class="audit-tech-desc">${escapeHtml(auto.ppm_note)}</p>` : ""}
      ${auto.summary ? `<p class="audit-tech-summary">${escapeHtml(auto.summary)}</p>` : ""}
    `;
    paneCalib.appendChild(card);
    panesContainer.appendChild(paneCalib);
  }

  // Panel 4: Medidas
  if (measures.length) {
    const paneMeasures = document.createElement("div");
    paneMeasures.className = `audit-tab-pane ${activeTabId === "measures" ? "is-active" : ""}`;
    paneMeasures.dataset.pane = "measures";

    const table = document.createElement("div");
    table.className = "measures-table";
    measures.slice(0, 20).forEach((it) => {
      const row = document.createElement("div");
      row.className = "measures-row";
      row.innerHTML = `
        <span class="measures-num">${it.num}</span>
        <span class="measures-type">${escapeHtml(it.tipo)}</span>
        <span class="measures-dim">${it.ancho_m} × ${it.largo_m} m</span>
        <span class="measures-area">${it.area_m2} m²</span>
      `;
      table.appendChild(row);
    });
    paneMeasures.appendChild(table);
    panesContainer.appendChild(paneMeasures);
  }

  // Alternancia de pestañas
  tabsNav.querySelectorAll(".audit-tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;
      tabsNav.querySelectorAll(".audit-tab-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
      panesContainer.querySelectorAll(".audit-tab-pane").forEach((p) => p.classList.toggle("is-active", p.dataset.pane === target));
    });
  });

  panel.appendChild(panesContainer);
  return panel;
}

function createAuditIssueCard(g) {
  const row = document.createElement("div");
  row.className = `audit-issue-card audit-issue-card--${g.severity || "warning"}`;
  const badge = g.severity === "error" ? "Error" : g.severity === "info" ? "Info" : "Aviso";
  const countLabel = g.count > 1 ? `×${g.count}` : "";
  const msgText = String(g.sample_message || "").slice(0, 160);
  row.innerHTML = `
    <div class="audit-issue-head">
      <span class="audit-issue-badge audit-issue-badge--${g.severity || "warning"}">${badge}</span>
      <span class="audit-issue-title">${escapeHtml(g.label || g.code)}</span>
      ${countLabel ? `<span class="audit-issue-count">${countLabel}</span>` : ""}
    </div>
    ${msgText ? `<p class="audit-issue-msg">${escapeHtml(msgText)}${String(g.sample_message || "").length > 160 ? "…" : ""}</p>` : ""}
  `;
  return row;
}

function getSpaceIcon(name) {
  const n = String(name || "").toLowerCase();
  if (n.includes("recámara") || n.includes("habitación") || n.includes("dormitorio") || n.includes("room")) return "bed";
  if (n.includes("baño") || n.includes("bath")) return "bathtub";
  if (n.includes("cocina") || n.includes("kitchen")) return "countertops";
  if (n.includes("sala") || n.includes("living")) return "chair";
  if (n.includes("muro") || n.includes("wall")) return "square_foot";
  if (n.includes("puerta") || n.includes("door")) return "sensor_door";
  if (n.includes("ventana") || n.includes("window")) return "window";
  return "domain";
}

const imageViewerState = {
  scale: 1,
  panX: 0,
  panY: 0,
  minScale: 0.15,
  maxScale: 8,
};

function applyImageViewerTransform() {
  const img = $("#imageViewerImg");
  if (!img) return;
  img.style.transform = `translate(${imageViewerState.panX}px, ${imageViewerState.panY}px) scale(${imageViewerState.scale})`;
}

function updateImageViewerZoomLabel() {
  const el = $("#imageViewerZoomPct");
  if (el) el.textContent = `${Math.round(imageViewerState.scale * 100)}%`;
}

function resetImageViewerTransform() {
  imageViewerState.scale = 1;
  imageViewerState.panX = 0;
  imageViewerState.panY = 0;
  applyImageViewerTransform();
  updateImageViewerZoomLabel();
}

function fitImageViewerToStage() {
  const stage = $("#imageViewerStage");
  const img = $("#imageViewerImg");
  if (!stage || !img?.naturalWidth) return;
  const pad = 24;
  const sw = Math.max(stage.clientWidth - pad * 2, 100);
  const sh = Math.max(stage.clientHeight - pad * 2, 100);
  const scale = Math.min(sw / img.naturalWidth, sh / img.naturalHeight, 1);
  imageViewerState.scale = scale;
  imageViewerState.panX = 0;
  imageViewerState.panY = 0;
  applyImageViewerTransform();
  updateImageViewerZoomLabel();
}

function zoomImageViewerAt(factor, clientX, clientY) {
  const stage = $("#imageViewerStage");
  if (!stage) return;
  const rect = stage.getBoundingClientRect();
  const cx = clientX - rect.left - rect.width / 2;
  const cy = clientY - rect.top - rect.height / 2;
  const oldScale = imageViewerState.scale;
  const newScale = Math.min(
    imageViewerState.maxScale,
    Math.max(imageViewerState.minScale, oldScale * factor),
  );
  if (Math.abs(newScale - oldScale) < 0.001) return;
  const ratio = newScale / oldScale;
  imageViewerState.panX = cx - (cx - imageViewerState.panX) * ratio;
  imageViewerState.panY = cy - (cy - imageViewerState.panY) * ratio;
  imageViewerState.scale = newScale;
  applyImageViewerTransform();
  updateImageViewerZoomLabel();
}

function zoomImageViewer(factor) {
  const stage = $("#imageViewerStage");
  if (!stage) return;
  const rect = stage.getBoundingClientRect();
  zoomImageViewerAt(factor, rect.left + rect.width / 2, rect.top + rect.height / 2);
}

function openImageViewer(src, caption = "") {
  const modal = $("#imageViewerModal");
  const img = $("#imageViewerImg");
  const cap = $("#imageViewerCaption");
  if (!modal || !img) return;
  resetImageViewerTransform();
  if (cap) cap.textContent = caption || "Plano";
  img.onload = () => fitImageViewerToStage();
  img.src = src;
  modal.showModal();
}

function makeImageZoomable(img, caption) {
  if (!img?.src) return;
  img.classList.add("msg-media-zoomable");
  img.setAttribute("role", "button");
  img.tabIndex = 0;
  img.title = "Clic para ampliar y hacer zoom";
  const open = () => openImageViewer(img.src, caption);
  img.addEventListener("click", open);
  img.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      open();
    }
  });
}

function touchDistance(touches) {
  const dx = touches[0].clientX - touches[1].clientX;
  const dy = touches[0].clientY - touches[1].clientY;
  return Math.hypot(dx, dy);
}

function setupImageViewer() {
  const modal = $("#imageViewerModal");
  const stage = $("#imageViewerStage");
  const img = $("#imageViewerImg");
  if (!modal || !stage || !img) return;

  $("#btnCloseImageViewer")?.addEventListener("click", () => modal.close());
  $("#btnIvZoomIn")?.addEventListener("click", () => zoomImageViewer(1.25));
  $("#btnIvZoomOut")?.addEventListener("click", () => zoomImageViewer(1 / 1.25));
  $("#btnIvZoomReset")?.addEventListener("click", resetImageViewerTransform);
  $("#btnIvFit")?.addEventListener("click", fitImageViewerToStage);

  modal.addEventListener("close", () => {
    img.removeAttribute("src");
    resetImageViewerTransform();
  });

  stage.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      zoomImageViewerAt(factor, e.clientX, e.clientY);
    },
    { passive: false },
  );

  let drag = null;
  stage.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    drag = {
      startX: e.clientX,
      startY: e.clientY,
      panX: imageViewerState.panX,
      panY: imageViewerState.panY,
    };
    stage.setPointerCapture(e.pointerId);
    stage.classList.add("is-panning");
  });
  const endDrag = () => {
    drag = null;
    stage.classList.remove("is-panning");
  };
  stage.addEventListener("pointermove", (e) => {
    if (!drag) return;
    imageViewerState.panX = drag.panX + (e.clientX - drag.startX);
    imageViewerState.panY = drag.panY + (e.clientY - drag.startY);
    applyImageViewerTransform();
  });
  stage.addEventListener("pointerup", endDrag);
  stage.addEventListener("pointercancel", endDrag);

  stage.addEventListener("dblclick", (e) => {
    if (imageViewerState.scale > 1.4) resetImageViewerTransform();
    else zoomImageViewerAt(2, e.clientX, e.clientY);
  });

  let pinch = null;
  stage.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length === 2) {
        pinch = {
          dist: touchDistance(e.touches),
          scale: imageViewerState.scale,
        };
      }
    },
    { passive: true },
  );
  stage.addEventListener(
    "touchmove",
    (e) => {
      if (e.touches.length !== 2 || !pinch) return;
      e.preventDefault();
      const dist = touchDistance(e.touches);
      const factor = dist / pinch.dist;
      imageViewerState.scale = Math.min(
        imageViewerState.maxScale,
        Math.max(imageViewerState.minScale, pinch.scale * factor),
      );
      applyImageViewerTransform();
      updateImageViewerZoomLabel();
    },
    { passive: false },
  );
  stage.addEventListener("touchend", () => {
    pinch = null;
  });

  modal.addEventListener("keydown", (e) => {
    if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      zoomImageViewer(1.25);
    } else if (e.key === "-") {
      e.preventDefault();
      zoomImageViewer(1 / 1.25);
    } else if (e.key === "0") {
      e.preventDefault();
      resetImageViewerTransform();
    }
  });
}

function getTextNodesWithFull(root) {
  const nodes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
  let textNode;
  while ((textNode = walker.nextNode())) {
    nodes.push({ node: textNode, full: textNode.nodeValue || "" });
  }
  return nodes;
}

function animateTypewriterAnswer(answerBlock, onComplete, hasParentResults = false) {
  const lineTargets = [];
  Array.from(answerBlock.children).forEach((child) => {
    if (child.tagName === "UL" || child.tagName === "OL") {
      Array.from(child.children).forEach((li) => {
        if (li.tagName === "LI") lineTargets.push(li);
      });
    } else {
      lineTargets.push(child);
    }
  });

  if (!lineTargets.length) {
    if (onComplete) onComplete();
    return;
  }

  lineTargets.forEach((target, i) => {
    target._textRecords = getTextNodesWithFull(target);
    target._textRecords.forEach((rec) => {
      rec.node.nodeValue = "";
    });
    target.style.transition = "opacity 0.22s ease, transform 0.22s ease";
    if (i > 0) {
      target.style.display = "none";
      target.style.opacity = "0";
      target.style.transform = "translateY(5px)";
    }
  });

  const cursor = document.createElement("span");
  cursor.className = "typewriter-cursor";
  cursor.textContent = "│";

  let targetIdx = 0;
  let textRecIdx = 0;
  let charIdx = 0;
  let isCancelled = false;

  const totalLength = (answerBlock.textContent || "").length;
  // Calibración de ritmo para que la animación sea visible, fluida y elegante
  const isShort = totalLength < 160;
  const charsPerTick = isShort ? 1 : 2;
  const tickInterval = isShort ? 24 : 26;
  const pauseBetweenLines = 140;

  function finishInstantly() {
    if (isCancelled) return;
    isCancelled = true;
    lineTargets.forEach((target) => {
      target.style.display = "";
      target.style.opacity = "1";
      target.style.transform = "none";
      target._textRecords?.forEach((rec) => {
        rec.node.nodeValue = rec.full;
      });
    });
    cursor.remove();
    if (onComplete) onComplete();
  }

  answerBlock.addEventListener("click", finishInstantly, { once: true });

  function stepLine() {
    if (isCancelled) return;
    if (targetIdx >= lineTargets.length) {
      cursor.remove();
      if (onComplete) onComplete();
      return;
    }

    const currentTarget = lineTargets[targetIdx];
    currentTarget.style.display = "";
    currentTarget.style.opacity = "1";
    currentTarget.style.transform = "translateY(0)";
    currentTarget.appendChild(cursor);

    const records = currentTarget._textRecords;
    if (!records || textRecIdx >= records.length) {
      cursor.remove();
      targetIdx++;
      textRecIdx = 0;
      charIdx = 0;
      if (!userScrolledUp && !hasParentResults) scrollToBottom();
      setTimeout(stepLine, pauseBetweenLines);
      return;
    }

    const currentRec = records[textRecIdx];
    const fullText = currentRec.full;

    const chunk = Math.min(charsPerTick, fullText.length - charIdx);
    charIdx += chunk;
    currentRec.node.nodeValue = fullText.slice(0, charIdx);

    if (cursor.parentElement !== currentTarget) {
      currentTarget.appendChild(cursor);
    }

    if (charIdx >= fullText.length) {
      textRecIdx++;
      charIdx = 0;
    }

    if (!userScrolledUp && !hasParentResults && charIdx % 8 === 0) scrollToBottom();

    setTimeout(stepLine, tickInterval);
  }

  stepLine();
}

function buildCorrectionProgressCard(msg) {
  const card = document.createElement("div");
  card.className = "correction-progress-card";
  card.id = "correctionProgressCard";

  const detCount = msg.stats?.detections || (msg.detectionsList ? msg.detectionsList.length : 8);
  const errCount = msg.stats?.errors ?? 0;

  card.innerHTML = `
    <div class="cpc-header">
      <div class="cpc-badge">
        <span class="cpc-pulse-dot"></span>
        <span>MOTOR DE AUDITORÍA GRÁFICA</span>
      </div>
      <div class="cpc-counter">
        <span class="cpc-val" id="cpcPercent">0%</span>
      </div>
    </div>

    <div class="cpc-body">
      <div class="cpc-icon-scan">
        <svg class="cpc-scan-svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/>
          <circle cx="12" cy="12" r="3"/>
          <line x1="12" y1="2" x2="12" y2="6"/>
          <line x1="12" y1="18" x2="12" y2="22"/>
        </svg>
      </div>
      <div class="cpc-info">
        <div class="cpc-title">Generando plano con correcciones y cotas</div>
        <div class="cpc-sub" id="cpcStepText">Iniciando verificación métrica...</div>
      </div>
    </div>

    <div class="cpc-progress-track">
      <div class="cpc-progress-fill" id="cpcFill"></div>
      <div class="cpc-progress-glow" id="cpcGlow"></div>
    </div>

    <div class="cpc-metrics-row">
      <div class="cpc-metric-chip">
        <span class="cpc-m-lbl">Elementos:</span>
        <span class="cpc-m-val" id="cpcValDet">${detCount} vanos</span>
      </div>
      <div class="cpc-metric-chip">
        <span class="cpc-m-lbl">Tolerancia:</span>
        <span class="cpc-m-val">±1.5 cm</span>
      </div>
      <div class="cpc-metric-chip">
        <span class="cpc-m-lbl">Incidencias:</span>
        <span class="cpc-m-val ${errCount > 0 ? "cpc-m-val--alert" : ""}" id="cpcValErr">${errCount > 0 ? `${errCount} a corregir` : "Conforme"}</span>
      </div>
      <div class="cpc-metric-chip">
        <span class="cpc-m-lbl">Normativa:</span>
        <span class="cpc-m-val">Chiapas / Habitabilidad</span>
      </div>
    </div>
  `;

  return card;
}

function runCorrectionProgress(progressCard, mediaFrame, msg, onDone) {
  const pctEl = progressCard.querySelector("#cpcPercent");
  const fillEl = progressCard.querySelector("#cpcFill");
  const glowEl = progressCard.querySelector("#cpcGlow");
  const stepEl = progressCard.querySelector("#cpcStepText");
  const detEl = progressCard.querySelector("#cpcValDet");
  const errEl = progressCard.querySelector("#cpcValErr");

  const detCount = msg.stats?.detections || (msg.detectionsList ? msg.detectionsList.length : 8);
  const errCount = msg.stats?.errors ?? 0;

  let isDone = false;
  function finishImmediately() {
    if (isDone) return;
    isDone = true;
    if (pctEl) pctEl.textContent = "100%";
    if (fillEl) fillEl.style.width = "100%";
    if (stepEl) stepEl.textContent = "✓ Plano corregido y calibrado con éxito";
    progressCard.classList.add("cpc-done");
    setTimeout(() => {
      progressCard.remove();
      mediaFrame.style.display = "";
      mediaFrame.classList.add("msg-media-revealed");
      scrollToBottom();
      if (onDone) onDone();
    }, 180);
  }

  progressCard.addEventListener("click", finishImmediately, { once: true });

  const startTime = performance.now();
  const duration = 2100; // 2.1s para lectura clara de las fases de calibración

  function loop(now) {
    if (isDone) return;
    const elapsed = now - startTime;
    const progress = Math.min(1, elapsed / duration);
    const ease = 1 - Math.pow(1 - progress, 3);
    const pct = Math.floor(ease * 100);

    if (pctEl) pctEl.textContent = `${pct}%`;
    if (fillEl) fillEl.style.width = `${pct}%`;
    if (glowEl) glowEl.style.left = `${pct}%`;

    if (pct < 25) {
      if (stepEl) stepEl.textContent = "Calibrando escala métrica y detección de vanos…";
      if (detEl) detEl.textContent = "Detectando…";
      if (errEl) errEl.textContent = "Auditando…";
    } else if (pct < 55) {
      if (stepEl) stepEl.textContent = "Verificando normativas de habitabilidad y tolerancias…";
      if (detEl) detEl.textContent = `${Math.min(detCount, Math.floor(detCount * (pct / 55)))} elementos`;
      if (errEl) errEl.textContent = "Evaluando…";
    } else if (pct < 85) {
      if (stepEl) stepEl.textContent = "Calculando cotas corregidas y anotaciones técnicas…";
      if (detEl) detEl.textContent = `${detCount} elementos`;
      if (errEl) errEl.textContent = errCount > 0 ? `${errCount} marcadas` : "Sin fallas";
    } else if (pct < 100) {
      if (stepEl) stepEl.textContent = "Renderizando plano técnico de alta resolución…";
      if (detEl) detEl.textContent = `${detCount} elementos`;
      if (errEl) errEl.textContent = errCount > 0 ? `${errCount} corregidas` : "100% conforme";
    } else {
      isDone = true;
      if (pctEl) pctEl.textContent = "100%";
      if (fillEl) fillEl.style.width = "100%";
      if (stepEl) stepEl.textContent = "✓ Plano corregido y calibrado con éxito";
      if (detEl) detEl.textContent = `${detCount} verificados`;
      if (errEl) errEl.textContent = errCount > 0 ? `${errCount} corregidas` : "Aprobado";

      setTimeout(() => {
        progressCard.classList.add("cpc-done");
        setTimeout(() => {
          progressCard.remove();
          mediaFrame.style.display = "";
          mediaFrame.classList.add("msg-media-revealed");
          scrollToBottom();
          if (onDone) onDone();
        }, 260);
      }, 250);
      return;
    }

    requestAnimationFrame(loop);
  }

  requestAnimationFrame(loop);
}

function appendMessageDOM(msg, scroll = true, animate = (scroll && msg.role === "assistant")) {
  const wrap = $("#messages");
  const el = document.createElement("div");
  el.className = `msg ${msg.role}`;

  const avatar = document.createElement("div");
  avatar.className = "msg-avatar";
  avatar.textContent = msg.role === "user" ? "Tú" : "IA";

  const body = document.createElement("div");
  body.className = "msg-body";

  const modeLabel = assistantModeLabel(msg.assistantMode);
  if (msg.role === "assistant" && (modeLabel || msg.llmUsed)) {
    const meta = document.createElement("div");
    meta.className = "msg-answer-meta";
    if (modeLabel) {
      const badge = document.createElement("span");
      badge.className = `msg-mode-badge msg-mode-badge--${msg.assistantMode === "llm" ? "llm" : "architect"}`;
      badge.textContent = modeLabel;
      meta.appendChild(badge);
    }
    if (msg.llmUsed) {
      const chip = document.createElement("span");
      chip.className = "msg-mode-badge msg-mode-badge--reasoned";
      chip.textContent = "Razonada";
      meta.appendChild(chip);
    }
    if (msg.municipality) {
      const chip = document.createElement("span");
      chip.className = "msg-mode-badge msg-mode-badge--place";
      chip.textContent = msg.municipality;
      meta.appendChild(chip);
    }
    body.appendChild(meta);
  }

  const hasResults = Boolean(
    msg.role === "assistant" &&
    (msg.stats || msg.detectionsSummary?.length || msg.issuesSummary?.length)
  );

  let answerBlock = null;
  let resultsPanel = null;
  let mediaFrame = null;

  if (msg.attachment || msg.imageUrl) {
    mediaFrame = document.createElement("div");
    mediaFrame.className = msg.role === "user" ? "msg-media msg-media--thumb" : "msg-media";

    let mediaCaption = "";
    if (msg.imageUrl) {
      const img = document.createElement("img");
      img.src = msg.imageUrl;
      img.alt = msg.role === "user" ? "Vista previa del plano" : "Plano analizado";
      img.loading = "lazy";
      img.onerror = () => {
        img.remove();
        if (msg.attachment) mediaFrame.appendChild(createMsgAttachmentChip(msg.attachment));
      };
      mediaFrame.appendChild(img);
    } else if (msg.attachment) {
      mediaFrame.appendChild(createMsgAttachmentChip(msg.attachment));
    }

    if (msg.role === "user" && msg.attachment) {
      mediaCaption = `${msg.attachment.name} (${msg.attachment.extLabel})`;
      const cap = document.createElement("span");
      cap.className = "msg-media-caption";
      cap.textContent = mediaCaption;
      mediaFrame.appendChild(cap);
    } else if (msg.role === "assistant" && msg.stats?.detections > 0) {
      const marked = msg.stats.errors > 0 ? " (hasta 28 errores numerados)" : "";
      mediaCaption = `Plano con incidencias marcadas${marked}`;
      const cap = document.createElement("span");
      cap.className = "msg-media-caption";
      cap.textContent = mediaCaption;
      mediaFrame.appendChild(cap);
    } else if (msg.role === "assistant" && msg.imageUrl) {
      mediaCaption = "Vista del plano analizado";
      const cap = document.createElement("span");
      cap.className = "msg-media-caption";
      cap.textContent = mediaCaption;
      mediaFrame.appendChild(cap);
    }
    const zoomImg = mediaFrame.querySelector("img");
    if (zoomImg?.src) {
      makeImageZoomable(zoomImg, mediaCaption || zoomImg.alt);
    }
  }

  // Si hay resultados de análisis, unificamos la interfaz sin efecto sándwich:
  // 1) Plano visual arriba (con progreso 0%-100% y zoom táctil)
  // 2) Tarjeta unificada abajo (Status + Dictamen/DXF -> Veredicto ejecutivo con mecanografiado -> KPIs -> Pestañas)
  if (hasResults) {
    if (mediaFrame) {
      body.appendChild(mediaFrame);
    }
    resultsPanel = buildResultsPanel(msg);
    answerBlock = resultsPanel._verdictBlock || null;
    if (animate) resultsPanel.classList.add("msg-panel-fade-in");
    body.appendChild(resultsPanel);
  } else {
    // Chat conversacional estándar
    if (msg.text) {
      if (msg.role === "assistant") {
        answerBlock = buildAssistantAnswerBlock(msg.text);
        body.appendChild(answerBlock);
      } else {
        const block = document.createElement("div");
        block.className = "msg-text";
        msg.text.split("\n").forEach((line) => {
          if (!line.trim()) return;
          const p = document.createElement("p");
          p.textContent = line;
          block.appendChild(p);
        });
        body.appendChild(block);
      }
    }

    if (msg.steps?.length) {
      const box = document.createElement("div");
      box.className = "msg-steps";
      if (animate) box.classList.add("msg-panel-fade-in");
      const title = document.createElement("p");
      title.className = "msg-steps-title";
      title.textContent = "Siguiente paso";
      box.appendChild(title);
      msg.steps.forEach((step, i) => {
        const row = document.createElement("div");
        row.className = "msg-step-row";
        row.innerHTML = `<span class="msg-step-num">${i + 1}</span><code>${step}</code>`;
        box.appendChild(row);
      });
      body.appendChild(box);
    }

    if (mediaFrame) {
      body.appendChild(mediaFrame);
    }
  }

  if (msg.role === "assistant") {
    appendSourcesToBody(body, msg);
  }

  el.appendChild(avatar);
  el.appendChild(body);
  wrap.appendChild(el);
  updateLayoutMode();
  initChatScrollListener();

  if (scroll) {
    if (msg.role === "assistant" && hasResults) {
      // Para análisis de planos, centrar el plano y dictamen en pantalla en lugar de tirarlo al fondo ciego
      scrollMessageIntoView(el, "smooth");
    } else {
      userScrolledUp = false;
      scrollToBottom(true);
    }
  }

  if (animate) {
    if (answerBlock) {
      animateTypewriterAnswer(answerBlock, () => {
        if (!userScrolledUp && !hasResults) scrollToBottom();
      }, hasResults);
    }

    if (mediaFrame && msg.role === "assistant" && msg.imageUrl) {
      mediaFrame.style.display = "none";
      const progressCard = buildCorrectionProgressCard(msg);
      body.insertBefore(progressCard, mediaFrame);
      runCorrectionProgress(progressCard, mediaFrame, msg, () => {
        if (!userScrolledUp && !hasResults) scrollToBottom();
      });
    }
  }
}

let thinkingInterval = null;

function hideTyping() {
  if (thinkingInterval) {
    clearInterval(thinkingInterval);
    thinkingInterval = null;
  }
  $("#typingIndicator")?.remove();
}

let userScrolledUp = false;
let chatScrollListenerAttached = false;

function initChatScrollListener() {
  if (chatScrollListenerAttached) return;
  const area = $("#chatArea");
  if (!area) return;
  chatScrollListenerAttached = true;

  area.addEventListener("scroll", () => {
    const distanceFromBottom = area.scrollHeight - area.scrollTop - area.clientHeight;
    // Si el usuario sube más de 65px del fondo, desactivar auto-scroll para no estorbar su lectura
    if (distanceFromBottom > 65) {
      userScrolledUp = true;
    } else {
      userScrolledUp = false;
    }
  }, { passive: true });

  // Si el usuario usa la rueda hacia arriba o touch, registrar de inmediato la intención de subir
  area.addEventListener("wheel", (e) => {
    if (e.deltaY < 0) {
      userScrolledUp = true;
    }
  }, { passive: true });

  area.addEventListener("touchmove", () => {
    const distanceFromBottom = area.scrollHeight - area.scrollTop - area.clientHeight;
    if (distanceFromBottom > 40) {
      userScrolledUp = true;
    }
  }, { passive: true });
}

function scrollToBottom(force = false) {
  const area = $("#chatArea");
  if (!area) return;
  if (!force && userScrolledUp) return;
  area.scrollTop = area.scrollHeight;
}

function scrollMessageIntoView(el, behavior = "smooth") {
  const area = $("#chatArea");
  if (!area || !el) return;
  if (userScrolledUp) return;

  const targetTop = Math.max(0, el.offsetTop - 18);
  area.scrollTo({
    top: targetTop,
    behavior: behavior,
  });
}

function formatFileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function clearPreviewUrl() {
  if (previewObjectUrl) {
    URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = null;
  }
}

function buildAttachmentMeta(file) {
  const ext = getFileExt(file.name);
  return {
    name: file.name || "plano",
    extLabel: (ext.replace(".", "") || "archivo").toUpperCase(),
    sizeLabel: formatFileSize(file.size),
    kind: isPdfFile(file) ? "pdf" : "image",
  };
}

function attachmentIconName(kind) {
  if (kind === "pdf") return "picture_as_pdf";
  return "draft";
}

function createMsgAttachmentChip(meta) {
  const chip = document.createElement("div");
  chip.className = "msg-attachment-chip";
  chip.innerHTML = `
    <span class="material-symbols-outlined msg-attachment-icon">${attachmentIconName(meta.kind)}</span>
    <div class="msg-attachment-meta">
      <span class="msg-attachment-name">${escapeHtml(meta.name)}</span>
      <span class="msg-attachment-type">${escapeHtml(meta.extLabel)} · ${escapeHtml(meta.sizeLabel)}</span>
    </div>
  `;
  return chip;
}

async function fetchPreviewDataUrl(file) {
  const key = previewCacheKey(file);
  if (key && filePreviewCache.has(key)) {
    return filePreviewCache.get(key);
  }

  const fd = new FormData();
  fd.append("file", file);
  const previewUrl = isGuestMode ? "/api/guest/preview" : "/api/plano/preview";
  const res = isGuestMode
    ? await guestFetch(previewUrl, { method: "POST", body: fd })
    : await PlanoAuth.apiFetch(previewUrl, { method: "POST", body: fd });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(
      typeof data.detail === "string" ? data.detail : "Vista previa no disponible"
    );
  }
  const mime = data.mime || "image/png";
  const result = {
    url: `data:${mime};base64,${data.image_base64}`,
    note: data.preview_note || null,
  };
  if (key) filePreviewCache.set(key, result);
  return result;
}

async function resolveAttachmentPreview(file) {
  const ext = getFileExt(file.name);
  const isImage =
    file.type?.startsWith("image/") ||
    [".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"].includes(ext);

  if (isImage) {
    return URL.createObjectURL(file);
  }
  if (needsServerPreview(file)) {
    try {
      const { url } = await fetchPreviewDataUrl(file);
      return url;
    } catch {
      return null;
    }
  }
  return null;
}

function resetAttachFallbackIcon() {
  const fallback = $("#attachFallback");
  if (!fallback) return;
  fallback.innerHTML =
    '<span class="material-symbols-outlined text-[18px]">image</span>';
}

function setAttachPreviewLoading(on, message) {
  attachPreviewLoading = on;
  const row = $("#attachmentsRow");
  if (row) row.classList.toggle("is-converting", on);
  if (on && message) showToast(message, 7000);
  updateSendButton();
}

async function loadServerPreview(file) {
  const img = $("#previewImg");
  const fallback = $("#attachFallback");
  if (!img) return;

  const reqId = ++previewRequestId;
  setAttachPreviewLoading(true, "Generando vista previa…");
  try {
    const { url } = await fetchPreviewDataUrl(file);
    if (attachedFile !== file || reqId !== previewRequestId) return;
    img.onload = () => {
      img.dataset.hidden = "false";
      if (fallback) fallback.hidden = true;
    };
    img.onerror = () => {
      img.dataset.hidden = "true";
      img.removeAttribute("src");
      if (fallback) fallback.hidden = false;
    };
    img.src = url;
  } catch (err) {
    if (attachedFile === file && reqId === previewRequestId) {
      showToast(err.message || "No se pudo previsualizar el archivo");
    }
  } finally {
    if (attachedFile === file && reqId === previewRequestId) {
      setAttachPreviewLoading(false);
    }
  }
}

function setAttachment(file) {
  previewRequestId += 1;
  attachedFile = file;
  const row = $("#attachmentsRow");
  const img = $("#previewImg");
  const fallback = $("#attachFallback");

  clearPreviewUrl();
  resetAttachFallbackIcon();

  if (!file) {
    row.hidden = true;
    img.removeAttribute("src");
    img.dataset.hidden = "true";
    if (fallback) fallback.hidden = false;
    updateSendButton();
    return;
  }

  row.hidden = false;
  const ext = getFileExt(file.name);
  const extLabel = ext.replace(".", "").toUpperCase() || "ARCHIVO";
  $("#attachName").textContent = file.name || "plano";
  $("#attachType").textContent = `${extLabel} · ${formatFileSize(file.size)}`;

  const isImage =
    file.type?.startsWith("image/") ||
    [".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"].includes(ext);

  if (needsServerPreview(file)) {
    if (fallback) {
      fallback.innerHTML = isPdfFile(file)
        ? '<span class="material-symbols-outlined text-[18px]">picture_as_pdf</span>'
        : '<span class="material-symbols-outlined text-[18px]">architecture</span>';
      fallback.hidden = false;
    }
    img.dataset.hidden = "true";
    img.removeAttribute("src");
    loadServerPreview(file);
  } else if (isImage) {
    previewObjectUrl = URL.createObjectURL(file);
    img.onload = () => {
      img.dataset.hidden = "false";
      if (fallback) fallback.hidden = true;
    };
    img.onerror = () => {
      img.dataset.hidden = "true";
      img.removeAttribute("src");
      if (fallback) fallback.hidden = false;
    };
    img.src = previewObjectUrl;
  } else {
    img.dataset.hidden = "true";
    img.removeAttribute("src");
    if (fallback) fallback.hidden = false;
    loadServerPreview(file);
  }

  updateSendButton();
}

function resizeMessageInput() {
  const ta = $("#messageInput");
  if (!ta) return;
  ta.style.height = "auto";
  const next = ta.value.trim() ? Math.min(ta.scrollHeight, 128) : 40;
  ta.style.height = `${next}px`;
}

function updateSendButton() {
  const input = $("#messageInput");
  const btn = $("#btnSend");
  if (!input || !btn) return;
  const hasText = input.value.trim().length > 0;
  btn.disabled = isLoading || attachPreviewLoading || (!attachedFile && !hasText);
}

function appendThresholdsToBody(body, msg) {
  const rows = msg.thresholds || [];
  if (!rows.length) return;

  const sec = document.createElement("details");
  sec.className = "msg-panel msg-panel--thresholds";
  sec.open = rows.length <= 4;

  const summary = document.createElement("summary");
  summary.className = "msg-panel-summary";
  summary.textContent = `Umbrales de referencia (${rows.length})`;
  sec.appendChild(summary);

  const list = document.createElement("ul");
  list.className = "msg-threshold-list";
  rows.slice(0, 6).forEach((t) => {
    const li = document.createElement("li");
    const unit = t.unit === "ratio" ? "proporción" : t.unit || "";
    li.innerHTML =
      `<span class="msg-threshold-label">${escapeHtml(t.label || t.code || "Umbral")}</span>` +
      `<span class="msg-threshold-value">${escapeHtml(String(t.value))} ${escapeHtml(unit)}</span>` +
      (t.source ? `<span class="msg-threshold-src">${escapeHtml(t.source)}</span>` : "");
    list.appendChild(li);
  });
  sec.appendChild(list);
  body.appendChild(sec);
}

function queryExplicitlyRequestsSources(text) {
  if (!text) return false;
  const t = text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
  const keywords = [
    "fuente", "fuentes", "referencia", "referencias", "bibliografia", "bibliografias",
    "de donde salio", "de donde sacaste", "de donde obtuviste", "de donde proviene",
    "en que manual", "en que norma", "en que reglamento", "en que libro",
    "citame", "citas", "cita las", "citar", "manuales usados", "articulos citados",
    "articulos usados", "fundamento", "base normativa", "base legal"
  ];
  return keywords.some((kw) => t.includes(kw));
}

function shouldShowSources(msg) {
  if (!msg) return false;
  if (msg.showSources === true) return true;
  if (msg.showSources === false) return false;
  if (msg.userPrompt && queryExplicitlyRequestsSources(msg.userPrompt)) {
    return true;
  }
  return false;
}

function appendSourcesToBody(body, msg) {
  // Solo se adjuntan fuentes si el usuario las solicitó expresamente
  if (!shouldShowSources(msg)) return;

  appendThresholdsToBody(body, msg);

  const local = msg.localSources || [];
  const web = msg.webSources || [];
  if (!local.length && !web.length) return;

  const sec = document.createElement("details");
  sec.className = "msg-panel msg-panel--sources";
  sec.open = false;

  const summary = document.createElement("summary");
  summary.className = "msg-panel-summary";
  const parts = [];
  if (local.length) parts.push(`${local.length} manual${local.length === 1 ? "" : "es"}`);
  if (web.length) parts.push(`${web.length} web`);
  summary.textContent = `Fuentes · ${parts.join(" · ")}`;
  sec.appendChild(summary);

  const stack = document.createElement("div");
  stack.className = "msg-source-stack";

  local.slice(0, 4).forEach((s) => {
    const card = document.createElement("article");
    card.className = "msg-source-card";
    card.innerHTML =
      `<header><span class="msg-source-kind">Manual</span>` +
      `<strong>${escapeHtml(s.doc_title || "Documento")}</strong>` +
      `<span class="msg-source-page">pág. ${escapeHtml(String(s.page ?? "?"))}</span></header>` +
      (s.snippet
        ? `<p>${escapeHtml(String(s.snippet).slice(0, 220))}${String(s.snippet).length > 220 ? "…" : ""}</p>`
        : "");
    stack.appendChild(card);
  });

  web.slice(0, 3).forEach((s) => {
    const card = document.createElement("article");
    card.className = "msg-source-card msg-source-card--web";
    const title = escapeHtml(s.title || s.doc_title || "Enlace");
    const link = s.url
      ? `<a href="${escapeHtml(s.url)}" target="_blank" rel="noopener">${title}</a>`
      : `<strong>${title}</strong>`;
    card.innerHTML =
      `<header><span class="msg-source-kind">Web</span>${link}</header>` +
      (s.snippet
        ? `<p>${escapeHtml(String(s.snippet).slice(0, 180))}${String(s.snippet).length > 180 ? "…" : ""}</p>`
        : "");
    stack.appendChild(card);
  });

  sec.appendChild(stack);
  body.appendChild(sec);
}

async function askConstructionQuestion(text, options = {}) {
  if (!text) return;
  const skipUserAppend = !!options.skipUserAppend;
  if (isGuestMode && guestTrial?.asks_remaining <= 0) {
    showTrialEndedModal();
    return;
  }
  try {
    await ensureChat();
    const c = getCurrentChat();
    if (!c) throw new Error("No hay chat activo");

    if (!skipUserAppend) {
      const userMsg = { role: "user", text };
      c.messages.push(userMsg);
      $("#welcome").hidden = true;
      $("#messages").hidden = false;
      appendMessageDOM(userMsg);
      updateLayoutMode();
      c.updatedAt = Date.now();
      saveChats();
    }

    isLoading = true;
    setComposerDisabled(true);
    removeAskRetryBanner();
    showTyping();
    updateTypingStatus("Consultando…");

    const askUrl = isGuestMode ? "/api/guest/ask" : "/api/ask";
    const res = await withNetworkRetry(
      () => {
        const formData = new FormData();
        formData.append("message", text);
        if (!isGuestMode && currentChatId) formData.append("chat_id", currentChatId);
        const aid = options.analysisId || findLastAnalysisId(getCurrentChat());
        if (aid) formData.append("analysis_id", String(aid));
        return isGuestMode
          ? guestFetch(askUrl, { method: "POST", body: formData })
          : PlanoAuth.apiFetch(askUrl, { method: "POST", body: formData });
      },
      {
        label: "la respuesta",
        onRetry: (attempt, max) => {
          updateTypingStatus(`Sin red · reintento ${attempt}/${max}…`);
          updateConnectionBanner(true, `Reintentando respuesta (${attempt}/${max})…`);
        },
      },
    );
    const data = await res.json();
    if (!res.ok) {
      if (isTrialExhaustedResponse(data, res.status)) {
        await loadGuestTrialStatus();
        showTrialEndedModal();
        return;
      }
      const detail = parseApiDetail(data, "No pude responder la pregunta");
      if (res.status === 402 || /límite|preguntas|suscripción/i.test(detail)) {
        showToast(detail);
        openPlans?.();
        return;
      }
      throw new Error(detail);
    }

    if (data.guest_trial) {
      guestTrial = data.guest_trial;
      updateGuestTrialUI();
    }
    if (data.subscription) {
      localStorage.setItem("plano_ia_subscription", JSON.stringify(data.subscription));
      updateUsageUI(data.subscription);
    }
    if (data.chat_id) {
      currentChatId = data.chat_id;
      rememberActiveChat(data.chat_id);
      if (!chats.find((x) => x.id === data.chat_id)) {
        chats.unshift({
          id: data.chat_id,
          title: text.slice(0, 80) || "Chat",
          messages: c.messages,
          messageCount: c.messages.length,
          updatedAt: Date.now(),
        });
      }
    }

    hideTyping();
    pendingAskRetry = null;
    updateConnectionBanner();
    const userWantsSources = queryExplicitlyRequestsSources(text);
    const assistantMsg = {
      role: "assistant",
      text: data.text || "Sin respuesta.",
      userPrompt: text,
      showSources: Boolean(data.show_sources ?? userWantsSources),
      analysisId: data.analysis_id || c.lastAnalysisId || null,
      localSources: data.local_sources || [],
      webSources: (data.web_sources || []).map((w) => ({
        title: w.title,
        url: w.url,
        snippet: w.snippet,
      })),
      thresholds: (data.thresholds || []).map((t) => ({
        code: t.code,
        label: t.label || String(t.code || "").replace(/_/g, " "),
        value: t.value,
        unit: t.unit,
        source: t.source,
      })),
      municipality: data.municipality,
      assistantMode: data.assistant_mode || null,
      llmUsed: !!data.llm_used,
    };
    if (data.analysis_id) c.lastAnalysisId = data.analysis_id;
    c.messages.push(assistantMsg);
    if (c.title === "Nuevo chat") c.title = text.slice(0, 80);
    c.messageCount = c.messages.length;
    c.updatedAt = Date.now();
    appendMessageDOM(assistantMsg);
    saveChats();
    renderChatList();
  } catch (err) {
    hideTyping();
    if (isNetworkError(err) || !navigator.onLine) {
      pendingAskRetry = { text, chatId: currentChatId };
      showAskRetryBanner(text);
      updateConnectionBanner(true, "Sin conexión. Reintentaré al volver la red.");
      showToast("Sin conexión — reintentaré automáticamente");
    } else {
      pendingAskRetry = null;
      showToast(err.message || "Error al consultar");
      const errMsg = { role: "assistant", text: `No pude responder: ${err.message}` };
      getCurrentChat()?.messages.push(errMsg);
      appendMessageDOM(errMsg);
      saveChats();
    }
  } finally {
    isLoading = false;
    setComposerDisabled(false);
    const input = $("#messageInput");
    if (input && !options.keepInput) {
      input.value = "";
      resizeMessageInput();
    }
    updateSendButton();
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isNetworkError(err) {
  if (!navigator.onLine) return true;
  const name = err?.name || "";
  const msg = String(err?.message || err || "").toLowerCase();
  return (
    name === "TypeError" ||
    name === "AbortError" ||
    /failed to fetch|networkerror|network request failed|load failed|fetch|timeout|timed out|err_network|err_internet/.test(
      msg,
    )
  );
}

async function waitUntilOnline(timeoutMs = 45000) {
  if (navigator.onLine) return true;
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      window.removeEventListener("online", onOnline);
      clearTimeout(timer);
      resolve(ok);
    };
    const onOnline = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    window.addEventListener("online", onOnline);
  });
}

async function withNetworkRetry(doFetch, { retries = 4, label = "la solicitud", onRetry } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (!navigator.onLine) {
      updateConnectionBanner(true);
      const back = await waitUntilOnline(20000);
      if (!back && attempt === retries) {
        throw new Error("Sin conexión a internet");
      }
    }
    try {
      if (attempt > 0) onRetry?.(attempt, retries);
      return await doFetch();
    } catch (err) {
      lastErr = err;
      if (!isNetworkError(err) || attempt === retries) break;
      onRetry?.(attempt + 1, retries);
      await sleep(Math.min(8000, 900 * 2 ** attempt));
    }
  }
  throw lastErr || new Error(`No se pudo completar ${label}`);
}

const THINKING_STEPS = [
  "Pensando…",
  "Consultando información…",
  "Procesando consulta…",
  "Preparando respuesta…"
];

function updateTypingStatus(text) {
  const tip = document.getElementById("thinkingStatusText") || $("#typingIndicator .typing-status");
  if (tip) tip.textContent = text || "";
}

function showTyping() {
  hideTyping();
  const wrap = $("#messages");
  if (!wrap) return;
  const el = document.createElement("div");
  el.className = "msg assistant msg--thinking";
  el.id = "typingIndicator";
  el.innerHTML = `
    <div class="msg-avatar msg-avatar--thinking" aria-label="ARCHITECT IA pensando">
      <span class="thinking-sparkle">✦</span>
    </div>
    <div class="msg-body">
      <div class="thinking-card">
        <div class="thinking-header">
          <div class="thinking-pulse-wrap">
            <span class="thinking-dot"></span>
            <span class="thinking-ring"></span>
          </div>
          <span class="thinking-badge">ARCHITECT IA</span>
          <span class="thinking-sep">•</span>
          <span class="thinking-status typing-status" id="thinkingStatusText">Pensando…</span>
        </div>
        <div class="thinking-track">
          <div class="thinking-beam"></div>
        </div>
        <div class="thinking-skeleton-lines" style="display:flex; flex-direction:column; gap:8px; margin-top:10px;">
          <div class="skeleton skeleton-text" style="width: 82%; height: 9px; opacity: 0.6;"></div>
          <div class="skeleton skeleton-text" style="width: 55%; height: 9px; opacity: 0.4;"></div>
        </div>
      </div>
    </div>
  `;
  wrap.appendChild(el);
  scrollToBottom();

  let stepIdx = 0;
  thinkingInterval = setInterval(() => {
    stepIdx = (stepIdx + 1) % THINKING_STEPS.length;
    const txtEl = document.getElementById("thinkingStatusText");
    if (txtEl) {
      txtEl.style.opacity = "0.2";
      txtEl.style.transform = "translateY(2px)";
      setTimeout(() => {
        txtEl.textContent = THINKING_STEPS[stepIdx];
        txtEl.style.opacity = "1";
        txtEl.style.transform = "translateY(0)";
      }, 180);
    }
  }, 2400);
}

function removeAskRetryBanner() {
  $("#askRetryBanner")?.remove();
}

function showAskRetryBanner(text) {
  removeAskRetryBanner();
  const wrap = $("#messages");
  if (!wrap) return;
  const el = document.createElement("div");
  el.className = "msg assistant";
  el.id = "askRetryBanner";
  el.innerHTML = `
    <div class="msg-avatar">IA</div>
    <div class="msg-body">
      <div class="msg-text msg-answer msg-retry-card">
        <p class="msg-answer-lead">No pude completar la respuesta por un problema de red.</p>
        <p>Cuando vuelva internet lo intentaré de nuevo, o puedes reintentar ahora.</p>
        <div class="msg-retry-actions">
          <button type="button" class="btn-retry-ask" id="btnRetryAsk">Reintentar respuesta</button>
        </div>
      </div>
    </div>
  `;
  wrap.appendChild(el);
  $("#btnRetryAsk")?.addEventListener("click", () => {
    retryPendingAsk();
  });
  scrollToBottom();
  pendingAskRetry = { text, chatId: currentChatId };
}

async function retryPendingAsk() {
  if (!pendingAskRetry?.text || isLoading) return;
  const text = pendingAskRetry.text;
  removeAskRetryBanner();
  await askConstructionQuestion(text, { skipUserAppend: true });
}

function updateConnectionBanner(forceOffline = false, customText = "") {
  const banner = $("#connectionBanner");
  const textEl = $("#connectionBannerText");
  const retryBtn = $("#btnConnectionRetry");
  if (!banner) return;
  const offline = forceOffline || !navigator.onLine;
  if (offline) {
    banner.hidden = false;
    banner.classList.remove("hidden");
    if (textEl) {
      textEl.textContent =
        customText ||
        (pendingAskRetry
          ? "Sin conexión. Reintentaré la respuesta al volver."
          : "Sin conexión. El chat se sincronizará cuando vuelva la red.");
    }
    if (retryBtn) retryBtn.hidden = !pendingAskRetry;
  } else {
    banner.hidden = true;
    banner.classList.add("hidden");
    if (retryBtn) retryBtn.hidden = true;
  }
}

function bindConnectionWatch() {
  if (connectionWatchBound) return;
  connectionWatchBound = true;
  window.addEventListener("offline", () => {
    updateConnectionBanner(true);
  });
  window.addEventListener("online", () => {
    updateConnectionBanner(false);
    showToast("Conexión restaurada");
    if (pendingAskRetry?.text && !isLoading) {
      setTimeout(() => retryPendingAsk(), 600);
    }
  });
  $("#btnConnectionRetry")?.addEventListener("click", () => retryPendingAsk());
}

function detectToolFromPrompt(prompt) {
  const p = (prompt || "").toLowerCase();
  if (/ventana|iluminaci[oó]n\s+natural|vanos?\s+exterior/.test(p)) return "measures";
  if (/puerta|door|accesibilidad|giro|acceso/.test(p)) return "doors";
  if (/habitaci[oó]n|recinto|superficie|cota|medida|dimensi[oó]n/.test(p)) return "measures";
  if (/error|estructural|normativa|incidencia|integral/.test(p)) return "errors";
  return "default";
}

function runChipAction(prompt) {
  if (isLoading) return;
  setToolMode(detectToolFromPrompt(prompt));
  const input = $("#messageInput");
  if (input) {
    input.value = prompt;
    resizeMessageInput();
    updateSendButton();
  }
  if (!attachedFile) {
    pendingPrompt = prompt;
    openAttachPicker();
    return;
  }
  sendMessage(prompt);
}

function buildAssistantMessage(data) {
  const errors = data.counts?.errors ?? data.stats?.errors ?? 0;
  const warnings = data.counts?.warnings ?? data.stats?.warnings ?? 0;
  const detCount = data.counts?.detections ?? data.stats?.detections ?? 0;
  const llmUsed = !!data.llm_used;

  const base = {
    role: "assistant",
    steps: data.steps || null,
    imageUrl: data.image_base64
      ? `data:image/jpeg;base64,${data.image_base64}`
      : null,
    stats: detCount > 0 ? { detections: detCount, errors, warnings } : data.stats || null,
    issuesSummary: data.issues_summary || [],
    detectionsSummary: data.detections_summary || [],
    scaleHint: data.scale_hint || null,
    autoCalibration: data.auto_calibration || null,
    constructionCoverage: data.construction_coverage || null,
    knowledgeReferences: data.knowledge_references || null,
    verdict: data.verdict || null,
    analysisIntent: data.analysis_intent || null,
    customFindings: data.custom_findings || null,
    measuresReport: data.measures_report || null,
    analysisId: data.analysis_id || null,
    conversionNote: data.conversion_note || null,
    detectionsList: data.detections || data.detections_list || [],
    correctionsCount: data.corrections_count || 0,
    assistantMode: data.assistant_mode || null,
    llmUsed,
  };

  if (data.text) {
    return { ...base, text: data.text };
  }

  // Fallback local (si el API no mandó text)
  const intentTitle = data.analysis_intent?.title || "Revisión del plano";
  const conversational = data.analysis_intent?.conversational;
  const listMeasures = data.analysis_intent?.list_measures;
  const measuresReport = data.measures_report;
  const verdict = data.verdict || {};
  let text;
  let steps = null;

  if (listMeasures && measuresReport?.text) {
    text = measuresReport.text;
    if (data.auto_calibration?.summary) text = `${data.auto_calibration.summary}\n\n${text}`;
    if (data.conversion_note) text = `${data.conversion_note}\n\n${text}`;
  } else if (detCount === 0) {
    text = data.is_demo_model
      ? "No pude reconocer elementos en este plano.\n\n- El modelo demo no sirve bien con láminas reales.\n- Sube una sola planta recortada y nítida.\n- Revisa el modelo en Ajustes si tienes plan de pago."
      : "No detecté elementos claros.\n\n- Usa una planta en planta, bien recortada.\n- Prueba ajustar confianza o calibración en Ajustes.";
  } else if (conversational && verdict.headline) {
    text = verdict.headline;
    if (verdict.detail) text += `\n\n${verdict.detail}`;
    const tips = verdict.suggestions || [];
    if (tips.length) {
      text += "\n\nSiguiente paso:\n" + tips.map((t) => `- ${t}`).join("\n");
    }
  } else if (errors === 0 && warnings === 0) {
    text =
      `En «${intentTitle}» no encontré incidencias normativas pendientes.\n\n` +
      `- Elementos detectados: ${detCount}\n` +
      `- Confirma estructura e instalaciones en el proyecto completo.`;
  } else {
    const groups = data.issues_summary || [];
    text =
      `Revisión «${intentTitle}»: ${errors} error(es) y ${warnings} aviso(s).\n\n` +
      (groups.length
        ? "Lo principal:\n" +
          groups
            .slice(0, 5)
            .map((g) => `- ${g.label || g.code} (${g.count || 1}×)`)
            .join("\n")
        : "- Revisa las marcas numeradas en el plano.") +
      "\n\nSiguiente paso:\n- Corrige lo marcado y vuelve a analizar.";
  }

  (data.custom_findings || []).forEach((cf) => {
    if (cf.severity === "ok") text += `\n- [OK] ${cf.message}`;
    else if (cf.message) text += `\n- ${cf.message}`;
  });

  return { ...base, text, steps };
}

async function applyDetectionCorrection(analysisId, detectionIndex, action, newClass, rowEl) {
  if (isGuestMode) {
    showToast("Crea cuenta para guardar correcciones y mejorar el modelo.");
    return;
  }
  let chat;
  try {
    chat = await ensureChat();
  } catch (err) {
    showToast(err.message || "Error de chat");
    return;
  }

  if (rowEl) rowEl.classList.add("is-busy");
  isLoading = true;
  setComposerDisabled(true);

  try {
    const q = currentChatId ? `?chat_id=${encodeURIComponent(currentChatId)}` : "";
    const res = await PlanoAuth.apiFetch(`/api/analyses/${analysisId}/corrections${q}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        detection_index: detectionIndex,
        action,
        new_class: newClass,
        note: "",
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(parseApiDetail(data, "No se pudo guardar la corrección"));

    if (data.chat_id) {
      currentChatId = data.chat_id;
      rememberActiveChat(data.chat_id);
    }
    const assistantMsg = buildAssistantMessage(data);
    chat.messages.push(assistantMsg);
    $("#welcome").hidden = true;
    $("#messages").hidden = false;
    appendMessageDOM(assistantMsg);
    chat.updatedAt = Date.now();
    saveChats();
    showToast("Corrección guardada para aprendizaje");
  } catch (err) {
    showToast(err.message || "Error al corregir");
  } finally {
    if (rowEl) rowEl.classList.remove("is-busy");
    isLoading = false;
    setComposerDisabled(false);
    updateSendButton();
  }
}

async function submitCorrectionMessage(msgText, analysisId) {
  if (isGuestMode) {
    showToast("Crea cuenta para guardar correcciones y mejorar el modelo.");
    return;
  }

  let chat;
  try {
    chat = await ensureChat();
  } catch (err) {
    showToast(err.message || "Error de chat");
    return;
  }

  const userMsg = { role: "user", text: msgText };
  chat.messages.push(userMsg);
  $("#welcome").hidden = true;
  $("#messages").hidden = false;
  appendMessageDOM(userMsg);

  isLoading = true;
  setComposerDisabled(true);
  showTyping();

  try {
    const res = await PlanoAuth.apiFetch(
      `/api/analyses/${analysisId}/correct-from-message`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: msgText,
          chat_id: currentChatId || "",
        }),
      },
    );
    const data = await res.json();
    if (!res.ok) throw new Error(parseApiDetail(data, "No entendí la corrección"));

    if (data.chat_id) {
      currentChatId = data.chat_id;
      rememberActiveChat(data.chat_id);
    }
    hideTyping();
    const assistantMsg = buildAssistantMessage(data);
    chat.messages.push(assistantMsg);
    appendMessageDOM(assistantMsg);
    chat.updatedAt = Date.now();
    saveChats();
  } catch (err) {
    hideTyping();
    showToast(err.message || "Error al aplicar corrección");
  } finally {
    isLoading = false;
    setComposerDisabled(false);
    const input = $("#messageInput");
    if (input) {
      input.value = "";
      resizeMessageInput();
    }
    updateSendButton();
  }
}

async function analyzeFollowup(msgText, analysisId) {
  if (isGuestMode) {
    showToast("En modo prueba no hay seguimiento sin volver a subir el plano.");
    return;
  }
  let chat;
  try {
    chat = await ensureChat();
  } catch (err) {
    showToast(err.message || "Error de chat");
    return;
  }

  const userMsg = { role: "user", text: msgText };
  chat.messages.push(userMsg);
  $("#welcome").hidden = true;
  $("#messages").hidden = false;
  appendMessageDOM(userMsg);

  isLoading = true;
  setComposerDisabled(true);
  showTyping();

  const formData = new FormData();
  formData.append("message", msgText);
  formData.append("analysis_id", String(analysisId));
  formData.append("auto_calibrate", settings.autoCalibrate ? "1" : "0");
  if (settings.autoCalibrate) {
    formData.append("ppm", "0");
    formData.append("conf", "0");
  } else {
    formData.append("ppm", String(settings.ppm));
    formData.append("conf", String(settings.conf));
  }
  formData.append("weights", settings.weights);
  if (currentChatId) formData.append("chat_id", currentChatId);

  try {
    const res = await PlanoAuth.apiFetch("/api/analyze/followup", {
      method: "POST",
      body: formData,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "No pude reanalizar el plano");

    if (data.chat_id) {
      currentChatId = data.chat_id;
      rememberActiveChat(data.chat_id);
    }
    if (data.subscription) {
      localStorage.setItem("plano_ia_subscription", JSON.stringify(data.subscription));
      updateUsageUI(data.subscription);
    }
    if (data.analysis_id) chat.lastAnalysisId = data.analysis_id;
    hideTyping();
    rememberAutoCalibration(data);
    const assistantMsg = buildAssistantMessage(data);
    chat.messages.push(assistantMsg);
    appendMessageDOM(assistantMsg);
    chat.updatedAt = Date.now();
    saveChats();
  } catch (err) {
    hideTyping();
    const msg = err.message || "Error al reanalizar";
    showToast(msg);
    if (/límite|suscripción|402/i.test(msg)) {
      openPlans?.();
    }
    const errMsg = { role: "assistant", text: `No pude reanalizar: ${msg}` };
    chat.messages.push(errMsg);
    appendMessageDOM(errMsg);
  } finally {
    isLoading = false;
    setComposerDisabled(false);
    const input = $("#messageInput");
    if (input) {
      input.value = "";
      resizeMessageInput();
    }
    updateSendButton();
  }
}

async function sendMessage(text) {
  if (isLoading) return;

  const input = $("#messageInput");
  const msgText = (typeof text === "string" ? text : input?.value || "").trim();

  if (!attachedFile) {
    if (msgText) {
      if (isGuestMode && guestTrial?.asks_remaining <= 0) {
        showTrialEndedModal();
        updateSendButton();
        return;
      }
      const chat = getCurrentChat();
      const lastId = findLastAnalysisId(chat);
      if (lastId && looksLikeCorrection(msgText)) {
        if (input) {
          input.value = "";
          resizeMessageInput();
        }
        await submitCorrectionMessage(msgText, lastId);
        updateSendButton();
        return;
      }
      if (wantsPlanMeasures(msgText)) {
        setToolMode("measures");
        if (!lastId) {
          showToast("Adjunta el plano o analízalo primero en este chat.");
        }
      }
      if (input) {
        input.value = "";
        resizeMessageInput();
      }
      await askConstructionQuestion(msgText, { analysisId: lastId || undefined });
    }
    updateSendButton();
    return;
  }

  isLoading = true;
  setComposerDisabled(true);

  let chat;
  try {
    chat = await ensureChat();
  } catch (err) {
    showToast(err.message || "Error de chat");
    isLoading = false;
    setComposerDisabled(false);
    return;
  }

  const fileToSend = attachedFile;
  const attachmentMeta = buildAttachmentMeta(fileToSend);
  let imageUrl = null;
  const cacheKey = previewCacheKey(fileToSend);
  const cached = cacheKey ? filePreviewCache.get(cacheKey) : null;
  if (cached?.url) {
    imageUrl = cached.url;
  } else {
    try {
      imageUrl = await resolveAttachmentPreview(fileToSend);
    } catch (err) {
      showToast(err.message || "No se pudo preparar el plano");
      isLoading = false;
      setComposerDisabled(false);
      return;
    }
  }

  setAttachment(null);
  $("#fileInput").value = "";

  const userMsg = {
    role: "user",
    text: msgText || "Analiza este plano",
    imageUrl,
    attachment: attachmentMeta,
  };

  const c = getCurrentChat();
  c.messages.push(userMsg);
  if (c.title === "Nuevo chat") {
    c.title = (msgText || "Análisis de plano").slice(0, 36);
  }
  c.updatedAt = Date.now();

  $("#welcome").hidden = true;
  $("#messages").hidden = false;
  appendMessageDOM(userMsg);
  updateLayoutMode();
  setToolMode(detectToolFromPrompt(msgText));
  saveChats();

  const formData = new FormData();
  formData.append("file", fileToSend);
  formData.append("auto_calibrate", settings.autoCalibrate ? "1" : "0");
  if (settings.autoCalibrate) {
    formData.append("ppm", "0");
    formData.append("conf", "0");
  } else {
    formData.append("ppm", String(settings.ppm));
    formData.append("conf", String(settings.conf));
  }
  formData.append("weights", settings.weights);
  formData.append("message", msgText || "");
  if (currentChatId) formData.append("chat_id", currentChatId);

  if (input) {
    input.value = "";
    resizeMessageInput();
  }
  updateSendButton();
  showTyping();

  if (isGuestMode && guestTrial?.analyses_remaining <= 0) {
    showTrialEndedModal();
    isLoading = false;
    setComposerDisabled(false);
    return;
  }

  try {
    const analyzeUrl = isGuestMode ? "/api/guest/analyze" : "/api/analyze";
    const res = isGuestMode
      ? await guestFetch(analyzeUrl, { method: "POST", body: formData })
      : await PlanoAuth.apiFetch(analyzeUrl, { method: "POST", body: formData });
    const data = await res.json();
    if (!res.ok) {
      if (isTrialExhaustedResponse(data, res.status)) {
        await loadGuestTrialStatus();
        showTrialEndedModal();
        hideTyping();
        isLoading = false;
        setComposerDisabled(false);
        return;
      }
      const err = new Error(parseApiDetail(data, "Error al analizar"));
      err.status = res.status;
      throw err;
    }

    if (data.guest_trial) {
      guestTrial = data.guest_trial;
      updateGuestTrialUI();
    }
    if (data.chat_id) {
      currentChatId = data.chat_id;
      rememberActiveChat(data.chat_id);
    }
    if (data.analysis_id) {
      const c = getCurrentChat();
      if (c) c.lastAnalysisId = data.analysis_id;
    }
    if (data.subscription) {
      localStorage.setItem("plano_ia_subscription", JSON.stringify(data.subscription));
      updateUsageUI(data.subscription);
    }

    hideTyping();
    rememberAutoCalibration(data);
    const assistantMsg = buildAssistantMessage(data);
    const c = getCurrentChat();
    if (c) {
      c.messages.push(assistantMsg);
      if (CHAT_PERSISTENCE_ENABLED && data.chat_id && !chats.find((x) => x.id === data.chat_id)) {
        chats.unshift({
          id: data.chat_id,
          title: (msgText || "Análisis").slice(0, 36),
          messages: c.messages,
          updatedAt: Date.now(),
        });
      }
      c.updatedAt = Date.now();
    }
    appendMessageDOM(assistantMsg);
    if (c) c.messageCount = (c.messageCount || 0) + 2;
    saveChats();
    if (CHAT_PERSISTENCE_ENABLED) {
      await loadAnalysisHistory();
      if (!isGuestMode) showToast("Análisis guardado en tu historial");
    }
  } catch (err) {
    hideTyping();
    let text = `No pude analizar el plano: ${err.message}`;
    if (err.status === 402 || /límite|suscripción/i.test(err.message)) {
      text = `${err.message}\n\nAbre Planes para mejorar tu cuota mensual.`;
      setTimeout(() => openPlans(), 400);
    }
    if (/modelo no encontrado/i.test(err.message)) {
      text = [
        "Todavía no hay modelo entrenado (`best.pt`). Pasos:",
        "",
        "1. Descargar datos: `python scripts/download_dataset.py`",
        "2. Convertir: `python scripts/cubicasa_to_yolo.py --input data/raw/cubicasa5k --max-samples 200`",
        "3. Entrenar: `python scripts/train.py --epochs 50 --device cpu`",
        "4. En Ajustes, confirma la ruta: `runs/detect/plano_elementos/weights/best.pt`",
        "",
        "Cuando termine el entrenamiento, vuelve a enviar el plano.",
      ].join("\n");
    }
    const errMsg = {
      role: "assistant",
      text,
    };
    getCurrentChat().messages.push(errMsg);
    appendMessageDOM(errMsg);
    saveChats();
  } finally {
    isLoading = false;
    pendingPrompt = null;
    setAttachment(null);
    $("#fileInput").value = "";
    setComposerDisabled(false);
    updateSendButton();
  }
}

function setComposerDisabled(disabled) {
  document.querySelectorAll(".chip, #btnAttach, #messageInput, #btnSend").forEach((el) => {
    el.disabled = disabled;
  });
  $("#composerBeam")?.classList.toggle("is-busy", !!disabled);
  if (!disabled) updateSendButton();
}

/* Eventos */
$("#btnNewChat")?.addEventListener("click", () => newChat(true));

function closeAttachPicker() {
  const menu = $("#attachPickerMenu");
  const btn = $("#btnAttach");
  if (!menu) return;
  menu.hidden = true;
  menu.classList.remove("is-open");
  if (btn) {
    btn.setAttribute("aria-expanded", "false");
  }
}

function openAttachPicker() {
  const menu = $("#attachPickerMenu");
  const btn = $("#btnAttach");
  if (!menu) return;
  menu.hidden = false;
  menu.classList.add("is-open");
  if (btn) {
    btn.setAttribute("aria-expanded", "true");
  }
}

function openPlanoFileBrowser(accept = FILE_INPUT_ACCEPT) {
  const fileInput = $("#fileInput");
  if (!fileInput) return;
  fileInput.accept = accept || FILE_INPUT_ACCEPT;
  fileInput.value = "";
  fileInput.click();
}

function setupAttachPicker() {
  const wrap = $("#attachPickerWrap");
  const btn = $("#btnAttach");
  const menu = $("#attachPickerMenu");
  const fileInput = $("#fileInput");
  if (!btn || !menu || !fileInput) return;

  // El clip abre el menú para elegir formato; luego el explorador.
  btn.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (menu.classList.contains("is-open")) closeAttachPicker();
    else openAttachPicker();
  };

  menu.querySelectorAll("[data-attach-accept]").forEach((item) => {
    item.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const mode = item.dataset.attachAccept;
      closeAttachPicker();
      openPlanoFileBrowser(mode === "all" ? FILE_INPUT_ACCEPT : mode);
    };
  });

  menu.addEventListener("click", (e) => e.stopPropagation());
  wrap?.addEventListener("click", (e) => e.stopPropagation());
  document.addEventListener("click", () => closeAttachPicker());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeAttachPicker();
  });
}

setupAttachPicker();

$("#fileInput").onchange = (e) => {
  const f = pickPlanoFile(e.target.files);
  if (!f) {
    showToast("Formato no soportado: PNG, JPG, PDF, DXF o DWG");
    return;
  }
  handlePlanoFile(f, !!pendingPrompt);
  closeAttachPicker();
};

$("#btnRemoveAttach").onclick = () => {
  setAttachment(null);
  pendingPrompt = null;
  $("#fileInput").value = "";
  updateSendButton();
};

$("#composerForm")?.addEventListener("submit", (e) => {
  e.preventDefault();
  sendMessage();
});

$("#messageInput")?.addEventListener("input", () => {
  resizeMessageInput();
  updateSendButton();
});

$("#messageInput")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    $("#composerForm")?.requestSubmit();
  }
});

document.querySelectorAll(".chip").forEach((btn) => {
  btn.onclick = () => runChipAction(btn.dataset.prompt || "Analiza este plano");
});

$("#searchChats")?.addEventListener("input", renderChatList);

document.addEventListener(
  "pointerdown",
  (e) => {
    if (e.target.closest(".chat-item")) return;
    closeAllChatSwipes();
  },
  true,
);

async function loadNormsPanel() {
  const list = $("#normsThresholdsList");
  const title = $("#normsBundleTitle");
  if (!list) return;
  try {
    const res = await fetch("/api/norms");
    const data = await res.json();
    if (title) title.textContent = data.bundle_title || "Chiapas, México";
    list.innerHTML = "";
    const domains = data.construction_domains || [];
    if (domains.length) {
      const head = document.createElement("li");
      head.className = "norms-domain-head";
      head.textContent = "Ámbitos de la construcción (Chiapas):";
      list.appendChild(head);
      domains.forEach((d) => {
        const li = document.createElement("li");
        const tag = d.auto_in_planta ? "automático en planta" : "revisión manual";
        li.textContent = `${d.title} — ${tag}`;
        list.appendChild(li);
      });
      const sep = document.createElement("li");
      sep.className = "norms-domain-head";
      sep.textContent = "Umbrales medibles:";
      list.appendChild(sep);
    }
    (data.thresholds_applied || []).forEach((t) => {
      const li = document.createElement("li");
      li.textContent = `${t.code}: ${t.value} ${t.unit} (${t.source})`;
      list.appendChild(li);
    });
  } catch {
    list.innerHTML = "<li>No se pudo cargar el catálogo normativo.</li>";
  }
}

const openSettings = () => {
  setNavActive("settings");
  syncSettingsAdminVisibility();
  renderModelPicker();

  // Tab activo: por defecto general
  const activeTabBtn = document.querySelector(".settings-tab-btn.active") || document.querySelector(".settings-tab-btn[data-tab='general']");
  if (activeTabBtn) {
    const tabName = activeTabBtn.dataset.tab;
    document.querySelectorAll(".settings-tab-btn").forEach((b) => {
      const isCur = b === activeTabBtn;
      b.classList.toggle("active", isCur);
      b.setAttribute("aria-selected", isCur ? "true" : "false");
    });
    document.querySelectorAll(".settings-tab-panel").forEach((p) => {
      p.classList.toggle("hidden", p.dataset.panel !== tabName);
    });
  }

  // Apariencia y General
  applyTheme(getTheme());
  document.querySelectorAll(".settings-choice-card[data-density]").forEach((el) => {
    el.classList.toggle("active", el.dataset.density === (settings.density || "comfortable"));
  });
  const redMotion = document.getElementById("settingReducedMotion");
  if (redMotion) redMotion.checked = !!settings.reducedMotion;
  const langEl = document.getElementById("settingLanguage");
  if (langEl) langEl.value = settings.language || "es-MX";

  // Asistente IA
  document.querySelectorAll(".settings-choice-card[data-ai-tone]").forEach((el) => {
    el.classList.toggle("active", el.dataset.aiTone === (settings.aiTone || "technical"));
  });
  const webSearch = document.getElementById("settingWebSearch");
  if (webSearch) webSearch.checked = settings.webSearch !== false;
  const autoSugg = document.getElementById("settingAutoSuggestions");
  if (autoSugg) autoSugg.checked = settings.autoSuggestions !== false;

  // Normativa y unidades
  const jurisEl = document.getElementById("settingJurisdiction");
  if (jurisEl) jurisEl.value = settings.jurisdiction || "chiapas_tuxtla";
  const unitsEl = document.getElementById("settingUnits");
  if (unitsEl) unitsEl.value = settings.units || "metric";
  const strictNorms = document.getElementById("settingStrictNorms");
  if (strictNorms) strictNorms.checked = !!settings.strictNorms;

  // Alertas
  const deskNotifs = document.getElementById("settingDesktopNotifs");
  if (deskNotifs) deskNotifs.checked = settings.desktopNotifs !== false;
  const sndEffects = document.getElementById("settingSoundEffects");
  if (sndEffects) sndEffects.checked = !!settings.soundEffects;
  const projAlerts = document.getElementById("settingProjectAlerts");
  if (projAlerts) projAlerts.checked = settings.projectAlerts !== false;

  const isAdmin = PlanoAuth.getUser()?.role === "admin";
  if (isAdmin) {
    const ppmEl = $("#ppmInput");
    if (ppmEl) ppmEl.value = settings.ppm;
    const confEl = $("#confInput");
    if (confEl) confEl.value = settings.conf;
    const autoEl = $("#autoCalibrate");
    if (autoEl) autoEl.checked = settings.autoCalibrate;
    syncCalibrationInputs();
  }
  loadNormsPanel();
  $("#settingsModal").showModal();
};
$("#btnSettings").onclick = (e) => { e.preventDefault(); openSettings(); };
$("#btnWorkspace")?.addEventListener("click", (e) => {
  e.preventDefault();
  goToWorkspace({ restore: true });
});
$("#btnHomeProjects")?.addEventListener("click", (e) => {
  e.preventDefault();
  if (isMobileLayout()) setSidebarCollapsed(true);
  if (window.HomeProjectsUI?.open) {
    window.HomeProjectsUI.open();
  } else {
    window.location.href = "/casa-hogar";
  }
});
$("#btnAdmin")?.addEventListener("click", (e) => {
  e.preventDefault();
  window.location.href = "/app/admin";
});

let supportHelpSelectedId = null;

const SUPPORT_STATUS_LABELS = {
  open: "Abierto",
  pending: "En espera",
  resolved: "Resuelto",
  closed: "Cerrado",
};

function supportStatusBadge(status) {
  const label = SUPPORT_STATUS_LABELS[status] || status;
  return `<span class="support-status-badge support-status-badge--${escapeHtml(status || "open")}">${escapeHtml(label)}</span>`;
}

function supportHelpFormatWhen(iso) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleString("es-MX", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function setSupportHelpThreadFocus(on) {
  const box = document.querySelector("#supportHelpModal .support-help-box");
  box?.classList.toggle("is-thread-focus", !!on);
}

function supportHelpEmptyThread() {
  return `<div class="support-help-empty-state">
    <span class="material-symbols-outlined">forum</span>
    <strong>Selecciona un ticket</strong>
    <p>Verás aquí la conversación y podrás responder.</p>
  </div>`;
}

async function refreshSupportHelpList() {
  const list = document.getElementById("supportHelpList");
  if (!list || !PlanoAuth.getToken()) return;
  list.innerHTML = "<p class='support-help-empty'>Cargando tus tickets…</p>";
  try {
    const res = await PlanoAuth.apiFetch("/api/support/tickets?limit=20");
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(PlanoAuth.formatApiError(data, "No se pudieron cargar tickets"));
    const items = data.items || [];
    if (!items.length) {
      list.innerHTML = `<div class="support-help-empty-state support-help-empty-state--compact">
        <span class="material-symbols-outlined">inbox</span>
        <strong>Sin tickets aún</strong>
        <p>Cuando envíes uno, aparecerá aquí.</p>
      </div>`;
      return;
    }
    list.innerHTML = items
      .map((t) => {
        const when = supportHelpFormatWhen(t.updated_at || t.created_at);
        return `<button type="button" class="support-help-item${supportHelpSelectedId === t.id ? " is-selected" : ""}" data-support-ticket="${t.id}">
          <span class="support-help-item-main">
            <strong>${escapeHtml(t.subject)}</strong>
            <span class="support-help-item-meta">${when ? escapeHtml(when) : "Reciente"}</span>
          </span>
          ${supportStatusBadge(t.status)}
        </button>`;
      })
      .join("");
    list.querySelectorAll("[data-support-ticket]").forEach((btn) => {
      btn.addEventListener("click", () => {
        supportHelpSelectedId = Number(btn.getAttribute("data-support-ticket"));
        openSupportHelpTicket(supportHelpSelectedId);
        refreshSupportHelpList();
      });
    });
  } catch (err) {
    list.innerHTML = `<p class="support-help-empty">${escapeHtml(err.message || "Error")}</p>`;
  }
}

async function openSupportHelpTicket(ticketId) {
  const thread = document.getElementById("supportHelpThread");
  if (!thread) return;
  setSupportHelpThreadFocus(true);
  thread.innerHTML = "<p class='support-help-empty'>Cargando conversación…</p>";
  try {
    const res = await PlanoAuth.apiFetch(`/api/support/tickets/${ticketId}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(PlanoAuth.formatApiError(data, "No se pudo abrir el ticket"));
    const msgs = data.messages || [];
    const closed = data.status === "closed";
    thread.innerHTML = `
      <header class="support-help-thread-head">
        <button type="button" class="support-help-back" id="supportHelpBack" aria-label="Volver a tickets">
          <span class="material-symbols-outlined">arrow_back</span>
        </button>
        <div class="support-help-thread-title">
          <strong>${escapeHtml(data.subject)}</strong>
          <span class="support-help-thread-sub">Ticket #${data.id}</span>
        </div>
        ${supportStatusBadge(data.status)}
      </header>
      <div class="support-help-msgs">
        ${
          msgs
            .map((m) => {
              const who = m.author_name || (m.is_staff ? "Soporte ARCHITECT" : "Tú");
              const when = supportHelpFormatWhen(m.created_at);
              return `<article class="support-help-msg${m.is_staff ? " is-staff" : " is-user"}">
                <header>
                  <strong>${escapeHtml(who)}</strong>
                  ${when ? `<time>${escapeHtml(when)}</time>` : ""}
                </header>
                <p>${escapeHtml(m.body)}</p>
              </article>`;
            })
            .join("") || "<p class='support-help-empty'>Sin mensajes</p>"
        }
      </div>
      ${
        closed
          ? `<div class="support-help-closed-note">
              <span class="material-symbols-outlined">lock</span>
              <p>Este ticket está cerrado. Abre uno nuevo si necesitas más ayuda.</p>
            </div>`
          : `<form class="support-help-reply" id="supportHelpReplyForm">
              <textarea id="supportHelpReplyBody" rows="3" required placeholder="Escribe un seguimiento…"></textarea>
              <button type="submit" class="btn-primary">
                <span class="material-symbols-outlined">reply</span>
                Responder
              </button>
            </form>`
      }`;
    document.getElementById("supportHelpBack")?.addEventListener("click", () => {
      setSupportHelpThreadFocus(false);
      thread.innerHTML = supportHelpEmptyThread();
      supportHelpSelectedId = null;
      refreshSupportHelpList();
    });
    const msgsEl = thread.querySelector(".support-help-msgs");
    if (msgsEl) msgsEl.scrollTop = msgsEl.scrollHeight;
    document.getElementById("supportHelpReplyForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const body = document.getElementById("supportHelpReplyBody")?.value || "";
      try {
        const r = await PlanoAuth.apiFetch(`/api/support/tickets/${ticketId}/messages`, {
          method: "POST",
          body: JSON.stringify({ body }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(PlanoAuth.formatApiError(d, "No se pudo enviar"));
        showToast("Mensaje enviado");
        await openSupportHelpTicket(ticketId);
        await refreshSupportHelpList();
      } catch (err) {
        showToast(err.message || "Error al responder");
      }
    });
  } catch (err) {
    thread.innerHTML = `<p class="support-help-empty">${escapeHtml(err.message || "Error")}</p>`;
  }
}

$("#btnSupportHelp")?.addEventListener("click", (e) => {
  e.preventDefault();
  const user = PlanoAuth.getUser?.();
  if (!PlanoAuth.getToken() || !user || user.role === "admin" || user.role === "support") {
    showToast("La ayuda por tickets es solo para usuarios. El equipo usa la bandeja de soporte.");
    return;
  }
  const modal = document.getElementById("supportHelpModal");
  setSupportHelpThreadFocus(false);
  if (modal?.showModal) modal.showModal();
  else modal?.setAttribute("open", "");
  refreshSupportHelpList();
  if (supportHelpSelectedId) openSupportHelpTicket(supportHelpSelectedId);
});
$("#btnCloseSupportHelp")?.addEventListener("click", () => {
  const modal = document.getElementById("supportHelpModal");
  setSupportHelpThreadFocus(false);
  if (modal?.close) modal.close();
  else modal?.removeAttribute("open");
});
$("#supportHelpForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const subject = document.getElementById("supportHelpSubject")?.value || "";
  const body = document.getElementById("supportHelpBody")?.value || "";
  try {
    const res = await PlanoAuth.apiFetch("/api/support/tickets", {
      method: "POST",
      body: JSON.stringify({ subject, body }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(PlanoAuth.formatApiError(data, "No se pudo crear el ticket"));
    document.getElementById("supportHelpSubject").value = "";
    document.getElementById("supportHelpBody").value = "";
    supportHelpSelectedId = data.id || null;
    showToast("Ticket enviado. Soporte te responderá pronto.");
    await refreshSupportHelpList();
    if (supportHelpSelectedId) await openSupportHelpTicket(supportHelpSelectedId);
  } catch (err) {
    showToast(err.message || "Error al enviar");
  }
});

$("#btnCloseSettings").onclick = () => $("#settingsModal").close();
$("#settingsForm").onsubmit = (e) => {
  e.preventDefault();
  saveSettings();
  $("#settingsModal").close();
};
$("#autoCalibrate")?.addEventListener("change", syncCalibrationInputs);
$("#modelSelect")?.addEventListener("change", (e) => {
  const path = e.target.value;
  if (!path) return;
  settings.weights = path;
  const hidden = $("#weightsPath");
  if (hidden) hidden.value = path;
  renderModelPicker();
});

function isMobileLayout() {
  return window.matchMedia("(max-width: 767px)").matches;
}

function isSidebarCollapsed() {
  return document.body.classList.contains("sidebar-collapsed");
}

function updateSidebarToggleUI() {
  const collapsed = isSidebarCollapsed();
  const mobile = isMobileLayout();
  const icon = document.getElementById("sidebarToggleIcon");
  const btn = $("#btnMenu");
  const floatBtn = $("#btnMenuFloat");
  if (icon) icon.textContent = collapsed ? "menu" : "chevron_left";
  if (btn) {
    btn.setAttribute("aria-label", collapsed ? "Mostrar panel" : "Minimizar panel");
    btn.title = collapsed ? "Mostrar panel lateral" : "Minimizar panel lateral";
  }
  if (floatBtn) {
    // En desktop el rail ya abre el panel; el botón flotante solo en móvil
    const showFloat = collapsed && mobile;
    floatBtn.classList.toggle("hidden", !showFloat);
    floatBtn.classList.toggle("is-visible", showFloat);
  }
  syncSidebarRail();
}

function syncSidebarRail() {
  const adminBtn = $("#btnAdmin");
  const railAdmin = $("#railAdmin");
  if (railAdmin && adminBtn) {
    railAdmin.hidden = adminBtn.classList.contains("hidden") || adminBtn.hidden;
  }
  const helpBtn = $("#btnSupportHelp");
  const railSupport = $("#railSupport");
  if (railSupport && helpBtn) {
    railSupport.hidden = helpBtn.classList.contains("hidden") || helpBtn.hidden;
  }
  const av = $("#userAvatar");
  const railAv = $("#railAccount");
  const letter = $("#railAvatarLetter");
  if (!railAv) return;
  if (av?.classList.contains("has-photo")) {
    railAv.classList.add("has-photo");
    railAv.style.backgroundImage = av.style.backgroundImage;
    if (letter) letter.textContent = "";
  } else {
    railAv.classList.remove("has-photo");
    railAv.style.removeProperty("background-image");
    if (letter) letter.textContent = (av?.textContent || "IA").trim().slice(0, 2) || "IA";
  }
}

function bindSidebarRail() {
  $("#railExpand")?.addEventListener("click", () => setSidebarCollapsed(false));
  $("#railNewChat")?.addEventListener("click", () => {
    if (isMobileLayout()) setSidebarCollapsed(true);
    newChat(true);
  });
  $("#railSearchChats")?.addEventListener("click", () => {
    setSidebarCollapsed(false);
    window.setTimeout(() => {
      const input = $("#searchChats");
      input?.focus();
      input?.select?.();
    }, 280);
  });
  $("#railAccount")?.addEventListener("click", () => {
    $("#btnAccount")?.click();
  });
  document.querySelectorAll("[data-rail-target]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-rail-target");
      const target = id ? document.getElementById(id) : null;
      if (!target) return;
      if (isMobileLayout()) setSidebarCollapsed(true);
      target.click();
    });
  });
}

function updateSidebarBackdrop() {
  const backdrop = $("#sidebarBackdrop");
  if (!backdrop) return;
  const show = isMobileLayout() && !isSidebarCollapsed();
  backdrop.classList.toggle("hidden", !show);
  backdrop.classList.toggle("is-visible", show);
  backdrop.setAttribute("aria-hidden", show ? "false" : "true");
}

function setSidebarCollapsed(collapsed, save = true) {
  document.body.classList.toggle("sidebar-collapsed", collapsed);
  updateSidebarToggleUI();
  updateSidebarBackdrop();
  if (save) localStorage.setItem(SIDEBAR_KEY, collapsed ? "1" : "0");
}

function toggleSidebar() {
  setSidebarCollapsed(!isSidebarCollapsed());
}

function initSidebar() {
  const saved = localStorage.getItem(SIDEBAR_KEY);
  const collapsed = saved === "1";
  setSidebarCollapsed(collapsed, false);
  bindSidebarRail();
}

$("#btnMenu")?.addEventListener("click", () => toggleSidebar());
$("#btnMenuFloat")?.addEventListener("click", () => toggleSidebar());
$("#btnMobileNewChat")?.addEventListener("click", () => {
  if (isMobileLayout()) setSidebarCollapsed(true);
  newChat(true);
});

document.addEventListener("click", (e) => {
  const chip = e.target.closest(".welcome-suggestion-chip");
  if (!chip) return;
  const action = chip.dataset.action;
  const promptText = chip.dataset.prompt;
  if (action === "upload") {
    $("#fileInput")?.click();
  } else if (action === "home-project") {
    if (isMobileLayout()) setSidebarCollapsed(true);
    $("#btnHomeProjects")?.click();
  } else if (promptText) {
    const input = $("#messageInput");
    if (input) {
      input.value = promptText;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
      const form = $("#composerForm");
      if (form) {
        form.dispatchEvent(new Event("submit", { cancelable: true }));
      }
    }
  }
});

$("#sidebarBackdrop")?.addEventListener("click", () => setSidebarCollapsed(true));

window.addEventListener("resize", () => {
  updateSidebarBackdrop();
  updateSidebarToggleUI();
});

const btnCancel = document.getElementById("btnCancelSettings");
if (btnCancel) btnCancel.onclick = () => $("#settingsModal").close();

function initSettingsUI() {
  document.querySelectorAll(".settings-tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll(".settings-tab-btn").forEach((b) => {
        const isCurrent = b === btn;
        b.classList.toggle("active", isCurrent);
        b.setAttribute("aria-selected", isCurrent ? "true" : "false");
      });
      document.querySelectorAll(".settings-tab-panel").forEach((panel) => {
        panel.classList.toggle("hidden", panel.dataset.panel !== tab);
      });
    });
  });

  document.querySelectorAll(".settings-choice-card[data-density]").forEach((card) => {
    card.addEventListener("click", () => {
      document.querySelectorAll(".settings-choice-card[data-density]").forEach((c) => c.classList.remove("active"));
      card.classList.add("active");
    });
  });

  document.querySelectorAll(".settings-choice-card[data-ai-tone]").forEach((card) => {
    card.addEventListener("click", () => {
      document.querySelectorAll(".settings-choice-card[data-ai-tone]").forEach((c) => c.classList.remove("active"));
      card.classList.add("active");
    });
  });

  document.getElementById("btnClearLocalCache")?.addEventListener("click", () => {
    try {
      let count = 0;
      const preserveKeys = new Set([
        SETTINGS_KEY,
        THEME_KEY,
        "plano_ia_token",
        "plano_ia_user",
        "architect_auth_token",
        "architect_auth_user",
        "plano_ia_sidebar_collapsed",
      ]);
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && !preserveKeys.has(k) && (k.startsWith("chat_") || k.startsWith("cache_") || k.startsWith("plan_preview_") || k.includes("temp_"))) {
          localStorage.removeItem(k);
          count++;
        }
      }
      showToast(count > 0 ? `Caché liberada (${count} elementos borrados)` : "Caché de planos optimizada");
    } catch (_) {
      showToast("Caché liberada correctamente");
    }
  });
}

applyTheme(getTheme());
initSidebar();
initSettingsUI();

document.getElementById("themeDark")?.addEventListener("click", () => applyTheme("dark"));
document.getElementById("themeLight")?.addEventListener("click", () => applyTheme("light"));

function isPlanUnlimited(sub) {
  if (!sub) return false;
  if (sub.is_unlimited) return true;
  return (sub.plan?.analyses_limit_monthly ?? 0) >= 9999;
}

function formatPlanLimitText(limit) {
  if (limit >= 9999) return "Análisis ilimitados";
  return `${limit} análisis/mes`;
}

function formatPlanStorageText(plan) {
  const gb = Number(plan?.storage_gb ?? plan?.features?.storage_gb ?? 0);
  if (!Number.isFinite(gb) || gb <= 0) return null;
  return `${gb} GB de documentación`;
}

function planFeatureLines(plan, { compact = false } = {}) {
  const f = plan.features || {};
  const custom = Array.isArray(f.benefits)
    ? f.benefits.map((line) => String(line).trim()).filter(Boolean)
    : [];
  if (custom.length) {
    return compact ? custom.slice(0, 5) : custom;
  }

  const lines = [formatPlanLimitText(plan.analyses_limit_monthly)];
  const asks = Number(f.asks_limit_monthly ?? plan?.capabilities?.asks_limit_monthly ?? 0);
  if (asks >= 9999) lines.push("Preguntas al chat ilimitadas");
  else if (asks > 0) lines.push(`${asks} preguntas al chat/mes`);
  const storage = formatPlanStorageText(plan);
  if (storage) lines.push(storage);
  lines.push(plan.allow_real_model ? "Modelo real" : "Modelo demo");
  lines.push(`Hasta ${plan.max_file_mb} MB por archivo`);
  if (!compact) {
    if (f.export) lines.push("Exportar reportes");
    if (f.mobile_app) lines.push("App móvil ARCHITECT");
    if (f.sla) lines.push("SLA dedicado");
    if (f.support) lines.push(`Soporte ${f.support}`);
  } else if (f.support) {
    lines.push(`Soporte ${f.support}`);
  } else if (f.mobile_app) {
    lines.push("App móvil");
  }
  return lines;
}

function updateUsageUI(sub) {
  if (!sub) return;
  const isImpersonatingActive = !!PlanoAuth.isImpersonating?.() || !!sub.is_impersonating;
  const box = document.getElementById("usageBar");
  const plan = sub.plan || {};
  const usage = sub.usage || {};
  const limit = plan.analyses_limit_monthly || 0;
  const used = usage.analyses_used || 0;
  const remaining = usage.analyses_remaining;
  const unlimited = isPlanUnlimited(sub);
  const asksUsed = usage.asks_used ?? 0;
  const asksLimit = usage.asks_limit;
  const asksUnlimited = asksLimit == null || asksLimit >= 9999 || unlimited;
  const asksReached = !asksUnlimited && !isImpersonatingActive && !!usage.asks_limit_reached;
  const planLabel = document.getElementById("planLabel");
  const usageLabel = document.getElementById("usageLabel");
  if (planLabel) {
    planLabel.textContent = isImpersonatingActive
      ? `${plan.name || plan.slug || "Plan"} · Modo Soporte`
      : plan.name || plan.slug || "Plan";
  }
  if (usageLabel) {
    if (isImpersonatingActive) {
      usageLabel.textContent = `${used} / ${limit} (Cuota del usuario protegida)`;
    } else {
      usageLabel.textContent = unlimited ? `${used} análisis` : `${used} / ${limit} análisis`;
    }
  }
  const asksLabel = document.getElementById("usageAsksLabel");
  if (asksLabel) {
    if (isImpersonatingActive) {
      asksLabel.textContent = `${asksUsed} preg. (cargo a cuenta de soporte/admin)`;
      asksLabel.classList.remove("usage-asks-label--limit");
    } else {
      asksLabel.textContent = asksUnlimited
        ? `${asksUsed} preguntas este mes`
        : `${asksUsed} / ${asksLimit} preguntas`;
      asksLabel.classList.toggle("usage-asks-label--limit", asksReached);
    }
  }
  const pct = unlimited ? 8 : Math.min(100, Math.round((used / Math.max(limit, 1)) * 100));
  const fill = document.getElementById("usageFill");
  if (fill) fill.style.width = `${pct}%`;
  const limitReached = !unlimited && !isImpersonatingActive && !!usage.limit_reached;
  if (box) {
    box.classList.toggle("usage-box--limit", limitReached || asksReached);
    box.classList.toggle("usage-box--unlimited", (unlimited && asksUnlimited) || isImpersonatingActive);
  }
  const plansText = document.getElementById("plansUsageText");
  if (plansText) {
    if (isImpersonatingActive) {
      plansText.innerHTML = `<strong>Modo Soporte Activo</strong><span>Los análisis y preguntas se cargan a tu cuenta de operador. La cuota del usuario (${used}/${limit}) no se consume.</span>`;
    } else {
      const asksLine = asksUnlimited
        ? `${asksUsed} preguntas`
        : `${asksUsed} / ${asksLimit} preguntas`;
      plansText.innerHTML = unlimited
        ? `<strong>${escapeHtml(plan.name || "Plan")}</strong><span>Uso alto · ${used} análisis · ${asksLine}</span>`
        : `<strong>${escapeHtml(plan.name || "Plan")}</strong><span>${used} / ${limit} análisis · ${asksLine}</span>`;
    }
  }
  const badge = document.getElementById("planUsageBadge");
  const badgeText = document.getElementById("planUsageBadgeText");
  if (badge && badgeText) {
    const showBadge = !!PlanoAuth.getToken() && !!PlanoAuth.getUser() && !isGuestMode;
    badge.classList.toggle("hidden", !showBadge);
    if (isImpersonatingActive) {
      badgeText.textContent = `Modo Soporte · Sin gasto de cuota para usuario`;
      badge.classList.remove("plan-usage-badge--limit");
    } else {
      const asksShort = asksUnlimited ? `${asksUsed} preg.` : `${asksUsed}/${asksLimit} preg.`;
      badgeText.textContent = unlimited
        ? `${plan.name || "Plan"} · ${used} análisis · ${asksShort}`
        : `${plan.name || "Plan"} · ${used}/${limit} · ${asksShort}`;
      badge.classList.toggle("plan-usage-badge--limit", limitReached || asksReached);
    }
  }
}

function applyAvatarElement(el, user, initials) {
  if (!el) return;
  const url = user?.avatar_url;
  if (url) {
    el.classList.add("has-photo");
    el.style.setProperty("background-image", `url("${url}")`, "important");
    el.textContent = "";
    el.setAttribute("aria-label", "Foto de perfil");
  } else {
    el.classList.remove("has-photo");
    el.style.removeProperty("background-image");
    el.textContent = initials;
    el.removeAttribute("aria-label");
  }
}

function updateImpersonationBanner() {
  const banner = document.getElementById("impersonationBanner");
  if (!banner) return;
  const active = !!PlanoAuth.isImpersonating?.();
  banner.classList.toggle("hidden", !active);
  document.body.classList.toggle("is-impersonating", active);
  if (!active) return;
  const user = PlanoAuth.getUser?.() || {};
  const backup = PlanoAuth.getStaffBackup?.() || {};
  const staffName =
    backup.impersonator?.full_name || backup.impersonator?.email || backup.user?.email || "soporte";
  const staffRole = backup.impersonator?.role === "admin" ? "Admin" : "Soporte";
  const text = document.getElementById("impersonationBannerText");
  if (text) {
    text.textContent = `Viendo como ${user.full_name || user.email || "usuario"} · Sesión de ${staffRole} (${staffName}) · Los análisis y preguntas se cargan a tu cuenta de operador, sin gastar usos del usuario.`;
  }
}

document.getElementById("btnExitImpersonation")?.addEventListener("click", () => {
  PlanoAuth.stopImpersonation?.();
});

function updateUserUI() {
  const user = PlanoAuth.getUser();
  const sub = PlanoAuth.getSubscription();
  if (!user) return;
  const initials = (user.full_name || user.email || "U")
    .split(" ")
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  applyAvatarElement(document.getElementById("userAvatar"), user, initials);
  const nameEl = document.getElementById("userName");
  if (nameEl) nameEl.textContent = user.full_name || user.email;
  const roleEl = document.getElementById("userRole");
  if (roleEl) {
    roleEl.textContent =
      user.role === "admin"
        ? "Administrador"
        : user.role === "support"
          ? "Soporte"
          : sub?.plan?.name || "Usuario";
  }
  const adminBtn = document.getElementById("btnAdmin");
  if (adminBtn) {
    const showAdmin =
      !PlanoAuth.isImpersonating?.() && (user.role === "admin" || user.role === "support");
    adminBtn.classList.toggle("hidden", !showAdmin);
    adminBtn.hidden = !showAdmin;
    const label = document.getElementById("btnAdminLabel");
    if (label) label.textContent = user.role === "support" ? "Panel de soporte" : "Administración";
  }
  const helpBtn = document.getElementById("btnSupportHelp");
  if (helpBtn) {
    // Solo usuarios finales abren tickets. Admin/soporte usan la bandeja del panel.
    // En impersonación sí se muestra Ayuda (experiencia real del usuario).
    const showHelp =
      !!user &&
      (PlanoAuth.isImpersonating?.() || (user.role !== "admin" && user.role !== "support"));
    helpBtn.classList.toggle("hidden", !showHelp);
    helpBtn.hidden = !showHelp;
  }
  if (sub) updateUsageUI(sub);
  syncSettingsAdminVisibility();
  updateImpersonationBanner();
  syncSidebarRail();
}

async function uploadProfileAvatar(file) {
  if (!file) return;
  if (!/^image\/(jpeg|jpg|png|webp)$/i.test(file.type)) {
    throw new Error("Usa una imagen JPG, PNG o WEBP");
  }
  if (file.size > 3 * 1024 * 1024) {
    throw new Error("La imagen supera 3 MB");
  }
  const form = new FormData();
  form.append("file", file);
  const res = await PlanoAuth.apiFetch("/api/auth/me/avatar", {
    method: "POST",
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(PlanoAuth.formatApiError(data, "No se pudo subir la foto"));
  if (data.user) {
    localStorage.setItem("plano_ia_user", JSON.stringify(data.user));
  } else {
    await PlanoAuth.refreshMe();
  }
  updateUserUI();
  return data;
}

async function removeProfileAvatar() {
  const res = await PlanoAuth.apiFetch("/api/auth/me/avatar", { method: "DELETE" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(PlanoAuth.formatApiError(data, "No se pudo quitar la foto"));
  if (data.user) {
    localStorage.setItem("plano_ia_user", JSON.stringify(data.user));
  } else {
    await PlanoAuth.refreshMe();
  }
  updateUserUI();
  return data;
}

async function loadPlansModal() {
  const grid = document.getElementById("plansGrid");
  if (!grid) return;
  grid.innerHTML = "";
  const res = await fetch("/api/billing/plans");
  const plans = await res.json();
  const current = PlanoAuth.getSubscription()?.plan?.slug;
  const currentPrice = Number(PlanoAuth.getSubscription()?.plan?.price_monthly_cents || 0);
  plans.forEach((p) => {
    const card = document.createElement("article");
    const isCurrent = p.slug === current;
    const targetPrice = Number(p.price_monthly_cents || 0);
    const isDowngrade = !isCurrent && targetPrice < currentPrice;
    const isUpgrade = !isCurrent && targetPrice > currentPrice && currentPrice > 0;
    const dueCents = Math.max(0, targetPrice - currentPrice);
    const isRecommended = !!(p.features?.recommended || p.slug === "pro");
    card.className =
      "plan-card" +
      (isCurrent ? " is-current" : "") +
      (isDowngrade ? " is-locked" : "") +
      (isRecommended && !isCurrent && !isDowngrade ? " is-recommended" : "");
    const price = p.price_monthly_cents
      ? `$${(p.price_monthly_cents / 100).toFixed(0)}`
      : "$0";
    const priceSuffix = "<small>/mes</small>";
    const features = planFeatureLines(p, { compact: true })
      .map((line) => `<li>${escapeHtml(line)}</li>`)
      .join("");
    const badges = [
      isCurrent ? '<span class="plan-card-badge">Actual</span>' : "",
      isRecommended && !isCurrent && !isDowngrade
        ? '<span class="plan-card-badge plan-card-badge--recommended">Recomendado</span>'
        : "",
    ]
      .filter(Boolean)
      .join("");
    let cta = "Seleccionar";
    if (isCurrent) cta = "Plan actual";
    else if (isDowngrade) cta = "No disponible";
    else if (isUpgrade) cta = `Mejorar · +$${(dueCents / 100).toFixed(0)}`;
    else if (p.price_monthly_cents) cta = "Elegir plan";
    else if (p.slug === "free") cta = "Bajar a gratis";
    const dueHint =
      isUpgrade
        ? `<p class="plan-card-due">Hoy pagas $${(dueCents / 100).toFixed(0)} (diferencia)</p>`
        : isDowngrade
          ? `<p class="plan-card-due plan-card-due--locked">No puedes bajar de plan aquí. Usa cancelar suscripción si aplica.</p>`
          : "";
    card.innerHTML = `
      <div class="plan-card-top">
        <div class="plan-card-title-wrap">
          <h3>${escapeHtml(p.name)}</h3>
          ${badges}
        </div>
        <p class="plan-card-price">${price}${priceSuffix}</p>
      </div>
      <p class="plan-card-desc">${escapeHtml(p.description || "")}</p>
      ${dueHint}
      <ul class="plan-card-features">${features}</ul>
      <button type="button" class="plan-select-btn${isCurrent ? " is-current" : ""}${isDowngrade ? " is-locked" : ""}" data-slug="${p.slug}" ${isCurrent || isDowngrade ? "disabled" : ""}>
        ${cta}
      </button>`;
    grid.appendChild(card);
  });
  grid.querySelectorAll(".plan-select-btn").forEach((btn) => {
    btn.onclick = async () => {
      const slug = btn.dataset.slug;
      btn.disabled = true;
      try {
        if (!window.ArchitectBilling) throw new Error("Billing no disponible");
        const token = PlanoAuth.getToken();
        const result = await window.ArchitectBilling.requestPlanChange(slug, {
          token,
          returnUrl: "/legacy-app",
          apiFetch: (url, opts) => PlanoAuth.apiFetch(url, opts),
        });
        if (result?.status === "redirecting") return;
        const data = result.subscription || result;
        if (data?.plan) {
          localStorage.setItem("plano_ia_subscription", JSON.stringify(data));
          updateUsageUI(data);
          $("#plansModal").close();
          await loadPlansModal();
          showToast(data.plan?.name ? `Plan ${data.plan.name} activado` : "Plan actualizado");
        }
      } catch (err) {
        PlanoDialog.alert(err.message || "No se pudo cambiar el plan", {
          title: "Error al cambiar plan",
          variant: "danger",
        });
      } finally {
        btn.disabled = false;
      }
    };
  });

  const note = document.getElementById("plansDemoNote");
  const portalBtn = document.getElementById("btnStripePortal");
  try {
    const config = await window.ArchitectBilling?.fetchBillingConfig?.();
    const sub = PlanoAuth.getSubscription();
    if (note) {
      note.textContent =
        "Proyecto escolar: pasarela simulada (sin cobro real). Bajar a Gratis es inmediato.";
    }
    if (portalBtn) {
      const showPortal = config?.mode === "stripe" && sub?.has_active_payment;
      portalBtn.classList.toggle("hidden", !showPortal);
      portalBtn.onclick = async () => {
        try {
          await window.ArchitectBilling.openBillingPortal({
            token: PlanoAuth.getToken(),
            returnUrl: "/legacy-app",
            apiFetch: (url, opts) => PlanoAuth.apiFetch(url, opts),
          });
        } catch (err) {
          PlanoDialog.alert(err.message || "No se pudo abrir Stripe", {
            title: "Portal de facturación",
            variant: "danger",
          });
        }
      };
    }
  } catch {
    /* ignore */
  }
}

const openPlans = async () => {
  if (isGuestMode) {
    showTrialEndedModal();
    return;
  }
  setNavActive("plans");
  await loadPlansModal();
  $("#plansModal").showModal();
};
$("#btnPlans")?.addEventListener("click", (e) => { e.preventDefault(); openPlans(); });
$("#btnUsagePlans")?.addEventListener("click", (e) => { e.preventDefault(); openPlans(); });
$("#btnPlanUsageBadge")?.addEventListener("click", (e) => { e.preventDefault(); openPlans(); });
$("#planBadge")?.addEventListener("click", (e) => { e.preventDefault(); openPlans(); });
const btnClosePlans = $("#btnClosePlans");
if (btnClosePlans) btnClosePlans.onclick = () => $("#plansModal").close();
const btnLogout = $("#btnLogout");
if (btnLogout) btnLogout.onclick = () => PlanoAuth.logout();

async function checkBackendHealth() {
  try {
    const res = await fetch("/api/health");
    const h = await res.json();
    if (!h.ok) {
      const banner = $("#setupBanner");
      if (banner) {
        banner.hidden = false;
        banner.innerHTML =
          "<strong>Base de datos no disponible.</strong> " +
          "<span>Enciende MySQL, configura <code>.env</code> y ejecuta " +
          "<code>python scripts/init_db.py</code></span>";
      }
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function loadAnalysisHistory() {
  if (!CHAT_PERSISTENCE_ENABLED || isGuestMode) return;
  const wrap = $("#analysisHistoryWrap");
  const list = $("#analysisList");
  if (!wrap || !list) return;
  try {
    const res = await PlanoAuth.apiFetch("/api/analyses?limit=8");
    const rows = await res.json();
    if (!rows.length) {
      wrap.classList.add("hidden");
      return;
    }
    wrap.classList.remove("hidden");
    list.innerHTML = "";
    rows.forEach((a) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "analysis-item-btn";
      const errs = a.counts?.errors ?? 0;
      const dets = a.counts?.detections ?? 0;
      btn.innerHTML = `<span class="block truncate font-medium">${escapeHtml(a.filename)}</span><span class="opacity-50">${dets} det. · ${errs} err.</span>`;
      btn.onclick = async () => {
        if (!a.chat_id) {
          showToast("Este análisis ya no tiene chat (fue eliminado)");
          return;
        }
        try {
          const res = await PlanoAuth.apiFetch(
            `/api/chats/${encodeURIComponent(a.chat_id)}`,
          );
          if (!res.ok) {
            showToast("Ese chat ya no existe; actualizando historial…");
            await loadChats();
            await loadAnalysisHistory();
            return;
          }
          const data = await res.json();
          let chat = chats.find((c) => c.id === a.chat_id);
          if (!chat) {
            chat = {
              id: a.chat_id,
              title: data.chat?.title || a.filename,
              messages: [],
              messageCount: data.chat?.message_count || 0,
              updatedAt: Date.now(),
            };
            chats.unshift(chat);
            saveChats();
          }
          await showChat(chat);
          if (isMobileLayout()) setSidebarCollapsed(true);
        } catch (err) {
          showToast(err.message || "No se pudo abrir el chat");
        }
      };
      li.appendChild(btn);
      list.appendChild(li);
    });
  } catch {
    wrap?.classList.add("hidden");
  }
}

function renderUsageHistoryChart(history, sub) {
  if (!history?.length) {
    return `<section class="account-section">
      <div class="account-section-head">
        <h3>Uso mensual</h3>
        <p>Sin datos de uso todavía.</p>
      </div>
    </section>`;
  }
  const unlimited = isPlanUnlimited(sub);
  const maxVal = Math.max(
    1,
    ...history.map((h) => h.analyses_used || 0),
    ...(unlimited ? [1] : history.map((h) => Math.min(h.analyses_limit || 0, 20)))
  );
  const bars = history
    .map((h) => {
      const used = h.analyses_used || 0;
      const pct = Math.max(used > 0 ? 12 : 4, Math.round((used / maxVal) * 100));
      return `<div class="usage-history-col${h.is_current ? " is-current" : ""}" title="${h.period_key}: ${used} análisis">
        <div class="usage-history-bar-wrap"><div class="usage-history-bar" style="height:${pct}%"></div></div>
        <span class="usage-history-label">${escapeHtml(h.label)}</span>
        <span class="usage-history-value">${used}</span>
      </div>`;
    })
    .join("");
  return `<section class="account-section">
    <div class="account-section-head">
      <h3>Uso mensual</h3>
      <p>Análisis realizados por mes${unlimited ? " (plan ilimitado)" : ""}.</p>
    </div>
    <div class="usage-history-grid">${bars}</div>
  </section>`;
}

async function exportAllBillingReceipts() {
  const res = await PlanoAuth.apiFetch("/api/billing/receipts/export/zip");
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(typeof data.detail === "string" ? data.detail : "No se pudo exportar");
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "ARCHITECT-comprobantes.zip";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const RECEIPT_ALERT_KEY = "pending_receipt_alert";

function showReceiptEmailAlert(receipt) {
  if (!receipt?.id) return;
  const el = $("#receiptEmailAlert");
  if (!el) return;
  $("#receiptEmailAlertTitle").textContent = "No se pudo enviar el comprobante por correo";
  $("#receiptEmailAlertMsg").textContent = `Folio ${receipt.receipt_number}. Descárgalo aquí o revísalo en Mi cuenta.`;
  el.classList.remove("hidden");
  el.dataset.receiptId = String(receipt.id);
  el.dataset.receiptNumber = receipt.receipt_number || "";
  const dl = $("#receiptEmailAlertDownload");
  if (dl) {
    dl.onclick = async () => {
      try {
        await downloadBillingReceipt(receipt.id, receipt.receipt_number);
      } catch (err) {
        showToast(err.message || "Error al descargar");
      }
    };
  }
  const accountBtn = $("#receiptEmailAlertAccount");
  if (accountBtn) accountBtn.onclick = () => openAccountModal();
  const dismissBtn = $("#receiptEmailAlertDismiss");
  if (dismissBtn) {
    dismissBtn.onclick = () => {
      el.classList.add("hidden");
      sessionStorage.removeItem(RECEIPT_ALERT_KEY);
    };
  }
}

function consumePendingReceiptAlert() {
  try {
    const raw = sessionStorage.getItem(RECEIPT_ALERT_KEY);
    if (!raw) return;
    const receipt = JSON.parse(raw);
    if (receipt?.email_status === "failed") showReceiptEmailAlert(receipt);
    sessionStorage.removeItem(RECEIPT_ALERT_KEY);
  } catch {
    sessionStorage.removeItem(RECEIPT_ALERT_KEY);
  }
}

async function downloadBillingReceipt(receiptId, receiptNumber) {
  const res = await PlanoAuth.apiFetch(`/api/billing/receipts/${receiptId}/pdf?t=${Date.now()}`);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.detail || "No se pudo descargar el comprobante");
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `ARCHITECT-${receiptNumber || receiptId}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function resendBillingReceipt(receiptId) {
  const res = await PlanoAuth.apiFetch(`/api/billing/receipts/${receiptId}/email`, {
    method: "POST",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(typeof data.detail === "string" ? data.detail : "No se pudo enviar el correo");
  }
  return data;
}

function formatReceiptDate(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("es-MX", { dateStyle: "medium", timeStyle: "short" });
  } catch {
    return iso;
  }
}

const ACCOUNT_RECEIPTS_PAGE_SIZE = 4;
let accountReceiptsExpanded = false;
let accountReceiptsCache = [];

function receiptCardHtml(r) {
  const emailBadge = r.email_sent_at
    ? '<span class="receipt-badge receipt-badge--sent">Enviado</span>'
    : '<span class="receipt-badge receipt-badge--pending">Sin correo</span>';
  return `
    <article class="receipt-card" data-receipt-id="${r.id}">
      <div class="receipt-card-top">
        <div class="receipt-card-main">
          <code class="receipt-card-folio">${escapeHtml(r.receipt_number)}</code>
          <p class="receipt-card-meta">
            <span>${escapeHtml(r.plan_name)}</span>
            <span class="receipt-card-dot" aria-hidden="true">·</span>
            <span>${escapeHtml(r.amount_label || "")}</span>
          </p>
          <p class="receipt-card-date">${escapeHtml(formatReceiptDate(r.created_at))}</p>
        </div>
        ${emailBadge}
      </div>
      <div class="receipt-card-actions">
        <button type="button" class="btn-link text-xs receipt-download-btn" data-id="${r.id}" data-number="${escapeHtml(r.receipt_number)}">PDF</button>
        <button type="button" class="btn-link text-xs receipt-email-btn" data-id="${r.id}">Reenviar</button>
      </div>
    </article>`;
}

function renderReceiptsSection(receipts, expanded = accountReceiptsExpanded) {
  accountReceiptsCache = Array.isArray(receipts) ? receipts : [];
  accountReceiptsExpanded = !!expanded;

  if (!accountReceiptsCache.length) {
    return `
      <section class="account-section account-receipts">
        <div class="account-section-head">
          <h3>Mis comprobantes</h3>
          <p>Aún no tienes compras registradas.</p>
        </div>
      </section>`;
  }

  const total = accountReceiptsCache.length;
  const visible = accountReceiptsExpanded
    ? accountReceiptsCache
    : accountReceiptsCache.slice(0, ACCOUNT_RECEIPTS_PAGE_SIZE);
  const hiddenCount = Math.max(0, total - visible.length);
  const cards = visible.map(receiptCardHtml).join("");
  const moreControls =
    total > ACCOUNT_RECEIPTS_PAGE_SIZE
      ? `<div class="receipts-more-row">
          <span class="receipts-more-meta">Mostrando ${visible.length} de ${total}</span>
          <button type="button" class="btn-link receipts-more-btn" id="btnToggleReceipts">
            ${accountReceiptsExpanded ? "Ver menos" : `Ver más (${hiddenCount})`}
          </button>
        </div>`
      : `<p class="receipts-more-meta">Mostrando ${total} comprobante${total === 1 ? "" : "s"}</p>`;

  return `
    <section class="account-section account-receipts">
      <div class="account-section-head account-section-head--row">
        <div>
          <h3>Mis comprobantes</h3>
          <p>Pasarela simulada · no es factura fiscal.</p>
        </div>
        <button type="button" class="btn-link text-xs receipt-export-all-btn">Exportar ZIP</button>
      </div>
      <div class="receipts-list">${cards}</div>
      ${moreControls}
    </section>`;
}

function bindReceiptActions(container) {
  container?.querySelectorAll(".receipt-export-all-btn").forEach((btn) => {
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        await exportAllBillingReceipts();
        showToast("ZIP descargado");
      } catch (err) {
        showToast(err.message || "No se pudo exportar");
      } finally {
        btn.disabled = false;
      }
    };
  });
  container?.querySelectorAll(".receipt-download-btn").forEach((btn) => {
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        await downloadBillingReceipt(btn.dataset.id, btn.dataset.number);
      } catch (err) {
        showToast(err.message || "Error al descargar");
      } finally {
        btn.disabled = false;
      }
    };
  });
  container?.querySelectorAll(".receipt-email-btn").forEach((btn) => {
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        await resendBillingReceipt(btn.dataset.id);
        showToast("Comprobante enviado a tu correo");
        await openAccountModal();
      } catch (err) {
        showToast(err.message || "No se pudo reenviar");
      } finally {
        btn.disabled = false;
      }
    };
  });
  const toggleBtn = container?.querySelector("#btnToggleReceipts");
  if (toggleBtn) {
    toggleBtn.onclick = () => {
      const section = container.querySelector(".account-receipts");
      if (!section) return;
      section.outerHTML = renderReceiptsSection(accountReceiptsCache, !accountReceiptsExpanded);
      bindReceiptActions(container);
    };
  }
}

async function openAccountModal() {
  const user = PlanoAuth.getUser();
  const body = $("#accountBody");
  if (!body || !user) return;

  let sub = PlanoAuth.getSubscription();
  try {
    const res = await PlanoAuth.apiFetch("/api/billing/subscription");
    if (res.ok) {
      const fresh = await res.json();
      localStorage.setItem("plano_ia_subscription", JSON.stringify(fresh));
      sub = fresh;
    }
  } catch {
    /* usa cache local */
  }

  const plan = sub?.plan || {};
  const usage = sub?.usage || {};
  const used = usage.analyses_used ?? 0;
  const limit = plan.analyses_limit_monthly ?? 0;
  const unlimited = isPlanUnlimited(sub);
  const usageStr = unlimited
    ? `${used} análisis este mes (ilimitado)`
    : `${used} / ${limit}`;
  const storageGb = plan.storage_gb ?? plan.features?.storage_gb;
  const storageUsed = usage.storage_used_gb;
  const storageStr =
    storageGb == null
      ? "—"
      : storageUsed != null
        ? `${storageUsed} / ${storageGb} GB`
        : `${storageGb} GB`;
  const initials = (user.full_name || user.email || "U")
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  body.innerHTML = `
    <section class="account-section account-profile">
      <div class="account-profile-row">
        <div class="account-avatar-wrap">
          <div class="account-avatar${user.avatar_url ? " has-photo" : ""}" id="accountAvatarPreview" ${user.avatar_url ? `style="background-image:url('${escapeHtml(user.avatar_url)}')"` : ""}>${user.avatar_url ? "" : escapeHtml(initials)}</div>
          <label class="account-avatar-edit" title="Cambiar foto">
            <span class="material-symbols-outlined">photo_camera</span>
            <input type="file" id="accountAvatarInput" accept="image/jpeg,image/png,image/webp" hidden />
          </label>
        </div>
        <div class="account-profile-copy">
          <strong class="account-profile-name">${escapeHtml(user.full_name || user.email)}</strong>
          <span class="account-profile-email">${escapeHtml(user.email)}</span>
          <div class="account-avatar-actions">
            <button type="button" class="btn-link text-xs" id="btnPickAvatar">Subir foto</button>
            ${user.avatar_url ? '<button type="button" class="btn-link text-xs account-avatar-remove" id="btnRemoveAvatar">Quitar</button>' : ""}
          </div>
        </div>
      </div>
      <div class="account-meta-grid">
        <div class="account-meta-item">
          <span class="account-meta-label">Rol</span>
          <span class="account-meta-value">${user.role === "admin" ? "Administrador" : "Usuario"}</span>
        </div>
        <div class="account-meta-item">
          <span class="account-meta-label">Plan</span>
          <span class="account-meta-value">${escapeHtml(plan.name || "—")}</span>
        </div>
        <div class="account-meta-item">
          <span class="account-meta-label">Uso</span>
          <span class="account-meta-value">${usageStr}</span>
        </div>
        <div class="account-meta-item">
          <span class="account-meta-label">Documentación</span>
          <span class="account-meta-value">${escapeHtml(String(storageStr))}</span>
        </div>
      </div>
      <p class="account-period">Periodo: ${escapeHtml(formatReceiptDate(sub?.period_start))} — ${escapeHtml(formatReceiptDate(sub?.period_end))}</p>
    </section>

    <section class="account-section account-settings">
      <div class="account-section-head">
        <h3>Datos de la cuenta</h3>
        <p>Actualiza tu nombre visible en el workspace.</p>
      </div>
      <form id="accountNameForm" class="account-form">
        <label>Nombre
          <input type="text" id="accountFullName" maxlength="120" required value="${escapeHtml(user.full_name || "")}" />
        </label>
        <button type="submit" class="account-btn account-btn--solid account-btn--sm">Guardar nombre</button>
      </form>
    </section>

    <section class="account-section account-settings">
      <div class="account-section-head">
        <h3>${user.has_password === false ? "Definir contraseña" : "Cambiar contraseña"}</h3>
        <p>${user.has_password === false
          ? "Tu cuenta usa Google. Puedes crear una contraseña para entrar también con correo."
          : "Usa una contraseña de al menos 8 caracteres."}</p>
      </div>
      <form id="accountPasswordForm" class="account-form">
        ${user.has_password === false
          ? ""
          : `<label>Contraseña actual
              <input type="password" id="accountCurrentPassword" autocomplete="current-password" required />
            </label>`}
        <label>Nueva contraseña
          <input type="password" id="accountNewPassword" autocomplete="new-password" minlength="8" required />
        </label>
        <label>Confirmar nueva
          <input type="password" id="accountNewPassword2" autocomplete="new-password" minlength="8" required />
        </label>
        <button type="submit" class="account-btn account-btn--solid account-btn--sm">
          ${user.has_password === false ? "Crear contraseña" : "Actualizar contraseña"}
        </button>
      </form>
    </section>

    <section class="account-section account-billing-actions" id="accountBillingActions">
      <p class="account-loading">Cargando opciones de plan…</p>
    </section>

    <section class="account-section account-danger">
      <div class="account-section-head">
        <h3>Eliminar cuenta</h3>
        <p>Borra tu usuario, chats, análisis y proyectos. No se puede deshacer.</p>
      </div>
      <form id="accountDeleteForm" class="account-form">
        ${user.has_password === false
          ? `<label>Escribe tu correo para confirmar
              <input type="email" id="accountDeleteEmail" autocomplete="off" placeholder="${escapeHtml(user.email)}" required />
            </label>`
          : `<label>Contraseña
              <input type="password" id="accountDeletePassword" autocomplete="current-password" required />
            </label>`}
        <button type="submit" class="account-btn account-btn--danger account-btn--sm">Eliminar mi cuenta</button>
      </form>
    </section>

    <div class="account-usage-chart-slot">
      <p class="account-loading">Cargando uso mensual…</p>
    </div>
    <div class="account-receipts">
      <p class="account-loading">Cargando comprobantes…</p>
    </div>
  `;
  $("#accountModal").showModal();

  bindAccountSettingsForms(body, user);
  loadAccountBillingActions(body, sub);

  const avatarInput = body.querySelector("#accountAvatarInput");
  const pickBtn = body.querySelector("#btnPickAvatar");
  const removeBtn = body.querySelector("#btnRemoveAvatar");
  pickBtn?.addEventListener("click", () => avatarInput?.click());
  avatarInput?.addEventListener("change", async () => {
    const file = avatarInput.files?.[0];
    avatarInput.value = "";
    if (!file) return;
    try {
      showToast("Subiendo foto…");
      await uploadProfileAvatar(file);
      showToast("Foto de perfil actualizada");
      await openAccountModal();
    } catch (err) {
      showToast(err.message || "No se pudo subir la foto");
    }
  });
  removeBtn?.addEventListener("click", async () => {
    try {
      await removeProfileAvatar();
      showToast("Foto eliminada");
      await openAccountModal();
    } catch (err) {
      showToast(err.message || "No se pudo quitar la foto");
    }
  });

  try {
    const [receiptsRes, historyRes] = await Promise.all([
      PlanoAuth.apiFetch("/api/billing/receipts"),
      PlanoAuth.apiFetch("/api/billing/usage-history?months=6"),
    ]);
    const receiptsData = await receiptsRes.json().catch(() => ({}));
    const historyData = await historyRes.json().catch(() => ({}));
    const receipts = receiptsRes.ok ? receiptsData.receipts || [] : [];
    const history = historyRes.ok ? historyData.history || [] : [];
    accountReceiptsExpanded = false;

    const chartSlot = body.querySelector(".account-usage-chart-slot");
    if (chartSlot) chartSlot.outerHTML = renderUsageHistoryChart(history, sub);

    const receiptsEl = body.querySelector(".account-receipts");
    if (receiptsEl) {
      receiptsEl.outerHTML = renderReceiptsSection(receipts, false);
      bindReceiptActions(body);
    }
  } catch {
    const receiptsEl = body.querySelector(".account-receipts");
    if (receiptsEl) {
      receiptsEl.innerHTML =
        '<p class="account-loading">No se pudo cargar el historial de compras.</p>';
    }
  }
}

function bindAccountSettingsForms(body, user) {
  const nameForm = body.querySelector("#accountNameForm");
  nameForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fullName = body.querySelector("#accountFullName")?.value?.trim() || "";
    const btn = nameForm.querySelector("button[type=submit]");
    if (btn) btn.disabled = true;
    try {
      const res = await PlanoAuth.apiFetch("/api/auth/me", {
        method: "PATCH",
        body: JSON.stringify({ full_name: fullName }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(PlanoAuth.formatApiError(data, "No se pudo guardar"));
      localStorage.setItem("plano_ia_user", JSON.stringify(data.user));
      updateUserUI();
      showToast("Nombre actualizado");
      await openAccountModal();
    } catch (err) {
      showToast(err.message || "Error al guardar");
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  const passForm = body.querySelector("#accountPasswordForm");
  passForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const current = body.querySelector("#accountCurrentPassword")?.value || null;
    const next = body.querySelector("#accountNewPassword")?.value || "";
    const next2 = body.querySelector("#accountNewPassword2")?.value || "";
    if (next !== next2) {
      showToast("Las contraseñas nuevas no coinciden");
      return;
    }
    const btn = passForm.querySelector("button[type=submit]");
    if (btn) btn.disabled = true;
    try {
      const res = await PlanoAuth.apiFetch("/api/auth/me/password", {
        method: "POST",
        body: JSON.stringify({
          current_password: user.has_password === false ? null : current,
          new_password: next,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(PlanoAuth.formatApiError(data, "No se pudo cambiar"));
      localStorage.setItem("plano_ia_user", JSON.stringify(data.user));
      showToast(user.has_password === false ? "Contraseña creada" : "Contraseña actualizada");
      passForm.reset();
      await openAccountModal();
    } catch (err) {
      showToast(err.message || "Error al cambiar contraseña");
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  const delForm = body.querySelector("#accountDeleteForm");
  delForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const ok = window.PlanoDialog?.confirm
      ? await window.PlanoDialog.confirm(
          "¿Eliminar tu cuenta de forma permanente? Esta acción no se puede deshacer y se borrarán tus planos, proyectos e historial.",
          {
            title: "Eliminar cuenta",
            variant: "danger",
            confirmLabel: "Eliminar definitivamente",
            cancelLabel: "Cancelar",
          }
        )
      : confirm("¿Eliminar tu cuenta de forma permanente? Esta acción no se puede deshacer.");
    if (!ok) return;
    const btn = delForm.querySelector("button[type=submit]");
    if (btn) btn.disabled = true;
    try {
      const payload =
        user.has_password === false
          ? { confirm_email: body.querySelector("#accountDeleteEmail")?.value || "" }
          : { password: body.querySelector("#accountDeletePassword")?.value || "" };
      const res = await PlanoAuth.apiFetch("/api/auth/me", {
        method: "DELETE",
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(PlanoAuth.formatApiError(data, "No se pudo eliminar"));
      showToast("Cuenta eliminada");
      PlanoAuth.logout();
    } catch (err) {
      showToast(err.message || "Error al eliminar");
      if (btn) btn.disabled = false;
    }
  });
}

async function loadAccountBillingActions(body, sub) {
  const slot = body.querySelector("#accountBillingActions");
  if (!slot) return;
  const plan = sub?.plan || {};
  const price = plan.price_monthly_cents || 0;
  const isPaid = price > 0;

  let eligibility = null;
  let refunds = [];
  try {
    const [elRes, rfRes] = await Promise.all([
      PlanoAuth.apiFetch("/api/billing/refund-eligibility"),
      PlanoAuth.apiFetch("/api/billing/refunds"),
    ]);
    if (elRes.ok) eligibility = await elRes.json();
    if (rfRes.ok) {
      const d = await rfRes.json();
      refunds = d.refunds || [];
    }
  } catch {
    /* ignore */
  }

  const pending = refunds.find((r) => r.status === "pending");
  const reasons = (eligibility?.reasons || []).map((r) => `<li>${escapeHtml(r)}</li>`).join("");
  const canRequestRefund = !!eligibility?.eligible && !isPaid && !pending;
  const eligibleBadge = eligibility?.eligible
    ? isPaid
      ? '<span class="account-badge account-badge--ok">Cancela para pedir reembolso</span>'
      : '<span class="account-badge account-badge--ok">Candidato a reembolso</span>'
    : '<span class="account-badge">Sin elegibilidad actual</span>';

  slot.innerHTML = `
    <div class="account-section-head">
      <h3>Suscripción y reembolso</h3>
      <p>Si cancelas en los primeros ${eligibility?.window_days || 7} días y usaste poco el plan (≤30% de análisis y chat), puedes pedir reembolso.</p>
    </div>
    <div class="account-billing-panel">
      <div class="account-billing-row">
        <div>
          <strong>${escapeHtml(plan.name || "—")}</strong>
          <p class="account-hint">${isPaid ? "Plan de pago activo" : "Plan gratis / sin cobro activo"}</p>
        </div>
        ${isPaid ? '<button type="button" class="account-btn account-btn--ghost account-btn--sm" id="btnCancelSub">Cancelar suscripción</button>' : ""}
      </div>
      <div class="account-refund-box">
        <div class="account-refund-head">${eligibleBadge}</div>
        <ul class="account-refund-reasons">${reasons || "<li>Sin información de elegibilidad.</li>"}</ul>
        ${
          pending
            ? `<p class="account-hint">Solicitud #${pending.id} pendiente de revisión.</p>`
            : canRequestRefund
              ? `<form id="accountRefundForm" class="account-form account-form--inline">
                  <label>Motivo (opcional)
                    <input type="text" id="accountRefundReason" maxlength="500" placeholder="Ej. no lo usé como esperaba" />
                  </label>
                  <button type="submit" class="account-btn account-btn--solid account-btn--sm">Pedir reembolso</button>
                </form>`
              : isPaid && eligibility?.eligible
                ? `<p class="account-hint">Cancela la suscripción primero; después podrás enviar la solicitud.</p>`
                : ""
        }
      </div>
    </div>
  `;

  const cancelBtn = slot.querySelector("#btnCancelSub");
  cancelBtn?.addEventListener("click", async () => {
    const ok = window.PlanoDialog?.confirm
      ? await window.PlanoDialog.confirm(
          "¿Cancelar tu suscripción de pago y volver al plan Gratis?",
          {
            title: "Cancelar suscripción",
            variant: "danger",
            confirmLabel: "Sí, cancelar suscripción",
            cancelLabel: "Conservar plan",
          }
        )
      : confirm("¿Cancelar tu suscripción de pago y volver al plan Gratis?");
    if (!ok) return;
    cancelBtn.disabled = true;
    try {
      const res = await PlanoAuth.apiFetch("/api/billing/cancel", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(PlanoAuth.formatApiError(data, "No se pudo cancelar"));
      if (data.subscription) {
        localStorage.setItem("plano_ia_subscription", JSON.stringify(data.subscription));
        updateUsageUI(data.subscription);
      }
      const elig = data.refund_eligibility;
      if (elig?.eligible) {
        showToast("Suscripción cancelada. Eres candidato a reembolso.");
      } else {
        showToast(data.message || "Suscripción cancelada");
      }
      await openAccountModal();
    } catch (err) {
      showToast(err.message || "Error al cancelar");
      cancelBtn.disabled = false;
    }
  });

  const refundForm = slot.querySelector("#accountRefundForm");
  refundForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = refundForm.querySelector("button[type=submit]");
    if (btn) btn.disabled = true;
    try {
      const res = await PlanoAuth.apiFetch("/api/billing/refunds", {
        method: "POST",
        body: JSON.stringify({
          reason: slot.querySelector("#accountRefundReason")?.value || "",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(PlanoAuth.formatApiError(data, "No se pudo solicitar"));
      showToast(data.message || "Solicitud enviada");
      await openAccountModal();
    } catch (err) {
      showToast(err.message || "Error al solicitar reembolso");
      if (btn) btn.disabled = false;
    }
  });
}

function openInfoModal(title, html) {
  $("#infoModalTitle").textContent = title;
  $("#infoModalBody").innerHTML = html;
  $("#infoModal").showModal();
}

function setupFooterLinks() {
  /* Footer eliminado de la UI */
}

function setupDragDrop() {
  const overlay = $("#dropOverlay");
  const dock = $("#composerDock");
  const chatArea = $("#chatArea");
  if (!overlay) return;

  let dragDepth = 0;
  const hasFiles = (e) =>
    [...(e.dataTransfer?.types || [])].some(
      (t) => t === "Files" || t === "application/x-moz-file"
    );

  const show = () => {
    overlay.classList.remove("hidden");
    overlay.classList.add("is-active");
    overlay.setAttribute("aria-hidden", "false");
  };
  const hide = () => {
    dragDepth = 0;
    overlay.classList.remove("is-active");
    overlay.classList.add("hidden");
    overlay.setAttribute("aria-hidden", "true");
  };

  const onDragOver = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    show();
  };

  const onDragEnter = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    show();
  };

  const onDrop = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    hide();
    const f = pickPlanoFile(e.dataTransfer?.files);
    if (!f) {
      showToast("Formato no soportado: PNG, JPG, PDF, DXF o DWG");
      return;
    }
    handlePlanoFile(f, !!pendingPrompt);
  };

  document.addEventListener("dragenter", onDragEnter);
  document.addEventListener("dragover", onDragOver);
  document.addEventListener("dragleave", (e) => {
    if (e.relatedTarget && document.contains(e.relatedTarget)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) hide();
  });
  document.addEventListener("drop", onDrop);

  overlay.addEventListener("drop", onDrop);
  dock?.addEventListener("dragover", onDragOver);
  dock?.addEventListener("drop", onDrop);
  chatArea?.addEventListener("dragover", onDragOver);
  chatArea?.addEventListener("drop", onDrop);
}

function setupPasteImages() {
  document.addEventListener("paste", (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.kind === "file") {
        const file = item.getAsFile();
        if (file && (file.type.startsWith("image/") || isPlanoFile(file))) {
          e.preventDefault();
          handlePlanoFile(file, false);
          return;
        }
      }
    }
  });
}

async function measureLatency() {
  const t0 = performance.now();
  try {
    await fetch("/api/health");
    const ms = Math.round(performance.now() - t0);
    const el = document.getElementById("timestamp");
    if (el) el.textContent = `LATENCY: ${ms}ms`;
  } catch {
    const el = document.getElementById("timestamp");
    if (el) el.textContent = "LATENCY: —";
  }
}

async function refreshAfterPageRestore() {
  const loader = window.PlanoLoader;
  loader?.show("Actualizando…");
  try {
    if (PlanoAuth.getToken()) {
      await PlanoAuth.refreshMe();
      updateUserUI();
      if (CHAT_PERSISTENCE_ENABLED) {
        await loadChats();
        await loadAnalysisHistory();
      }
    } else {
      await loadGuestTrialStatus();
      updateGuestUI();
    }
  } catch (e) {
    console.warn("refreshAfterPageRestore:", e);
  } finally {
    loader?.hide();
  }
}

async function boot() {
  const loader = window.PlanoLoader;
  loader?.show(PlanoAuth.getToken() ? "Preparando tu espacio…" : "Cargando ARCHITECT…");
  const bootGuard = window.setTimeout(() => loader?.hide(), 12000);

  try {
    setupImageViewer();
    setupFooterLinks();
    setupDragDrop();
    setupPasteImages();
    $("#btnAccount")?.addEventListener("click", () => {
      if (isGuestMode) window.location.href = "/login";
      else openAccountModal();
    });
    const btnCloseAccount = $("#btnCloseAccount");
    if (btnCloseAccount) btnCloseAccount.onclick = () => $("#accountModal").close();
    const btnAccountLogout = $("#btnAccountLogout");
    if (btnAccountLogout) btnAccountLogout.onclick = () => PlanoAuth.logout();
    const btnAccountPlans = $("#btnAccountPlans");
    if (btnAccountPlans) {
      btnAccountPlans.onclick = () => {
        $("#accountModal").close();
        openPlans();
      };
    }
    $("#btnCloseTrial")?.addEventListener("click", () => $("#trialModal")?.close());

    window.PlanoNotifications?.init?.({
      selectors: ["#notifMountExpanded", "#notifMount"],
    });

    const currentPath = window.location.pathname;
    const isCleanHomePath = currentPath.startsWith("/casa-hogar") || currentPath.startsWith("/proyectos");
    const openHomeProjects =
      isCleanHomePath ||
      new URLSearchParams(window.location.search).get("home-projects") === "1" ||
      sessionStorage.getItem("open_home_projects") === "1";

    if (openHomeProjects) {
      sessionStorage.removeItem("open_home_projects");
    }

    if (PlanoAuth.getToken()) {
      loader?.show("Sincronizando tu cuenta…");
      await initAuthenticatedApp(openHomeProjects);
    } else {
      loader?.show("Iniciando modo prueba…");
      await initGuestApp(openHomeProjects);
    }

    if (openHomeProjects) {
      if (PlanoAuth.getToken()) {
        window.HomeProjectsUI?.open();
      } else {
        sessionStorage.setItem("open_home_projects", "1");
        showToast("Inicia sesión o crea tu cuenta para entrar a Casa Hogar");
        window.location.href = "/login?next=" + encodeURIComponent("/casa-hogar");
        return;
      }
    }

    if (!$("#welcome")?.hidden) {
      refreshWelcomeHero({ chatId: currentChatId, animate: true });
    }
    updateLayoutMode();

    if (new URLSearchParams(window.location.search).get("plan_activated") === "1") {
      const sub = PlanoAuth.getSubscription();
      const receiptId = new URLSearchParams(window.location.search).get("receipt_id");
      let msg = sub?.plan?.name ? `Plan ${sub.plan.name} activado` : "Plan activado correctamente";
      if (receiptId) msg += ". Revisa Mi cuenta para tu comprobante.";
      showToast(msg);
      const url = new URL(window.location.href);
      url.searchParams.delete("plan_activated");
      url.searchParams.delete("receipt_id");
      window.history.replaceState({}, "", url.pathname + url.search);
    }
    consumePendingReceiptAlert();
    const bootParams = new URLSearchParams(window.location.search);
    if (bootParams.get("account") === "1" && PlanoAuth.getToken()) {
      const receiptId = bootParams.get("receipt_id");
      await openAccountModal();
      if (receiptId) {
        try {
          await downloadBillingReceipt(receiptId);
          showToast("Comprobante descargado");
        } catch {
          showToast("Abre Mi cuenta para descargar tu comprobante");
        }
      }
      const url = new URL(window.location.href);
      url.searchParams.delete("account");
      url.searchParams.delete("receipt_id");
      window.history.replaceState({}, "", url.pathname + url.search);
    }
    if (new URLSearchParams(window.location.search).get("checkout_canceled") === "1") {
      showToast("Pago cancelado. Puedes intentarlo de nuevo cuando quieras.");
      const url = new URL(window.location.href);
      url.searchParams.delete("checkout_canceled");
      window.history.replaceState({}, "", url.pathname + url.search);
    }
  } finally {
    window.clearTimeout(bootGuard);
    loader?.hide();
  }
}

boot();

window.addEventListener("plano:pageshow-restore", () => {
  if (document.querySelector(".app-shell")) refreshAfterPageRestore();
});

