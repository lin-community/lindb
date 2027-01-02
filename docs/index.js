(() => {
  const root = document.documentElement;
  const isZh = root.dataset.defaultLang === "zh" || root.lang.toLowerCase().startsWith("zh");

  // 1. Theme toggle persisted in localStorage['lin-doc-theme']
  const themeBtn = document.getElementById("themeBtn");
  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const next = root.dataset.theme === "dark" ? "light" : "dark";
      root.dataset.theme = next;
      try {
        localStorage.setItem("lin-doc-theme", next);
      } catch {}
    });
  }

  // 2. Mobile nav menu toggle
  const menuBtn = document.getElementById("menuBtn");
  const mainNav = document.getElementById("mainNav");
  if (menuBtn && mainNav) {
    menuBtn.addEventListener("click", () => {
      const open = mainNav.classList.toggle("open");
      menuBtn.setAttribute("aria-expanded", String(open));
    });
  }

  // 3. Copy-to-clipboard buttons
  document.querySelectorAll("[data-copy-target]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = document.getElementById(btn.dataset.copyTarget);
      if (!target) return;
      const text = target.textContent || "";
      const done = () => {
        const span = btn.querySelector("span");
        if (!span) return;
        const orig = span.textContent;
        span.textContent = isZh ? "已复制" : "Copied";
        setTimeout(() => { span.textContent = orig; }, 1400);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(() => {});
      }
    });
  });

  // 4. Interactive LinDB Mode & Deployment Builder (Domain Proof Block)
  const modeBtns = document.querySelectorAll("[data-lindb-mode]");
  const outCode = document.getElementById("builderCode");
  const outTitle = document.getElementById("builderTitle");
  const optFile = document.getElementById("optFile");
  const optTls = document.getElementById("optTls");
  const optMtls = document.getElementById("optMtls");
  const optTx = document.getElementById("optTx");
  const optCaps = document.getElementById("builderCaps");

  if (!modeBtns.length || !outCode || !outTitle) return;

  let mode = "embedded";

  function syncVisibility() {
    const serverOnly = mode === "server";
    if (optTls) optTls.closest("label").hidden = !serverOnly;
    if (optMtls) {
      optMtls.closest("label").hidden = !serverOnly;
      if (!optTls || !optTls.checked) optMtls.checked = false;
      optMtls.disabled = !optTls || !optTls.checked;
    }
    if (optTx) optTx.closest("label").hidden = serverOnly;
  }

  function render() {
    syncVisibility();
    const persist = optFile && optFile.checked;
    const tls = optTls && optTls.checked;
    const mtls = tls && optMtls && optMtls.checked;
    const withTx = optTx && optTx.checked;

    const caps = [
      "4KB Slotted-Page B+Tree (<=1900B rows)",
      "CRC32C WAL Recovery",
      "MVCC Snapshot Isolation",
      "MAX_EXPR_DEPTH=64",
      "MAX_SQL_BYTES=1 MiB",
    ];

    if (mode === "embedded") {
      outTitle.textContent = persist ? "embedded_file.lin (lindb 0.4.1)" : "embedded_memory.lin (lindb 0.4.1)";
      const openCall = persist
        ? 'let db = try lindb.Embedded.OpenFile("./app.lindb")'
        : "let db = try lindb.Embedded.OpenMemory()";
      const txBlock = withTx
        ? [
            "\ttry db.WithTx { tx =>",
            '\t\t_ = try tx.ExecParams("INSERT INTO users VALUES ($1, $2)", [.Int(2), .Text("bob")])',
            "\t\t.Ok(.())",
            "\t}",
          ].join("\n")
        : '\t_ = try db.ExecParams("INSERT INTO users VALUES ($1, $2)", [.Int(2), .Text("bob")])';
      outCode.textContent = [
        "import lindb",
        "",
        "fun RunEmbedded() -> Unit ! lindb.DbError {",
        "\t" + openCall,
        "\tdefer { _ = db.Close() }",
        "\t_ = try db.ExecScript(",
        '\t\t"CREATE TABLE users (id BIGINT PRIMARY KEY, name TEXT NOT NULL);" +',
        '\t\t\t"INSERT INTO users VALUES (1, \'alice\');",',
        "\t)",
        '\tlet stmt = try db.Prepare("SELECT name FROM users WHERE id = $1")',
        "\tif let .Some(row) = try stmt.QueryOne([.Int(1)]) {",
        '\t\tPrintln(row[0].AsText() ?? "")',
        "\t}",
        txBlock,
        "}",
      ].join("\n");
    } else {
      outTitle.textContent = tls ? "lindb PG Wire v3.0 + TLS 1.3" : "lindb PG Wire v3.0 Server";
      caps.push("MAX_PG_MSG_LEN=16 MiB", "SCRAM-SHA-256", "MAX_PREPARED_STMTS=256");
      const lines = [
        "lin build cmd/lindb --opt speed --strip -o lindb",
        "",
        "./lindb \\",
        "  --listen 127.0.0.1:5432 \\",
        persist ? "  --data ./app.lindb \\" : "  --data :memory: \\",
        "  --user postgres \\",
        "  --password 'change-me-strong-secret'" + (tls ? " \\" : ""),
      ];
      if (tls) {
        lines.push("  --tls-cert ./server.pem \\");
        lines.push("  --tls-key ./server.key \\");
        if (mtls) {
          lines.push("  --tls-ca ./client-ca.pem \\");
          lines.push("  --tls-require-client-auth \\");
        }
        lines.push("  --tls-require");
      }
      outCode.textContent = lines.join("\n");
    }

    if (optCaps) {
      optCaps.innerHTML = caps.map((c) => `<span class="chip">${c}</span>`).join("");
    }
  }

  modeBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      mode = btn.dataset.lindbMode || "embedded";
      modeBtns.forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
      render();
    });
  });

  [optFile, optTls, optMtls, optTx].forEach((el) => {
    if (el) el.addEventListener("change", render);
  });

  render();
})();
