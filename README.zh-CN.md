# lindb

[English](README.md)

**纯 Lin 可嵌入单文件关系型数据库与独立 PostgreSQL v3.0 线协议服务端：4KB 槽页 B+Tree（每页 CRC32C 校验）、CRC32C WAL 掉电崩溃恢复、MVCC 快照隔离与 First-Committer-Wins 写冲突检测、SQL 执行器（`JOIN` / `GROUP BY` / `HAVING` / `EXPLAIN` / `$1` 参数化查询）及 RFC 5802/7677 `SCRAM-SHA-256` 认证。**

- **100% 纯安全 Lin**：零 `unsafe`、零 FFI（`std.ffi` / `@Extern` / `@Link`），仅依赖纯 Lin 底座 `lin-community/storage-kit >= 0.1.0`。
- **一库双形态（嵌入式库 + 独立单二进制 PG v3.0 服务端）**：既可直接内嵌 `lindb.Database`（`:memory:` 或单文件 + WAL），也可独立编译为单二进制服务端（macOS `--strip` **`2.5 MB`**，**`x86_64-linux --no-libc --strip` 静态 ELF64 仅 `1.9 MB`**，空载 RSS 约 `5.0 MiB`）。

## 架构与核心模块

| 模块 | 文件 | 核心能力 |
| :--- | :--- | :--- |
| 类型与安全编解码 | `src/types.lin` | PostgreSQL 标准 5 位 SQLSTATE `DbError`、`SqlType` 到 PG OID 映射、M:N 协程安全 `DbLock`、无溢出减法边界读取器 |
| 值类型与保序键 | `src/value.lin` | `SqlValue`（`Null`/`Bool`/`Int`/`Float`/`Text`/`Blob`）、全序比较、非递归 O(N*M) `LIKE` 匹配、保序二进制 B+Tree 键编码、二进制行编解码 |
| 4KB 槽页 B+Tree | `src/page_btree.lin` | 深度复用 `storage-kit` `PageCache[P]`（`MemPageIo` / `FilePageIo`），每页 `Crc32c` 校验（1-bit 篡改即报 `Corruption`）、零分配页内原位插改快路径、真实叶/内部节点分裂与根升高、沿叶链表有序 `RangeScan` |
| WAL 与 MVCC 引擎 | `src/wal_mvcc.lin` | Page 0 超级块 + 链式 Catalog 持久化、`storage-kit` CRC32C `WalWriter`/`RecoverAndTruncateWalFile`（半页撕裂尾自动截断、未提交事务回滚、1-bit WAL 中段篡改检出）、MVCC 快照隔离与 First-Committer-Wins（`40001`）、`CHECKPOINT` |
| SQL 词法与语法解析 | `src/sql_parser.lin` | 递归下降解析器，强制 `MAX_EXPR_DEPTH = 64` 与 `MAX_SQL_BYTES = 1 MiB` 防炸弹上限；完整支持 `CREATE`/`DROP TABLE`、`CREATE [UNIQUE] INDEX`、`INSERT`/`SELECT`/`UPDATE`/`DELETE`、`INNER`/`LEFT JOIN`、`GROUP BY`/`HAVING`/`ORDER BY`/`LIMIT`/`OFFSET`/`DISTINCT`、`BEGIN`/`COMMIT`/`ROLLBACK`/`CHECKPOINT`/`EXPLAIN` 与 `$1..$N` 占位符 |
| Volcano SQL 执行器 | `src/executor.lin` | 主键与二级 B+Tree 索引自动路由（`IndexScan` vs `SeqScan`）、物理 `EXPLAIN` 计划、`INNER`/`LEFT JOIN`、哈希聚合、非递归堆排 `ORDER BY`、`PRIMARY KEY`/`NOT NULL`/`UNIQUE` 约束、线程安全 `Database` / `TxHandle` API |
| PG v3.0 线协议与 SCRAM | `src/pg_wire.lin` | 基于 `std.net.TcpListener` 多连接并发服务端（`MAX_PG_MSG_LEN = 16 MiB`、`MAX_PREPARED_STMTS = 256`、`MAX_PORTALS = 256`、`maxConns`），支持 `SSLRequest`、`StartupMessage (3.0)`、RFC 5802/7677 `SCRAM-SHA-256`（强制 `crypto.ConstantTimeEq` + `crypto.Zeroize()`）、Simple Query（`'Q'`）与 Extended Query（`'P'/'B'/'D'/'E'/'C'/'S'/'H'`） |
| 独立单二进制 CLI | `cmd/lindb/main.lin` | 命令行服务端入口（`[[bin]] name = "lindb"`） |

## 快速开始

### 1. 启动独立 PostgreSQL v3.0 服务端

```bash
# 编译单二进制
lin build cmd/lindb --opt speed --strip -o lindb

# 启动单文件持久化库 + SCRAM-SHA-256 认证
./lindb \
  --listen 127.0.0.1:5432 \
  --data ./app.lindb \
  --user postgres \
  --password 'change-me-strong-secret'
```

使用任意标准 PostgreSQL v3.0 客户端（`lin-community/postgres`、`psql`、Node/Python/Go 驱动）直连：

