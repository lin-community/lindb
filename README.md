# lindb

[中文文档](README.zh-CN.md)

**Pure-Lin embeddable single-file relational database and standalone PostgreSQL Wire Protocol v3.0 server — featuring a 4KB Slotted-Page B+Tree with per-page CRC32C checksums, CRC32C WAL crash recovery, MVCC snapshot isolation with First-Committer-Wins conflict detection, SQL engine (`JOIN`, `GROUP BY`, `HAVING`, `EXPLAIN`, `$1` parameterized queries), and RFC 5802/7677 `SCRAM-SHA-256` authentication.**

- **100% Pure Safe Lin**: Zero `unsafe`, zero FFI (`std.ffi` / `@Extern` / `@Link`), single pure dependency (`lin-community/storage-kit >= 0.1.0`).
- **Dual Mode (Embeddable Library + Single-Binary PG v3.0 Server)**: Embed `lindb.Database` directly in any Lin application (`:memory:` or single-file + WAL), or launch the standalone `lindb` binary (`2.5 MB` macOS `--strip`, **`1.9 MB` static zero-libc `x86_64-linux` ELF64**, `~5.0 MiB` idle RSS).

## Architecture & Core Modules

| Module | File | Capabilities |
| :--- | :--- | :--- |
| Types & Binary Helpers | `src/types.lin` | PostgreSQL-compatible SQLSTATE `DbError`, `SqlType` -> PG OID mapping, M:N coroutine-safe `DbLock`, overflow-safe checked readers |
| Values & Order Keys | `src/value.lin` | `SqlValue` (`Null`/`Bool`/`Int`/`Float`/`Text`/`Blob`), total-order comparison, iterative O(N*M) `LIKE` matcher, order-preserving binary B+Tree key codec, binary row codec |
| 4KB Slotted-Page B+Tree | `src/page_btree.lin` | Built on `storage-kit` `PageCache[P]` (`MemPageIo` / `FilePageIo`), per-page CRC32C checksums (1-bit tamper -> `Corruption`), zero-alloc in-place slotted insert/update fast path, real leaf & internal node splits with root height growth, ordered `RangeScan` |
| WAL & MVCC Engine | `src/wal_mvcc.lin` | Superblock Page 0 + linked catalog persistence, `storage-kit` CRC32C `WalWriter`/`RecoverAndTruncateWalFile` (torn half-page tail truncation, uncommitted tx rollback, 1-bit mid-WAL tamper detection), MVCC Snapshot Isolation & First-Committer-Wins (`40001`), `CHECKPOINT` |
| SQL Lexer & Parser | `src/sql_parser.lin` | Recursive-descent parser with hard `MAX_EXPR_DEPTH = 64` & `MAX_SQL_BYTES = 1 MiB` DoS caps; `CREATE`/`DROP TABLE`, `CREATE [UNIQUE] INDEX`, `INSERT`/`SELECT`/`UPDATE`/`DELETE`, `INNER`/`LEFT JOIN`, `GROUP BY`/`HAVING`/`ORDER BY`/`LIMIT`/`OFFSET`/`DISTINCT`, `BEGIN`/`COMMIT`/`ROLLBACK`/`CHECKPOINT`/`EXPLAIN`, `$1..$N` placeholders |
| Volcano SQL Executor | `src/executor.lin` | Primary & secondary B+Tree `IndexScan` routing vs `SeqScan`, physical `EXPLAIN` plans, `INNER`/`LEFT JOIN`, hash aggregation, iterative HeapSort `ORDER BY`, `PRIMARY KEY`/`NOT NULL`/`UNIQUE` enforcement, thread-safe `Database` & `TxHandle` APIs |
| PG Wire v3.0 + SCRAM | `src/pg_wire.lin` | Multi-connection `TcpListener` server (`MAX_PG_MSG_LEN = 16 MiB`, `MAX_PREPARED_STMTS = 256`, `MAX_PORTALS = 256`, `maxConns`), `SSLRequest`, `StartupMessage (3.0)`, RFC 5802/7677 `SCRAM-SHA-256` (`crypto.ConstantTimeEq` + `crypto.Zeroize()`), Simple Query (`'Q'`) and Extended Query (`'P'/'B'/'D'/'E'/'C'/'S'/'H'`) |
| Standalone CLI | `cmd/lindb/main.lin` | Single-binary PG v3.0 server (`[[bin]] name = "lindb"`) |

## Quick Start

### 1. Run Standalone PostgreSQL v3.0 Server

```bash
# Build single binary
lin build cmd/lindb --opt speed --strip -o lindb

# Launch persistent single-file DB with SCRAM-SHA-256 authentication
./lindb \
  --listen 127.0.0.1:5432 \
  --data ./app.lindb \
  --user postgres \
  --password 'change-me-strong-secret'
```

Connect with any PostgreSQL v3.0 client (`lin-community/postgres`, `psql`, Node/Python/Go PG drivers):

```bash
psql "postgres://postgres:change-me-strong-secret@127.0.0.1:5432/lindb?sslmode=disable"
```

### 2. Embed as a Pure-Lin Library

