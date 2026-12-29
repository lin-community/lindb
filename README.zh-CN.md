[English](README.md) | 简体中文

# lindb

**纯 Lin 可嵌入单文件关系型数据库与独立 PostgreSQL v3.0 线协议服务端（`v0.2.0`）——原生支持 `SSLRequest` TLS 1.3（含双向 mTLS）升级、4KB 槽页 B+Tree 与多列复合索引最左前缀加速、`ALTER TABLE`、外键约束与级联（`RESTRICT`/`CASCADE`/`SET NULL`）、`IN`/标量子查询、CRC32C WAL 崩溃恢复、MVCC 快照隔离、`SCRAM-SHA-256` 与 Prometheus/OpenTelemetry 可观测性。**

- **100% 纯安全 Lin**：零 `unsafe`、零 C/FFI，基于纯 Lin 社区包（`storage-kit`、`tls`、`otel`、`prometheus`）。
- **双模运行**：支持以库形式嵌入任意 Lin 应用（`:memory:` 或单文件 + WAL），或编译为单二进制 PG v3.0 服务端。

## 安装

要求 **Lin `>=0.22.0`**。

```toml
[dependencies]
lindb = { pkg = "lin-community/lindb", version = "0.2.0" }
```

## 分层目录结构（`src/` 无环 DAG）

```text
lindb/
├── cmd/lindb/main.lin           # 独立 PG v3.0 CLI 二进制入口
└── src/
    ├── lindb.lin                # 根门面，导出公共 API
    ├── storage/                 # types.lin, value.lin, page_btree.lin, wal_mvcc.lin
    ├── sql/                     # sql_parser.lin, executor.lin
    ├── wire/pg_wire.lin         # PG Wire v3.0 + TLS 1.3/mTLS + SCRAM-SHA-256
    └── telemetry/observability.lin # Prometheus 指标与 OTel W3C 追踪
```

## v0.2.0 核心特性

1. **PG Wire v3.0 原生 TLS 1.3（可选 mTLS）（`src/wire/pg_wire.lin`）**：识别 `SSLRequest`（`80877103`），启用 TLS 时回 `'S'` 并原地升级为 TLS 1.3（支持 `requireClientAuth`/`clientRootCaPem`）；启用 `--tls-require` / `LIN_DB_TLS_REQUIRE` 时在 SCRAM 认证前 fail-closed 拒收明文 `StartupMessage`（`28000`）。
2. **多列复合索引（`src/storage/value.lin`, `src/sql/executor.lin`）**：支持 `CREATE [UNIQUE] INDEX idx ON tbl (c1, c2, ...)`，多列字典序保序编码，`EXPLAIN` 与执行器自动利用最左前缀匹配，事务内原子维护与 `UNIQUE` 冲突回滚，WAL/Catalog 崩溃可恢复。
3. **`ALTER TABLE`**：支持 `ADD COLUMN`（含 `DEFAULT` / `NOT NULL` 校验与存量回填）、`DROP COLUMN`（若被主键/索引/外键引用返回 `2BP01` 拒收）、`RENAME COLUMN`、`RENAME TO`，全部经 WAL 与 Catalog 持久化。
4. **外键约束**：支持 `FOREIGN KEY (col) REFERENCES parent(col) [ON DELETE RESTRICT | CASCADE | SET NULL]`，严格校验子表 `INSERT`/`UPDATE` 与父表 `UPDATE`/`DELETE`，冲突/级联失败原子回滚。
5. **子查询**：支持 `WHERE col [NOT] IN (SELECT ...)` 与标量子查询 `= (SELECT ...)`（返回 >1 行 fail-closed 报 `21000`；`MAX_SUBQUERY_DEPTH = 8` 防 DoS 嵌套炸弹）。
6. **Prometheus & OpenTelemetry 可观测性（`src/telemetry/observability.lin`）**：低基数指标（`lindb_queries_total`、`lindb_query_duration_seconds`、`lindb_active_connections`、`lindb_wal_commits_total`、`lindb_tls_handshakes_total`）及 W3C `traceparent` 链路透传与 OTLP JSON 导出钩子。

## 快速启动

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

## 已验证体积与性能指标

实测环境：`aarch64-macos`（`lin 0.22.0-dev`，`--opt speed --strip`）：

- **单二进制体积**：**`4.13 MiB`**（`4,332,820 B`）
- **内存占用**：空载 RSS **`5.39–5.44 MiB`** · 强杀前 **`7.11–7.23 MiB`** · 恢复后 **`6.83–7.16 MiB`**
- **测试矩阵**：`10/10` ×4（`none` `2.92s` / `size` `3.90s` / `speed` `4.80s` / `--race` `6.92s`）；本机、`cmd/lindb` 与 `x86_64-linux` 均 `0w`
- **端到端验证**：PG Wire v3.0 原生 TLS 1.3 + 可选 mTLS（`--tls-require` 拒绝明文 `28000`、`SCRAM-SHA-256`）与 Node v24 `SIGKILL` 崩溃恢复验证
- **微基准（v0.1 基线）**：`BtreePointLookup2k` **`3.5 us`** · `WalCommitBatch` **`2.3 us`**（`168.2 MB/s`，`0 allocs`）· `PgWireFrameParse` **`39.8 ns`**（`1.26 GB/s`，`0 allocs`）

## 安全与诚实边界

- 无效 PEM、私钥不匹配、`requireClientAuth` 缺 CA、`--tls-require` 缺证书启动即 fail-closed；`SCRAM-SHA-256` 采用 `ConstantTimeEq` 与 `Zeroize()`。
- 相关子查询、CTE、窗口函数与 `pg_catalog` 自省表不在 v0.2 范围内；Catalog v2 需新建或迁移数据库文件；`PgServer` 通过 API 暴露指标与链路追踪，未单独监听 HTTP `/metrics` 端口。

## 许可证

Apache-2.0，详见 [LICENSE](LICENSE)。
