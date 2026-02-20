# Passcode

A **PowerToys Run-style launcher** for Windows — press `Shift+Alt+Space` anywhere to summon a floating search bar with encrypted password management, a calculator, and clipboard history.

![Passcode launcher](https://img.shields.io/badge/platform-Windows-blue?style=flat-square)
![Tauri v2](https://img.shields.io/badge/Tauri-v2-orange?style=flat-square)
![Rust](https://img.shields.io/badge/Rust-2021-brown?style=flat-square)
![License](https://img.shields.io/badge/license-MIT-green?style=flat-square)

---

## Features

### 🔑 Password Manager
- AES-256-GCM encrypted vault with Argon2 key derivation
- Master password required on launch (configurable)
- Search, create, update, delete passwords
- Dual backend: **SQLite** (local) or **MongoDB** (local / remote)
- One-click migration between backends
- Change master password (re-encrypts entire vault)

### 🧮 Calculator
- Instant expression evaluation — type `calc 2+2`, `sqrt(16)`, `sin(pi/2)`, etc.
- Powered by `evalexpr` — no eval(), safe expression parsing
- Press Enter or click result to copy to clipboard

### 📋 Clipboard History
- Automatic background clipboard polling (500ms)
- Classifies entries as URL / email / text
- Search through history, click to re-paste
- Configurable max history size and password filtering

### ⚙️ Settings
- Toggle master password requirement (app security on/off)
- Launch at startup (autostart)
- Plugin enable/disable (Password Manager, Calculator, Clipboard History)
- Database backend switching with optional data migration
- DevTools: `F12` / `Ctrl+Shift+I`

---

## Tech Stack

| Layer      | Technology                          |
|------------|--------------------------------------|
| Framework  | [Tauri v2](https://tauri.app)        |
| Frontend   | Vanilla JS + Vite                    |
| Backend    | Rust 2021                            |
| Encryption | AES-256-GCM + Argon2 (via `aes-gcm`, `argon2`) |
| Storage    | SQLite (bundled `rusqlite`) / MongoDB |
| Clipboard  | `arboard`                            |
| Math       | `evalexpr`                           |
| Shortcut   | `tauri-plugin-global-shortcut`       |
| Autostart  | `tauri-plugin-autostart`             |

---

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) 18+
- [Rust](https://rustup.rs/) (stable, 2021 edition)
- [Tauri CLI v2](https://tauri.app/start/prerequisites/)

```bash
# Install Tauri CLI
npm install -g @tauri-apps/cli@^2
```

### Install & Run

```bash
# Clone the repo
git clone https://github.com/YOUR_USERNAME/passcode.git
cd passcode

# Install JS dependencies
npm install

# Run in development mode
npm run tauri dev
```

### Build for Production

```bash
npm run tauri build
```

The installer is output to `src-tauri/target/release/bundle/`.

---

## Usage

| Action | How |
|--------|-----|
| Open launcher | `Shift + Alt + Space` |
| Close launcher | `Esc` or click outside |
| Password manager | Type `password` |
| Create password | Type `password,` |
| Calculator | Type `calc 2+2` |
| Clipboard history | Type `clip` |
| Open settings | System tray icon → Settings |
| Open DevTools | `F12` inside any window |

---

## Security

- The master password is **never stored** — only an Argon2 hash is saved to SQLite
- Every password entry is encrypted with **AES-256-GCM** using a unique random 12-byte nonce
- The encryption key is derived from the master password + a random salt via Argon2
- Changing the master password **re-encrypts the entire vault** with a new key
- Disabling the master password requirement stores a flag in settings — the vault data itself remains encrypted at rest

---

## Project Structure

```
passcode/
├── index.html          # Main launcher window
├── settings.html       # Settings window (self-contained)
├── src/
│   ├── main.js         # Launcher UI logic (plugins, search, resize)
│   ├── settings.js     # Settings UI logic
│   └── styles.css      # All styles
├── src-tauri/
│   ├── src/
│   │   ├── lib.rs      # All Tauri commands + app setup
│   │   ├── db.rs       # SQLite database layer
│   │   ├── mongo.rs    # MongoDB layer
│   │   └── crypto.rs   # AES-256-GCM + Argon2 helpers
│   ├── Cargo.toml
│   └── tauri.conf.json
├── vite.config.js
└── package.json
```

---

## Configuration

Settings are persisted in a local SQLite database at:

- **Windows:** `%APPDATA%\com.passcode.app\passcode.db`
- **macOS:** `~/Library/Application Support/com.passcode.app/passcode.db`

---

## License

MIT — see [LICENSE](LICENSE) for details.
