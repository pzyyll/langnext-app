//! Isolated SQLite database for durable agent sessions.
//!
//! The native side owns connections, transaction identity, and rollback on close.
//! SQL text and bindings come only from the app SQLite adapter; the model never
//! reaches them. The database lives in the directory the app chooses, never in the
//! history file.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use nsh_core::prelude::*;
use rusqlite::Connection;
use rusqlite::types::Value as SqlValue;
use rusqlite::types::ValueRef;

/// One bound SQL value; `kind` selects the field that carries it.
#[derive(JsObject)]
pub struct AgentDatabaseValue {
    /// `null`, `number`, `text`, or `blob`.
    pub kind: String,
    pub number: Option<f64>,
    pub text: Option<String>,
    pub blob: Option<Vec<u8>>,
}

/// One result row: column names and values in the same order.
#[derive(JsObject)]
pub struct AgentDatabaseRow {
    pub columns: Vec<String>,
    pub values: Vec<AgentDatabaseValue>,
}

#[derive(JsObject)]
pub struct AgentDatabaseOpenResult {
    pub handle: Option<u64>,
    pub error: Option<String>,
}

#[derive(JsObject)]
pub struct AgentDatabaseExecResult {
    pub ok: bool,
    pub changes: u64,
    pub error: Option<String>,
}

#[derive(JsObject)]
pub struct AgentDatabaseRowsResult {
    pub ok: bool,
    pub rows: Vec<AgentDatabaseRow>,
    pub error: Option<String>,
}

#[derive(JsObject)]
pub struct AgentDatabaseTransactionResult {
    pub ok: bool,
    pub transaction: Option<u64>,
    pub error: Option<String>,
}

struct OpenConnection {
    connection: Connection,
    transaction: Option<u64>,
    next_transaction: u64,
}

type ConnectionMap = Mutex<HashMap<u64, Arc<Mutex<OpenConnection>>>>;

static CONNECTIONS: OnceLock<ConnectionMap> = OnceLock::new();
static NEXT_HANDLE: AtomicU64 = AtomicU64::new(1);

fn connections() -> &'static ConnectionMap {
    CONNECTIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn open_result(handle: Option<u64>, error: Option<String>) -> AgentDatabaseOpenResult {
    AgentDatabaseOpenResult { handle, error }
}

fn exec_result(ok: bool, changes: u64, error: Option<String>) -> AgentDatabaseExecResult {
    AgentDatabaseExecResult { ok, changes, error }
}

fn rows_result(
    ok: bool,
    rows: Vec<AgentDatabaseRow>,
    error: Option<String>,
) -> AgentDatabaseRowsResult {
    AgentDatabaseRowsResult { ok, rows, error }
}

fn tx_result(
    ok: bool,
    transaction: Option<u64>,
    error: Option<String>,
) -> AgentDatabaseTransactionResult {
    AgentDatabaseTransactionResult {
        ok,
        transaction,
        error,
    }
}

/// A category that never contains SQL text, bindings, or file paths.
fn sql_error(error: &rusqlite::Error) -> String {
    match error.sqlite_error_code() {
        Some(code) => format!("sqlite error: {code:?}"),
        None => "sqlite error".to_owned(),
    }
}

fn connection_for(handle: u64) -> Result<Arc<Mutex<OpenConnection>>, String> {
    connections()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(&handle)
        .cloned()
        .ok_or_else(|| "database is not open".to_owned())
}

fn bound_value(value: &AgentDatabaseValue) -> Result<SqlValue, String> {
    match value.kind.as_str() {
        "null" => Ok(SqlValue::Null),
        "number" => {
            let number = value
                .number
                .filter(|number| number.is_finite())
                .ok_or_else(|| "number value required".to_owned())?;
            if number.fract() == 0.0 && number >= i64::MIN as f64 && number <= i64::MAX as f64 {
                Ok(SqlValue::Integer(number as i64))
            } else {
                Ok(SqlValue::Real(number))
            }
        }
        "text" => value
            .text
            .clone()
            .map(SqlValue::Text)
            .ok_or_else(|| "text value required".to_owned()),
        "blob" => value
            .blob
            .clone()
            .map(SqlValue::Blob)
            .ok_or_else(|| "blob value required".to_owned()),
        _ => Err("unsupported value kind".to_owned()),
    }
}

fn bound_values(params: &[AgentDatabaseValue]) -> Result<Vec<SqlValue>, String> {
    params.iter().map(bound_value).collect()
}

fn value_ref(reference: ValueRef<'_>) -> AgentDatabaseValue {
    match reference {
        ValueRef::Null => AgentDatabaseValue {
            kind: "null".to_owned(),
            number: None,
            text: None,
            blob: None,
        },
        ValueRef::Integer(number) => AgentDatabaseValue {
            kind: "number".to_owned(),
            number: Some(number as f64),
            text: None,
            blob: None,
        },
        ValueRef::Real(number) => AgentDatabaseValue {
            kind: "number".to_owned(),
            number: Some(number),
            text: None,
            blob: None,
        },
        ValueRef::Text(text) => AgentDatabaseValue {
            kind: "text".to_owned(),
            number: None,
            text: Some(String::from_utf8_lossy(text).into_owned()),
            blob: None,
        },
        ValueRef::Blob(blob) => AgentDatabaseValue {
            kind: "blob".to_owned(),
            number: None,
            text: None,
            blob: Some(blob.to_vec()),
        },
    }
}

