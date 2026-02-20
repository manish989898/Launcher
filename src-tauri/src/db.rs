use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PasswordEntry {
    pub id: String,
    pub name: String,
    pub url: String,
    pub username: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone)]
pub struct PasswordRecord {
    pub id: String,
    pub name: String,
    pub url: String,
    pub username: String,
    pub encrypted_password: String,
    pub nonce: String,
    pub created_at: String,
    pub updated_at: String,
}

pub struct Database {
    conn: Connection,
}

impl Database {
    pub fn new(app_dir: PathBuf) -> Result<Self, String> {
        std::fs::create_dir_all(&app_dir).map_err(|e| format!("Cannot create data dir: {}", e))?;
        let db_path = app_dir.join("passcode.db");
        let conn =
            Connection::open(&db_path).map_err(|e| format!("Cannot open database: {}", e))?;

        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS master_key (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                password_hash TEXT NOT NULL,
                key_salt TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS passwords (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                url TEXT DEFAULT '',
                username TEXT DEFAULT '',
                encrypted_password TEXT NOT NULL,
                nonce TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            ",
        )
        .map_err(|e| format!("Schema creation failed: {}", e))?;

        Ok(Self { conn })
    }

    // ---- Master Key ----

    pub fn is_first_run(&self) -> Result<bool, String> {
        let count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM master_key", [], |row| row.get(0))
            .map_err(|e| format!("Query failed: {}", e))?;
        Ok(count == 0)
    }

    pub fn set_master_key(
        &self,
        password_hash: &str,
        key_salt: &str,
    ) -> Result<(), String> {
        let now = chrono::Utc::now().to_rfc3339();
        self.conn
            .execute(
                "INSERT OR REPLACE INTO master_key (id, password_hash, key_salt, created_at) VALUES (1, ?1, ?2, ?3)",
                params![password_hash, key_salt, now],
            )
            .map_err(|e| format!("Failed to set master key: {}", e))?;
        Ok(())
    }

    pub fn get_master_key(&self) -> Result<(String, String), String> {
        self.conn
            .query_row(
                "SELECT password_hash, key_salt FROM master_key WHERE id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|e| format!("No master key found: {}", e))
    }

    // ---- Passwords ----

    pub fn search_passwords(&self, query: &str) -> Result<Vec<PasswordEntry>, String> {
        let sql = if query.is_empty() {
            "SELECT id, name, url, username, created_at, updated_at FROM passwords ORDER BY updated_at DESC"
        } else {
            "SELECT id, name, url, username, created_at, updated_at FROM passwords WHERE name LIKE ?1 ORDER BY updated_at DESC"
        };

        let mut stmt = self
            .conn
            .prepare(sql)
            .map_err(|e| format!("Query preparation failed: {}", e))?;

        let map_row = |row: &rusqlite::Row| -> rusqlite::Result<PasswordEntry> {
            Ok(PasswordEntry {
                id: row.get(0)?,
                name: row.get(1)?,
                url: row.get(2)?,
                username: row.get(3)?,
                created_at: row.get(4)?,
                updated_at: row.get(5)?,
            })
        };

        let entries: Vec<PasswordEntry> = if query.is_empty() {
            stmt.query_map([], map_row)
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect()
        } else {
            let pattern = format!("%{}%", query);
            stmt.query_map(params![pattern], map_row)
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect()
        };

        Ok(entries)
    }

    pub fn get_password_record(&self, id: &str) -> Result<PasswordRecord, String> {
        self.conn
            .query_row(
                "SELECT id, name, url, username, encrypted_password, nonce, created_at, updated_at FROM passwords WHERE id = ?1",
                params![id],
                |row| {
                    Ok(PasswordRecord {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        url: row.get(2)?,
                        username: row.get(3)?,
                        encrypted_password: row.get(4)?,
                        nonce: row.get(5)?,
                        created_at: row.get(6)?,
                        updated_at: row.get(7)?,
                    })
                },
            )
            .map_err(|e| format!("Password not found: {}", e))
    }

    pub fn insert_password(
        &self,
        id: &str,
        name: &str,
        url: &str,
        username: &str,
        encrypted_password: &str,
        nonce: &str,
        now: &str,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO passwords (id, name, url, username, encrypted_password, nonce, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                params![id, name, url, username, encrypted_password, nonce, now],
            )
            .map_err(|e| format!("Insert failed: {}", e))?;
        Ok(())
    }

    pub fn update_password(
        &self,
        id: &str,
        name: &str,
        url: &str,
        username: &str,
        encrypted_password: &str,
        nonce: &str,
        now: &str,
    ) -> Result<(), String> {
        let affected = self
            .conn
            .execute(
                "UPDATE passwords SET name = ?1, url = ?2, username = ?3, encrypted_password = ?4, nonce = ?5, updated_at = ?6 WHERE id = ?7",
                params![name, url, username, encrypted_password, nonce, now, id],
            )
            .map_err(|e| format!("Update failed: {}", e))?;

        if affected == 0 {
            return Err("Password not found".to_string());
        }
        Ok(())
    }

    pub fn delete_password(&self, id: &str) -> Result<(), String> {
        let affected = self
            .conn
            .execute("DELETE FROM passwords WHERE id = ?1", params![id])
            .map_err(|e| format!("Delete failed: {}", e))?;

        if affected == 0 {
            return Err("Password not found".to_string());
        }
        Ok(())
    }

    pub fn delete_all_passwords(&self) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM passwords", [])
            .map_err(|e| format!("Delete all failed: {}", e))?;
        Ok(())
    }

    // ---- Settings ----

    pub fn count_passwords(&self) -> Result<usize, String> {
        let count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM passwords", [], |row| row.get(0))
            .map_err(|e| format!("Count failed: {}", e))?;
        Ok(count as usize)
    }

    pub fn get_setting(&self, key: &str, default: &str) -> String {
        self.conn
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![key],
                |row| row.get::<_, String>(0),
            )
            .unwrap_or_else(|_| default.to_string())
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES (?1, ?2)",
                params![key, value],
            )
            .map_err(|e| format!("Failed to save setting: {}", e))?;
        Ok(())
    }

    pub fn get_all_password_records(&self) -> Result<Vec<PasswordRecord>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, name, url, username, encrypted_password, nonce, created_at, updated_at FROM passwords")
            .map_err(|e| format!("Query preparation failed: {}", e))?;

        let records: Vec<PasswordRecord> = stmt
            .query_map([], |row| {
                Ok(PasswordRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    url: row.get(2)?,
                    username: row.get(3)?,
                    encrypted_password: row.get(4)?,
                    nonce: row.get(5)?,
                    created_at: row.get(6)?,
                    updated_at: row.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect();

        Ok(records)
    }
}
