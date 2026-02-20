import { invoke } from "@tauri-apps/api/core";

const $ = (id) => document.getElementById(id);

// ---- Navigation ----
document.querySelectorAll(".nav-item").forEach((btn) => {
  btn.addEventListener("click", () => {
    const page = btn.dataset.page;
    document.querySelectorAll(".nav-item").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".page").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    $("page-" + page).classList.add("active");
  });
});

// ---- Toast ----
let toastTimeout = null;
function showToast(message, isError = false) {
  const toast = $("toast");
  toast.textContent = message;
  toast.style.background = isError ? "#5c1a1a" : "#323232";
  clearTimeout(toastTimeout);
  toast.classList.add("show");
  toastTimeout = setTimeout(() => toast.classList.remove("show"), 2500);
}

// ---- Autostart ----
async function loadAutostartState() {
  try {
    const enabled = await invoke("get_autostart_status");
    $("toggle-autostart").checked = enabled;
  } catch (e) {
    console.error("Failed to load autostart:", e);
  }
}

$("toggle-autostart").addEventListener("change", async (e) => {
  try {
    await invoke("set_autostart_enabled", { enabled: e.target.checked });
    showToast(e.target.checked ? "Launch at startup enabled" : "Launch at startup disabled");
  } catch (err) {
    showToast("Failed to update autostart: " + err, true);
    e.target.checked = !e.target.checked;
  }
});

// ---- App Security ----
async function loadSecurityState() {
  try {
    const enabled = await invoke("get_security_enabled");
    $("toggle-security").checked = enabled;
    updateSecurityUI(enabled);
  } catch (e) {
    console.error("Failed to load security state:", e);
  }
}

function updateSecurityUI(enabled) {
  const warning   = $("security-warning");
  const changePwCard = $("change-pw-card");
  if (warning)      warning.style.display      = enabled ? "none" : "block";
  if (changePwCard) changePwCard.style.opacity = enabled ? "1"    : "0.45";
}

$("toggle-security").addEventListener("change", async (e) => {
  const enabling = e.target.checked;

  // Turning OFF: confirm the user understands the risk
  if (!enabling) {
    const ok = confirm(
      "Disable master password protection?\n\n" +
      "Anyone with access to this device will be able to open the vault without a password."
    );
    if (!ok) {
      e.target.checked = true;  // revert
      return;
    }
  }

  try {
    await invoke("set_security_enabled", { enabled: enabling });
    updateSecurityUI(enabling);
    showToast(enabling ? "Master password required" : "Master password disabled");
  } catch (err) {
    showToast("Failed: " + err, true);
    e.target.checked = !enabling;  // revert
  }
});

// ---- Change Master Password ----
$("btn-change-password").addEventListener("click", async () => {
  const current = $("current-password").value;
  const newPw   = $("new-password").value;
  const confirm = $("confirm-password").value;
  const errEl   = $("pw-change-error");
  const okEl    = $("pw-change-success");

  errEl.style.display = "none";
  okEl.style.display  = "none";

  if (!current) { errEl.textContent = "Enter your current password"; errEl.style.display = "block"; return; }
  if (newPw.length < 8) { errEl.textContent = "New password must be at least 8 characters"; errEl.style.display = "block"; return; }
  if (newPw !== confirm) { errEl.textContent = "New passwords do not match"; errEl.style.display = "block"; return; }

  const btn = $("btn-change-password");
  btn.disabled = true;
  btn.textContent = "Updating...";
  try {
    await invoke("change_master_password", { currentPassword: current, newPassword: newPw });
    okEl.textContent = "Master password updated successfully";
    okEl.style.display = "block";
    $("current-password").value = "";
    $("new-password").value = "";
    $("confirm-password").value = "";
  } catch (e) {
    errEl.textContent = String(e);
    errEl.style.display = "block";
  } finally {
    btn.disabled = false;
    btn.textContent = "Update Password";
  }
});

// ---- Delete All Passwords ----
$("btn-delete-all").addEventListener("click", async () => {
  if (!confirm("Are you sure you want to delete ALL saved passwords?\n\nThis action cannot be undone.")) return;
  if (!confirm("This will permanently erase your entire vault. Continue?")) return;
  try {
    await invoke("delete_all_passwords");
    showToast("All passwords deleted");
  } catch (e) {
    showToast("Error: " + e, true);
  }
});

