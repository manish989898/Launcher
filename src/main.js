import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize, LogicalPosition } from "@tauri-apps/api/dpi";
import { listen } from "@tauri-apps/api/event";

const appWindow = getCurrentWindow();

// ============================================================
// State
// ============================================================

let currentView    = "loading";
let isUnlocked     = false;
let editingId      = null;
let selectedIndex  = -1;
let resultItems    = [];   // [{id, ...}] for password/clipboard; [{id,content}] for calc
let activeTab      = null;
let pluginStates   = {};   // { pluginId: boolean }
let activePlugin   = null; // "password" | "calc" | "clipboard" | null
let calcDebounce   = null;
let clipDebounce   = null;
let searchDebounce = null;

const $ = (id) => document.getElementById(id);

const views = {
  setup:  $("setup-view"),
  unlock: $("unlock-view"),
  search: $("search-view"),
};

// ============================================================
// Plugin States
// ============================================================

async function loadPluginStates() {
  try {
    const states = await invoke("get_plugin_states");
    pluginStates = {};
    states.forEach((p) => { pluginStates[p.id] = p.enabled; });
  } catch (e) {
    console.error("Failed to load plugin states:", e);
  }
}

function isPluginEnabled(id) {
  return pluginStates[id] !== false;
}

// ============================================================
// Init
// ============================================================

async function init() {
  await loadPluginStates();

  try {
    const firstRun       = await invoke("is_first_run");
    const securityOn     = await invoke("get_security_enabled");

    if (firstRun) {
      // Always show setup on first run regardless of security setting
      showView("setup");
    } else if (!securityOn) {
      // Security disabled — skip unlock, go straight in
      isUnlocked = true;
      showView("search");
    } else {
      showView("unlock");
    }
  } catch (e) {
    console.error("Init error:", e);
    showView("setup");
  }

  setupEventListeners();
  resizeLoop();
}

// ============================================================
// View Management
// ============================================================

function showView(name) {
  Object.values(views).forEach((v) => (v.style.display = "none"));
  if (views[name]) views[name].style.display = "block";
  currentView = name;

  if (name === "search") {
    hideResults();
    hidePasswordForm();
    hidePluginTabs();
    showPluginHints();
    setTimeout(() => {
      $("search-input").value = "";
      $("search-input").focus();
    }, 50);
  }
  resizeLoop();
}

// ============================================================
// Window Resize
// ============================================================

const WIN_WIDTH  = 680;
const WIN_Y_RATIO = 0.22;
let lastHeight   = 0;

function getFixedContentHeight() {
  let h = 0;
  const searchBar = document.querySelector(".search-bar");
  const hints     = $("plugin-hints");
  const tabs      = $("plugin-tabs");
  if (searchBar) h += searchBar.offsetHeight;
  if (hints && hints.style.display !== "none") h += hints.offsetHeight;
  if (tabs  && tabs.style.display  !== "none") h += tabs.offsetHeight;
  return h;
}

async function resizeWindow() {
  await new Promise((r) => setTimeout(r, 20));

  const screenH  = window.screen.availHeight || 900;
  const screenW  = window.screen.availWidth  || 1440;
  const winY     = Math.floor(screenH * WIN_Y_RATIO);
  const maxHeight = screenH - winY - 24;

  const resultsList = $("results-list");
  const pwForm      = $("password-form");

  const prevResultsMax = resultsList.style.maxHeight;
  const prevFormMax    = pwForm.style.maxHeight;
  resultsList.style.maxHeight = "none";
  pwForm.style.maxHeight      = "none";

  await new Promise((r) => requestAnimationFrame(r));

  const naturalH = $("app").scrollHeight + 4;
  const height   = Math.min(Math.max(naturalH, 56), maxHeight);

  if (naturalH > maxHeight) {
    const fixedH     = getFixedContentHeight();
    const scrollAvail = Math.max(80, maxHeight - fixedH);
    resultsList.style.maxHeight = resultsList.style.display !== "none" ? scrollAvail + "px" : "none";
    pwForm.style.maxHeight      = pwForm.style.display      !== "none" ? scrollAvail + "px" : "none";
  } else {
    resultsList.style.maxHeight = prevResultsMax;
    pwForm.style.maxHeight      = prevFormMax;
  }

  if (height === lastHeight) return;
  lastHeight = height;

  const x = Math.floor((screenW - WIN_WIDTH) / 2);
  try {
    await appWindow.setSize(new LogicalSize(WIN_WIDTH, height));
    await appWindow.setPosition(new LogicalPosition(x, winY));
  } catch (_) {}
}