fn read_rows(
    connection: &Connection,
    sql: &str,
    params: Vec<SqlValue>,
) -> Result<Vec<AgentDatabaseRow>, String> {
    let mut statement = connection.prepare(sql).map_err(|error| sql_error(&error))?;
    let columns = statement
        .column_names()
        .map(|name| name.to_owned())
        .collect::<Vec<_>>();
    let mut rows = statement
        .query(rusqlite::params_from_iter(params))
        .map_err(|error| sql_error(&error))?;
    let mut result = Vec::new();
    while let Some(row) = rows.next().map_err(|error| sql_error(&error))? {
        let mut values = Vec::with_capacity(columns.len());
        for index in 0..columns.len() {
            let reference = row.get_ref(index).map_err(|error| sql_error(&error))?;
            values.push(value_ref(reference));
        }
        result.push(AgentDatabaseRow {
            columns: columns.clone(),
            values,
        });
    }
    Ok(result)
}

fn run_statement(connection: &Connection, sql: &str, params: Vec<SqlValue>) -> Result<u64, String> {
    let mut statement = connection.prepare(sql).map_err(|error| sql_error(&error))?;
    let changes = statement
        .execute(rusqlite::params_from_iter(params))
        .map_err(|error| sql_error(&error))?;
    Ok(changes as u64)
}

fn query_in(
    connection: &Connection,
    sql: &str,
    params: &[AgentDatabaseValue],
) -> AgentDatabaseRowsResult {
    let values = match bound_values(params) {
        Ok(values) => values,
        Err(error) => return rows_result(false, Vec::new(), Some(error)),
    };
    match read_rows(connection, sql, values) {
        Ok(rows) => rows_result(true, rows, None),
        Err(error) => rows_result(false, Vec::new(), Some(error)),
    }
}

fn execute_in(
    connection: &Connection,
    sql: &str,
    params: &[AgentDatabaseValue],
) -> AgentDatabaseExecResult {
    let values = match bound_values(params) {
        Ok(values) => values,
        Err(error) => return exec_result(false, 0, Some(error)),
    };
    match run_statement(connection, sql, values) {
        Ok(changes) => exec_result(true, changes, None),
        Err(error) => exec_result(false, 0, Some(error)),
    }
}

fn transaction_check(connection: &OpenConnection, transaction: u64) -> Result<(), String> {
    if connection.transaction == Some(transaction) {
        Ok(())
    } else {
        Err("transaction is not active".to_owned())
    }
}

/// Native SQLite operations used by the app-owned Chord database adapter.
#[module]
pub struct AgentDatabaseNative;

#[module]
impl AgentDatabaseNative {
    /// Opens one isolated database file, creating its directory and WAL mode.
    pub fn open(path: String) -> AgentDatabaseOpenResult {
        if path.trim().is_empty() {
            return open_result(None, Some("database path is required".to_owned()));
        }
        if let Some(parent) = Path::new(&path).parent()
            && let Err(error) = std::fs::create_dir_all(parent)
        {
            return open_result(
                None,
                Some(format!("could not create database directory: {error}")),
            );
        }
        let connection = match Connection::open(&path) {
            Ok(connection) => connection,
            Err(error) => return open_result(None, Some(sql_error(&error))),
        };
        if let Err(error) = connection.busy_timeout(Duration::from_secs(5)) {
            return open_result(None, Some(sql_error(&error)));
        }
        if let Err(error) = connection.execute_batch(
            "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;",
        ) {
            return open_result(None, Some(sql_error(&error)));
        }
        let handle = NEXT_HANDLE.fetch_add(1, Ordering::Relaxed);
        let opened = Arc::new(Mutex::new(OpenConnection {
            connection,
            transaction: None,
            next_transaction: 1,
        }));
        connections()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(handle, opened);
        open_result(Some(handle), None)
    }

    /// Runs SQL text without bindings (migrations); a transaction must not be active.
    pub fn exec(handle: u64, sql: String) -> AgentDatabaseExecResult {
        let opened = match connection_for(handle) {
            Ok(opened) => opened,
            Err(error) => return exec_result(false, 0, Some(error)),
        };
        let connection = opened
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if connection.transaction.is_some() {
            return exec_result(false, 0, Some("transaction is active".to_owned()));
        }
        match connection.connection.execute_batch(&sql) {
            Ok(()) => exec_result(true, 0, None),
            Err(error) => exec_result(false, 0, Some(sql_error(&error))),
        }
    }

