English | [简体中文](README.zh-CN.md)

# lindb

**Pure-Lin embeddable single-file relational database (`lindb.Embedded` + `lindb.Database`) and standalone PostgreSQL Wire Protocol v3.0 server (`v0.4.1`) — powered by `smart-socket` unified PG-Wire v3 TCP/TLS 1.3 (`Protocol`, `SharedBytes`, pooled response buffers) with native TLS 1.3 (+ optional mTLS) `SSLRequest` upgrade, 4KB Slotted-Page B+Tree with composite leftmost-prefix indexes, `ALTER TABLE`, Foreign Keys (`RESTRICT`/`CASCADE`/`SET NULL`), `IN`/scalar subqueries, CRC32C WAL crash recovery & chaos-verified durability, MVCC Snapshot Isolation, `SCRAM-SHA-256`, and Prometheus/OpenTelemetry observability.**

- **100% Pure Lin (Zero FFI)**: Zero `std.ffi`/`core.ffi`/`@Extern`/`@Link` dependencies; 2 audited `// SAFETY:` `core.mem` copy/zero sites in `src/storage/slotted_page.lin` verified clean under `--ubsan`; built on pure-Lin community crates (`storage`, `smart-socket`, `tls`, `otel`, `prometheus`).
- **Dual Mode (Ergonomic `lindb.Embedded` Library + Single-Binary PG v3.0 Server)**: Embed `lindb.Embedded` (`Open`, `OpenMemory`, `OpenFile`, `Prepare`, `QueryOne`, `ExecScript`, `WithTx`) or `lindb.Database` directly in-process, or launch the standalone `lindb` binary.

## Installation

Requires **Lin `>=0.22.0`**.

```toml
[dependencies]
lindb = { pkg = "lin-community/lindb", version = "^0.4.1" }
```

## Embedded Quick Start (`lindb.Embedded`)

```lin
import lindb

fun RunEmbedded() -> Unit ! lindb.DbError {
	let db = try lindb.Embedded.OpenMemory()
	defer { _ = db.Close() }
	_ = try db.ExecScript(
		"CREATE TABLE users (id BIGINT PRIMARY KEY, name TEXT NOT NULL);" +
			"INSERT INTO users VALUES (1, 'alice');",
	)
	let stmt = try db.Prepare("SELECT name FROM users WHERE id = $1")
	if let .Some(row) = try stmt.QueryOne([.Int(1)]) {
		Println(row[0].AsText() ?? "")
	}
	try db.WithTx { tx =>
		_ = try tx.ExecParams("INSERT INTO users VALUES ($1, $2)", [.Int(2), .Text("bob")])
		.Ok(.())
	}
}
```

## Architecture & Directory Layout (`src/` Acyclic DAG)

```text
lindb/
├── cmd/lindb/main.lin           # Standalone PG v3.0 CLI binary
└── src/
    ├── lindb.lin                # Root facade re-exporting public APIs (incl. Embedded)
    ├── storage/                 # types, value, codec, slotted_page, btree*, mvcc, backend, lock_threads (Mutex)
    ├── sql/                     # lexer, ast, parser*, expr_eval, planner, database, embedded, ddl/dml/mvcc
    ├── wire/                    # pg_codec, pg_session, smart_dispatch, pg_server, tls, scram, mem_limit
    └── telemetry/observability.lin # Prometheus metrics & OTel W3C tracing
```

## Standalone PG v3.0 Server

```bash
lin build cmd/lindb --opt speed --strip -o lindb

./lindb \
  --listen 127.0.0.1:5432 \
  --data ./app.lindb \
  --user postgres \
  --password 'change-me-strong-secret' \
  --tls-cert ./server.pem \
  --tls-key ./server.key \
  --tls-require
```

## Verified Quality & Benchmarks (`v0.4.1`)

Measured on `aarch64-macos` (`lin 0.22.0`):

- **Test & Sanitizer Matrix (`v0.4.1`)**: `34/34` passed across default, `--opt speed`, `--race`, and `--ubsan` (including multi-statement transaction rollback, MVCC First-Committer-Wins conflict, truncated/corrupt-CRC WAL tail recovery, SQL/constraint boundary rejection, and concurrent `Embedded` reader/writer conservation tests); `check --deny-warnings --include-tests` `0` warnings; all `.lin` files `<= 600L`; `semver-check --rev 0.4.0` `0 breaking, 0 minor`.
- **Microbenchmarks (`--opt speed --time 100ms --samples 3`)**: `BenchBtreePointLookup2k` **`1.4 us`** (`96 B`, `2 allocs`) · `BenchBtreeInsertBatch` **`67.4 us`** (`29.0 MB/s`) · `BenchSqlParameterizedSelect` **`3.1 us`** (`384 B`, `8 allocs`) · `BenchWalCommitBatch` **`2.1 us`** (`183.7 MB/s`, `0 B`, `0 allocs`) · `BenchPgWireFrameParse` **`30.4 ns`** (`1.65 GB/s`, `0 B`, `0 allocs`).
- **Concurrent Stress & Fault-Injection Soak (`63.0s`, `aarch64-macos`, `--opt speed`)**: `10` concurrent workers (`6` writers + `4` readers) over file-backed `lindb.Embedded` + WAL executed **`37,960` ops** (`602 ops/s`, `p50 2.88 ms`, `p95 99.60 ms`, `p99 242.00 ms`, peak RSS **`61.62 MiB`**) across `12` crash/reopen fault-injection rounds (`12/12` torn WAL tails recovered cleanly, `12/12` bit-flipped CRC32C frames rejected fail-closed, `12/12` clean WAL restores verified, **`0` errors/panics/leaks**). *Note: 24-hour `x86_64-linux` soak was not run.*

## Security & Scope Boundaries

- **Fail-Closed TLS & Auth**: Invalid PEM, mismatched private key, `requireClientAuth` without CA, or `--tls-require` without `--tls-cert`/`--tls-key` fail closed at startup. `SCRAM-SHA-256` uses `crypto.ConstantTimeEq` and `crypto.Zeroize()`.
- **DoS & Integrity Caps**: Per-page & WAL CRC32C verification, native `Mutex`-backed `DbLock`, `smart-socket` bounded `ReadBuffer`/`WriteBuffer` with `CloseSession` backpressure, `MAX_EXPR_DEPTH = 64`, `MAX_SUBQUERY_DEPTH = 8`, `MAX_FK_CASCADE_DEPTH = 16`, `MAX_SQL_BYTES = 1 MiB`, `MAX_PG_MSG_LEN = 16 MiB`, `MAX_PREPARED_STMTS = 256`, `MAX_PORTALS = 256`.
- **Honest Scope**: Single-node embedded/OLTP engine supporting 4KB slotted-page rows (`<= 1900 B`), composite indexes, `ALTER TABLE`, foreign keys, non-correlated `IN`/scalar subqueries, `INNER`/`LEFT JOIN`, `GROUP BY`/`HAVING`, and MVCC Snapshot Isolation. Correlated subqueries, CTEs, window functions, and `pg_catalog` introspection tables remain out of v0.4 scope. `PgServer` exposes metrics/traces via API without a separate HTTP `/metrics` port.

## License

Apache-2.0 — see [LICENSE](LICENSE).