function resizeLoop() {
  lastHeight = 0;
  resizeWindow();
  setTimeout(resizeWindow, 100);
  setTimeout(resizeWindow, 250);
  setTimeout(resizeWindow, 500);
}

// ============================================================
// Plugin Tabs (password plugin only)
// ============================================================

function showPluginTabs() { $("plugin-tabs").style.display = "flex"; }
function hidePluginTabs()  { $("plugin-tabs").style.display = "none"; clearActiveTab(); }

function clearActiveTab() {
  activeTab = null;
  document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
}

function setActiveTab(tab) {
  activeTab = tab;
  document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
  const el = $("tab-" + tab);
  if (el) el.classList.add("active");
}

function switchTab(tab) {
  if (activeTab === tab) {
    clearActiveTab();
    hidePasswordForm();
    searchPasswords(getPasswordQuery());
    $("search-input").focus();
    return;
  }
  setActiveTab(tab);
  if (tab === "create") {
    hideResults();
    showPasswordForm(null, "create");
  } else if (tab === "update") {
    hideResults();
    showPasswordForm(null, "update");
  }
}

// ============================================================
// Plugin Activation Helpers
// ============================================================

function activatePlugin(pluginId, label) {
  activePlugin = pluginId;
  const badge = $("active-plugin-badge");
  badge.textContent = label;
  badge.style.display = "block";
  hidePluginHints();
}

function deactivateAllPlugins() {
  activePlugin = null;
  $("active-plugin-badge").style.display = "none";
  hideResults();
  hidePasswordForm();
  hidePluginTabs();
}

// ============================================================
// Plugin Hints
// ============================================================

const PLUGIN_HINTS = [
  { id: "password",  keyword: "password", text: "Search & manage passwords" },
  { id: "calc",      keyword: "calc",     text: "Evaluate math expressions" },
  { id: "clipboard", keyword: "clip",     text: "Browse clipboard history"  },
];

function showPluginHints() {
  const hints = $("plugin-hints");
  hints.innerHTML = PLUGIN_HINTS
    .filter((h) => isPluginEnabled(h.id))
    .map((h) => `
      <div class="hint-row">
        <span class="hint-badge">${h.keyword}</span>
        <span class="hint-text">${h.text}</span>
        <span class="hint-shortcut">Type <b>${h.keyword}</b> to activate</span>
      </div>`)
    .join("");

  const hasHints = hints.innerHTML.trim() !== "";
  hints.style.display = hasHints ? "block" : "none";
  resizeWindow();
}

function hidePluginHints() {
  $("plugin-hints").style.display = "none";
}

// ============================================================
// Input parsing helpers
// ============================================================

function getPasswordQuery() {
  const v = $("search-input").value;
  if (v.startsWith("password ")) return v.substring(9).trim();
  return "";
}

function getCalcQuery() {
  const v = $("search-input").value;
  if (v.startsWith("calc ")) return v.substring(5).trim();
  return "";
}

function getClipQuery() {
  const v = $("search-input").value;
  if (v.startsWith("clip ")) return v.substring(5).trim();
  return "";
}

// ============================================================
// Setup View
// ============================================================

function setupSetupView() {
  $("setup-btn").addEventListener("click", async () => {
    const password = $("setup-password").value;
    const confirm  = $("setup-confirm").value;
    const errorEl  = $("setup-error");

    errorEl.style.display = "none";
    if (password.length < 8) {
      errorEl.textContent = "Password must be at least 8 characters";
      errorEl.style.display = "block";
      return;
    }
    if (password !== confirm) {
      errorEl.textContent = "Passwords do not match";
      errorEl.style.display = "block";
      return;
    }

    $("setup-btn").textContent = "Setting up...";
    $("setup-btn").disabled    = true;
    try {
      await invoke("set_master_password", { password });
      isUnlocked = true;
      showView("search");
    } catch (e) {
      errorEl.textContent = String(e);
      errorEl.style.display = "block";
    } finally {
      $("setup-btn").textContent = "Set Password";
      $("setup-btn").disabled    = false;
    }
  });

  $("setup-confirm").addEventListener("keydown", (e) => { if (e.key === "Enter") $("setup-btn").click(); });
  $("setup-password").addEventListener("keydown", (e) => { if (e.key === "Enter") $("setup-confirm").focus(); });
}

