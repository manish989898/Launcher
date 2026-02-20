use crate::db::{PasswordEntry, PasswordRecord};
use mongodb::{
    bson::{doc, Bson},
    options::ClientOptions,
    Client, Collection,
};
use serde::{Deserialize, Serialize};

// ---- MongoDB document shape ----

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct MongoPassword {
    #[serde(rename = "_id")]
    pub id: String,
    pub name: String,
    pub url: String,
    pub username: String,
    pub encrypted_password: String,
    pub nonce: String,
    pub created_at: String,
    pub updated_at: String,
}

// ---- MongoStore ----

pub struct MongoStore {
    collection: Collection<MongoPassword>,
}

impl MongoStore {
    pub async fn new(url: &str, db_name: &str) -> Result<Self, String> {
        let opts = ClientOptions::parse(url)
            .await
            .map_err(|e| format!("Invalid MongoDB URL: {}", e))?;
        let client = Client::with_options(opts).map_err(|e| format!("MongoDB client error: {}", e))?;

        // Ping to verify connection
        client
            .database("admin")
            .run_command(doc! { "ping": 1 })
            .await
            .map_err(|e| format!("MongoDB connection failed: {}", e))?;

        let collection = client.database(db_name).collection::<MongoPassword>("passwords");
        Ok(Self { collection })
    }

    pub async fn search_passwords(&self, query: &str) -> Result<Vec<PasswordEntry>, String> {
        use mongodb::bson::Regex;
        use futures_util::TryStreamExt;

        let filter = if query.is_empty() {
            doc! {}
        } else {
            doc! {
                "name": Bson::RegularExpression(Regex {
                    pattern: query.to_string(),
                    options: "i".to_string(),
                })
            }
        };

        let mut cursor = self
            .collection
            .find(filter)
            .await
            .map_err(|e| format!("MongoDB search failed: {}", e))?;

        let mut entries = Vec::new();
        while let Some(doc) = cursor.try_next().await.map_err(|e| e.to_string())? {
            entries.push(PasswordEntry {
                id: doc.id,
                name: doc.name,
                url: doc.url,
                username: doc.username,
                created_at: doc.created_at,
                updated_at: doc.updated_at,
            });
        }
        Ok(entries)
    }

    pub async fn get_password_record(&self, id: &str) -> Result<PasswordRecord, String> {
        let result = self
            .collection
            .find_one(doc! { "_id": id })
            .await
            .map_err(|e| format!("MongoDB get failed: {}", e))?
            .ok_or_else(|| "Password not found".to_string())?;

        Ok(PasswordRecord {
            id: result.id,
            name: result.name,
            url: result.url,
            username: result.username,
            encrypted_password: result.encrypted_password,
            nonce: result.nonce,
            created_at: result.created_at,
            updated_at: result.updated_at,
        })
    }

    pub async fn insert_password(
        &self,
        id: &str,
        name: &str,
        url: &str,
        username: &str,
        encrypted_password: &str,
        nonce: &str,
        now: &str,
    ) -> Result<(), String> {
        let doc = MongoPassword {
            id: id.to_string(),
            name: name.to_string(),
            url: url.to_string(),
            username: username.to_string(),
            encrypted_password: encrypted_password.to_string(),
            nonce: nonce.to_string(),
            created_at: now.to_string(),
            updated_at: now.to_string(),
        };
        self.collection
            .insert_one(doc)
            .await
            .map_err(|e| format!("MongoDB insert failed: {}", e))?;
        Ok(())
    }

    pub async fn update_password(
        &self,
        id: &str,
        name: &str,
        url: &str,
        username: &str,
        encrypted_password: &str,
        nonce: &str,
        now: &str,
    ) -> Result<(), String> {
        let result = self
            .collection
            .update_one(
                doc! { "_id": id },
                doc! { "$set": {
                    "name": name,
                    "url": url,
                    "username": username,
                    "encrypted_password": encrypted_password,
                    "nonce": nonce,
                    "updated_at": now,
                }},
            )
            .await
            .map_err(|e| format!("MongoDB update failed: {}", e))?;

        if result.matched_count == 0 {
            return Err("Password not found".to_string());
        }
        Ok(())
    }

    pub async fn delete_password(&self, id: &str) -> Result<(), String> {
        let result = self
            .collection
            .delete_one(doc! { "_id": id })
            .await
            .map_err(|e| format!("MongoDB delete failed: {}", e))?;

        if result.deleted_count == 0 {
            return Err("Password not found".to_string());
        }
        Ok(())
    }

    pub async fn delete_all_passwords(&self) -> Result<(), String> {
        self.collection
            .delete_many(doc! {})
            .await
            .map_err(|e| format!("MongoDB delete all failed: {}", e))?;
        Ok(())
    }

    pub async fn count_passwords(&self) -> Result<usize, String> {
        let count = self
            .collection
            .count_documents(doc! {})
            .await
            .map_err(|e| format!("MongoDB count failed: {}", e))?;
        Ok(count as usize)
    }

    pub async fn get_all_password_records(&self) -> Result<Vec<PasswordRecord>, String> {
        use futures_util::TryStreamExt;

        let mut cursor = self
            .collection
            .find(doc! {})
            .await
            .map_err(|e| format!("MongoDB find all failed: {}", e))?;

        let mut records = Vec::new();
        while let Some(doc) = cursor.try_next().await.map_err(|e| e.to_string())? {
            records.push(PasswordRecord {
                id: doc.id,
                name: doc.name,
                url: doc.url,
                username: doc.username,
                encrypted_password: doc.encrypted_password,
                nonce: doc.nonce,
                created_at: doc.created_at,
                updated_at: doc.updated_at,
            });
        }
        Ok(records)
    }
}

// ---- Test connection without persisting the client ----
pub async fn test_connection(url: &str, db_name: &str) -> Result<String, String> {
    let opts = ClientOptions::parse(url)
        .await
        .map_err(|e| format!("Invalid URL: {}", e))?;
    let client =
        Client::with_options(opts).map_err(|e| format!("Client error: {}", e))?;
    client
        .database("admin")
        .run_command(doc! { "ping": 1 })
        .await
        .map_err(|e| format!("Connection failed: {}", e))?;

    // Count documents in target collection
    let count = client
        .database(db_name)
        .collection::<MongoPassword>("passwords")
        .count_documents(doc! {})
        .await
        .unwrap_or(0);

    Ok(format!("Connected — {} password(s) in vault", count))
}
