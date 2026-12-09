//! Small, typed query boundaries shared by the RBatis repositories.
//!
//! SQLite TEXT is selected as BLOB where its spelling must be lossless: the
//! driver otherwise interprets JSON-looking strings. Binary parameters are
//! always explicit `Value::Binary`; SQL is never rewritten or split here.
use rbatis::executor::{Executor, RBatisTxExecutorGuard};
use rbatis::{Error, RBatis};
use rbs::Value;
use serde::{de::DeserializeOwned, Serialize};

pub type Result<T> = std::result::Result<T, Error>;

#[macro_export]
macro_rules! sql_params {
    ($($value:expr),* $(,)?) => { vec![$($crate::sql::bind(&$value)),*] };
}

/// Parameters in these repositories are primitive values, options or Values.
pub fn bind<T: Serialize + ?Sized>(value: &T) -> Value {
    rbs::value!(value)
}

#[derive(Debug)]
pub struct Row {
    cells: Vec<(String, Value)>,
}

impl Row {
    pub fn get<T: SqlValue>(&self, index: usize) -> Result<T> {
        let (_, value) = self
            .cells
            .get(index)
            .ok_or_else(|| Error::from("SQLite result column is missing"))?;
        T::from_sql(value)
    }

    pub fn named<T: SqlValue>(&self, name: &str) -> Result<T> {
        let (_, value) = self
            .cells
            .iter()
            .find(|(key, _)| key == name)
            .ok_or_else(|| Error::from("SQLite result column is missing"))?;
        T::from_sql(value)
    }
}

pub trait SqlValue: Sized {
    fn from_sql(value: &Value) -> Result<Self>;
}

impl SqlValue for String {
    fn from_sql(value: &Value) -> Result<Self> {
        match value {
            Value::String(text) => Ok(text.clone()),
            Value::Binary(bytes) => String::from_utf8(bytes.clone())
                .map_err(|_| Error::from("SQLite TEXT is not valid UTF-8")),
            _ => Err(Error::from("SQLite result is not TEXT")),
        }
    }
}

impl SqlValue for Vec<u8> {
    fn from_sql(value: &Value) -> Result<Self> {
        match value {
            Value::Binary(bytes) => Ok(bytes.clone()),
            _ => Err(Error::from("SQLite result is not a binary BLOB")),
        }
    }
}

impl<T: SqlValue> SqlValue for Option<T> {
    fn from_sql(value: &Value) -> Result<Self> {
        if value.is_null() {
            Ok(None)
        } else {
            T::from_sql(value).map(Some)
        }
    }
}

impl SqlValue for Value {
    fn from_sql(value: &Value) -> Result<Self> {
        Ok(value.clone())
    }
}

fn integer(value: &Value) -> Result<i128> {
    match value {
        Value::I32(number) => Ok((*number).into()),
        Value::I64(number) => Ok((*number).into()),
        Value::U32(number) => Ok((*number).into()),
        Value::U64(number) => Ok((*number).into()),
        _ => Err(Error::from("SQLite result is not an INTEGER")),
    }
}

macro_rules! integer_values {
    ($($ty:ty),*) => { $(impl SqlValue for $ty {
        fn from_sql(value: &Value) -> Result<Self> {
            Self::try_from(integer(value)?).map_err(|_| Error::from("SQLite INTEGER is outside the supported range"))
        }
    })* };
}
integer_values!(i8, u8, i16, u16, i32, u32, i64, u64, isize, usize);

impl SqlValue for f64 {
    fn from_sql(value: &Value) -> Result<Self> {
        match value {
            Value::F64(number) => Ok(*number),
            Value::F32(number) => Ok((*number).into()),
            _ => Ok(integer(value)? as f64),
        }
    }
}

impl SqlValue for f32 {
    fn from_sql(value: &Value) -> Result<Self> {
        Ok(f64::from_sql(value)? as f32)
    }
}

impl SqlValue for bool {
    fn from_sql(value: &Value) -> Result<Self> {
        match value {
            Value::Bool(boolean) => Ok(*boolean),
            _ => Ok(integer(value)? != 0),
        }
    }
}

pub async fn query<T: DeserializeOwned>(
    executor: &dyn Executor,
    sql: &str,
    args: Vec<Value>,
) -> Result<T> {
    rbatis::decode(executor.query(sql, args).await?)
}

pub async fn rows(executor: &dyn Executor, sql: &str, args: Vec<Value>) -> Result<Vec<Row>> {
    let Value::Array(rows) = executor.query(sql, args).await? else {
        return Err(Error::from("SQLite query did not return rows"));
    };
    rows.into_iter()
        .map(|row| {
            let Value::Map(map) = row else {
                return Err(Error::from("SQLite query returned an invalid row"));
            };
            let cells = map
                .0
                .into_iter()
                .map(|(key, value)| {
                    let Value::String(key) = key else {
                        return Err(Error::from("SQLite result column name is invalid"));
                    };
                    Ok((key, value))
                })
                .collect::<Result<Vec<_>>>()?;
            Ok(Row { cells })
        })
        .collect()
}

pub async fn optional(executor: &dyn Executor, sql: &str, args: Vec<Value>) -> Result<Option<Row>> {
    Ok(rows(executor, sql, args).await?.into_iter().next())
}