// ============================================================
// Unlock View
// ============================================================

function setupUnlockView() {
  $("unlock-btn").addEventListener("click", async () => {
    const password = $("unlock-password").value;
    const errorEl  = $("unlock-error");

    errorEl.style.display = "none";
    if (!password) {
      errorEl.textContent = "Please enter your master password";
      errorEl.style.display = "block";
      return;
    }

    $("unlock-btn").textContent = "Unlocking...";
    $("unlock-btn").disabled    = true;
    try {
      const valid = await invoke("verify_master_password", { password });
      if (valid) {
        isUnlocked = true;
        showView("search");
      } else {
        errorEl.textContent = "Invalid master password";
        errorEl.style.display = "block";
        $("unlock-password").select();
      }
    } catch (e) {
      errorEl.textContent = String(e);
      errorEl.style.display = "block";
    } finally {
      $("unlock-btn").textContent = "Unlock";
      $("unlock-btn").disabled    = false;
    }
  });

  $("unlock-password").addEventListener("keydown", (e) => { if (e.key === "Enter") $("unlock-btn").click(); });
}

// ============================================================
// Search / Dispatch
// ============================================================

function setupSearchView() {
  const searchInput = $("search-input");

  searchInput.addEventListener("input", () => {
    clearTimeout(searchDebounce);
    clearTimeout(calcDebounce);
    clearTimeout(clipDebounce);

    const value = searchInput.value;

    // ---- PASSWORD ----
    if (value === "password" || value.startsWith("password ") || value.startsWith("password,")) {
      if (!isPluginEnabled("password")) {
        deactivateAllPlugins();
        showPluginHints();
        resizeWindow();
        return;
      }

      activatePlugin("password", "password");
      showPluginTabs();

      if (value.startsWith("password,")) {
        switchTab("create");
        return;
      }

      if (!activeTab) {
        hidePasswordForm();
        const query = getPasswordQuery();
        searchDebounce = setTimeout(() => searchPasswords(query), 150);
      } else if (activeTab === "update") {
        const query = getPasswordQuery();
        if (query) {
          searchDebounce = setTimeout(async () => {
            const results = await invoke("search_passwords", { query });
            const match = results.find((r) => r.name.toLowerCase() === query.toLowerCase());
            if (match) {
              editingId = match.id;
              const detail = await invoke("get_password", { id: match.id });
              $("pw-name").value     = detail.name     || "";
              $("pw-username").value = detail.username || "";
              $("pw-password").value = detail.password;
            } else {
              $("pw-name").value = $("pw-username").value = $("pw-password").value = "";
            }
          }, 300);
        }
      }
      return;
    }

    // ---- CALCULATOR ----
    if (value === "calc" || value.startsWith("calc ")) {
      if (!isPluginEnabled("calc")) {
        deactivateAllPlugins();
        showPluginHints();
        resizeWindow();
        return;
      }

      activatePlugin("calc", "calc");
      hidePluginTabs();
      hidePasswordForm();

      const expr = getCalcQuery();
      if (!expr) {
        showCalcPlaceholder();
        return;
      }

      calcDebounce = setTimeout(() => evaluateCalc(expr), 100);
      return;
    }

    // ---- CLIPBOARD ----
    if (value === "clip" || value.startsWith("clip ")) {
      if (!isPluginEnabled("clipboard")) {
        deactivateAllPlugins();
        showPluginHints();
        resizeWindow();
        return;
      }

      activatePlugin("clipboard", "clip");
      hidePluginTabs();
      hidePasswordForm();

      const query = getClipQuery();
      clipDebounce = setTimeout(() => searchClipboard(query), 100);
      return;
    }

    // ---- NO PLUGIN ACTIVE ----
    deactivateAllPlugins();

    const shouldShowHints =
      value.trim() === "" ||
      PLUGIN_HINTS.some((h) => h.keyword.startsWith(value.trim().toLowerCase()));

    if (shouldShowHints) {
      showPluginHints();
    } else {
      hidePluginHints();
    }
    resizeWindow();
  });

  // Keyboard navigation
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      navigateResults(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      navigateResults(-1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      handleEnter();
    }
  });

  // Password tab buttons
  $("tab-create").addEventListener("click", () => switchTab("create"));
  $("tab-update").addEventListener("click", () => switchTab("update"));
}

