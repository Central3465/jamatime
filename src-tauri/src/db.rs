//! Native SQLite for the desktop app.
//!
//! One connection behind a mutex: the web layer serialises its own
//! transactions and issues BEGIN/COMMIT as statements, which only works if
//! every statement lands on the same connection (pooled SQL plugins cannot
//! guarantee that).

use rusqlite::{types::ValueRef, Connection, ToSql};
use serde_json::{Map, Number, Value};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Manager, State};

pub struct Db {
    conn: Mutex<Option<Connection>>,
    path: Mutex<Option<PathBuf>>,
}

impl Db {
    pub fn new() -> Self {
        Db { conn: Mutex::new(None), path: Mutex::new(None) }
    }
}

fn to_sql(v: &Value) -> Box<dyn ToSql> {
    match v {
        Value::Null => Box::new(rusqlite::types::Null),
        Value::Bool(b) => Box::new(*b as i64),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Box::new(i)
            } else {
                Box::new(n.as_f64().unwrap_or(0.0))
            }
        }
        Value::String(s) => Box::new(s.clone()),
        Value::Array(a) => Box::new(a.iter().map(|x| x.as_u64().unwrap_or(0) as u8).collect::<Vec<u8>>()),
        Value::Object(_) => Box::new(v.to_string()),
    }
}

fn with_conn<T>(db: &State<Db>, f: impl FnOnce(&Connection) -> rusqlite::Result<T>) -> Result<T, String> {
    let guard = db.conn.lock().map_err(|e| e.to_string())?;
    let conn = guard.as_ref().ok_or("database not open")?;
    f(conn).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn db_open(app: tauri::AppHandle, db: State<Db>) -> Result<String, String> {
    let mut guard = db.conn.lock().map_err(|e| e.to_string())?;
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("jamtime.sqlite");
    if guard.is_none() {
        let conn = Connection::open(&path).map_err(|e| e.to_string())?;
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;")
            .map_err(|e| e.to_string())?;
        *guard = Some(conn);
        *db.path.lock().map_err(|e| e.to_string())? = Some(path.clone());
    }
    Ok(path.display().to_string())
}

#[tauri::command]
pub fn db_execute(db: State<Db>, sql: String, params: Vec<Value>) -> Result<usize, String> {
    let boxed: Vec<Box<dyn ToSql>> = params.iter().map(to_sql).collect();
    let refs: Vec<&dyn ToSql> = boxed.iter().map(|b| b.as_ref()).collect();
    with_conn(&db, |c| {
        if params.is_empty() && !sql.trim_start().to_uppercase().starts_with("INSERT") && !sql.trim_start().to_uppercase().starts_with("UPDATE") && !sql.trim_start().to_uppercase().starts_with("DELETE") {
            // DDL / transaction control.
            c.execute_batch(&sql)?;
            Ok(0)
        } else {
            c.execute(&sql, refs.as_slice())
        }
    })
}

#[tauri::command]
pub fn db_select(db: State<Db>, sql: String, params: Vec<Value>) -> Result<Vec<Map<String, Value>>, String> {
    let boxed: Vec<Box<dyn ToSql>> = params.iter().map(to_sql).collect();
    let refs: Vec<&dyn ToSql> = boxed.iter().map(|b| b.as_ref()).collect();
    with_conn(&db, |c| {
        let mut stmt = c.prepare(&sql)?;
        let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
        let rows = stmt.query_map(refs.as_slice(), |row| {
            let mut obj = Map::new();
            for (i, name) in names.iter().enumerate() {
                let v = match row.get_ref(i)? {
                    ValueRef::Null => Value::Null,
                    ValueRef::Integer(n) => Value::Number(n.into()),
                    ValueRef::Real(f) => Number::from_f64(f).map(Value::Number).unwrap_or(Value::Null),
                    ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
                    ValueRef::Blob(b) => Value::Array(b.iter().map(|x| Value::Number((*x).into())).collect()),
                };
                obj.insert(name.clone(), v);
            }
            Ok(obj)
        })?;
        rows.collect()
    })
}

/// Consistent snapshot of the database file (VACUUM INTO), for backups.
#[tauri::command]
pub fn db_export(db: State<Db>) -> Result<Vec<u8>, String> {
    let tmp = std::env::temp_dir().join(format!("jamtime-export-{}.sqlite", std::process::id()));
    let _ = std::fs::remove_file(&tmp);
    with_conn(&db, |c| c.execute("VACUUM INTO ?1", [tmp.display().to_string()]).map(|_| ()))?;
    let bytes = std::fs::read(&tmp).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(&tmp);
    Ok(bytes)
}