    /// Runs SQL text without bindings inside the open transaction (migrations).
    pub fn exec_in_transaction(
        handle: u64,
        transaction: u64,
        sql: String,
    ) -> AgentDatabaseExecResult {
        let opened = match connection_for(handle) {
            Ok(opened) => opened,
            Err(error) => return exec_result(false, 0, Some(error)),
        };
        let connection = opened
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Err(error) = transaction_check(&connection, transaction) {
            return exec_result(false, 0, Some(error));
        }
        match connection.connection.execute_batch(&sql) {
            Ok(()) => exec_result(true, 0, None),
            Err(error) => exec_result(false, 0, Some(sql_error(&error))),
        }
    }

    /// Runs one statement outside a transaction.
    pub fn run(
        handle: u64,
        sql: String,
        params: Vec<AgentDatabaseValue>,
    ) -> AgentDatabaseExecResult {
        let opened = match connection_for(handle) {
            Ok(opened) => opened,
            Err(error) => return exec_result(false, 0, Some(error)),
        };
        let connection = opened
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if connection.transaction.is_some() {
            return exec_result(false, 0, Some("transaction is active".to_owned()));
        }
        execute_in(&connection.connection, &sql, &params)
    }

    /// Runs one statement inside the open transaction.
    pub fn run_in_transaction(
        handle: u64,
        transaction: u64,
        sql: String,
        params: Vec<AgentDatabaseValue>,
    ) -> AgentDatabaseExecResult {
        let opened = match connection_for(handle) {
            Ok(opened) => opened,
            Err(error) => return exec_result(false, 0, Some(error)),
        };
        let connection = opened
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Err(error) = transaction_check(&connection, transaction) {
            return exec_result(false, 0, Some(error));
        }
        execute_in(&connection.connection, &sql, &params)
    }

    /// Runs a query outside a transaction.
    pub fn query(
        handle: u64,
        sql: String,
        params: Vec<AgentDatabaseValue>,
    ) -> AgentDatabaseRowsResult {
        let opened = match connection_for(handle) {
            Ok(opened) => opened,
            Err(error) => return rows_result(false, Vec::new(), Some(error)),
        };
        let connection = opened
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if connection.transaction.is_some() {
            return rows_result(false, Vec::new(), Some("transaction is active".to_owned()));
        }
        query_in(&connection.connection, &sql, &params)
    }

    /// Runs a query inside the open transaction.
    pub fn query_in_transaction(
        handle: u64,
        transaction: u64,
        sql: String,
        params: Vec<AgentDatabaseValue>,
    ) -> AgentDatabaseRowsResult {
        let opened = match connection_for(handle) {
            Ok(opened) => opened,
            Err(error) => return rows_result(false, Vec::new(), Some(error)),
        };
        let connection = opened
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Err(error) = transaction_check(&connection, transaction) {
            return rows_result(false, Vec::new(), Some(error));
        }
        query_in(&connection.connection, &sql, &params)
    }

    /// Starts a deferred-write transaction and returns its identifier.
    pub fn begin(handle: u64) -> AgentDatabaseTransactionResult {
        let opened = match connection_for(handle) {
            Ok(opened) => opened,
            Err(error) => return tx_result(false, None, Some(error)),
        };
        let mut connection = opened
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if connection.transaction.is_some() {
            return tx_result(false, None, Some("transaction is active".to_owned()));
        }
        if let Err(error) = connection.connection.execute_batch("BEGIN IMMEDIATE") {
            return tx_result(false, None, Some(sql_error(&error)));
        }
        let transaction = connection.next_transaction;
        connection.next_transaction += 1;
        connection.transaction = Some(transaction);
        tx_result(true, Some(transaction), None)
    }

    /// Commits the open transaction.
    pub fn commit(handle: u64, transaction: u64) -> AgentDatabaseTransactionResult {
        let opened = match connection_for(handle) {
            Ok(opened) => opened,
            Err(error) => return tx_result(false, None, Some(error)),
        };
        let mut connection = opened
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Err(error) = transaction_check(&connection, transaction) {
            return tx_result(false, None, Some(error));
        }
        match connection.connection.execute_batch("COMMIT") {
            Ok(()) => {
                connection.transaction = None;
                tx_result(true, Some(transaction), None)
            }
            Err(error) => tx_result(false, None, Some(sql_error(&error))),
        }
    }

    /// Rolls the open transaction back.
    pub fn rollback(handle: u64, transaction: u64) -> AgentDatabaseTransactionResult {
        let opened = match connection_for(handle) {
            Ok(opened) => opened,
            Err(error) => return tx_result(false, None, Some(error)),
        };
        let mut connection = opened
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Err(error) = transaction_check(&connection, transaction) {
            return tx_result(false, None, Some(error));
        }
        match connection.connection.execute_batch("ROLLBACK") {
            Ok(()) => {
                connection.transaction = None;
                tx_result(true, Some(transaction), None)
            }
            Err(error) => tx_result(false, None, Some(sql_error(&error))),
        }
    }

    /// Rolls back any open transaction and closes the connection.
    pub fn close(handle: u64) -> bool {
        let opened = connections()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&handle);
        let Some(opened) = opened else {
            return false;
        };
        let connection = opened
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if connection.transaction.is_some() {
            let _ = connection.connection.execute_batch("ROLLBACK");
        }
        true
    }
}