```lin
import lindb

pub fun Main() -> I64 {
	let db = match lindb.Database.OpenFile("./app.lindb") {
		.Ok(d) => d
		.Err(e) => {
			Println(e.ToString())
			return 1
		}
	}
	defer _ = db.Close()

	_ = db.Exec("CREATE TABLE IF NOT EXISTS users (id BIGINT PRIMARY KEY, email TEXT UNIQUE NOT NULL)")
	_ = db.ExecParams("INSERT INTO users VALUES ($1, $2)", [.Int(1), .Text("alice@example.com")])

	if let .Ok(res) = db.QueryParams("SELECT id, email FROM users WHERE id = $1", [.Int(1)]) {
		Println("found rows=" + res.rows.Len().ToString())
	}
	0
}
```

## Security & Honest Scope Boundaries

- **Security Guarantees**:
  - **Authentication**: RFC 5802/7677 `SCRAM-SHA-256` (`4096` PBKDF2-HMAC-SHA256 iterations) compares `StoredKey` via `std.crypto.ConstantTimeEq` and scrubs passwords, salted keys, client keys, server keys, and client proofs via `std.crypto.Zeroize()`.
  - **SQL Injection Defense**: Extended Query (`Parse`/`Bind`/`Execute`) and `Database.QueryParams`/`ExecParams` bind typed `SqlValue` parameters directly into AST evaluation with zero SQL string interpolation.
  - **Integrity & DoS Bounds**: Every 4KB page carries a CRC32C checksum verified on load; WAL frames are CRC32C-verified with torn-tail truncation; parser enforces `MAX_EXPR_DEPTH = 64` and `MAX_SQL_BYTES = 1 MiB`; PG wire layer enforces `MAX_PG_MSG_LEN = 16 MiB`, `MAX_PREPARED_STMTS = 256`, `MAX_PORTALS = 256`, and `maxConns`.
- **Honest Scope Declaration**:
  - Focused on single-node OLTP/embedded workloads: supports 4KB single-page rows (cell payload `<= 1900 B`), single-column primary/secondary B+Tree indexes, `INNER`/`LEFT JOIN`, `GROUP BY`/`HAVING`, and MVCC Snapshot Isolation (`REPEATABLE READ` + First-Committer-Wins). Advanced PostgreSQL features such as subqueries/CTEs, window functions, foreign keys, `pg_catalog` introspection tables, and TLS wire termination (currently replies `'N'` to `SSLRequest`) are outside the v0.1 MVP scope.

## Benchmarks & External Interoperability Proof

Measured on Apple Silicon (`lin 0.22.0-dev`, `--opt speed`).

### Microbenchmarks (`lin bench --samples 5 --compare p3_lindb_base`)

| Benchmark | Median | vs Baseline | Throughput | B/op | allocs/op |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `BenchBtreePointLookup2k` | **`4.0 us`** | **`-69.9%`** | — | `158 B` | `4` |
| `BenchBtreeInsertBatch` (64 rows) | **`559.0 us`** | **`-77.4%`** | `3.5 MB/s` | `161.0 KB` | `97` (`-98.9%`) |
| `BenchSqlParameterizedSelect` | **`13.0 us`** | **`-40.1%`** | — | `2.5 KB` | `44` |
| `BenchWalCommitBatch` | **`2.7 us`** | — | **`140.2 MB/s`** | **`0 B`** | **`0`** |
| `BenchPgWireFrameParse` | **`44.4 ns`** | — | **`1.13 GB/s`** | **`0 B`** | **`0`** |

### Gate 7 Real External Clients, SIGKILL Crash Recovery & Concurrent Stress

- **Single Binary Size (`--opt speed`)**: `5.3 MB` unstripped / **`2.5 MB`** (`--strip`, `aarch64-macos`) · **`1.9 MB`** (`x86_64-linux --no-libc --strip` static ELF64)
- **Memory Footprint**: **`4.95 MiB`** (`5,072 KiB`) idle RSS · **`14.6 MiB`** (`14,912 KiB`) peak RSS under 4,200+ concurrent TCP PG v3 ops
- **Interop A (`lin-community/postgres 0.3.0` real TCP + `SCRAM-SHA-256`)**:
  - Wrong password rejected (`28P01`), full DDL + secondary index + 200 parameterized `$1/$2/$3` Extended Query inserts + SQLi guard (`' OR '1'='1` -> 0 rows) + `BEGIN`/`ROLLBACK` + `BEGIN`/`COMMIT` + `INNER JOIN`/`GROUP BY`/`ORDER BY`
  - **`SIGKILL` (`kill -9`) + restart on same `data.lindb` + `data.lindb.wal`**: 100% of 201 committed rows recovered, rolled-back row absent
  - **8-conn concurrent parameterized reads (`4,000` ops)**: **`38,993 TPS`**, **P50 `0.16 ms` (`157 us`)**, **P99 `0.52 ms` (`522 us`)**, `0` errors
  - **4-conn concurrent durable WAL write txs (`200` ops)**: **`10,360 TPS`**, `0` errors
- **Interop B (Independent `node v24.24.0` native `net`+`crypto` TCP PG v3.0 client)**:
  - Verified wrong-password rejection (`28P01`), `SSLRequest` (`'N'`), `StartupMessage (3.0)`, full `SCRAM-SHA-256` with server signature verification, Simple Query (`'Q'`), Extended Query (`Parse` + `Bind($1=201)` + `Describe('P')` + `Execute` + `Sync`), and `Terminate ('X')`.

## License

Apache-2.0 — see [LICENSE](LICENSE).
