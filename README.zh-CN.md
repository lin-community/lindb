[English](README.md) | 简体中文

# lindb

**纯 Lin 可嵌入单文件关系型数据库（`lindb.Embedded` + `lindb.Database`）与独立 PostgreSQL v3.0 线协议服务端（`v0.4.1`）——基于 `smart-socket` 统一 PG-Wire v3 TCP/TLS 1.3 长连接引擎（`Protocol`、`SharedBytes`、池化响应缓冲区），原生支持 `SSLRequest` TLS 1.3（含双向 mTLS）升级、4KB 槽页 B+Tree 与多列复合索引最左前缀加速、`ALTER TABLE`、外键约束与级联（`RESTRICT`/`CASCADE`/`SET NULL`）、`IN`/标量子查询、CRC32C WAL 崩溃恢复与混沌压测验证、MVCC 快照隔离、`SCRAM-SHA-256` 与 Prometheus/OpenTelemetry 可观测性。**

- **100% 纯 Lin（零 FFI）**：零 `std.ffi`/`core.ffi`/`@Extern`/`@Link`；`src/storage/slotted_page.lin` 中 2 处带 `// SAFETY:` 注释的 `core.mem` 拷贝/清零通过 `--ubsan` 验证；完全基于纯 Lin 社区包（`storage`、`smart-socket`、`tls`、`otel`、`prometheus`）。
- **双模运行**：支持通过高阶零 FFI 嵌入门面 `lindb.Embedded`（`Open`/`OpenMemory`/`OpenFile`/`Prepare`/`QueryOne`/`ExecScript`/`WithTx`）或底层 `lindb.Database` 进程内嵌入，亦可编译为单二进制 PG v3.0 服务端。

## 安装

要求 **Lin `>=0.22.0`**。

```toml
[dependencies]
lindb = { pkg = "lin-community/lindb", version = "^0.4.1" }
```

## 嵌入式快速开始（`lindb.Embedded`）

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

## 分层目录结构（`src/` 无环 DAG）

```text
lindb/
├── cmd/lindb/main.lin           # 独立 PG v3.0 CLI 二进制入口
└── src/
    ├── lindb.lin                # 根门面，导出公共 API（含 Embedded）
    ├── storage/                 # types, value, codec, slotted_page, btree*, mvcc, backend, lock_threads (Mutex)
    ├── sql/                     # lexer, ast, parser*, expr_eval, planner, database, embedded, ddl/dml/mvcc
    ├── wire/                    # pg_codec, pg_session, smart_dispatch, pg_server, tls, scram, mem_limit
    └── telemetry/observability.lin # Prometheus 指标与 OTel W3C 追踪
```

## 独立 PG v3.0 服务端启动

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

## 已验证测试与性能指标（`v0.4.1`）

实测环境：`aarch64-macos`（`lin 0.22.0`）：

- **测试与检测矩阵（`v0.4.1`）**：`34/34` 全部通过（默认 / `--opt speed` / `--race` / `--ubsan`，覆盖多语句事务回滚、MVCC 写写冲突、截断/CRC 篡改 WAL 尾部恢复、SQL 与约束边界拒绝、以及并发 `Embedded` 读写一致性）；`check --deny-warnings --include-tests` `0` 警告；全部 `.lin` 文件 `<= 600L`；`semver-check --rev 0.4.0` `0 breaking, 0 minor`。
- **微基准（`--opt speed --time 100ms --samples 3`）**：`BenchBtreePointLookup2k` **`1.4 us`**（`96 B`，`2 allocs`）· `BenchBtreeInsertBatch` **`67.4 us`**（`29.0 MB/s`）· `BenchSqlParameterizedSelect` **`3.1 us`**（`384 B`，`8 allocs`）· `BenchWalCommitBatch` **`2.1 us`**（`183.7 MB/s`，`0 B`，`0 allocs`）· `BenchPgWireFrameParse` **`30.4 ns`**（`1.65 GB/s`，`0 B`，`0 allocs`）。
- **并发压测与故障注入（`63.0s`，`aarch64-macos`，`--opt speed`）**：`10` 并发协程（`6` 写 + `4` 读）在单文件 `lindb.Embedded` + WAL 上完成 **`37,960` 次操作**（`602 ops/s`，`p50 2.88 ms`，`p95 99.60 ms`，`p99 242.00 ms`，峰值 RSS **`61.62 MiB`**），完成 `12` 轮崩溃重开与故障注入（`12/12` 截断 WAL 尾部无损恢复、`12/12` 位翻转 CRC32C 帧 fail-closed 拒绝、`12/12` 完整 WAL 校验通过，**`0` 错误/崩溃/泄漏**）。*诚实说明：未执行 24 小时 `x86_64-linux` 长稳压测。*

## 安全与诚实边界

- 无效 PEM、私钥不匹配、`requireClientAuth` 缺 CA、`--tls-require` 缺证书启动即 fail-closed；`SCRAM-SHA-256` 采用 `ConstantTimeEq` 与 `Zeroize()`；`DbLock` 采用原生 `Mutex` 实现公平协程安全互斥；`smart-socket` 提供有界读写缓冲与 `CloseSession` 背压保护。
- 相关子查询、CTE、窗口函数与 `pg_catalog` 自省表不在 v0.4 范围内；`PgServer` 通过 API 暴露指标与链路追踪，未单独监听 HTTP `/metrics` 端口。

## 许可证

Apache-2.0，详见 [LICENSE](LICENSE)。
