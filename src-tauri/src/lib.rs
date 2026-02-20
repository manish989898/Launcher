mod crypto;
mod db;
mod mongo;

use std::sync::{Arc, Mutex};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use db::{Database, PasswordEntry};
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

// ---- Clipboard Entry ----

#[derive(Serialize, Clone, Debug)]
pub struct ClipboardEntry {
    id: String,
    content: String,
    preview: String,
    kind: String, // "url" | "email" | "text"
    timestamp: i64, // unix ms
}

fn detect_kind(s: &str) -> &'static str {
    let t = s.trim();
    if t.starts_with("http://") || t.starts_with("https://") || t.starts_with("ftp://") {
        "url"
    } else if !t.contains(' ') && t.contains('@') && t.contains('.') {
        "email"
    } else {
        "text"
    }
}

fn make_preview(s: &str) -> String {
    let s = s.trim();
    if s.len() > 80 {
        format!("{}…", &s[..77])
    } else {
        s.to_string()
    }
}

fn looks_like_password(s: &str) -> bool {
    if s.contains(' ') || s.len() > 64 || s.len() < 8 {
        return false;
    }
    let has_upper  = s.chars().any(|c| c.is_uppercase());
    let has_lower  = s.chars().any(|c| c.is_lowercase());
    let has_digit  = s.chars().any(|c| c.is_ascii_digit());
    let has_symbol = s.chars().any(|c| !c.is_alphanumeric());
    has_upper && has_lower && (has_digit || has_symbol)
}

// ---- Application State ----

struct AppState {
    db: Mutex<Database>,
    encryption_key: Mutex<Option<[u8; 32]>>,
    mongo: tokio::sync::Mutex<Option<mongo::MongoStore>>,
    clipboard_history: Arc<tokio::sync::Mutex<Vec<ClipboardEntry>>>,
}

#[derive(Serialize, Deserialize)]
pub struct PasswordDetail {
    id: String,
    name: String,
    url: String,
    username: String,
    password: String,
    created_at: String,
    updated_at: String,
}

// ---- Tauri Commands ----

#[tauri::command]
fn is_first_run(state: tauri::State<'_, AppState>) -> Result<bool, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.is_first_run()
}

#[tauri::command]
fn set_master_password(password: String, state: tauri::State<'_, AppState>) -> Result<(), String> {
    if password.len() < 8 {
        return Err("Password must be at least 8 characters".to_string());
    }
    let hash     = crypto::hash_master_password(&password)?;
    let salt     = crypto::generate_salt();
    let key      = crypto::derive_key(&password, &salt)?;
    let salt_b64 = BASE64.encode(&salt);
    {
        let db = state.db.lock().map_err(|e| e.to_string())?;
        db.set_master_key(&hash, &salt_b64)?;
    }
    let mut ek = state.encryption_key.lock().map_err(|e| e.to_string())?;
    *ek = Some(key);
    Ok(())
}

#[tauri::command]
fn verify_master_password(
    password: String,
    state: tauri::State<'_, AppState>,
) -> Result<bool, String> {
    let (hash, salt_b64) = {
        let db = state.db.lock().map_err(|e| e.to_string())?;
        db.get_master_key()?
    };
    if !crypto::verify_master_password(&password, &hash)? {
        return Ok(false);
    }
    let salt = BASE64.decode(&salt_b64).map_err(|e| format!("Invalid salt: {}", e))?;
    let key  = crypto::derive_key(&password, &salt)?;
    let mut ek = state.encryption_key.lock().map_err(|e| e.to_string())?;
    *ek = Some(key);
    Ok(true)
}

// ---- Backend routing helper ----

fn active_backend(state: &AppState) -> String {
    state
        .db
        .lock()
        .map(|db| db.get_setting("password_plugin.backend", "sqlite"))
        .unwrap_or_else(|_| "sqlite".to_string())
}

// ---- Password commands ----
// Rule: std::sync::MutexGuard must be dropped before any .await

