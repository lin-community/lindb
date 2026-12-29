English | [简体中文](README.zh-CN.md)

# lindb

**Pure-Lin embeddable single-file relational database and standalone PostgreSQL Wire Protocol v3.0 server (`v0.3.0`) — powered by `smart-socket` unified PG-Wire v3 TCP/TLS 1.3 (`Protocol`, `SharedBytes`, pooled response buffers) with native TLS 1.3 (+ optional mTLS) `SSLRequest` upgrade, 4KB Slotted-Page B+Tree with composite leftmost-prefix indexes, `ALTER TABLE`, Foreign Keys (`RESTRICT`/`CASCADE`/`SET NULL`), `IN`/scalar subqueries, CRC32C WAL crash recovery & chaos-verified durability, MVCC Snapshot Isolation, `SCRAM-SHA-256`, and Prometheus/OpenTelemetry observability.**

- **100% Pure Safe Lin**: Zero `unsafe`, zero FFI (`std.ffi` / `@Extern` / `@Link`), built on pure-Lin community crates (`storage-kit`, `smart-socket`, `tls`, `otel`, `prometheus`).
- **Dual Mode (Embeddable Library + Single-Binary PG v3.0 Server)**: Embed `lindb.Database` directly (`:memory:` or single-file + WAL), or launch the standalone `lindb` binary.

## Installation

Requires **Lin `>=0.22.0`**.

```toml
[dependencies]
lindb = { pkg = "lin-community/lindb", version = "0.3.0" }
```

## Architecture & Directory Layout (`src/` Acyclic DAG)

```text
lindb/
├── cmd/lindb/main.lin           # Standalone PG v3.0 CLI binary
└── src/
    ├── lindb.lin                # Root facade re-exporting public APIs
    ├── storage/                 # types.lin, value.lin, page_btree.lin, wal_mvcc.lin
    ├── sql/                     # sql_parser.lin, executor.lin
    ├── wire/                    # pg_wire.lin, smart_pg_wire.lin (smart-socket + TLS 1.3 SSLRequest)
    └── telemetry/observability.lin # Prometheus metrics & OTel W3C tracing
```

| Module | File | Capabilities |
| :--- | :--- | :--- |
| Types & Binary Helpers | `src/storage/types.lin` | PostgreSQL SQLSTATE `DbError`, `SqlType` -> PG OID mapping, `FkOnDelete`, `ForeignKeyDef`, composite `IndexDef`, `DbLock`, overflow-safe checked readers |
| Values & Order Keys | `src/storage/value.lin` | `SqlValue`, total-order comparison, iterative `LIKE`, order-preserving single & composite binary B+Tree keys, prefix-end bounds, binary row codec |
| 4KB Slotted-Page B+Tree | `src/storage/page_btree.lin` | `storage-kit` `PageCache[P]`, per-page CRC32C checksums, in-place slotted insert/update fast path, leaf/internal splits, ordered `RangeScan` |
| WAL & MVCC Engine | `src/storage/wal_mvcc.lin` | Superblock v2 + linked catalog persistence (defaults, FKs, composite indexes), CRC32C WAL (`WAL_OP_ALTER_TABLE`, crash recovery & torn-tail truncation across stale data files), MVCC Snapshot Isolation & First-Committer-Wins (`40001`), `CHECKPOINT` |
| SQL Lexer & Parser | `src/sql/sql_parser.lin` | Recursive-descent parser (`MAX_EXPR_DEPTH = 64`, `MAX_SUBQUERY_DEPTH = 8`, `MAX_SQL_BYTES = 1 MiB`); `CREATE`/`DROP`/`ALTER TABLE` (`ADD`/`DROP`/`RENAME COLUMN`, `RENAME TO`), composite `CREATE [UNIQUE] INDEX`, `FOREIGN KEY ... ON DELETE RESTRICT\|CASCADE\|SET NULL`, `IN`/scalar subqueries, `JOIN`, `GROUP BY`/`HAVING`, `EXPLAIN`, `$1..$N` |
| Volcano SQL Executor | `src/sql/executor.lin` | PK & composite leftmost-prefix `IndexScan` routing vs `SeqScan`, physical `EXPLAIN`, `ALTER TABLE` atomic rewrite/WAL, FK enforcement (`23503`/`2BP01`) with atomic cascade/rollback, subquery materialization (`>1` row -> `21000`), `Database` & `TxHandle` APIs |
| Unified `smart-socket` PG Wire v3.0 + TLS 1.3 + SCRAM | `src/wire/smart_pg_wire.lin`, `src/wire/pg_wire.lin` | `SmartPgServer` & `PgServer` (`useSmartSocket: true` default + legacy listener compatibility), `NewPgWireProtocol`, `PgStaticFrames` (`SharedBytes`), `PgBufferPool`, `CustomTransport` `SSLRequest (80877103)` -> `'S'` RFC 8446 TLS 1.3 (+ optional mTLS) upgrade via `tls 0.5.0`, `--tls-require` plaintext rejection (`28000`), RFC 5802/7677 `SCRAM-SHA-256`, Simple & Extended Query, automatic MVCC rollback on abrupt disconnect, `traceparent` startup propagation |
| Observability | `src/telemetry/observability.lin` | Low-cardinality Prometheus metrics (`lindb_queries_total`, `lindb_query_duration_seconds`, `lindb_active_connections`, `lindb_wal_commits_total`, `lindb_tls_handshakes_total`) + OpenTelemetry W3C `traceparent` spans & OTLP JSON export |
| Standalone CLI | `cmd/lindb/main.lin` | Single-binary PG v3.0 server (`--tls-cert`/`--tls-key`/`--tls-ca`/`--tls-require-client-cert`/`--tls-require` + `LIN_DB_*` env vars) |

