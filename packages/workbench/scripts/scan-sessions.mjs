#!/usr/bin/env node
// 扫最近动过的 DSH 会话，给 Jira 派单做撞单检查。
// 为什么不用 session_list：它只登记工作台 open_session/排程开的会话，
// 人手动在 GUI 里开的会话不在里面（现状），必然漏。
//
// 用法:
//   node scan-sessions.mjs --all --hours 24 --grep PROJ-231800          # 全部仓库（派单最早期，还不知道归属仓库时用）
//   node scan-sessions.mjs --cwd "D:\\project\\repo-a" --hours 24   # 指定仓库
//   node scan-sessions.mjs --all --hours 24 --grep 练习时段分布            # 按内容找（会扫整个对话，不只是标题）
//
// --grep 扫的是**整个会话正文**（user/assistant 消息都在内），不是只看标题。
// 工单号经常不在标题里：同一件事可能被开成「练习时段分布时间范围」这种名字，
// 只按单号 grep 会漏掉正在做同一张单的会话。命中时每条结果带 snippets，给出上下文。

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const args = process.argv.slice(2);
const get = (k, d) => {
  const i = args.indexOf("--" + k);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : d;
};
const cwd = get("cwd", process.cwd());
const hours = Number(get("hours", "24")) || 24;
const grep = (get("grep", "") || "").toLowerCase();

const root = path.join(process.env.USERPROFILE || process.env.HOME || ".", ".dsh", "sessions");
const all = args.includes("--all");
// 会话目录名就是 cwd 的 slug：去掉盘符冒号，路径分隔符和非字母数字换成 -
const slug = "--" + cwd.replace(/:/g, "").replace(/[\\/]/g, "-") + "--";
const dirs = all
  ? fs.readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.startsWith("--"))
      .map((e) => path.join(root, e.name))
  : [path.join(root, slug)];
if (!dirs.some((d) => fs.existsSync(d))) {
  console.log(JSON.stringify({ ok: true, cwd: all ? null : cwd, slug, sessions: [] }, null, 2));
  process.exit(0);
}

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const cutoff = Date.now() - hours * 3600 * 1000;
const rows = [];
for (const name of dirs.flatMap((d) => (fs.existsSync(d) ? fs.readdirSync(d).map((n) => ({ d, n })) : []))) {
  const dir = name.d;
  const entry = name.n;
  const name2 = entry;
  const file = fs.readdirSync(path.join(dir, name2), { withFileTypes: true })
    .find((e) => e.isFile() && /^session.*\.zstd$/.test(e.name));
  if (!file) continue;
  const full = path.join(dir, name2, file.name);
  const st = fs.statSync(full);
  if (st.mtimeMs < cutoff) continue;

  const buf = fs.readFileSync(full);
  const offs = [];
  for (let i = 0; i + 4 <= buf.length; i++) {
    if (buf.compare(MAGIC, 0, 4, i, i + 4) === 0) offs.push(i);
  }
  let sessionId = name2;
  let title = null;
  let firstUser = null;
  let turns = 0;
  let sessionCwd = null;
  // 不 grep 时只看前 40 帧（标题与首条输入都在里面）；要 grep 就把整个对话读出来，
  // 否则「同一件事」只出现在后面几轮里时会被漏掉。
  const limit = grep ? Math.min(offs.length, 400) : Math.min(offs.length, 40);
  let body = "";
  for (let k = 0; k < limit; k++) {
    const end = k + 1 < offs.length ? offs[k + 1] : buf.length;
    let chunk = "";
    try {
      chunk = zlib.zstdDecompressSync(buf.subarray(offs[k], end)).toString("utf8");
    } catch {
      continue;
    }
    if (grep) body += chunk;
    for (const line of chunk.split("\n")) {
      if (!line) continue;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      const d = o.data || {};
      if (o.type === "session") {
        if (o.id) sessionId = o.id;
        if (o.cwd) sessionCwd = o.cwd;
      }
      if (o.type === "session/title" && d.title) title = d.title;
      if (o.type === "turn/start") turns += 1;
      if (!firstUser && o.type === "user/message") {
        const text = d.content && d.content[0] && d.content[0].text;
        if (text && !text.startsWith("<system-reminder>")) {
          firstUser = text.replace(/\s+/g, " ").slice(0, 200);
        }
      }
    }
  }
  const row = {
    sessionId,
    cwd: sessionCwd,
    mtime: new Date(st.mtimeMs).toISOString(),
    title,
    turns,
    firstUser,
  };
  if (grep) {
    const low = body.toLowerCase();
    const hit = low.includes(grep);
    if (!hit && !JSON.stringify(row).toLowerCase().includes(grep)) continue;
    // 命中要给上下文：只回「命中」两字，人还得自己再翻一遍。
    const snippets = [];
    let at = low.indexOf(grep);
    while (at >= 0 && snippets.length < 2) {
      snippets.push(body.slice(Math.max(0, at - 120), at + grep.length + 160).replace(/\s+/g, " "));
      at = low.indexOf(grep, at + grep.length);
    }
    row.snippets = snippets;
  }
  rows.push(row);
}
rows.sort((a, b) => b.mtime.localeCompare(a.mtime));
console.log(JSON.stringify({ ok: true, scope: all ? "all" : cwd, hours, grep: grep || null, sessions: rows }, null, 2));