pub async fn one(executor: &dyn Executor, sql: &str, args: Vec<Value>) -> Result<Row> {
    optional(executor, sql, args)
        .await?
        .ok_or_else(|| Error::from("Query returned no rows"))
}

pub async fn scalar<T: SqlValue>(
    executor: &dyn Executor,
    sql: &str,
    args: Vec<Value>,
) -> Result<T> {
    one(executor, sql, args).await?.get(0)
}

pub async fn script(executor: &dyn Executor, sql: &str) -> Result<()> {
    executor.exec(sql, vec![]).await?;
    Ok(())
}

fn guarded(tx: rbatis::executor::RBatisTxExecutor) -> RBatisTxExecutorGuard {
    tx.defer_async(|tx| async move {
        if !tx.done() {
            let _ = tx.rollback().await;
        }
    })
}

/// Writers reserve SQLite's write lock before checking CAS or dependent rows.
pub async fn begin(rb: &RBatis) -> Result<RBatisTxExecutorGuard> {
    let connection = rb.acquire().await?;
    let tx = guarded(rbatis::executor::RBatisTxExecutor::new(
        connection.id,
        connection,
    ));
    // Install the rollback guard before the worker receives BEGIN: dropping a
    // queued request does not prevent SQLite from eventually executing it.
    tx.exec("BEGIN IMMEDIATE TRANSACTION", vec![]).await?;
    Ok(tx)
}

pub async fn read(rb: &RBatis) -> Result<RBatisTxExecutorGuard> {
    let connection = rb.acquire().await?;
    let tx = guarded(rbatis::executor::RBatisTxExecutor::new(
        connection.id,
        connection,
    ));
    tx.exec("BEGIN TRANSACTION", vec![]).await?;
    Ok(tx)
}

/// Explicitly finish ordinary error paths; the guard also rolls back if the
/// owning future is cancelled before reaching this boundary.
pub async fn finish<T, E: From<Error>>(
    tx: &RBatisTxExecutorGuard,
    result: std::result::Result<T, E>,
) -> std::result::Result<T, E> {
    match result {
        Ok(value) => {
            if let Err(error) = tx.commit().await {
                tx.rollback().await.map_err(E::from)?;
                return Err(E::from(error));
            }
            Ok(value)
        }
        Err(error) => {
            tx.rollback().await.map_err(E::from)?;
            Err(error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn preserves_text_spelling_binary_bytes_and_numbered_parameters() {
        let rb = crate::db::open_memory().await;
        script(
            &rb,
            "CREATE TABLE typed_rows (id INTEGER PRIMARY KEY, text_value TEXT, data BLOB)",
        )
            .await
            .unwrap();
        for (id, text) in ["null", "{\"key\": 1}", "[1, 2]", "文献🙂", ""]
            .iter()
            .enumerate()
        {
            let bytes = vec![0, 255, 128, id as u8];
            rb.exec(
                "INSERT INTO typed_rows VALUES (?1, ?2, ?3)",
                crate::sql_params![id, text, Value::Binary(bytes.clone())],
            )
                .await
                .unwrap();
            let row = one(&rb, "SELECT id, CAST(text_value AS BLOB) AS text_value, data FROM typed_rows WHERE id = ?1 OR id = ?1", crate::sql_params![id]).await.unwrap();
            assert_eq!(row.get::<usize>(0).unwrap(), id);
            assert_eq!(row.named::<String>("text_value").unwrap(), *text);
            assert_eq!(row.get::<Vec<u8>>(2).unwrap(), bytes);
        }
        assert!(Vec::<u8>::from_sql(&Value::Array(vec![Value::I64(1)])).is_err());
        assert!(u64::from_sql(&Value::I64(-1)).is_err());
    }

    #[tokio::test]
    async fn failed_and_cancelled_transactions_release_the_single_connection_after_rollback() {
        let rb = crate::db::open_memory().await;
        script(&rb, "CREATE TABLE atomic_values (id INTEGER)")
            .await
            .unwrap();
        let tx = begin(&rb).await.unwrap();
        tx.exec("INSERT INTO atomic_values VALUES (1)", vec![])
            .await
            .unwrap();
        let result: Result<()> = finish(&tx, Err(Error::from("expected failure"))).await;
        assert!(result.is_err());
        drop(tx);
        assert_eq!(
            scalar::<i64>(&rb, "SELECT count(*) FROM atomic_values", vec![])
                .await
                .unwrap(),
            0
        );
        let other = rb.clone();
        let (ready, started) = tokio::sync::oneshot::channel();
        let job = tokio::spawn(async move {
            let tx = begin(&other).await.unwrap();
            tx.exec("INSERT INTO atomic_values VALUES (2)", vec![])
                .await
                .unwrap();
            let _ = ready.send(());
            std::future::pending::<()>().await;
            drop(tx);
        });
        started.await.unwrap();
        job.abort();
        let _ = job.await;
        let count = tokio::time::timeout(
            std::time::Duration::from_secs(3),
            scalar::<i64>(&rb, "SELECT count(*) FROM atomic_values", vec![]),
        )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(count, 0);
    }
}