#[tauri::command]
async fn search_passwords(
    query: String,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<PasswordEntry>, String> {
    let backend = active_backend(&state);
    if backend == "mongodb" {
        let mongo = state.mongo.lock().await;
        return mongo
            .as_ref()
            .ok_or("MongoDB not connected".to_string())?
            .search_passwords(&query)
            .await;
    }
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.search_passwords(&query)
}

#[tauri::command]
async fn get_password(
    id: String,
    state: tauri::State<'_, AppState>,
) -> Result<PasswordDetail, String> {
    let key = {
        let ek = state.encryption_key.lock().map_err(|e| e.to_string())?;
        ek.ok_or("Vault is locked".to_string())?
    };
    let backend = active_backend(&state);
    let record = if backend == "mongodb" {
        let mongo = state.mongo.lock().await;
        mongo
            .as_ref()
            .ok_or("MongoDB not connected".to_string())?
            .get_password_record(&id)
            .await?
    } else {
        let db = state.db.lock().map_err(|e| e.to_string())?;
        db.get_password_record(&id)?
    };
    let decrypted = crypto::decrypt(&record.encrypted_password, &record.nonce, &key)?;
    Ok(PasswordDetail {
        id: record.id, name: record.name, url: record.url,
        username: record.username, password: decrypted,
        created_at: record.created_at, updated_at: record.updated_at,
    })
}

#[tauri::command]
async fn create_password(
    name: String,
    url: String,
    username: String,
    password: String,
    state: tauri::State<'_, AppState>,
) -> Result<String, String> {
    let key = {
        let ek = state.encryption_key.lock().map_err(|e| e.to_string())?;
        ek.ok_or("Vault is locked".to_string())?
    };
    let (encrypted, nonce) = crypto::encrypt(&password, &key)?;
    let id  = uuid::Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let backend = active_backend(&state);
    if backend == "mongodb" {
        let mongo = state.mongo.lock().await;
        mongo
            .as_ref()
            .ok_or("MongoDB not connected".to_string())?
            .insert_password(&id, &name, &url, &username, &encrypted, &nonce, &now)
            .await?;
    } else {
        let db = state.db.lock().map_err(|e| e.to_string())?;
        db.insert_password(&id, &name, &url, &username, &encrypted, &nonce, &now)?;
    }
    Ok(id)
}

#[tauri::command]
async fn update_password(
    id: String,
    name: String,
    url: String,
    username: String,
    password: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let key = {
        let ek = state.encryption_key.lock().map_err(|e| e.to_string())?;
        ek.ok_or("Vault is locked".to_string())?
    };
    let (encrypted, nonce) = crypto::encrypt(&password, &key)?;
    let now     = chrono::Utc::now().to_rfc3339();
    let backend = active_backend(&state);
    if backend == "mongodb" {
        let mongo = state.mongo.lock().await;
        return mongo
            .as_ref()
            .ok_or("MongoDB not connected".to_string())?
            .update_password(&id, &name, &url, &username, &encrypted, &nonce, &now)
            .await;
    }
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.update_password(&id, &name, &url, &username, &encrypted, &nonce, &now)
}

#[tauri::command]
async fn delete_password(id: String, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let backend = active_backend(&state);
    if backend == "mongodb" {
        let mongo = state.mongo.lock().await;
        return mongo
            .as_ref()
            .ok_or("MongoDB not connected".to_string())?
            .delete_password(&id)
            .await;
    }
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.delete_password(&id)
}

#[tauri::command]
fn generate_password(length: Option<u32>) -> String {
    crypto::generate_random_password(length.unwrap_or(20))
}

#[tauri::command]
async fn change_master_password(
    current_password: String,
    new_password: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    if new_password.len() < 8 {
        return Err("New password must be at least 8 characters".to_string());
    }
    let (hash, salt_b64) = {
        let db = state.db.lock().map_err(|e| e.to_string())?;
        db.get_master_key()?
    };
    if !crypto::verify_master_password(&current_password, &hash)? {
        return Err("Current password is incorrect".to_string());
    }
    let new_hash    = crypto::hash_master_password(&new_password)?;
    let new_salt    = crypto::generate_salt();
    let new_key     = crypto::derive_key(&new_password, &new_salt)?;
    let new_salt_b64 = BASE64.encode(&new_salt);
    let old_salt    = BASE64.decode(&salt_b64).map_err(|e| format!("Invalid salt: {}", e))?;
    let old_key     = crypto::derive_key(&current_password, &old_salt)?;
    let backend     = active_backend(&state);

    let records = if backend == "mongodb" {
        let mongo = state.mongo.lock().await;
        mongo.as_ref().ok_or("MongoDB not connected".to_string())?
            .get_all_password_records().await?
    } else {
        let db = state.db.lock().map_err(|e| e.to_string())?;
        db.get_all_password_records()?
    };

    for record in &records {
        let plaintext = crypto::decrypt(&record.encrypted_password, &record.nonce, &old_key)?;
        let (new_enc, new_nonce) = crypto::encrypt(&plaintext, &new_key)?;
        let now = chrono::Utc::now().to_rfc3339();
        if backend == "mongodb" {
            let mongo = state.mongo.lock().await;
            mongo.as_ref().ok_or("MongoDB not connected".to_string())?
                .update_password(&record.id, &record.name, &record.url,
                    &record.username, &new_enc, &new_nonce, &now).await?;
        } else {
            let db = state.db.lock().map_err(|e| e.to_string())?;
            db.update_password(&record.id, &record.name, &record.url,
                &record.username, &new_enc, &new_nonce, &now)?;
        }
    }
    {
        let db = state.db.lock().map_err(|e| e.to_string())?;
        db.set_master_key(&new_hash, &new_salt_b64)?;
    }
    let mut ek = state.encryption_key.lock().map_err(|e| e.to_string())?;
    *ek = Some(new_key);
    Ok(())
}

#[tauri::command]
async fn delete_all_passwords(state: tauri::State<'_, AppState>) -> Result<(), String> {
    let backend = active_backend(&state);
    if backend == "mongodb" {
        let mongo = state.mongo.lock().await;
        return mongo
            .as_ref()
            .ok_or("MongoDB not connected".to_string())?
            .delete_all_passwords()
            .await;
    }
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.delete_all_passwords()
}

// ---- Migration ----

#[derive(Serialize)]
pub struct MigrateResult {
    migrated: usize,
    failed: usize,
}

#[tauri::command]
async fn get_password_count(
    backend: String,
    state: tauri::State<'_, AppState>,
) -> Result<usize, String> {
    match backend.as_str() {
        "mongodb" => {
            // Use existing connection if available, else reconnect with saved config
            let has_client = {
                let m = state.mongo.lock().await;
                m.is_some()
            };
            if has_client {
                let mongo = state.mongo.lock().await;
                mongo.as_ref().unwrap().count_passwords().await
            } else {
                let (url, db_name) = {
                    let db = state.db.lock().map_err(|e| e.to_string())?;
                    (db.get_setting("password_plugin.mongo_url", "mongodb://localhost:27017"),
                     db.get_setting("password_plugin.mongo_db", "passcode"))
                };
                let temp = mongo::MongoStore::new(&url, &db_name).await?;
                temp.count_passwords().await
            }
        }
        _ => {
            let db = state.db.lock().map_err(|e| e.to_string())?;
            db.count_passwords()
        }
    }
}

#[tauri::command]
async fn migrate_passwords(
    from: String,
    to: String,
    state: tauri::State<'_, AppState>,
) -> Result<MigrateResult, String> {
    let key = {
        let ek = state.encryption_key.lock().map_err(|e| e.to_string())?;
        ek.ok_or("Vault is locked — unlock before migrating".to_string())?
    };

    // Read all records from source — guards/awaits fully resolved before the loop
    let records = match from.as_str() {
        "mongodb" => {
            let has_client = {
                let m = state.mongo.lock().await;
                m.is_some()
            };
            if has_client {
                let mongo = state.mongo.lock().await;
                mongo.as_ref().unwrap().get_all_password_records().await?
            } else {
                // Reconnect using saved settings
                let (url, db_name) = {
                    let db = state.db.lock().map_err(|e| e.to_string())?;
                    (db.get_setting("password_plugin.mongo_url", "mongodb://localhost:27017"),
                     db.get_setting("password_plugin.mongo_db", "passcode"))
                };
                let temp = mongo::MongoStore::new(&url, &db_name).await?;
                temp.get_all_password_records().await?
            }
        }
        _ => {
            let db = state.db.lock().map_err(|e| e.to_string())?;
            db.get_all_password_records()?
        }
    };

    let mut migrated = 0usize;
    let mut failed   = 0usize;

    for record in &records {
        let plaintext = match crypto::decrypt(&record.encrypted_password, &record.nonce, &key) {
            Ok(p) => p,
            Err(_) => { failed += 1; continue; }
        };
        let (new_enc, new_nonce) = match crypto::encrypt(&plaintext, &key) {
            Ok(v) => v,
            Err(_) => { failed += 1; continue; }
        };
        let now = chrono::Utc::now().to_rfc3339();

        let result = match to.as_str() {
            "mongodb" => {
                let mongo = state.mongo.lock().await;
                mongo.as_ref()
                    .ok_or("MongoDB not connected".to_string())?
                    .insert_password(&record.id, &record.name, &record.url,
                        &record.username, &new_enc, &new_nonce, &now)
                    .await
            }
            _ => {
                let db = state.db.lock().map_err(|e| e.to_string())?;
                db.insert_password(&record.id, &record.name, &record.url,
                    &record.username, &new_enc, &new_nonce, &now)
            }
        };

        if result.is_ok() { migrated += 1; } else { failed += 1; }
    }

    Ok(MigrateResult { migrated, failed })
}

// ---- Calculator ----

#[tauri::command]
fn evaluate_expression(expr: String) -> Result<String, String> {
    let cleaned = expr.trim();
    if cleaned.is_empty() {
        return Err("Empty expression".to_string());
    }
    match evalexpr::eval(cleaned) {
        Ok(val) => Ok(format_eval_value(val)),
        Err(e) => Err(e.to_string()),
    }
}

fn format_eval_value(val: evalexpr::Value) -> String {
    match val {
        evalexpr::Value::Int(i)   => i.to_string(),
        evalexpr::Value::Float(f) => {
            if f.fract() == 0.0 && f.abs() < 1e15 {
                (f as i64).to_string()
            } else {
                let s = format!("{:.10}", f);
                s.trim_end_matches('0').trim_end_matches('.').to_string()
            }
        }
        evalexpr::Value::Boolean(b) => b.to_string(),
        evalexpr::Value::String(s)  => s,
        other => other.to_string(),
    }
}

// ---- Clipboard History ----

#[tauri::command]
async fn get_clipboard_history(
    query: String,
    ignore_passwords: bool,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<ClipboardEntry>, String> {
    let history = state.clipboard_history.lock().await;
    let q = query.to_lowercase();
    let filtered = history
        .iter()
        .filter(|e| {
            if ignore_passwords && looks_like_password(&e.content) { return false; }
            if q.is_empty() { return true; }
            e.content.to_lowercase().contains(&q)
        })
        .cloned()
        .collect();
    Ok(filtered)
}

#[tauri::command]
async fn clear_clipboard_history(state: tauri::State<'_, AppState>) -> Result<(), String> {
    let mut history = state.clipboard_history.lock().await;
    history.clear();
    Ok(())
}

#[tauri::command]
async fn write_to_clipboard(text: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
        cb.set_text(&text).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---- Autostart ----

#[tauri::command]
fn get_autostart_status(app: tauri::AppHandle) -> Result<bool, String> {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_autostart_enabled(enabled: bool, app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    if enabled {
        app.autolaunch().enable().map_err(|e| e.to_string())
    } else {
        app.autolaunch().disable().map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn get_data_path(app: tauri::AppHandle) -> Result<String, String> {
    let path = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn open_data_folder(app: tauri::AppHandle) -> Result<(), String> {
    let path = app.path().app_data_dir().map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    std::process::Command::new("explorer").arg(path).spawn().map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    std::process::Command::new("open").arg(path).spawn().map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    std::process::Command::new("xdg-open").arg(path).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

// ---- Plugin Registry ----

const PLUGINS: &[(&str, &str, bool)] = &[
    ("password",   "Password Manager",  true),
    ("calc",       "Calculator",        true),
    ("clipboard",  "Clipboard History", true),
];

#[derive(Serialize)]
pub struct PluginState {
    id: String,
    name: String,
    enabled: bool,
}

#[tauri::command]
fn get_plugin_states(state: tauri::State<'_, AppState>) -> Result<Vec<PluginState>, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let states = PLUGINS
        .iter()
        .map(|(id, name, default)| {
            let key = format!("plugin.{}.enabled", id);
            let val = db.get_setting(&key, if *default { "true" } else { "false" });
            PluginState { id: id.to_string(), name: name.to_string(), enabled: val == "true" }
        })
        .collect();
    Ok(states)
}

#[tauri::command]
fn set_plugin_enabled(
    plugin_id: String,
    enabled: bool,
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    if !PLUGINS.iter().any(|(id, _, _)| *id == plugin_id) {
        return Err(format!("Unknown plugin: {}", plugin_id));
    }
    let key = format!("plugin.{}.enabled", plugin_id);
    {
        let db = state.db.lock().map_err(|e| e.to_string())?;
        db.set_setting(&key, if enabled { "true" } else { "false" })?;
    }
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.emit("plugin-states-changed", ());
    }
    Ok(())
}

// ---- Password Plugin DB Config ----

#[derive(Serialize, Deserialize)]
pub struct PasswordPluginConfig {
    backend:   String,
    mongo_url: String,
    mongo_db:  String,
}

#[tauri::command]
fn get_password_plugin_config(
    state: tauri::State<'_, AppState>,
) -> Result<PasswordPluginConfig, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    Ok(PasswordPluginConfig {
        backend:   db.get_setting("password_plugin.backend",   "sqlite"),
        mongo_url: db.get_setting("password_plugin.mongo_url", "mongodb://localhost:27017"),
        mongo_db:  db.get_setting("password_plugin.mongo_db",  "passcode"),
    })
}

#[tauri::command]
async fn set_password_plugin_config(
    config: PasswordPluginConfig,
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    if config.backend != "sqlite" && config.backend != "mongodb" {
        return Err("Invalid backend".to_string());
    }
    if config.backend == "mongodb" {
        // Connect and verify — replaces existing connection
        let store = mongo::MongoStore::new(&config.mongo_url, &config.mongo_db).await?;
        let mut mongo = state.mongo.lock().await;
        *mongo = Some(store);
    }
    // Note: switching to sqlite keeps old mongo alive for migration
    {
        let db = state.db.lock().map_err(|e| e.to_string())?;
        db.set_setting("password_plugin.backend",   &config.backend)?;
        db.set_setting("password_plugin.mongo_url", &config.mongo_url)?;
        db.set_setting("password_plugin.mongo_db",  &config.mongo_db)?;
    }
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.emit("plugin-states-changed", ());
    }
    Ok(())
}

#[tauri::command]
async fn test_mongo_connection(url: String, db_name: String) -> Result<String, String> {
    mongo::test_connection(&url, &db_name).await
}

// ---- Clipboard Plugin Config ----

#[derive(Serialize, Deserialize)]
pub struct ClipboardConfig {
    max_history:      usize,
    ignore_passwords: bool,
}

#[tauri::command]
fn get_clipboard_config(state: tauri::State<'_, AppState>) -> Result<ClipboardConfig, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    let max = db.get_setting("clipboard.max_history", "50")
        .parse::<usize>()
        .unwrap_or(50);
    let ignore = db.get_setting("clipboard.ignore_passwords", "false") == "true";
    Ok(ClipboardConfig { max_history: max, ignore_passwords: ignore })
}

#[tauri::command]
fn set_clipboard_config(
    config: ClipboardConfig,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    db.set_setting("clipboard.max_history",      &config.max_history.to_string())?;
    db.set_setting("clipboard.ignore_passwords", if config.ignore_passwords { "true" } else { "false" })?;
    Ok(())
}

// ---- App Security ----

#[tauri::command]
fn get_security_enabled(state: tauri::State<'_, AppState>) -> Result<bool, String> {
    let db = state.db.lock().map_err(|e| e.to_string())?;
    // Default true — security on by default
    Ok(db.get_setting("security.enabled", "true") == "true")
}

#[tauri::command]
fn set_security_enabled(
    enabled: bool,
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    {
        let db = state.db.lock().map_err(|e| e.to_string())?;
        db.set_setting("security.enabled", if enabled { "true" } else { "false" })?;
    }
    // When disabling security, clear the in-memory encryption key so it's not
    // reused if security is re-enabled later without a fresh unlock
    if !enabled {
        let mut ek = state.encryption_key.lock().map_err(|e| e.to_string())?;
        *ek = None;
    }
    // Notify main window to update its state
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.emit("security-changed", enabled);
    }
    Ok(())
}

// ---- DevTools ----

#[tauri::command]
fn open_devtools(app: tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        window.open_devtools();
    }
}

// ---- Settings Window ----

fn open_settings_window(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    if let Some(existing) = app.get_webview_window("settings") {
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }

    let icon = tauri::image::Image::new(TRAY_ICON_RGBA, 32, 32);
    let _ = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("settings.html".into()))
        .title("Settings")
        .icon(icon)?
        .inner_size(760.0, 560.0)
        .min_inner_size(640.0, 440.0)
        .resizable(true)
        .center()
        .decorations(true)
        .always_on_top(false)
        .skip_taskbar(false)
        .build();
    Ok(())
}

// ---- App Entry Point ----

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![]),
        ))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state == ShortcutState::Pressed
                        && shortcut.matches(Modifiers::SHIFT | Modifiers::ALT, Code::Space)
                    {
                        if let Some(window) = app.get_webview_window("main") {
                            if window.is_visible().unwrap_or(false) {
                                let _ = window.hide();
                            } else {
                                let _ = window.center();
                                let _ = window.show();
                                let _ = window.set_focus();
                                let _ = window.emit("window-shown", ());
                            }
                        }
                    }
                })
                .build(),
        )
        .setup(|app| {
            let app_dir = app
                .path()
                .app_data_dir()
                .expect("Failed to resolve app data directory");
            let db = Database::new(app_dir).expect("Failed to initialize database");

            // Restore MongoDB connection if it was active
            let mongo_client = {
                let backend  = db.get_setting("password_plugin.backend",   "sqlite");
                let url      = db.get_setting("password_plugin.mongo_url", "mongodb://localhost:27017");
                let db_name  = db.get_setting("password_plugin.mongo_db",  "passcode");
                if backend == "mongodb" {
                    tauri::async_runtime::block_on(mongo::MongoStore::new(&url, &db_name)).ok()
                } else {
                    None
                }
            };

            // Clipboard history — shared between AppState and background poller
            let clipboard_history = Arc::new(tokio::sync::Mutex::new(Vec::<ClipboardEntry>::new()));
            let history_clone = Arc::clone(&clipboard_history);

            // Read clipboard config for poller
            let max_history = db.get_setting("clipboard.max_history", "50")
                .parse::<usize>()
                .unwrap_or(50);

            app.manage(AppState {
                db: Mutex::new(db),
                encryption_key: Mutex::new(None),
                mongo: tokio::sync::Mutex::new(mongo_client),
                clipboard_history,
            });

            // NOTE: vibrancy is applied AFTER window.show() below — must be visible first

            // Start clipboard polling in background
            tauri::async_runtime::spawn(async move {
                let mut last_text = String::new();
                loop {
                    tokio::time::sleep(tokio::time::Duration::from_millis(500)).await;
                    let text_result = tokio::task::spawn_blocking(|| {
                        arboard::Clipboard::new()
                            .and_then(|mut cb| cb.get_text())
                            .ok()
                    })
                    .await;

                    if let Ok(Some(text)) = text_result {
                        if !text.is_empty() && text != last_text {
                            last_text = text.clone();
                            let mut history = history_clone.lock().await;
                            // Dedup: remove existing entry with same content
                            history.retain(|e| e.content != text);
                            let entry = ClipboardEntry {
                                id:        uuid::Uuid::new_v4().to_string(),
                                preview:   make_preview(&text),
                                kind:      detect_kind(&text).to_string(),
                                content:   text,
                                timestamp: chrono::Utc::now().timestamp_millis(),
                            };
                            history.insert(0, entry);
                            if history.len() > max_history {
                                history.truncate(max_history);
                            }
                        }
                    }
                }
            });

            // Register global shortcut
            let shortcut = Shortcut::new(Some(Modifiers::SHIFT | Modifiers::ALT), Code::Space);
            app.global_shortcut().register(shortcut)?;
            setup_tray(app)?;

            if let Some(window) = app.get_webview_window("main") {
                let _ = window.center();
                let _ = window.show();
                let _ = window.set_focus();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            is_first_run,
            set_master_password,
            verify_master_password,
            search_passwords,
            get_password,
            create_password,
            update_password,
            delete_password,
            generate_password,
            change_master_password,
            delete_all_passwords,
            get_autostart_status,
            set_autostart_enabled,
            get_data_path,
            open_data_folder,
            get_plugin_states,
            set_plugin_enabled,
            get_password_plugin_config,
            set_password_plugin_config,
            test_mongo_connection,
            get_password_count,
            migrate_passwords,
            evaluate_expression,
            get_clipboard_history,
            clear_clipboard_history,
            write_to_clipboard,
            get_clipboard_config,
            set_clipboard_config,
            get_security_enabled,
            set_security_enabled,
            open_devtools,
        ])
        .run(tauri::generate_context!())
        .expect("Error while running Passcode");
}