function handleEnter() {
  if (activePlugin === "calc") {
    // Copy the result
    const resultItem = resultItems[0];
    if (resultItem && resultItem.result && !resultItem.isError) {
      copyText(resultItem.result);
      showToast("Copied: " + resultItem.result);
    }
    return;
  }

  if (activePlugin === "clipboard" && selectedIndex >= 0 && resultItems[selectedIndex]) {
    copyClipboardEntry(resultItems[selectedIndex]);
    return;
  }

  if (activePlugin === "password" && selectedIndex >= 0 && resultItems[selectedIndex]) {
    const item = resultItems[selectedIndex];
    if (activeTab === "update") {
      editPasswordById(item.id);
    } else {
      copyPasswordById(item.id);
    }
  }
}

function navigateResults(dir) {
  const items = document.querySelectorAll(".result-item");
  if (items.length === 0) return;
  items.forEach((item) => item.classList.remove("selected"));
  selectedIndex = Math.max(0, Math.min(selectedIndex + dir, items.length - 1));
  items[selectedIndex].classList.add("selected");
  items[selectedIndex].scrollIntoView({ block: "nearest" });
}

// ============================================================
// Password Plugin
// ============================================================

async function searchPasswords(query) {
  try {
    const results = await invoke("search_passwords", { query });
    resultItems = results;
    showPasswordResults(results);
  } catch (e) {
    console.error("Search error:", e);
  }
}

function showPasswordResults(results) {
  const list = $("results-list");
  selectedIndex = -1;

  if (results.length === 0) {
    list.innerHTML = `<div class="empty-state">No passwords found. Click <strong>Create</strong> to add one.</div>`;
    list.style.display = "block";
    resizeLoop();
    return;
  }

  list.innerHTML = results.map((r) => `
    <div class="result-item" data-id="${r.id}">
      <div class="result-icon">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/>
        </svg>
      </div>
      <div class="result-info">
        <div class="result-name">${escapeHtml(r.name)}</div>
        <div class="result-detail">${escapeHtml(r.username || "")}${r.url ? " · " + escapeHtml(r.url) : ""}</div>
      </div>
      <div class="result-actions">
        <button class="btn-icon" title="Copy password" onclick="event.stopPropagation(); window.__copyPw('${r.id}')">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
        </button>
        <button class="btn-icon" title="Edit" onclick="event.stopPropagation(); window.__editPw('${r.id}')">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
        </button>
        <button class="btn-icon btn-danger" title="Delete" onclick="event.stopPropagation(); window.__deletePw('${r.id}', '${escapeHtml(r.name)}')">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
        </button>
      </div>
    </div>`).join("");

  list.style.display = "block";
  list.querySelectorAll(".result-item").forEach((item) => {
    item.addEventListener("click", () => copyPasswordById(item.dataset.id));
  });
  resizeLoop();
}

// ---- Password Form ----
let formMode = "create";

async function showPasswordForm(existingId, mode) {
  editingId = existingId;
  formMode  = mode || "create";
  const saveBtn = $("pw-save");

  if (existingId) {
    try {
      const detail = await invoke("get_password", { id: existingId });
      $("pw-id").value       = detail.id;
      $("pw-name").value     = detail.name     || "";
      $("pw-username").value = detail.username || "";
      $("pw-password").value = detail.password;
    } catch (e) {
      showToast("Error loading password: " + e, true);
      return;
    }
  } else {
    $("pw-id").value = $("pw-name").value = $("pw-username").value = $("pw-password").value = "";
  }

  saveBtn.textContent = formMode === "delete" ? "Delete" : formMode === "update" ? "Update" : "Save";
  saveBtn.className   = formMode === "delete" ? "btn-delete-confirm" : "btn-primary";

  $("password-form").style.display = "flex";
  $("pw-name").focus();
  resizeLoop();
}