// ---- About: Data Path ----
async function loadDataPath() {
  try {
    const path = await invoke("get_data_path");
    const el = $("data-path");
    el.textContent = path;
    el.addEventListener("click", () => invoke("open_data_folder").catch(() => {}));
  } catch (e) {
    $("data-path").textContent = "Unavailable";
  }
}

// ============================================================
// DB Config HTML (Password Plugin)
// ============================================================

function buildDbConfigHtml(pluginId) {
  if (pluginId !== "password") return "";
  return `
    <div class="db-config" id="db-config-${pluginId}">
      <div class="db-config-title">Database Backend</div>

      <div class="backend-options" id="backend-options-${pluginId}">
        <label class="backend-option" id="opt-sqlite-${pluginId}">
          <input type="radio" name="backend-${pluginId}" value="sqlite" />
          <div class="backend-option-icon">🗄️</div>
          <div class="backend-option-text">
            <div class="backend-option-name">SQLite</div>
            <div class="backend-option-desc">Local file-based database</div>
          </div>
        </label>
        <label class="backend-option" id="opt-mongodb-${pluginId}">
          <input type="radio" name="backend-${pluginId}" value="mongodb" />
          <div class="backend-option-icon">🍃</div>
          <div class="backend-option-text">
            <div class="backend-option-name">MongoDB</div>
            <div class="backend-option-desc">Local or remote MongoDB</div>
          </div>
        </label>
      </div>

      <div class="mongo-fields" id="mongo-fields-${pluginId}">
        <div>
          <div class="input-label">Connection URL</div>
          <div style="display:flex;gap:8px;margin-top:6px">
            <input type="text" id="mongo-url-${pluginId}" class="input-field"
              placeholder="mongodb://localhost:27017" autocomplete="off" />
          </div>
        </div>
        <div>
          <div class="input-label">Database Name</div>
          <input type="text" id="mongo-db-${pluginId}" class="input-field"
            placeholder="passcode" style="margin-top:6px" autocomplete="off" />
        </div>
        <div id="mongo-status-${pluginId}" class="mongo-status"></div>
      </div>

      <div class="config-actions">
        <button class="btn btn-secondary" id="btn-test-mongo-${pluginId}" style="display:none">Test Connection</button>
        <button class="btn btn-primary"   id="btn-save-db-${pluginId}">Apply</button>
      </div>
    </div>

    <!-- Migration prompt — shown after backend switch if source has passwords -->
    <div class="migration-prompt" id="migration-prompt-${pluginId}">
      <div class="migration-info">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
        </svg>
        Found <strong id="migrate-count-${pluginId}">0</strong> passwords in&nbsp;
        <strong id="migrate-from-label-${pluginId}"></strong>.&nbsp;
        Copy them to&nbsp;<strong id="migrate-to-label-${pluginId}"></strong>?
      </div>
      <div class="migration-actions">
        <button class="btn btn-primary btn-sm"   id="btn-migrate-${pluginId}">Migrate Now</button>
        <button class="btn btn-secondary btn-sm" id="btn-skip-migrate-${pluginId}">Skip</button>
      </div>
      <div class="migration-result" id="migration-result-${pluginId}"></div>
    </div>`;
}

// ============================================================
// Clipboard Config HTML
// ============================================================

function buildClipConfigHtml(pluginId) {
  if (pluginId !== "clipboard") return "";
  return `
    <div class="clip-config" id="clip-config-${pluginId}">
      <div class="clip-config-title">Clipboard Settings</div>

      <div class="clip-setting-row">
        <div>
          <div class="clip-setting-label">Max history size</div>
          <div class="clip-setting-desc">Maximum number of entries to keep</div>
        </div>
        <input type="number" class="clip-number-input" id="clip-max-${pluginId}"
          min="10" max="200" value="50" />
      </div>

      <div class="clip-setting-row">
        <div>
          <div class="clip-setting-label">Ignore passwords</div>
          <div class="clip-setting-desc">Skip entries that look like generated passwords</div>
        </div>
        <label class="toggle">
          <input type="checkbox" id="clip-ignore-pw-${pluginId}" />
          <div class="toggle-track"></div>
          <div class="toggle-thumb"></div>
        </label>
      </div>

      <div class="config-actions">
        <button class="btn btn-secondary" id="btn-clear-clip-${pluginId}">Clear History</button>
        <button class="btn btn-primary"   id="btn-save-clip-${pluginId}">Save</button>
      </div>
    </div>`;
}