// 32x32 raw RGBA — opaque search icon (magnifying glass) so tray is visible on Windows
const TRAY_ICON_RGBA: &[u8] = &{
    let mut buf = [0u8; 4096];
    let (r, g, b) = (0x25u8, 0x63u8, 0xebu8); // solid blue background
    let mut i = 0usize;
    while i < 4096 {
        buf[i] = r;
        buf[i + 1] = g;
        buf[i + 2] = b;
        buf[i + 3] = 0xff;
        i += 4;
    }
    // White magnifying glass: circle (lens) + handle
    let w = 0xffu8;
    let mut y = 6usize;
    while y < 17 {
        let mut x = 6usize;
        while x < 17 {
            let dx = (x as i32) - 11;
            let dy = (y as i32) - 11;
            if dx * dx + dy * dy <= 25 {
                let idx = (y * 32 + x) * 4;
                buf[idx] = w;
                buf[idx + 1] = w;
                buf[idx + 2] = w;
                buf[idx + 3] = 0xff;
            }
            x += 1;
        }
        y += 1;
    }
    let mut t = 0usize;
    while t <= 8 {
        let xx = 15usize + t;
        let yy = 15usize + t;
        if xx < 32 && yy < 32 {
            let idx = (yy * 32 + xx) * 4;
            buf[idx] = w;
            buf[idx + 1] = w;
            buf[idx + 2] = w;
            buf[idx + 3] = 0xff;
        }
        if xx + 1 < 32 && yy < 32 {
            let idx = (yy * 32 + xx + 1) * 4;
            buf[idx] = w;
            buf[idx + 1] = w;
            buf[idx + 2] = w;
            buf[idx + 3] = 0xff;
        }
        if xx < 32 && yy + 1 < 32 {
            let idx = ((yy + 1) * 32 + xx) * 4;
            buf[idx] = w;
            buf[idx + 1] = w;
            buf[idx + 2] = w;
            buf[idx + 3] = 0xff;
        }
        t += 1;
    }
    buf
};

fn setup_tray(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::TrayIconBuilder;

    let show_i     = MenuItem::with_id(app, "show",     "Show Passcode", true, None::<&str>)?;
    let settings_i = MenuItem::with_id(app, "settings", "Settings",      true, None::<&str>)?;
    let quit_i     = MenuItem::with_id(app, "quit",     "Quit",          true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_i, &settings_i, &quit_i])?;

    // Opaque icon (no transparency) so tray is visible on Windows
    let icon = tauri::image::Image::new(TRAY_ICON_RGBA, 32, 32);

    TrayIconBuilder::new()
        .icon(icon)
        .tooltip("Passcode — Shift+Alt+Space to toggle")
        .menu(&menu)
        .on_menu_event(|app, event| {
            if event.id() == "show" {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.center();
                    let _ = window.show();
                    let _ = window.set_focus();
                    let _ = window.emit("window-shown", ());
                }
            } else if event.id() == "settings" {
                open_settings_window(app);
            } else if event.id() == "quit" {
                app.exit(0);
            }
        })
        .build(app)?;

    Ok(())
}