function hidePasswordForm() {
  $("password-form").style.display = "none";
  editingId = null;
}

function setupPasswordForm() {
  $("pw-generate").addEventListener("click", async () => {
    try {
      const password = await invoke("generate_password", { length: 20 });
      $("pw-password").value = password;
      $("pw-password").type  = "text";
      showToast("Password generated");
    } catch (e) {
      showToast("Error: " + e, true);
    }
  });

  $("pw-toggle-vis").addEventListener("click", () => {
    const input = $("pw-password");
    input.type  = input.type === "password" ? "text" : "password";
  });

  $("pw-cancel").addEventListener("click", () => {
    hidePasswordForm();
    clearActiveTab();
    searchPasswords(getPasswordQuery());
    $("search-input").focus();
  });

  $("pw-save").addEventListener("click", async () => {
    const name     = $("pw-name").value.trim();
    const url      = "";
    const username = $("pw-username").value.trim();
    const password = $("pw-password").value;

    if (!name) { showToast("Name is required", true); $("pw-name").focus(); return; }

    try {
      if (formMode === "delete") {
        const results = await invoke("search_passwords", { query: name });
        const match = results.find((r) => r.name.toLowerCase() === name.toLowerCase());
        if (!match) { showToast("No password found with name: " + name, true); return; }
        await invoke("delete_password", { id: match.id });
        showToast("Password deleted");
      } else if (formMode === "update") {
        const results = await invoke("search_passwords", { query: name });
        const match = results.find((r) => r.name.toLowerCase() === name.toLowerCase());
        if (!match) { showToast("No password found with name: " + name, true); return; }
        if (!password) { showToast("Password is required", true); $("pw-password").focus(); return; }
        await invoke("update_password", { id: match.id, name: match.name, url, username, password });
        showToast("Password updated");
      } else {
        if (!password) { showToast("Password is required", true); $("pw-password").focus(); return; }
        await invoke("create_password", { name, url, username, password });
        showToast("Password saved");
      }

      hidePasswordForm();
      clearActiveTab();
      $("search-input").value = "password ";
      $("search-input").focus();
      searchPasswords("");
    } catch (e) {
      showToast("Error: " + e, true);
    }
  });
}

// ---- Password Actions ----
async function copyPasswordById(id) {
  try {
    const detail = await invoke("get_password", { id });
    await navigator.clipboard.writeText(detail.password);
    showToast("Password copied to clipboard");
  } catch (e) {
    showToast("Error: " + e, true);
  }
}

async function editPasswordById(id) {
  hideResults();
  setActiveTab("update");
  await showPasswordForm(id);
}

async function deletePasswordById(id, name) {
  if (!confirm(`Delete password "${name}"?`)) return;
  try {
    await invoke("delete_password", { id });
    showToast("Password deleted");
    searchPasswords(getPasswordQuery());
  } catch (e) {
    showToast("Error: " + e, true);
  }
}

window.__copyPw   = copyPasswordById;
window.__editPw   = editPasswordById;
window.__deletePw = deletePasswordById;

// ============================================================
// Calculator Plugin
// ============================================================

function showCalcPlaceholder() {
  const list = $("results-list");
  list.innerHTML = `
    <div class="result-item calc-item">
      <div class="result-icon">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <rect x="4" y="2" width="16" height="20" rx="2"/>
          <line x1="8" y1="6" x2="16" y2="6"/>
          <line x1="8" y1="10" x2="10" y2="10"/><line x1="14" y1="10" x2="16" y2="10"/>
          <line x1="8" y1="14" x2="10" y2="14"/><line x1="14" y1="14" x2="16" y2="14"/>
          <line x1="8" y1="18" x2="16" y2="18"/>
        </svg>
      </div>
      <div class="result-info">
        <div class="result-name" style="color:var(--text-muted)">Type an expression…</div>
        <div class="result-detail calc-expression">e.g. calc 2+2 · sqrt(16) · 10% of 250</div>
      </div>
    </div>`;
  list.style.display = "block";
  resultItems = [];
  resizeLoop();
}