// ============================================================
// Plugin Metadata
// ============================================================

const PLUGIN_META = {
  password: {
    keyword:     "password",
    description: "Search, create, update and delete saved passwords",
    version:     "1.0.0",
    author:      "Built-in",
    icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/>
    </svg>`,
  },
  calc: {
    keyword:     "calc",
    description: "Evaluate math expressions instantly — calc 2+2, sqrt(16), etc.",
    version:     "1.0.0",
    author:      "Built-in",
    icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <rect x="4" y="2" width="16" height="20" rx="2"/><line x1="8" y1="6" x2="16" y2="6"/>
      <line x1="8" y1="10" x2="10" y2="10"/><line x1="14" y1="10" x2="16" y2="10"/>
      <line x1="8" y1="14" x2="10" y2="14"/><line x1="14" y1="14" x2="16" y2="14"/>
      <line x1="8" y1="18" x2="16" y2="18"/>
    </svg>`,
  },
  clipboard: {
    keyword:     "clip",
    description: "Browse and re-paste recent clipboard entries",
    version:     "1.0.0",
    author:      "Built-in",
    icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>
      <rect x="8" y="2" width="8" height="4" rx="1" ry="1"/>
    </svg>`,
  },
};

// ============================================================
// DB Config — init + wiring
// ============================================================

async function initDbConfig(pluginId) {
  if (pluginId !== "password") return;

  let previousBackend = "sqlite";

  try {
    const cfg = await invoke("get_password_plugin_config");
    previousBackend = cfg.backend;

    document.querySelectorAll(`input[name="backend-${pluginId}"]`)
      .forEach((r) => { r.checked = r.value === cfg.backend; });
    updateBackendUI(pluginId, cfg.backend);

    const urlEl = $(`mongo-url-${pluginId}`);
    const dbEl  = $(`mongo-db-${pluginId}`);
    if (urlEl) urlEl.value = cfg.mongo_url;
    if (dbEl)  dbEl.value  = cfg.mongo_db;
  } catch (e) {
    console.error("Failed to load DB config:", e);
  }

  // Configure toggle button
  const configBtn   = $(`btn-config-${pluginId}`);
  const configPanel = $(`db-config-${pluginId}`);
  if (configBtn && configPanel) {
    configBtn.addEventListener("click", () => {
      configPanel.classList.toggle("open");
      configBtn.innerHTML = configPanel.classList.contains("open")
        ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="18 15 12 9 6 15"/></svg> Configure`
        : `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M4.93 4.93a10 10 0 0 0 0 14.14"/></svg> Configure`;
    });
  }

  // Backend radio change
  document.querySelectorAll(`input[name="backend-${pluginId}"]`).forEach((radio) => {
    radio.addEventListener("change", () => updateBackendUI(pluginId, radio.value));
  });

  // Test connection
  const testBtn = $(`btn-test-mongo-${pluginId}`);
  if (testBtn) {
    testBtn.addEventListener("click", async () => {
      const url    = $(`mongo-url-${pluginId}`).value.trim();
      const dbName = $(`mongo-db-${pluginId}`).value.trim() || "passcode";
      const statusEl = $(`mongo-status-${pluginId}`);
      testBtn.disabled = true;
      testBtn.textContent = "Testing...";
      statusEl.className = "mongo-status";
      statusEl.textContent = "";
      try {
        const msg = await invoke("test_mongo_connection", { url, dbName });
        statusEl.textContent = "✓ " + msg;
        statusEl.className = "mongo-status ok";
      } catch (e) {
        statusEl.textContent = "✗ " + e;
        statusEl.className = "mongo-status err";
      } finally {
        testBtn.disabled = false;
        testBtn.textContent = "Test Connection";
      }
    });
  }

  // Apply button
  const saveBtn = $(`btn-save-db-${pluginId}`);
  if (saveBtn) {
    saveBtn.addEventListener("click", async () => {
      const selected = document.querySelector(`input[name="backend-${pluginId}"]:checked`);
      if (!selected) return;
      const newBackend = selected.value;
      const mongoUrl   = ($(`mongo-url-${pluginId}`)?.value || "").trim();
      const mongoDb    = ($(`mongo-db-${pluginId}`)?.value || "passcode").trim();
      const statusEl   = $(`mongo-status-${pluginId}`);

      saveBtn.disabled = true;
      saveBtn.textContent = "Applying...";
      if (statusEl) { statusEl.className = "mongo-status"; statusEl.textContent = ""; }

      const oldBackend = previousBackend;

      try {
        await invoke("set_password_plugin_config", {
          config: { backend: newBackend, mongo_url: mongoUrl, mongo_db: mongoDb },
        });

        previousBackend = newBackend;
        updateBadge(pluginId, newBackend);
        showToast(`Switched to ${newBackend === "mongodb" ? "MongoDB" : "SQLite"} backend`);
        if (statusEl && newBackend === "mongodb") {
          statusEl.textContent = "✓ Connected and active";
          statusEl.className = "mongo-status ok";
        }

        // Check if migration is needed
        if (oldBackend !== newBackend) {
          try {
            const count = await invoke("get_password_count", { backend: oldBackend });
            if (count > 0) {
              showMigrationPrompt(pluginId, oldBackend, newBackend, count);
            }
          } catch (_) {}
        }
      } catch (e) {
        showToast("Failed: " + e, true);
        if (statusEl && newBackend === "mongodb") {
          statusEl.textContent = "✗ " + e;
          statusEl.className = "mongo-status err";
        }
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = "Apply";
      }
    });
  }

  // Migration prompt buttons
  const migrateBtn  = $(`btn-migrate-${pluginId}`);
  const skipBtn     = $(`btn-skip-migrate-${pluginId}`);
  const migratePrompt = $(`migration-prompt-${pluginId}`);

  if (migrateBtn) {
    migrateBtn.addEventListener("click", async () => {
      const resultEl = $(`migration-result-${pluginId}`);
      const fromLabel = $(`migrate-from-label-${pluginId}`).textContent;
      const toLabel   = $(`migrate-to-label-${pluginId}`).textContent;

      migrateBtn.disabled = true;
      migrateBtn.textContent = "Migrating...";
      resultEl.textContent = "";
      resultEl.className = "migration-result";

      try {
        const from = fromLabel.toLowerCase().includes("mongo") ? "mongodb" : "sqlite";
        const to   = toLabel.toLowerCase().includes("mongo")   ? "mongodb" : "sqlite";
        const res  = await invoke("migrate_passwords", { from, to });
        resultEl.textContent = `✓ Migrated ${res.migrated} password(s)${res.failed > 0 ? ` — ${res.failed} failed` : ""}`;
        resultEl.className = "migration-result ok";
        migrateBtn.style.display = "none";
        skipBtn.textContent = "Done";
      } catch (e) {
        resultEl.textContent = "✗ Migration failed: " + e;
        resultEl.className = "migration-result err";
        migrateBtn.disabled = false;
        migrateBtn.textContent = "Retry";
      }
    });
  }

  if (skipBtn) {
    skipBtn.addEventListener("click", () => {
      if (migratePrompt) migratePrompt.classList.remove("visible");
    });
  }
}

