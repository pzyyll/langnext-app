use langnext_native::agent_database::{AgentDatabaseNative, AgentDatabaseValue};

fn text(value: &str) -> AgentDatabaseValue {
    AgentDatabaseValue {
        kind: "text".to_owned(),
        number: None,
        text: Some(value.to_owned()),
        blob: None,
    }
}

fn number(value: f64) -> AgentDatabaseValue {
    AgentDatabaseValue {
        kind: "number".to_owned(),
        number: Some(value),
        text: None,
        blob: None,
    }
}

fn blob(value: &[u8]) -> AgentDatabaseValue {
    AgentDatabaseValue {
        kind: "blob".to_owned(),
        number: None,
        text: None,
        blob: Some(value.to_vec()),
    }
}

#[test]
fn agent_database_committed_writes_survive_reopen_and_rollback_discards_the_second_write() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory
        .path()
        .join("agent.sqlite3")
        .to_string_lossy()
        .to_string();
    let opened = AgentDatabaseNative::open(path.clone());
    assert_eq!(opened.error, None);
    let handle = opened.handle.expect("open handle");
    let schema = AgentDatabaseNative::exec(
        handle,
        "CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT NOT NULL)".to_owned(),
    );
    assert!(schema.ok, "{:?}", schema.error);

    let first = AgentDatabaseNative::begin(handle).transaction.unwrap();
    let inserted = AgentDatabaseNative::run_in_transaction(
        handle,
        first,
        "INSERT INTO notes(body) VALUES (?1)".to_owned(),
        vec![text("committed")],
    );
    assert!(inserted.ok, "{:?}", inserted.error);
    assert!(AgentDatabaseNative::commit(handle, first).ok);

    let second = AgentDatabaseNative::begin(handle).transaction.unwrap();
    let discarded = AgentDatabaseNative::run_in_transaction(
        handle,
        second,
        "INSERT INTO notes(body) VALUES (?1)".to_owned(),
        vec![text("discarded")],
    );
    assert!(discarded.ok, "{:?}", discarded.error);
    assert!(AgentDatabaseNative::rollback(handle, second).ok);

    let third = AgentDatabaseNative::begin(handle).transaction.unwrap();
    let pending = AgentDatabaseNative::run_in_transaction(
        handle,
        third,
        "INSERT INTO notes(body) VALUES (?1)".to_owned(),
        vec![text("closed")],
    );
    assert!(pending.ok, "{:?}", pending.error);
    assert!(
        !AgentDatabaseNative::run(
            handle,
            "INSERT INTO notes(body) VALUES (?1)".to_owned(),
            vec![text("outside")],
        )
        .ok,
        "a non-transaction write must be refused while a transaction is open"
    );
    assert!(AgentDatabaseNative::close(handle));

    let reopened = AgentDatabaseNative::open(path);
    assert_eq!(reopened.error, None);
    let handle = reopened.handle.expect("reopened handle");
    let rows = AgentDatabaseNative::query(
        handle,
        "SELECT body FROM notes ORDER BY id".to_owned(),
        Vec::new(),
    );
    assert!(rows.ok, "{:?}", rows.error);
    assert_eq!(rows.rows.len(), 1);
    assert_eq!(rows.rows[0].columns, vec!["body".to_owned()]);
    assert_eq!(rows.rows[0].values[0].kind, "text");
    assert_eq!(rows.rows[0].values[0].text.as_deref(), Some("committed"));
    assert!(AgentDatabaseNative::close(handle));
}

#[test]
fn agent_database_values_and_change_counts_round_trip() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory
        .path()
        .join("values.sqlite3")
        .to_string_lossy()
        .to_string();
    let opened = AgentDatabaseNative::open(path);
    let handle = opened.handle.expect("open handle");
    assert!(
        AgentDatabaseNative::exec(
            handle,
            "CREATE TABLE values_cases(label TEXT, amount REAL, payload BLOB)".to_owned(),
        )
        .ok
    );
    let inserted = AgentDatabaseNative::run(
        handle,
        "INSERT INTO values_cases(label, amount, payload) VALUES (?1, ?2, ?3)".to_owned(),
        vec![text("row"), number(12.5), blob(&[1, 2, 3])],
    );
    assert!(inserted.ok, "{:?}", inserted.error);
    assert_eq!(inserted.changes, 1);

    let rows = AgentDatabaseNative::query(
        handle,
        "SELECT label, amount, payload FROM values_cases".to_owned(),
        Vec::new(),
    );
    assert!(rows.ok, "{:?}", rows.error);
    let values = &rows.rows[0].values;
    assert_eq!(values[0].text.as_deref(), Some("row"));
    assert_eq!(values[1].number, Some(12.5));
    assert_eq!(values[2].blob.as_deref(), Some([1u8, 2, 3].as_slice()));

    let missing = AgentDatabaseNative::run_in_transaction(
        handle,
        99,
        "INSERT INTO values_cases(label) VALUES (?1)".to_owned(),
        vec![text("nope")],
    );
    assert!(!missing.ok);
    assert!(AgentDatabaseNative::close(handle));
}

#[test]
fn agent_database_uncommitted_writes_stay_isolated_between_connections() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory
        .path()
        .join("isolated.sqlite3")
        .to_string_lossy()
        .to_string();
    let first = AgentDatabaseNative::open(path.clone())
        .handle
        .expect("first handle");
    assert!(
        AgentDatabaseNative::exec(
            first,
            "CREATE TABLE entries(id INTEGER PRIMARY KEY, body TEXT NOT NULL)".to_owned(),
        )
        .ok
    );
    let second = AgentDatabaseNative::open(path)
        .handle
        .expect("second handle");
    let transaction = AgentDatabaseNative::begin(first).transaction.unwrap();
    assert!(
        AgentDatabaseNative::run_in_transaction(
            first,
            transaction,
            "INSERT INTO entries(body) VALUES (?1)".to_owned(),
            vec![text("pending")],
        )
        .ok
    );
    assert_eq!(
        AgentDatabaseNative::query(
            second,
            "SELECT count(*) AS count FROM entries".to_owned(),
            Vec::new()
        )
        .rows[0]
            .values[0]
            .number,
        Some(0.0)
    );
    assert!(AgentDatabaseNative::commit(first, transaction).ok);
    assert_eq!(
        AgentDatabaseNative::query(
            second,
            "SELECT count(*) AS count FROM entries".to_owned(),
            Vec::new()
        )
        .rows[0]
            .values[0]
            .number,
        Some(1.0)
    );
    assert!(AgentDatabaseNative::close(first));
    assert!(AgentDatabaseNative::close(second));
}