async function evaluateCalc(expr) {
  const list = $("results-list");
  selectedIndex = -1;

  try {
    const result = await invoke("evaluate_expression", { expr });
    resultItems = [{ id: "calc-result", expr, result, isError: false }];

    list.innerHTML = `
      <div class="result-item calc-item" id="calc-result-item">
        <div class="result-icon">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="4" y="2" width="16" height="20" rx="2"/>
            <line x1="8" y1="6" x2="16" y2="6"/>
            <line x1="8" y1="10" x2="10" y2="10"/><line x1="14" y1="10" x2="16" y2="10"/>
            <line x1="8" y1="14" x2="10" y2="14"/><line x1="14" y1="14" x2="16" y2="14"/>
            <line x1="8" y1="18" x2="16" y2="18"/>
          </svg>
        </div>
        <div class="result-info">
          <div class="result-name calc-expression">${escapeHtml(expr)}</div>
          <div class="result-detail" style="color:var(--text-muted);font-size:11px">Press Enter or click to copy</div>
        </div>
        <span class="calc-result-badge">= ${escapeHtml(result)}</span>
      </div>`;

    list.style.display = "block";

    $("calc-result-item").addEventListener("click", () => {
      copyText(result);
      showToast("Copied: " + result);
    });
  } catch (e) {
    resultItems = [{ id: "calc-result", expr, result: null, isError: true }];
    list.innerHTML = `
      <div class="result-item calc-error">
        <div class="result-icon">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="10"/>
            <line x1="12" y1="8" x2="12" y2="12"/>
            <line x1="12" y1="16" x2="12.01" y2="16"/>
          </svg>
        </div>
        <div class="result-info">
          <div class="result-name" style="color:var(--text-muted)">${escapeHtml(expr)}</div>
          <div class="result-detail" style="color:var(--danger);font-size:12px">${escapeHtml(String(e))}</div>
        </div>
      </div>`;
    list.style.display = "block";
  }

  resizeLoop();
}

// ============================================================
// Clipboard Plugin
// ============================================================

async function searchClipboard(query) {
  const list = $("results-list");
  selectedIndex = -1;

  try {
    const entries = await invoke("get_clipboard_history", { query, ignorePasswords: false });
    resultItems = entries;

    if (entries.length === 0) {
      list.innerHTML = `<div class="empty-state">${query ? "No matching clipboard entries." : "Clipboard history is empty."}</div>`;
      list.style.display = "block";
      resizeLoop();
      return;
    }

    list.innerHTML = entries.map((e, i) => `
      <div class="result-item clip-item" data-index="${i}">
        <div class="result-icon">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>
            <rect x="8" y="2" width="8" height="4" rx="1" ry="1"/>
          </svg>
        </div>
        <div class="result-info" style="min-width:0">
          <div class="result-name clip-preview">${escapeHtml(e.preview)}</div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-shrink:0">
          <span class="clip-kind-badge ${e.kind}">${e.kind}</span>
          <span class="clip-time">${relativeTime(e.timestamp)}</span>
        </div>
      </div>`).join("");

    list.style.display = "block";
    list.querySelectorAll(".result-item").forEach((item) => {
      item.addEventListener("click", () => {
        const idx = parseInt(item.dataset.index, 10);
        if (entries[idx]) copyClipboardEntry(entries[idx]);
      });
    });
  } catch (e) {
    list.innerHTML = `<div class="empty-state" style="color:var(--danger)">Error: ${escapeHtml(String(e))}</div>`;
    list.style.display = "block";
  }

  resizeLoop();
}

async function copyClipboardEntry(entry) {
  try {
    await invoke("write_to_clipboard", { text: entry.content });
    showToast("Copied to clipboard");
  } catch (_) {
    // Fallback to browser API
    try {
      await navigator.clipboard.writeText(entry.content);
      showToast("Copied to clipboard");
    } catch (e) {
      showToast("Failed to copy: " + e, true);
    }
  }
}