function showMigrationPrompt(pluginId, fromBackend, toBackend, count) {
  const prompt    = $(`migration-prompt-${pluginId}`);
  const countEl   = $(`migrate-count-${pluginId}`);
  const fromLabel = $(`migrate-from-label-${pluginId}`);
  const toLabel   = $(`migrate-to-label-${pluginId}`);
  const resultEl  = $(`migration-result-${pluginId}`);
  const migrateBtn = $(`btn-migrate-${pluginId}`);
  const skipBtn    = $(`btn-skip-migrate-${pluginId}`);

  if (!prompt) return;

  countEl.textContent   = count;
  fromLabel.textContent = fromBackend === "mongodb" ? "MongoDB" : "SQLite";
  toLabel.textContent   = toBackend   === "mongodb" ? "MongoDB" : "SQLite";
  resultEl.textContent  = "";
  resultEl.className    = "migration-result";
  if (migrateBtn) { migrateBtn.style.display = ""; migrateBtn.disabled = false; migrateBtn.textContent = "Migrate Now"; }
  if (skipBtn)    skipBtn.textContent = "Skip";
  prompt.classList.add("visible");
}

function updateBackendUI(pluginId, backend) {
  document.querySelectorAll(`#backend-options-${pluginId} .backend-option`).forEach((el) => {
    const radio = el.querySelector("input[type=radio]");
    el.classList.toggle("selected", radio && radio.value === backend);
  });
  const mongoFields = $(`mongo-fields-${pluginId}`);
  const testBtn     = $(`btn-test-mongo-${pluginId}`);
  if (mongoFields) mongoFields.classList.toggle("visible", backend === "mongodb");
  if (testBtn)     testBtn.style.display = backend === "mongodb" ? "inline-flex" : "none";
  const statusEl = $(`mongo-status-${pluginId}`);
  if (statusEl) { statusEl.className = "mongo-status"; statusEl.textContent = ""; }
  updateBadge(pluginId, backend);
}

