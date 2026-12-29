[English](README.md) | 简体中文

# lindb

**纯 Lin 可嵌入单文件关系型数据库与独立 PostgreSQL v3.0 线协议服务端（`v0.3.0`）——基于 `smart-socket` 统一 PG-Wire v3 TCP/TLS 1.3 长连接引擎（`Protocol`、`SharedBytes`、池化响应缓冲区），原生支持 `SSLRequest` TLS 1.3（含双向 mTLS）升级、4KB 槽页 B+Tree 与多列复合索引最左前缀加速、`ALTER TABLE`、外键约束与级联（`RESTRICT`/`CASCADE`/`SET NULL`）、`IN`/标量子查询、CRC32C WAL 崩溃恢复与混沌压测验证、MVCC 快照隔离、`SCRAM-SHA-256` 与 Prometheus/OpenTelemetry 可观测性。**

- **100% 纯安全 Lin**：零 `unsafe`、零 C/FFI，基于纯 Lin 社区包（`storage-kit`、`smart-socket`、`tls`、`otel`、`prometheus`）。
- **双模运行**：支持以库形式嵌入任意 Lin 应用（`:memory:` 或单文件 + WAL），或编译为单二进制 PG v3.0 服务端。

## 安装

要求 **Lin `>=0.22.0`**。

```toml
[dependencies]
lindb = { pkg = "lin-community/lindb", version = "0.3.0" }
```

## 分层目录结构（`src/` 无环 DAG）

```text
lindb/
├── cmd/lindb/main.lin           # 独立 PG v3.0 CLI 二进制入口
└── src/
    ├── lindb.lin                # 根门面，导出公共 API
    ├── storage/                 # types.lin, value.lin, page_btree.lin, wal_mvcc.lin
    ├── sql/                     # sql_parser.lin, executor.lin
    ├── wire/                    # pg_wire.lin, smart_pg_wire.lin（smart-socket + TLS 1.3 SSLRequest）
    └── telemetry/observability.lin # Prometheus 指标与 OTel W3C 追踪
```

## v0.3.0 核心特性

1. **`smart-socket` 统一 PG Wire v3.0 + TLS 1.3/mTLS 接入（`src/wire/smart_pg_wire.lin`, `src/wire/pg_wire.lin`）**：`SmartPgServer` 与 `PgServer`（默认 `useSmartSocket: true`，并保留旧监听兼容模式）接入 `smart-socket` `QuickServer`、`Protocol[PgWirePacket]`、`SharedBytes` 零拷贝静态帧（`PgStaticFrames`）与有界池化响应缓冲（`PgBufferPool`）；通过 `CustomTransport` 钩子识别 `SSLRequest`（`80877103`）原地升级社区 `tls 0.5.0` TLS 1.3（含 mTLS），`--tls-require` 在 SCRAM 认证前 fail-closed 拒收明文（`28000`），断连自动回滚未提交 MVCC 事务。
2. **WAL 崩溃恢复与混沌持久性验证（`src/storage/wal_mvcc.lin`, `src/v03_smart_wal_test.lin`）**：连续 10 轮崩溃-重启混沌测试（陈旧未刷盘数据文件 + fsync WAL + 未提交/中止事务 + 撕裂帧头/撕裂帧体），验证零已提交行丢失、零未提交脏数据泄漏与复合索引一致性。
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

## 已验证测试与性能指标

实测环境：`aarch64-macos`（`lin 0.22.0-dev`）：

- **测试矩阵（`v0.3.0`）**：`13/13` ×4（`none` `3.01s` / `size` `4.43s` / `speed` `5.64s` / `--race` `7.09s`）；`native --include-tests`、`cmd/lindb` 与 `x86_64-linux` 均 `0w`
- **端到端与混沌验证**：`smart-socket` PG Wire v3.0 TCP 与原生 TLS 1.3/mTLS（`--tls-require` 拒绝明文 `28000`、嵌套 `SSLRequest` 拒绝 `08P01`、`SCRAM-SHA-256`、旧监听兼容模式）、事务中途强制断连自动回滚与 10 轮连续 WAL 崩溃-重启混沌测试（零已提交行丢失、零未提交泄漏）
- **微基准（`--samples 3 --time 150ms`）**：`BtreePointLookup2k` **`3.7 us`** · `WalCommitBatch` **`2.4 us`**（`160.5 MB/s`，`0 B`，`0 allocs`）· `PgWireFrameParse` **`44.2 ns`**（`1.14 GB/s`，`0 B`，`0 allocs`）· `SqlParameterizedSelect` **`18.1 us`**

## 安全与诚实边界

- 无效 PEM、私钥不匹配、`requireClientAuth` 缺 CA、`--tls-require` 缺证书启动即 fail-closed；`SCRAM-SHA-256` 采用 `ConstantTimeEq` 与 `Zeroize()`；`smart-socket` 提供有界读写缓冲与 `CloseSession` 背压保护。
- 相关子查询、CTE、窗口函数与 `pg_catalog` 自省表不在 v0.3 范围内；Catalog v2 需新建或迁移数据库文件；`PgServer` 通过 API 暴露指标与链路追踪，未单独监听 HTTP `/metrics` 端口。

## 许可证

Apache-2.0，详见 [LICENSE](LICENSE)。