function relativeTime(timestampMs) {
  const diffMs  = Date.now() - timestampMs;
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60)  return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60)  return `${diffMin}m ago`;
  const diffHr  = Math.floor(diffMin / 60);
  if (diffHr  < 24)  return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

// ============================================================
// Shared Result Helpers
// ============================================================

function hideResults() {
  $("results-list").style.display = "none";
  $("results-list").innerHTML = "";
  selectedIndex = -1;
  resultItems   = [];
}

// ============================================================
// Clipboard utility
// ============================================================

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (_) {
    await invoke("write_to_clipboard", { text }).catch(() => {});
  }
}

// ============================================================
// Toast
// ============================================================

let toastTimeout = null;

function showToast(message, isError = false) {
  const toast = $("toast");
  toast.textContent = message;
  toast.style.background = isError ? "#5c1a1a" : "#323232";
  toast.style.display = "block";
  clearTimeout(toastTimeout);
  requestAnimationFrame(() => toast.classList.add("show"));
  toastTimeout = setTimeout(() => {
    toast.classList.remove("show");
    setTimeout(() => { toast.style.display = "none"; }, 250);
  }, 2000);
}

// ============================================================
// Utility
// ============================================================

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

// ============================================================
// Global Events
// ============================================================

function setupEventListeners() {
  setupSetupView();
  setupUnlockView();
  setupSearchView();
  setupPasswordForm();

  // Escape key
  document.addEventListener("keydown", async (e) => {
    if (e.key === "Escape") {
      if ($("password-form").style.display !== "none") {
        hidePasswordForm();
        clearActiveTab();
        searchPasswords(getPasswordQuery());
        $("search-input").focus();
        resizeWindow();
      } else {
        try { await appWindow.hide(); } catch (_) {}
      }
    }
  });

  // Window shown — reset UI
  appWindow.listen("window-shown", async () => {
    if (isUnlocked) {
      $("search-input").value = "";
      $("search-input").focus();
      hideResults();
      hidePasswordForm();
      hidePluginTabs();
      deactivateAllPlugins();
      showPluginHints();
      currentView = "search";
    } else {
      // Re-check security each time window opens — setting may have changed
      try {
        const securityOn = await invoke("get_security_enabled");
        if (!securityOn) {
          isUnlocked = true;
          showView("search");
        } else if (currentView !== "setup") {
          showView("unlock");
          $("unlock-password").value = "";
          $("unlock-password").focus();
          $("unlock-error").style.display = "none";
        }
      } catch (_) {
        if (currentView === "unlock") {
          $("unlock-password").value = "";
          $("unlock-password").focus();
        }
      }
    }
    resizeLoop();
  });

  // Hide on blur (click outside)
  listen("tauri://blur", () => {
    appWindow.hide().catch(() => {});
  });

  // Security toggled from settings
  appWindow.listen("security-changed", async (event) => {
    const securityOn = !!event.payload;
    if (!securityOn) {
      // Security just disabled — go straight to search if not already there
      isUnlocked = true;
      if (currentView !== "search") showView("search");
    } else {
      // Security just re-enabled — lock the app, require unlock next open
      isUnlocked = false;
      // Don't immediately kick out of current session, just mark locked
      // so next time the window is shown it will prompt for password
    }
  });

  // Plugin states changed (from settings window)
  appWindow.listen("plugin-states-changed", async () => {
    await loadPluginStates();
    const input = $("search-input").value;

    // Deactivate if currently active plugin was just disabled
    if (activePlugin && !isPluginEnabled(activePlugin)) {
      deactivateAllPlugins();
      $("search-input").value = "";
    }

    // Refresh hints if on idle screen
    if (!activePlugin) showPluginHints();
  });

}

// ============================================================
// Boot
// ============================================================

document.addEventListener("DOMContentLoaded", init);

// Open devtools with F12 or Ctrl+Shift+I
document.addEventListener("keydown", (e) => {
  if (e.key === "F12" || (e.ctrlKey && e.shiftKey && e.key === "I")) {
    invoke("open_devtools").catch(() => {});
  }
});