function updateBadge(pluginId, backend) {
  const badge = $(`backend-badge-${pluginId}`);
  if (!badge) return;
  badge.textContent = backend === "mongodb" ? "MongoDB" : "SQLite";
  badge.className   = `active-backend-badge ${backend === "mongodb" ? "mongodb" : "sqlite"}`;
}

// ============================================================
// Clipboard Config — init + wiring
// ============================================================

async function initClipConfig(pluginId) {
  if (pluginId !== "clipboard") return;

  try {
    const cfg = await invoke("get_clipboard_config");
    const maxEl    = $(`clip-max-${pluginId}`);
    const ignoreEl = $(`clip-ignore-pw-${pluginId}`);
    if (maxEl)    maxEl.value   = cfg.max_history;
    if (ignoreEl) ignoreEl.checked = cfg.ignore_passwords;
  } catch (e) {
    console.error("Failed to load clipboard config:", e);
  }

  // Config toggle
  const configBtn   = $(`btn-config-${pluginId}`);
  const configPanel = $(`clip-config-${pluginId}`);
  if (configBtn && configPanel) {
    configBtn.addEventListener("click", () => {
      configPanel.classList.toggle("open");
      configBtn.innerHTML = configPanel.classList.contains("open")
        ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="18 15 12 9 6 15"/></svg> Configure`
        : `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M4.93 4.93a10 10 0 0 0 0 14.14"/></svg> Configure`;
    });
  }

  // Clear history
  const clearBtn = $(`btn-clear-clip-${pluginId}`);
  if (clearBtn) {
    clearBtn.addEventListener("click", async () => {
      if (!confirm("Clear all clipboard history?")) return;
      try {
        await invoke("clear_clipboard_history");
        showToast("Clipboard history cleared");
      } catch (e) {
        showToast("Error: " + e, true);
      }
    });
  }

  // Save config
  const saveBtn = $(`btn-save-clip-${pluginId}`);
  if (saveBtn) {
    saveBtn.addEventListener("click", async () => {
      const maxEl    = $(`clip-max-${pluginId}`);
      const ignoreEl = $(`clip-ignore-pw-${pluginId}`);
      const maxHistory      = parseInt(maxEl?.value || "50", 10);
      const ignorePasswords = ignoreEl?.checked || false;
      saveBtn.disabled = true;
      saveBtn.textContent = "Saving...";
      try {
        await invoke("set_clipboard_config", { config: { max_history: maxHistory, ignore_passwords: ignorePasswords } });
        showToast("Clipboard settings saved");
      } catch (e) {
        showToast("Error: " + e, true);
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = "Save";
      }
    });
  }
}

// ============================================================
// Plugin List Renderer
// ============================================================