```bash
psql "postgres://postgres:change-me-strong-secret@127.0.0.1:5432/lindb?sslmode=disable"
```

### 2. 作为纯 Lin 嵌入式库使用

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

## 安全防线与诚实能力定界

- **安全保障**：
  - **认证安全**：RFC 5802/7677 `SCRAM-SHA-256`（`4096` 轮 PBKDF2-HMAC-SHA256）强制使用 `std.crypto.ConstantTimeEq` 校验 `StoredKey`，并在结束前通过 `std.crypto.Zeroize()` 擦除口令、`SaltedPassword`、`ClientKey`、`ServerKey`、`StoredKey` 与 `ClientProof`。
  - **防 SQL 注入**：Extended Query（`Parse`/`Bind`/`Execute`）与 `QueryParams`/`ExecParams` 将强类型 `SqlValue` 直接注入 AST 求值，全程零 SQL 字符串拼接。
  - **完整性与防 DoS**：每页 4KB 强制 CRC32C 校验；WAL 强制 CRC32C 校验并自动截断半页撕裂尾；解析器硬限 `MAX_EXPR_DEPTH = 64` 与 `MAX_SQL_BYTES = 1 MiB`；PG 线协议硬限 `MAX_PG_MSG_LEN = 16 MiB`、`MAX_PREPARED_STMTS = 256`、`MAX_PORTALS = 256` 与 `maxConns`。
- **诚实定界**：
  - 聚焦单机嵌入式与轻量 OLTP 场景：支持 4KB 单页行存储（单行槽负载 `<= 1900 B`）、单列主键/二级 B+Tree 索引、`INNER`/`LEFT JOIN`、`GROUP BY`/`HAVING` 与 MVCC 快照隔离（`REPEATABLE READ` + First-Committer-Wins）。子查询/CTE、窗口函数、外键、`pg_catalog` 系统视图与内置 TLS 握手（当前对 `SSLRequest` 返回 `'N'`）不在 v0.1 MVP 范围内。

## 基准测试与真实外部互操作实测

实测环境：Apple Silicon · `lin 0.22.0-dev` · `--opt speed`。

### 微基准测试（`lin bench --samples 5 --compare p3_lindb_base`）

| 基准项 | 中位耗时 | 较初版提升 | 吞吐 | 单次内存 | 分配次数 |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `BenchBtreePointLookup2k` | **`4.0 us`** | **`-69.9%`** | — | `158 B` | `4` |
| `BenchBtreeInsertBatch`（64 行） | **`559.0 us`** | **`-77.4%`** | `3.5 MB/s` | `161.0 KB` | `97`（`-98.9%`） |
| `BenchSqlParameterizedSelect` | **`13.0 us`** | **`-40.1%`** | — | `2.5 KB` | `44` |
| `BenchWalCommitBatch` | **`2.7 us`** | — | **`140.2 MB/s`** | **`0 B`** | **`0`** |
| `BenchPgWireFrameParse` | **`44.4 ns`** | — | **`1.13 GB/s`** | **`0 B`** | **`0`** |

### Gate 7 真实外部客户端、`SIGKILL` 崩溃恢复与并发压测

- **单二进制体积（`--opt speed`）**：`5.3 MB` 未裁剪 / **`2.5 MB`**（`aarch64-macos --strip`）· **`1.9 MB`**（`x86_64-linux --no-libc --strip` 静态 ELF64）
- **内存占用**：空载 RSS **`4.95 MiB`**（`5,072 KiB`）· 4,200+ 并发 TCP 压测后峰值 RSS **`14.6 MiB`**（`14,912 KiB`）
- **互操作 A（真实 `lin-community/postgres 0.3.0` TCP + `SCRAM-SHA-256`）**：
  - 错密拒收（`28P01`），完整跑通 DDL、二级索引、200 条 `$1/$2/$3` Extended Query 参数化写入、SQL 注入防线（`' OR '1'='1` 返回 0 行）、`BEGIN`/`ROLLBACK`、`BEGIN`/`COMMIT`、`INNER JOIN`/`GROUP BY`/`ORDER BY`
  - **`kill -9` 强杀后重启同单文件 `data.lindb` + `data.lindb.wal`**：201 条已提交记录 100% 完好恢复，回滚记录不存在
  - **8 连接并发参数化点查（`4,000` 次）**：**`38,993 TPS`**，**P50 `0.16 ms`（`157 us`）**，**P99 `0.52 ms`（`522 us`）**，`0` 错误
  - **4 连接并发持久化 WAL 写事务（`200` 次）**：**`10,360 TPS`**，`0` 错误
- **互操作 B（外部非 Lin 运行时 `node v24.24.0` 原生 `net`+`crypto` TCP PG v3.0 客户端）**：
  - 独立验证错密 `28P01`、`SSLRequest`（`'N'`）、`StartupMessage (3.0)`、完整 `SCRAM-SHA-256`（含服务端签名 `v=` 校验）、Simple Query（`'Q'`）、Extended Query（`Parse` + `Bind($1=201)` + `Describe('P')` + `Execute` + `Sync`）与 `Terminate ('X')`。

## 许可证

Apache-2.0 — 详见 [LICENSE](LICENSE)。
