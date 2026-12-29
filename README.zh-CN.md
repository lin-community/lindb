# lindb

[English Documentation](README.md)

**纯 Lin 可嵌入单文件关系型数据库与独立 PostgreSQL v3.0 线协议服务端（v0.2.0）——原生支持 `SSLRequest` TLS 1.3（含双向 mTLS）升级、4KB 槽页 B+Tree 与多列复合索引最左前缀加速、`ALTER TABLE`、外键约束与级联（`RESTRICT`/`CASCADE`/`SET NULL`）、`IN`/标量子查询、CRC32C WAL 崩溃恢复、MVCC 快照隔离、`SCRAM-SHA-256` 与 Prometheus/OpenTelemetry 可观测性。**

- **100% 纯安全 Lin**：零 `unsafe`、零 C/FFI，基于纯 Lin 社区包（`storage-kit`、`tls`、`otel`、`prometheus`）。
- **双模运行**：支持以库形式嵌入任意 Lin 应用（`:memory:` 或单文件 + WAL），或编译为单二进制 PG v3.0 服务端。

## v0.2.0 核心特性

1. **PG Wire v3.0 原生 TLS 1.3（可选 mTLS）**：识别 `SSLRequest`（`80877103`），启用 TLS 时回 `'S'` 并原地升级为 TLS 1.3（支持 `requireClientAuth`/`clientRootCaPem`）；启用 `--tls-require` / `LIN_DB_TLS_REQUIRE` 时在 SCRAM 认证前 fail-closed 拒收明文 `StartupMessage`（`28000`）。
2. **多列复合索引**：支持 `CREATE [UNIQUE] INDEX idx ON tbl (c1, c2, ...)`，多列字典序保序编码，`EXPLAIN` 与执行器自动利用最左前缀匹配，事务内原子维护与 `UNIQUE` 冲突回滚，WAL/Catalog 崩溃可恢复。
3. **`ALTER TABLE`**：支持 `ADD COLUMN`（含 `DEFAULT` / `NOT NULL` 校验与存量回填）、`DROP COLUMN`（若被主键/索引/外键引用返回 `2BP01` 拒收）、`RENAME COLUMN`、`RENAME TO`，全部经 WAL 与 Catalog 持久化。
4. **外键约束**：支持 `FOREIGN KEY (col) REFERENCES parent(col) [ON DELETE RESTRICT | CASCADE | SET NULL]`，严格校验子表 `INSERT`/`UPDATE` 与父表 `UPDATE`/`DELETE`，冲突/级联失败原子回滚。
5. **子查询**：支持 `WHERE col [NOT] IN (SELECT ...)` 与标量子查询 `= (SELECT ...)`（返回 >1 行 fail-closed 报 `21000`；`MAX_SUBQUERY_DEPTH = 8` 防 DoS 嵌套炸弹）。
6. **Prometheus & OpenTelemetry 可观测性**：低基数指标（`lindb_queries_total`、`lindb_query_duration_seconds`、`lindb_active_connections`、`lindb_wal_commits_total`、`lindb_tls_handshakes_total`）及 W3C `traceparent` 链路透传与 OTLP JSON 导出钩子。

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

## 许可证

Apache-2.0，详见 [LICENSE](LICENSE)。