async function loadPlugins() {
  const container = $("plugins-list");
  container.innerHTML = `<div style="color:var(--text-muted);font-size:13px;padding:8px 0">Loading...</div>`;

  try {
    const plugins = await invoke("get_plugin_states");
    if (plugins.length === 0) {
      container.innerHTML = `<div style="color:var(--text-muted);font-size:13px;padding:8px 0">No plugins available.</div>`;
      return;
    }

    container.innerHTML = plugins.map((p) => {
      const meta = PLUGIN_META[p.id] || {
        keyword: p.id, description: "No description.", version: "1.0.0", author: "Built-in",
        icon: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/></svg>`,
      };
      const hasConfig = p.id === "password" || p.id === "clipboard";

      // Backend badge only for password plugin
      const badge = p.id === "password"
        ? `<span class="active-backend-badge sqlite" id="backend-badge-${p.id}">SQLite</span>`
        : "";

      return `
        <div class="plugin-card ${p.enabled ? "" : "disabled"}" id="plugin-card-${p.id}">
          <div class="plugin-card-header">
            <div class="plugin-icon">${meta.icon}</div>
            <div class="plugin-info">
              <div class="plugin-name">
                ${p.name}
                <span class="plugin-keyword">${meta.keyword}</span>
                ${badge}
              </div>
              <div class="plugin-desc">${meta.description}</div>
            </div>
            <div style="display:flex;align-items:center;gap:8px">
              ${hasConfig ? `<button class="btn-config-toggle" id="btn-config-${p.id}">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M4.93 4.93a10 10 0 0 0 0 14.14"/></svg>
                Configure
              </button>` : ""}
              <label class="toggle" title="${p.enabled ? "Disable" : "Enable"} plugin">
                <input type="checkbox" class="plugin-toggle" data-id="${p.id}" ${p.enabled ? "checked" : ""} />
                <div class="toggle-track"></div>
                <div class="toggle-thumb"></div>
              </label>
            </div>
          </div>
          <div class="plugin-meta">
            <div class="plugin-meta-item">
              <span class="plugin-meta-label">Version</span>
              <span class="plugin-meta-val">${meta.version}</span>
            </div>
            <div class="plugin-meta-item">
              <span class="plugin-meta-label">Author</span>
              <span class="plugin-meta-val">${meta.author}</span>
            </div>
            <div class="plugin-meta-item">
              <span class="plugin-meta-label">Status</span>
              <span class="plugin-meta-val" id="plugin-status-${p.id}">${p.enabled ? "Active" : "Disabled"}</span>
            </div>
          </div>
          ${p.id === "password"  ? buildDbConfigHtml(p.id)   : ""}
          ${p.id === "clipboard" ? buildClipConfigHtml(p.id) : ""}
        </div>`;
    }).join("");

    // Init per-plugin config panels
    await initDbConfig("password");
    await initClipConfig("clipboard");

    // Apply saved backend badge for password plugin
    try {
      const cfg = await invoke("get_password_plugin_config");
      updateBadge("password", cfg.backend);
    } catch (_) {}

    // Toggle enable/disable
    document.querySelectorAll(".plugin-toggle").forEach((toggle) => {
      toggle.addEventListener("change", async (e) => {
        const id      = e.target.dataset.id;
        const enabled = e.target.checked;
        try {
          await invoke("set_plugin_enabled", { pluginId: id, enabled });
          const card     = $("plugin-card-" + id);
          const statusEl = $("plugin-status-" + id);
          if (enabled) { card.classList.remove("disabled"); statusEl.textContent = "Active"; }
          else         { card.classList.add("disabled");    statusEl.textContent = "Disabled"; }
          showToast(`${enabled ? "Enabled" : "Disabled"} ${id} plugin`);
        } catch (err) {
          showToast("Failed to update plugin: " + err, true);
          e.target.checked = !enabled;
        }
      });
    });
  } catch (e) {
    container.innerHTML = `<div style="color:var(--danger);font-size:13px">${e}</div>`;
  }
}

// ---- Init ----
document.addEventListener("keydown", (e) => {
  if (e.key === "F12" || (e.ctrlKey && e.shiftKey && e.key === "I")) {
    invoke("open_devtools").catch(() => {});
  }
});

loadAutostartState();
loadSecurityState();
loadDataPath();
loadPlugins();