## Quick Start

```bash
lin build cmd/lindb --opt speed --strip -o lindb

# Launch with TLS 1.3 + mandatory TLS + SCRAM-SHA-256
./lindb \
  --listen 127.0.0.1:5432 \
  --data ./app.lindb \
  --user postgres \
  --password 'change-me-strong-secret' \
  --tls-cert ./server.pem \
  --tls-key ./server.key \
  --tls-require
```

## Verified Footprint & Benchmarks

Measured on `aarch64-macos` (`lin 0.22.0-dev`):

- **Tests (`v0.3.0`)**: `13/13` ×4 (`none` `3.01s` / `size` `4.43s` / `speed` `5.64s` / `--race` `7.09s`); `check --deny-warnings` `0w` across `native --include-tests`, `cmd/lindb`, and `x86_64-linux`
- **Chaos & E2E Verification**: `smart-socket` PG Wire v3.0 TCP & native TLS 1.3 + optional mTLS (`--tls-require` plaintext `28000` rejected, nested `SSLRequest` `08P01` rejected, `SCRAM-SHA-256`, legacy listener compatibility), abrupt mid-transaction disconnect automatic rollback, and 10-round sequential WAL crash-recovery chaos soak (stale data file + torn headers/payloads + uncommitted/aborted transactions -> zero lost committed rows, zero torn uncommitted leaks)
- **Microbenchmarks (`--samples 3 --time 150ms`)**: `BtreePointLookup2k` **`3.7 us`** · `WalCommitBatch` **`2.4 us`** (`160.5 MB/s`, `0 B`, `0 allocs`) · `PgWireFrameParse` **`44.2 ns`** (`1.14 GB/s`, `0 B`, `0 allocs`) · `SqlParameterizedSelect` **`18.1 us`**

## Security & Scope Boundaries

- **Fail-Closed TLS & Auth**: Invalid PEM, mismatched private key, `requireClientAuth` without CA, or `--tls-require` without `--tls-cert`/`--tls-key` fail closed at startup. `SCRAM-SHA-256` uses `crypto.ConstantTimeEq` and `crypto.Zeroize()`.
- **DoS & Integrity Caps**: Per-page & WAL CRC32C verification, `smart-socket` bounded `ReadBuffer`/`WriteBuffer` with `CloseSession` backpressure, `MAX_EXPR_DEPTH = 64`, `MAX_SUBQUERY_DEPTH = 8`, `MAX_FK_CASCADE_DEPTH = 16`, `MAX_SQL_BYTES = 1 MiB`, `MAX_PG_MSG_LEN = 16 MiB`, `MAX_PREPARED_STMTS = 256`, `MAX_PORTALS = 256`.
- **Honest Scope**: Single-node embedded/OLTP engine supporting 4KB slotted-page rows (`<= 1900 B`), composite indexes, `ALTER TABLE`, foreign keys, non-correlated `IN`/scalar subqueries, `INNER`/`LEFT JOIN`, `GROUP BY`/`HAVING`, and MVCC Snapshot Isolation. Correlated subqueries, CTEs, window functions, and `pg_catalog` introspection tables remain out of v0.3 scope. Catalog v2 requires fresh or migrated DB files. `PgServer` exposes metrics/traces via API without a separate HTTP `/metrics` port.

## License

Apache-2.0 — see [LICENSE](LICENSE).
