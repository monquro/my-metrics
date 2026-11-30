/* 지표 사전 — 화면.
 *
 * 이 파일에는 지표 이름도, «무엇을 셀지»도 없다. metrics/ 폴더의 정의서(JSON)를 읽고 그대로 계산한다.
 * 정의서를 고치면 코드를 고치지 않아도 카드가 바뀐다.
 *
 * 정의서 한 장(JSON)에 들어 있는 것
 *   name · purpose · unit · kind("base" 테이블에서 계산 | "derived" 다른 지표로 계산)
 *   elements  분자 · 분모 · 기간 · 거르기 · 제외 · 최소 표본 — 빈 요소가 있으면 카드에 «정의 미완성»이 뜬다
 *   sql       numerator(와 denominator) 열을 돌려주는 SELECT. {month} · {month_start} · {month_end} 를 기준월로 바꿔 돌린다
 *             n(표본 수) · note(값을 낼 수 없는 이유) 열을 더 돌려주면 그것도 쓴다
 *   sources   어느 테이블의 어느 컬럼에서 오는지 (계보)
 *   rejected  버린 정의 — 이름 · SQL · 버린 이유. 같은 달 숫자를 나란히 보여 준다
 *   inputs · formula   derived 일 때: 다른 지표의 id 와 계산식 (예: a / b)
 *
 * shape: "series" 인 정의서 — SQL 한 번으로 모든 달 · 모든 묶음을 낸다
 *   돌려주는 열  month(YYYY-MM) · grp(묶음 이름, 예: 계정) · numerator · denominator(없어도 됨)
 *               · n · n2(표본 수) · note(값을 낼 수 없는 이유) · flag(값은 내되 따로 표시할 이유)
 *   counts       [{label, sql}] — 제외 규칙으로 뺀 행 수 (SELECT … AS n). 카드와 대시보드 패널 아래에 보여 준다
 *   caveat · must_not_say   카드와 대시보드 패널에 그대로 보여 주는 한 줄
 *   yoy          "pct"(증감률 %) | "pp"(차이 %p) — 전년 동월 대비를 어떻게 보일지
 *   min_sample   applies_to(n · n2 · numerator · denominator, 여러 개면 가장 작은 값) · action("fade"면 흐리게, 아니면 숨김) · label
 *
 * 대시보드(dashboard.json)에는 지표 id 와 패널 질문 · 그리는 방식(view)만 있다. 대시보드 쪽에는 SQL 이 없다.
 *
 * DuckDB-WASM 이 브라우저 안에서 parquet 을 읽는다. 실행하는 SQL은 전부 «읽기 전용» 검사를 거친다.
 */
import * as duckdb from "https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.32.0/+esm";

const $ = s => document.querySelector(s);
const esc = v => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// 데이터 기간 2024-01 ~ 2025-12 (24개월). 기본 기준월은 게시 후 30일이 다 지난 마지막 달 2025-11.
const MONTHS = [2024, 2025].flatMap(y => Array.from({ length: 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, "0")}`));
const S = { db: null, conn: null, loaded: new Set(), schema: null, metrics: [], byId: {}, series: {}, month: "2025-11", dash: null, dashError: null };

// ── 엔진 ─────────────────────────────────────────────
async function startEngine() {
  const bundle = await duckdb.selectBundle(duckdb.getJsDelivrBundles());
  const workerUrl = URL.createObjectURL(new Blob([`importScripts("${bundle.mainWorker}");`], { type: "text/javascript" }));
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), new Worker(workerUrl));
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
  S.db = db;
  S.conn = await db.connect();
}

async function ensureTables(sql) {
  const names = Object.keys(S.schema.tables).filter(t => new RegExp(`\\b${t}\\b`, "i").test(sql));
  for (const t of names) {
    if (S.loaded.has(t)) continue;
    $("#engine").textContent = `테이블 «${t}» 받는 중…`;
    const buf = new Uint8Array(await (await fetch(`data/${t}.parquet`)).arrayBuffer());
    await S.db.registerFileBuffer(`${t}.parquet`, buf);
    await S.conn.query(`CREATE VIEW ${t} AS SELECT * FROM '${t}.parquet'`);
    S.loaded.add(t);
  }
}

const FORBIDDEN = /\b(insert|update|delete|drop|create|alter|attach|detach|copy|pragma|install|load|export|import|call|set)\b/i;
function readOnly(sql) {
  const s = String(sql || "").replace(/--[^\n]*/g, "").trim().replace(/;\s*$/, "").trim();
  if (!s || s.includes(";")) return null;
  if (!/^(select|with)\b/i.test(s)) return null;
  if (FORBIDDEN.test(s.replace(/'[^']*'/g, "''"))) return null;
  return s;
}

function monthParts(m) {
  const [y, mo] = m.split("-").map(Number);
  return { start: `${m}-01`, end: new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10) };
}
function fill(sql, m) {
  const { start, end } = monthParts(m);
  return String(sql).replaceAll("{month_start}", start).replaceAll("{month_end}", end).replaceAll("{month}", m);
}

// SQL 한 번 → 행 목록 (열 이름은 소문자로)
async function query(sql) {
  const safe = readOnly(sql);
  if (!safe) throw new Error("읽기(SELECT · WITH)만 실행합니다. 한 문장만, 바꾸는 명령 없이.");
  await ensureTables(safe);
  const t = await S.conn.query(safe);
  const fields = t.schema.fields.map(f => f.name);
  return { names: fields.map(f => f.toLowerCase()), rows: t.toArray().map(r => Object.fromEntries(fields.map(f => [f.toLowerCase(), r[f]]))) };
}
const toNum = v => { if (v == null) return null; const x = Number(v); return Number.isFinite(x) ? x : null; };
const toStr = v => v == null ? null : String(v);

// 정의의 SQL 한 번 = 한 달의 분자(와 분모)
async function runDef(sql, m) {
  const { names, rows } = await query(fill(sql, m));
  if (!names.includes("numerator")) throw new Error("SQL이 numerator 열을 돌려주지 않습니다.");
  const r = rows[0] || {};
  return { num: toNum(r.numerator), den: toNum(r.denominator), n: toNum(r.n), note: toStr(r.note) };
}

// ── 정의서 읽기 · 점검 ───────────────────────────────────
const ELEMENTS = [["numerator", "분자"], ["denominator", "분모"], ["period", "기간"], ["filter", "거르기"], ["exclusion", "제외"]];
const blank = v => v == null || String(v).trim() === "";

function problems(m) {
  if (m.loadError) return [m.loadError];
  const p = [], e = m.elements || {};
  if (blank(m.name)) p.push("지표 이름이 없다");
  if (blank(m.purpose)) p.push("무엇을 재려는지(purpose)가 없다");
  for (const [k, label] of ELEMENTS) if (blank(e[k])) p.push(`${label}가 비어 있다`);
  if (!e.min_sample || blank(e.min_sample.reason)) p.push("최소 표본과 그 이유가 비어 있다");
  if (m.kind === "derived") {
    if (!m.inputs || blank(m.formula)) p.push("계산식(inputs · formula)이 없다");
    else for (const id of Object.values(m.inputs)) if (!S.byId[id]) p.push(`가져다 쓰는 지표 «${id}»가 사전에 없다`);
  } else {
    if (blank(m.sql)) p.push("계산 SQL이 없다");
    if (!(m.sources || []).length) p.push("출처(sources)가 없다");
  }
  const rej = m.rejected || [];
  if (!rej.length) p.push("버린 정의가 없다");
  rej.forEach((r, i) => {
    if (blank(r.name)) p.push(`버린 정의 ${i + 1}의 이름이 없다`);
    if (blank(r.reason)) p.push(`버린 정의 «${r.name || i + 1}»의 이유가 비어 있다`);
    if (m.kind !== "derived" && blank(r.sql)) p.push(`버린 정의 «${r.name || i + 1}»의 SQL이 없다`);
  });
  return p;
}

async function loadMetrics() {
  const names = await (await fetch("metrics/index.json")).json();
  const out = [];
  for (const n of names) {
    try {
      const j = await (await fetch(`metrics/${encodeURIComponent(n)}`)).json();
      out.push({ ...j, file: n });
    } catch (err) {
      out.push({ id: n, name: n, file: n, loadError: `정의서 파일을 읽지 못했다: ${err.message}` });
    }
  }
  S.metrics = out;
  S.byId = Object.fromEntries(out.map(m => [m.id, m]));
}

// ── 계산 ─────────────────────────────────────────────
function valueOf(m, num, den) {
  const scale = m.scale ?? (den != null ? 100 : 1);
  if (den != null) return den === 0 ? null : (num / den) * scale;
  return num == null ? null : num * scale;
}
// 한 칸의 상태: 값 · 숨김(이유) · 흐리게(이유). 정의서의 note 와 min_sample 만 따른다 (카드와 대시보드가 같이 쓴다)
function judge(m, row) {
  const value = valueOf(m, row.num, row.den);
  if (row.note) return { value: null, hidden: true, reason: row.note };
  const ms = m.elements?.min_sample;
  if (ms && ms.value != null) {
    const pick = { n: row.n, n2: row.n2, numerator: row.num, denominator: row.den ?? row.num };
    const vals = [].concat(ms.applies_to || "denominator").map(k => pick[k]).filter(v => v != null);
    if (vals.length && Math.min(...vals) < ms.value) {
      const why = `${ms.label || "표본"} ${Math.min(...vals).toLocaleString("ko-KR")} (최소 ${ms.value.toLocaleString("ko-KR")})`;
      return ms.action === "fade" ? { value, faded: true, reason: why } : { value: null, hidden: true, reason: `표본 부족 — ${why}` };
    }
  }
  if (value == null) return { value: null, hidden: true, reason: "값 없음" };
  return { value };
}
function evalFormula(f, vars) {
  if (!/^[a-z0-9_+\-*/().\s]+$/i.test(f)) throw new Error("계산식에는 변수 · 숫자 · + − × ÷ ( )만 쓸 수 있습니다.");
  const ids = f.match(/[a-z_][a-z0-9_]*/gi) || [];
  for (const id of ids) if (!(id in vars)) throw new Error(`계산식의 «${id}»가 inputs에 없습니다.`);
  const v = Function(...Object.keys(vars), `"use strict"; return (${f});`)(...Object.values(vars));
  return Number.isFinite(v) ? v : null;
}

async function seriesOf(id, stack = []) {
  if (S.series[id]) return S.series[id];
  const m = S.byId[id];
  if (stack.includes(id)) throw new Error(`지표가 서로를 가져다 씁니다: ${[...stack, id].join(" → ")}`);
  const res = { months: {}, rej: [], counts: [], error: null };
  S.series[id] = res;
  if (m.loadError || problems(m).some(p => /SQL이 없다|계산식|사전에 없다/.test(p))) {
    res.error = "정의서가 완성되지 않아 계산하지 않았습니다.";
    return res;
  }
  try {
    if (m.kind === "derived") {
      const inp = {};
      for (const [k, sid] of Object.entries(m.inputs)) inp[k] = await seriesOf(sid, [...stack, id]);
      for (const mo of MONTHS) {
        const vars = {};
        let ok = true;
        for (const [k, s] of Object.entries(inp)) { const v = s.months[mo]?.value; if (v == null) ok = false; vars[k] = v; }
        res.months[mo] = { value: ok ? evalFormula(m.formula, vars) : null, parts: vars };
      }
    } else if (m.shape === "series") {
      const { names, rows } = await query(m.sql);
      if (!names.includes("numerator") || !names.includes("month")) throw new Error("shape: series 정의서의 SQL은 month · numerator 열을 돌려줘야 합니다.");
      for (const r of rows) {
        const row = { grp: toStr(r.grp) ?? "전체", num: toNum(r.numerator), den: toNum(r.denominator), n: toNum(r.n), n2: toNum(r.n2), note: toStr(r.note), flag: toStr(r.flag) };
        Object.assign(row, judge(m, row));
        (res.months[toStr(r.month)] ??= { rows: [] }).rows.push(row);
      }
      for (const r of m.rejected || []) {
        if (blank(r.sql)) continue;
        const out = { name: r.name, months: {} };
        for (const x of (await query(r.sql)).rows) (out.months[toStr(x.month)] ??= {})[toStr(x.grp) ?? "전체"] = valueOf(m, toNum(x.numerator), toNum(x.denominator));
        res.rej.push(out);
      }
    } else {
      for (const mo of MONTHS) {
        const row = await runDef(m.sql, mo);
        res.months[mo] = { ...row, ...judge(m, row) };
      }
      for (const r of m.rejected || []) {
        if (blank(r.sql)) continue;
        const row = { name: r.name, months: {} };
        for (const mo of MONTHS) { const { num, den } = await runDef(r.sql, mo); row.months[mo] = valueOf(m, num, den); }
        res.rej.push(row);
      }
    }
    for (const c of m.counts || []) {
      const r = (await query(c.sql)).rows[0] || {};
      res.counts.push({ label: c.label, n: toNum(r.n) });
    }
  } catch (err) {
    res.error = err.message;
  }
  return res;
}

// 기준월 · 묶음 한 칸 (series 가 아니면 grp 없이 그달 값)
const rowsOf = (m, mo) => S.series[m.id]?.months[mo]?.rows || [];
function rowOf(m, mo, grp) {
  const c = S.series[m.id]?.months[mo];
  if (!c) return null;
  return c.rows ? c.rows.find(r => r.grp === grp) || null : c;
}
const prevYear = mo => `${Number(mo.slice(0, 4)) - 1}${mo.slice(4)}`;
// 전년 동월 대비 — 비교가 안 되면 이유를 돌려준다
function yoyOf(m, mo, grp) {
  const pm = prevYear(mo);
  const cur = rowOf(m, mo, grp);
  if (!cur || cur.value == null) return { cur, reason: `${mo}: ${cur?.reason || "값 없음"}` };
  if (!MONTHS.includes(pm)) return { cur, reason: `작년 같은 달(${pm}) 데이터가 없다 (2024-01부터 모았다)` };
  const prev = rowOf(m, pm, grp);
  if (!prev || prev.value == null) return { cur, prev, reason: `작년 같은 달(${pm}): ${prev?.reason || "값 없음"}` };
  if (m.yoy !== "pp" && prev.value === 0) return { cur, prev, reason: "작년 같은 달 값이 0이라 증감률을 낼 수 없다" };
  return { cur, prev, diff: m.yoy === "pp" ? cur.value - prev.value : (cur.value / prev.value - 1) * 100 };
}

// ── 화면 ─────────────────────────────────────────────
const hasDen = m => Object.values(S.series[m.id]?.months || {}).some(x => x.den != null);
const decimalsOf = m => m.decimals ?? (hasDen(m) ? 1 : 0);
const unitOf = m => m.unit ?? (hasDen(m) ? "%" : "");
function fmt(v, m) {
  if (v == null) return "—";
  const d = decimalsOf(m);
  return v.toLocaleString("ko-KR", { minimumFractionDigits: d, maximumFractionDigits: d });
}
const fmtN = v => v == null ? "—" : v.toLocaleString("ko-KR", { maximumFractionDigits: 2 });
function fmtDiff(d, m) {
  const dec = m.yoy === "pp" ? decimalsOf(m) : 1;
  const abs = Math.abs(d).toLocaleString("ko-KR", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  const sign = Number(Math.abs(d).toFixed(dec)) === 0 ? "" : d > 0 ? "+" : "−";   // 반올림해서 0이면 부호를 붙이지 않는다
  return `${sign}${abs}${m.yoy === "pp" ? "%p" : "%"}`;
}
const monthLabel = mo => `${mo.slice(2, 4)}.${mo.slice(5)}`;
const xAt = (i, L, W, R) => L + (i / (MONTHS.length - 1)) * (W - L - R);

function spark(s) {
  const vals = MONTHS.map(mo => s.months[mo]?.value);
  const nums = vals.filter(v => v != null);
  if (nums.length < 2) return "";
  const lo = Math.min(...nums), hi = Math.max(...nums), w = 120, h = 28;
  const x = i => (i / (MONTHS.length - 1)) * (w - 4) + 2, y = v => hi === lo ? h / 2 : h - 3 - ((v - lo) / (hi - lo)) * (h - 6);
  const pts = vals.map((v, i) => v == null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`).filter(Boolean).join(" ");
  const cur = MONTHS.indexOf(S.month);
  const cv = vals[cur];
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${pts}"/>${cv == null ? "" : `<circle cx="${x(cur).toFixed(1)}" cy="${y(cv).toFixed(1)}" r="2.6"/>`}</svg>`;
}

// 값 목록 → 끊긴 곳(null)에서 나눈 선 조각들
function segments(vals, x, y) {
  const out = [];
  let cur = [];
  vals.forEach((v, i) => { if (v == null) { if (cur.length) out.push(cur); cur = []; } else cur.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`); });
  if (cur.length) out.push(cur);
  return out;
}
// 여러 줄 월별 선그래프 (lines: [{name, cls, vals}])
function lineChart(lines, m, label) {
  const all = lines.flatMap(l => l.vals).filter(v => v != null);
  if (!all.length) return "";
  let hi = Math.max(...all), lo = Math.min(...all);
  if (hi === lo) { hi += 1; lo -= 1; }
  const pad = (hi - lo) * 0.08;
  hi += pad;
  lo = Math.min(...all) >= 0 ? Math.max(0, lo - pad) : lo - pad;
  const W = 640, H = 190, L = 56, R = 12, T = 12, B = 26;
  const x = i => xAt(i, L, W, R), y = v => T + (1 - (v - lo) / ((hi - lo) || 1)) * (H - T - B);
  const cur = MONTHS.indexOf(S.month);
  const grid = [lo, (lo + hi) / 2, hi].map(v => `<line class="g" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="t" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${esc(fmt(v, m))}</text>`).join("");
  const xs = MONTHS.map((mo, i) => i % 3 === 0 ? `<text class="t" x="${x(i)}" y="${H - 8}" text-anchor="middle">${monthLabel(mo)}</text>` : "").join("");
  const paths = lines.map(l => segments(l.vals, x, y).map(seg => seg.length === 1
    ? `<circle class="dot ${l.cls}" cx="${seg[0].split(",")[0]}" cy="${seg[0].split(",")[1]}" r="2.5"/>`
    : `<polyline class="ln ${l.cls}" points="${seg.join(" ")}"/>`).join("")
    + (l.vals[cur] == null ? "" : `<circle class="dot ${l.cls}" cx="${x(cur)}" cy="${y(l.vals[cur])}" r="4"/>`)).join("");
  const legend = lines.map(l => `<span class="lg"><i class="sw ${l.cls}"></i>${esc(l.name)}</span>`).join("");
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">${grid}${xs}<line class="cur" x1="${x(cur)}" x2="${x(cur)}" y1="${T}" y2="${H - B}"/>${paths}</svg><div class="legend">${legend}</div>`;
}

function chart(m, s) {
  const lines = [{ name: "채택한 정의", cls: "l0", vals: MONTHS.map(mo => s.months[mo]?.value) },
    ...s.rej.map((r, i) => ({ name: r.name, cls: `l${(i % 3) + 1}`, vals: MONTHS.map(mo => r.months[mo]) }))];
  if (lines.length < 2) return "";
  return lineChart(lines, m, "월별 값 — 채택한 정의와 버린 정의");
}

// 기준월의 값 한 칸 (카드와 대시보드가 같이 쓴다)
function valueHtml(m, s, cur) {
  if (s?.error) return `<span class="v none">계산 못 함</span>`;
  if (cur?.hidden) return `<span class="v none">표시 안 함</span><span class="sub">${esc(cur.reason)}</span>`;
  return `<span class="v">${fmt(cur?.value, m)}<small>${esc(unitOf(m))}</small></span>${cur?.den != null && cur?.num != null ? `<span class="sub">${fmtN(cur.num)} ÷ ${fmtN(cur.den)}</span>` : ""}`;
}

// series 정의서: 기준월의 묶음별 값과 버린 정의 값을 한 표로
function seriesTable(m, s) {
  const rows = rowsOf(m, S.month);
  const grps = [...new Set([...rows.map(r => r.grp), ...s.rej.flatMap(r => Object.keys(r.months[S.month] || {}))])];
  if (!grps.length) return `<p class="muted small">${esc(S.month)}에는 값이 없습니다.</p>`;
  const head = `<tr><th>묶음</th><th class="n">★ 채택</th><th>상태</th>${s.rej.map(r => `<th class="n">${esc(r.name)}</th>`).join("")}</tr>`;
  const body = grps.map(g => {
    const r = rows.find(x => x.grp === g);
    const state = r ? [r.reason, r.flag].filter(Boolean).map(esc).join(" · ") : "값 없음";
    return `<tr><td>${esc(g)}</td><td class="n adoptc">${r && !r.hidden ? fmt(r.value, m) : "—"}</td><td class="small muted">${state}${r?.n != null ? ` <span class="muted">(n ${fmtN(r.n)}${r.n2 != null ? ` · ${fmtN(r.n2)}` : ""})</span>` : ""}</td>${s.rej.map(x => `<td class="n">${fmt(x.months[S.month]?.[g] ?? null, m)}</td>`).join("")}</tr>`;
  }).join("");
  const reasons = (m.rejected || []).map(r => `<li><b>${esc(r.name)}</b> — ${blank(r.reason) ? `<span class="empty">이유 미기재</span>` : esc(r.reason)}</li>`).join("");
  return `<div class="scroll"><table class="cmp"><thead>${head}</thead><tbody>${body}</tbody></table></div><ul class="small rejl">${reasons}</ul>`;
}

function cardHtml(m) {
  const s = S.series[m.id];
  const probs = problems(m);
  const series = m.shape === "series";
  const cur = series ? null : s?.months[S.month];
  const value = series
    ? (s?.error ? `<span class="v none">계산 못 함</span>` : `<span class="v none">${s ? `${rowsOf(m, S.month).length}개 묶음` : "계산 중…"}</span><span class="sub">${esc(S.month)}</span>`)
    : valueHtml(m, s, cur);
  const pill = s?.error ? `<span class="pill warn">계산 오류</span>` : probs.length ? `<span class="pill warn">정의 미완성 ${probs.length}</span>` : `<span class="pill ok">정의서 완성</span>`;

  const e = m.elements || {};
  const rows = [
    ...ELEMENTS.map(([k, label]) => `<tr><th>${label}</th><td class="${blank(e[k]) ? "empty" : ""}">${blank(e[k]) ? "비어 있음" : esc(e[k])}</td></tr>`),
    `<tr><th>최소 표본</th><td class="${blank(e.min_sample?.reason) ? "empty" : ""}">${blank(e.min_sample?.reason) ? "비어 있음" : `${e.min_sample.value == null ? "없음" : `${e.min_sample.label ? `${esc(e.min_sample.label)} ` : ""}${e.min_sample.value.toLocaleString("ko-KR")} 미만이면 ${e.min_sample.action === "fade" ? "흐리게 보여 준다" : "값을 표시하지 않는다"}`} — ${esc(e.min_sample.reason)}`}</td></tr>`,
    ...((s?.counts || []).length ? [`<tr><th>제외한 행</th><td>${s.counts.map(c => `${esc(c.label)} ${fmtN(c.n)}개`).join(" · ")}</td></tr>`] : []),
    ...(m.kind === "derived" && m.formula ? [`<tr><th>계산식</th><td><code>${esc(m.formula)}</code> — ${Object.entries(m.inputs || {}).map(([k, id]) => `${esc(k)} = ${esc(S.byId[id]?.name || id)}`).join(" · ")}</td></tr>`] : [])
  ].join("");

  let compare = "";
  if (s && !s.error && series) {
    compare = `<h3>정의에 따라 숫자가 달라진다 <span class="muted small">${esc(S.month)}</span></h3>${seriesTable(m, s)}`;
  } else if (s && !s.error) {
    const mine = cur && !cur.hidden ? cur.value : null;
    const cmpRows = [`<tr class="adopt"><td>★ 채택 — ${esc(m.name)}</td><td class="n">${fmt(mine, m)}</td><td class="n">—</td><td>${esc(m.purpose || "")}</td></tr>`]
      .concat((m.rejected || []).map(r => {
        const rs = s?.rej.find(x => x.name === r.name);
        const v = rs?.months[S.month];
        const diff = v != null && mine != null ? v - mine : null;
        return `<tr><td>${esc(r.name)}</td><td class="n">${v == null ? "—" : fmt(v, m)}</td><td class="n">${diff == null ? "—" : (diff > 0 ? "+" : "") + fmt(diff, m)}</td><td class="${blank(r.reason) ? "empty" : ""}">${blank(r.reason) ? "이유 미기재" : esc(r.reason)}</td></tr>`;
      })).join("");
    compare = `<h3>정의에 따라 숫자가 달라진다 <span class="muted small">${esc(S.month)}</span></h3>
      <div class="scroll"><table class="cmp"><thead><tr><th>정의</th><th>값</th><th>채택과의 차이</th><th>이유</th></tr></thead><tbody>${cmpRows}</tbody></table></div>
      ${chart(m, s)}`;
  }

  const chips = [...(m.sources || []).map(x => `<span class="chip tb">${esc(x)}</span>`),
    ...Object.values(m.inputs || {}).map(id => `<span class="chip mt">${esc(S.byId[id]?.name || id)}</span>`)].join("") || `<span class="muted small">출처가 적혀 있지 않다</span>`;
  const used = S.metrics.filter(o => Object.values(o.inputs || {}).includes(m.id)).map(o => `<span class="chip mt">${esc(o.name)}</span>`).join("");

  const sqls = m.kind === "derived" ? "" : `<details class="sql"><summary>SQL 보기 — 모든 숫자 옆에 SQL이 있습니다</summary>
      <p class="label">채택한 정의</p><pre>${esc(m.sql || "")}</pre>
      ${(m.rejected || []).map(r => `<p class="label">버린 정의 — ${esc(r.name)}</p><pre>${esc(r.sql || "")}</pre>`).join("")}
      ${(m.counts || []).map(c => `<p class="label">제외한 행 수 — ${esc(c.label)}</p><pre>${esc(c.sql || "")}</pre>`).join("")}</details>`;

  return `<details class="mcard" data-id="${esc(m.id)}">
    <summary>
      <span class="name"><b>${esc(m.name)}</b><span class="purpose">${esc(m.purpose || "")}</span></span>
      <span class="val">${value}</span>
      ${s && !s.error && !series ? spark(s) : `<span class="spark"></span>`}
      ${pill}
    </summary>
    <div class="body">
      ${probs.length ? `<div class="alert"><b>정의서에 빠진 곳</b><ul>${probs.map(p => `<li>${esc(p)}</li>`).join("")}</ul></div>` : ""}
      ${s?.error ? `<div class="alert"><b>계산하지 못했습니다</b><br>${esc(s.error)}</div>` : ""}
      <p class="small muted">정의서 id <code>${esc(m.id)}</code></p>
      <h3>정의서</h3>
      <table class="def"><tbody>${rows}</tbody></table>
      ${m.caveat ? `<p class="caveat">${esc(m.caveat)}</p>` : ""}
      ${compare}
      <h3>계보</h3>
      <div class="chips"><span class="muted small">이 숫자는</span>${chips}<span class="muted small">에서 온다</span></div>
      ${used ? `<div class="chips"><span class="muted small">이 지표를 가져다 쓰는 지표</span>${used}</div>` : ""}
      ${m.must_not_say ? `<h3>이 답으로 말하면 안 되는 것</h3><p>${esc(m.must_not_say)}</p>` : ""}
      ${m.unanswerable ? `<h3>이 지표로 답할 수 없는 것</h3><p>${esc(m.unanswerable)}</p>` : ""}
      ${m.decision ? `<p class="small muted">결정 기록 ${esc(m.decision)}</p>` : ""}
      <p class="small muted">정의서 파일: <code>metrics/${esc(m.file)}</code></p>
      ${sqls}
    </div>
  </details>`;
}

function renderCards() {
  const open = new Set([...document.querySelectorAll(".mcard[open]")].map(d => d.dataset.id));
  $("#cards").innerHTML = S.metrics.length ? S.metrics.map(cardHtml).join("")
    : `<p class="muted">metrics/ 폴더에 정의서가 없습니다. 정의서를 넣고 metrics/index.json에 파일 이름을 적으면 카드가 생깁니다.</p>`;
  document.querySelectorAll(".mcard").forEach(d => { if (open.has(d.dataset.id)) d.open = true; });
}

// ── 대시보드 ──────────────────────────────────────────
// 무엇을 어디에 둘지는 dashboard.json (지표 id 만). 숫자는 카드가 쓰는 계산 결과(S.series)를 그대로 가져다 쓴다.
// 대시보드에는 SQL 이 없다. 패널 하나 = 질문 하나. view 는 그리는 방식만 정한다.
async function loadDashboard() {
  try {
    const j = await (await fetch("dashboard.json")).json();
    S.dash = { top: Array.isArray(j.top) ? j.top : [], panels: Array.isArray(j.panels) ? j.panels : [] };
  } catch (err) {
    S.dashError = `dashboard.json을 읽지 못했다: ${err.message}`;
  }
}

const idChip = m => `<span class="chip tb" title="정의서 id">${esc(m.id)}</span>`;
function dashHead(m) {
  return `<div class="dash-head"><b>${esc(m.name)}</b>${idChip(m)}</div>`;
}
function yoyLine(m, y) {
  if (y.reason) return `<span class="nc">전년 동월 대비 비교 불가 — ${esc(y.reason)}</span>`;
  return `전년 동월(${esc(prevYear(S.month))}) ${fmt(y.prev.value, m)}${esc(unitOf(m))} 대비 <b class="${y.diff >= 0 ? "up" : "down"}">${fmtDiff(y.diff, m)}</b>`;
}
function kpiHtml(m) {
  const s = S.series[m.id];
  if (!s) return `<article class="kpi">${dashHead(m)}<p class="muted small">계산 중…</p></article>`;
  return `<article class="kpi">${dashHead(m)}<div class="val">${valueHtml(m, s, s.months[S.month])}</div>
    ${s.error ? "" : `<p class="yoy">${yoyLine(m, yoyOf(m, S.month))}</p>${spark(s)}`}</article>`;
}

const grpsAt = (ms, months) => [...new Set(ms.flatMap(m => months.flatMap(mo => rowsOf(m, mo).map(r => r.grp))))].sort();
const lastYear = () => MONTHS.slice(Math.max(0, MONTHS.indexOf(S.month) - 11), MONTHS.indexOf(S.month) + 1);

const VIEWS = {
  // 계정 × 지표: 기준월 · 작년 같은 달 · 증감 (안 되면 «비교 불가 — 이유»)
  yoy(ms) {
    const grps = grpsAt(ms, [S.month, prevYear(S.month)]);
    if (!grps.length) return `<p class="muted small">${esc(S.month)}에는 값이 없습니다.</p>`;
    const head = `<thead><tr><th rowspan="2">계정</th>${ms.map(m => `<th colspan="3" class="mh">${esc(m.name)}${unitOf(m) ? ` <small>(${esc(unitOf(m))})</small>` : ""}</th>`).join("")}</tr>
      <tr>${ms.map(() => `<th class="n mh0">${esc(S.month)}</th><th class="n">${esc(prevYear(S.month))}</th><th class="n">증감</th>`).join("")}</tr></thead>`;
    const body = grps.map(g => `<tr><th>${esc(g)}</th>${ms.map(m => {
      const y = yoyOf(m, S.month, g);
      const curTd = `<td class="n mh0">${y.cur && !y.cur.hidden ? fmt(y.cur.value, m) : "—"}</td>`;
      if (y.reason) return `${curTd}<td colspan="2" class="nc">비교 불가 — ${esc(y.reason)}</td>`;
      return `${curTd}<td class="n">${fmt(y.prev.value, m)}</td><td class="n ${y.diff >= 0 ? "up" : "down"}">${fmtDiff(y.diff, m)}</td>`;
    }).join("")}</tr>`).join("");
    return `<div class="scroll"><table class="qt">${head}<tbody>${body}</tbody></table></div>`;
  },

  // 묶음별 배수 막대. 1.0 = 평소. 표본이 적은 칸은 흐리게
  bars(ms) {
    const out = ms.map(m => {
      const rows = rowsOf(m, S.month);
      const title = `<h3 class="q-sub">${esc(m.name)} ${idChip(m)}</h3>`;
      if (!rows.length) return `${title}<p class="muted small">기준월까지 12개월 안에 셀 수 있는 게시물이 없다.</p>`;
      const max = Math.max(1.5, ...rows.map(r => r.value ?? 0)) * 1.08;
      const pos = v => Math.max(0, Math.min(100, (v / max) * 100)).toFixed(1);
      return `${title}<div class="bars">${rows.map(r => `<div class="brow${r.faded ? " faded" : ""}" title="${esc(r.reason || "")}">
          <span class="bl">${esc(r.grp)}</span>
          <span class="bt"><i class="bf" style="width:${pos(r.value ?? 0)}%"></i><i class="b1" style="left:${pos(1)}%"></i></span>
          <span class="bv">${r.hidden ? "—" : `${fmt(r.value, m)}${esc(unitOf(m))}`}</span>
          <span class="bn">${esc(m.elements?.min_sample?.label || "표본")} ${fmtN(r.n)}개${r.faded ? " · 적어서 흐리게" : ""}</span></div>`).join("")}</div>`;
    }).join("");
    const ms0 = ms[0]?.elements?.min_sample;
    return `${out}<p class="small muted">점선 = 1.0 (같은 계정 · 같은 형식의 평소)${ms0?.value != null ? ` · 흐린 줄 = ${esc(ms0.label || "표본")} ${ms0.value}개 미만` : ""}</p>`;
  },

  // 캠페인마다 한 줄: 캠페인 게시물 ÷ 같은 계정 · 같은 달 평소 게시물
  campaigns([m]) {
    const months = lastYear();
    const rows = months.flatMap(mo => rowsOf(m, mo).map(r => ({ ...r, mo })));
    if (!rows.length) return `<p class="muted small">기준월까지 12개월(${esc(months[0])} ~ ${esc(S.month)}) 안에 시작한 캠페인이 없다.</p>`;
    const max = Math.max(2, ...rows.map(r => r.value ?? 0)) * 1.08;
    const pos = v => Math.max(0, Math.min(100, (v / max) * 100)).toFixed(1);
    const body = rows.map(r => `<tr class="${r.faded ? "faded" : ""}" title="${esc(r.reason || "")}"><td>${esc(r.mo)}</td><td>${esc(r.grp)}</td><td class="n">${fmtN(r.n)}</td><td class="n">${fmtN(r.n2)}</td>
      <td class="barc"><span class="bt"><i class="bf" style="width:${pos(r.value ?? 0)}%"></i><i class="b1" style="left:${pos(1)}%"></i></span></td>
      <td class="n"><b>${r.hidden ? "—" : `${fmt(r.value, m)}${esc(unitOf(m))}`}</b>${r.hidden ? `<br><span class="nc">${esc(r.reason)}</span>` : ""}</td></tr>`).join("");
    return `<p class="small muted">${esc(months[0])} ~ ${esc(S.month)}에 시작한 캠페인 · 점선 = 1.0 (평소와 같음)</p>
      <div class="scroll"><table class="qt"><thead><tr><th>시작 월</th><th>캠페인 · 계정</th><th class="n">캠페인 글</th><th class="n">평소 글</th><th>배수</th><th class="n"></th></tr></thead><tbody>${body}</tbody></table></div>`;
  },

  // 광고 글 · 오가닉 인터랙션율 + CPM (광고 글과 오가닉의 조회는 비교하지 않는다)
  ads([ir, cpm]) {
    const rows = rowsOf(ir, S.month);
    const accs = [...new Set(rows.map(r => r.grp.split(" · ")[0]))].sort();
    const cell = r => !r ? `<td class="n">—</td><td class="n">—</td>`
      : `<td class="n${r.faded ? " faded" : ""}" title="${esc(r.reason || "")}">${r.hidden ? "—" : `${fmt(r.value, ir)}${esc(unitOf(ir))}`}</td><td class="n small muted${r.faded ? " faded" : ""}">${fmtN(r.n)}개</td>`;
    const t1 = accs.length ? `<h3 class="q-sub">${esc(ir.name)} ${idChip(ir)} <span class="muted small">${esc(lastYear()[0])} ~ ${esc(S.month)}</span></h3>
      <div class="scroll"><table class="qt"><thead><tr><th>계정</th><th class="n">오가닉</th><th class="n">글 수</th><th class="n">광고 글</th><th class="n">글 수</th></tr></thead><tbody>
      ${accs.map(a => `<tr><th>${esc(a)}</th>${cell(rows.find(r => r.grp === `${a} · 오가닉`))}${cell(rows.find(r => r.grp === `${a} · 광고 글`))}</tr>`).join("")}</tbody></table></div>`
      : `<p class="muted small">기준월까지 12개월 안에 셀 게시물이 없다.</p>`;
    const crow = rowsOf(cpm, S.month);
    const caccs = grpsAt([cpm], MONTHS);
    const t2 = `<h3 class="q-sub">${esc(cpm.name)} ${idChip(cpm)} <span class="muted small">${esc(S.month)} 시작 광고</span></h3>
      ${crow.length ? `<div class="scroll"><table class="qt"><thead><tr><th>계정</th><th class="n">광고비(원)</th><th class="n">광고 노출</th><th class="n">CPM(원)</th></tr></thead><tbody>
      ${crow.map(r => `<tr><th>${esc(r.grp)}</th><td class="n">${fmtN(Math.round(r.num))}</td><td class="n">${fmtN(r.den)}</td><td class="n"><b>${r.hidden ? "—" : fmt(r.value, cpm)}</b>${r.hidden ? ` <span class="nc">${esc(r.reason)}</span>` : ""}</td></tr>`).join("")}</tbody></table></div>`
      : `<p class="muted small">${esc(S.month)}에 시작한 광고가 없다.</p>`}
      ${lineChart(caccs.map((g, i) => ({ name: g, cls: `l${i % 4}`, vals: MONTHS.map(mo => { const r = rowOf(cpm, mo, g); return r && !r.hidden ? r.value : null; }) })), cpm, "계정별 CPM — 24개월")}`;
    return t1 + t2;
  },

  // 계정마다 점그림: x = 게시물 수, y = 팔로워 순증가. flag 달은 회색이고 상관계수에서 빠진다
  scatter([xm, ym, rm]) {
    const accs = grpsAt([xm], MONTHS);
    const flagged = [];
    const one = a => {
      const pts = MONTHS.filter(mo => mo <= S.month).map(mo => ({ mo, x: rowOf(xm, mo, a)?.value, yr: rowOf(ym, mo, a) }))
        .filter(p => p.x != null && p.yr && p.yr.value != null).map(p => ({ mo: p.mo, x: p.x, y: p.yr.value, flag: p.yr.flag }));
      pts.filter(p => p.flag).forEach(p => flagged.push(`${a} ${p.mo} — ${p.flag}`));
      const W = 300, H = 200, L = 44, R = 10, T = 10, B = 30;
      const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
      const x0 = Math.min(...xs) - 2, x1 = Math.max(...xs) + 2;
      const y0 = Math.min(...ys, 0), y1 = Math.max(...ys, 1);
      const X = v => L + ((v - x0) / ((x1 - x0) || 1)) * (W - L - R), Y = v => T + (1 - (v - y0) / ((y1 - y0) || 1)) * (H - T - B);
      const r = rowOf(rm, S.month, a);
      const rtxt = !r ? "상관계수 — 값 없음" : r.hidden ? `상관계수 — ${esc(r.reason)}` : `상관계수 r = <b>${fmt(r.value, rm)}</b> (${fmtN(r.n)}개월)`;
      const svg = pts.length ? `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(a)} 게시물 수와 팔로워 순증가">
        <line class="ax" x1="${L}" x2="${W - R}" y1="${Y(0)}" y2="${Y(0)}"/>
        <text class="t" x="${L - 4}" y="${Y(y1) + 4}" text-anchor="end">${fmtN(y1)}</text><text class="t" x="${L - 4}" y="${Y(y0) + 4}" text-anchor="end">${fmtN(y0)}</text>
        <text class="t" x="${X(x0)}" y="${H - 14}" text-anchor="start">${fmtN(Math.round(x0))}</text><text class="t" x="${X(x1)}" y="${H - 14}" text-anchor="end">${fmtN(Math.round(x1))}</text>
        <text class="t" x="${(L + W - R) / 2}" y="${H - 2}" text-anchor="middle">게시물 수 →</text>
        ${pts.map(p => `<circle class="pt${p.flag ? " flag" : ""}${p.mo === S.month ? " cur" : ""}" cx="${X(p.x).toFixed(1)}" cy="${Y(p.y).toFixed(1)}" r="${p.mo === S.month ? 5 : 3.6}"><title>${esc(p.mo)} · 게시물 ${fmtN(p.x)}개 · 순증가 ${fmtN(p.y)}명${p.flag ? ` · ${esc(p.flag)}` : ""}</title></circle>`).join("")}
      </svg>` : `<p class="muted small">점이 없다.</p>`;
      return `<div class="scat"><h4>${esc(a)}</h4><p class="rline">${rtxt}</p>${svg}</div>`;
    };
    const grid = `<div class="scat-grid">${accs.map(one).join("")}</div>`;
    return `<p class="small muted">점 하나 = 한 달 (2024-02 ~ ${esc(S.month)}) · 세로 = 팔로워 순증가(명) · 테두리 점 = 기준월 · ${idChip(xm)} ${idChip(ym)} ${idChip(rm)}</p>${grid}
      ${flagged.length ? `<p class="small flagnote">회색 점 (상관계수에서 뺐다): ${flagged.map(esc).join(" / ")}</p>` : ""}`;
  },

  // 비율 지표들의 전년 동월 대비 표 + 첫 지표의 24개월 선
  audience(ms) {
    const grps = grpsAt([ms[0]], MONTHS);
    return VIEWS.yoy(ms) + `<h3 class="q-sub">${esc(ms[0].name)} — 24개월 ${idChip(ms[0])}</h3>`
      + lineChart(grps.map((g, i) => ({ name: g, cls: `l${i % 4}`, vals: MONTHS.map(mo => { const r = rowOf(ms[0], mo, g); return r && !r.hidden ? r.value : null; }) })), ms[0], `${ms[0].name} 24개월`);
  },
};

function panelHtml(p, i) {
  const ms = (p.metrics || []).map(id => S.byId[id]).filter(Boolean);
  let body;
  const errs = ms.filter(m => S.series[m.id]?.error);
  if (!ms.length) body = `<p class="muted">지표가 없습니다.</p>`;
  else if (ms.some(m => !S.series[m.id])) body = `<p class="muted small">계산 중…</p>`;
  else if (errs.length) body = errs.map(m => `<div class="alert"><b>${esc(m.name)}</b> — 계산하지 못했습니다: ${esc(S.series[m.id].error)}</div>`).join("");
  else if (!VIEWS[p.view]) body = `<div class="alert">dashboard.json의 view «${esc(p.view)}»는 그릴 줄 모르는 방식입니다.</div>`;
  else body = VIEWS[p.view](ms, p);
  const notes = [];
  for (const m of ms) {
    if (m.caveat) notes.push(`<li>${esc(m.caveat)} <span class="muted">— ${esc(m.id)}</span></li>`);
    for (const c of S.series[m.id]?.counts || []) notes.push(`<li>${esc(c.label)} ${fmtN(c.n)}개 <span class="muted">— ${esc(m.id)}</span></li>`);
  }
  const nots = ms.filter(m => m.must_not_say).map(m => `<li>${esc(m.must_not_say)}</li>`);
  return `<article class="q" id="panel-${i + 1}">
    <header class="q-head"><span class="q-no">${i + 1}</span><div><h2>${esc(p.title)}</h2><p class="q-q">${esc(p.question || "")}</p></div></header>
    ${body}
    ${notes.length ? `<ul class="q-notes">${notes.join("")}</ul>` : ""}
    ${nots.length ? `<div class="q-not"><b>이 답으로 말하면 안 되는 것</b><ul>${nots.join("")}</ul></div>` : ""}
    <details class="q-def"><summary>이 패널의 기간 · 제외 (정의서 그대로)</summary>${ms.map(m => `<p><b>${esc(m.name)}</b> ${idChip(m)}<br>기간 — ${esc(m.elements?.period)}<br>제외 — ${esc(m.elements?.exclusion)}</p>`).join("")}</details>
  </article>`;
}

function renderDashboard() {
  const el = $("#dashboard");
  if (S.dashError) { el.innerHTML = `<div class="alert"><b>대시보드를 만들지 못했습니다</b><br>${esc(S.dashError)}</div>`; return; }
  if (!S.dash) { el.innerHTML = `<p class="muted">불러오는 중…</p>`; return; }
  const ids = [...S.dash.top, ...S.dash.panels.flatMap(p => p.metrics || [])];
  const missing = [...new Set(ids.filter(id => !S.byId[id]))];
  el.innerHTML = `<p class="small muted">기준월 <b>${esc(S.month)}</b> — 위에서 기준월을 바꾸면 같이 바뀝니다. 모든 숫자는 정의서대로 계산한 값이고, 옆에 정의서 id를 적었습니다.</p>
    ${missing.map(id => `<div class="alert">dashboard.json의 «${esc(id)}»는 metrics/ 정의서에 없는 id입니다.</div>`).join("")}
    ${S.dash.top.length ? `<h2 class="dash-h">이번 달 한눈에</h2><div class="kpis">${S.dash.top.filter(id => S.byId[id]).map(id => kpiHtml(S.byId[id])).join("")}</div>` : ""}
    ${S.dash.panels.map(panelHtml).join("")}`;
}

// ── 계보 ─────────────────────────────────────────────
function renderLineage() {
  const base = S.metrics.filter(m => m.kind !== "derived");
  const derived = S.metrics.filter(m => m.kind === "derived");
  const cols = {};
  for (const m of base) for (const src of m.sources || []) { const [t, c] = src.split("."); (cols[t] ??= new Set()).add(c || ""); }
  const tables = Object.keys(cols).sort();
  const W = 230, H = 46, GX = 90, GY = 16;
  const colX = [0, W + GX, 2 * (W + GX)];
  const pos = {};
  tables.forEach((t, i) => pos["t:" + t] = { x: colX[0], y: i * (H + GY) });
  base.forEach((m, i) => pos["m:" + m.id] = { x: colX[1], y: i * (H + GY) });
  derived.forEach((m, i) => pos["m:" + m.id] = { x: colX[2], y: i * (H + GY) });
  const rows = Math.max(tables.length, base.length, derived.length, 1);
  const width = (derived.length ? 3 : 2) * W + (derived.length ? 2 : 1) * GX + 4, height = rows * (H + GY);
  const edge = (a, b) => { const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2, c = (x2 - x1) / 2;
    return `<path class="edge" d="M${x1},${y1} C${x1 + c},${y1} ${x2 - c},${y2} ${x2},${y2}"/>`; };
  let edges = "";
  for (const m of base) for (const t of new Set((m.sources || []).map(s => s.split(".")[0]))) if (pos["t:" + t]) edges += edge(pos["t:" + t], pos["m:" + m.id]);
  for (const m of derived) for (const id of Object.values(m.inputs || {})) if (pos["m:" + id]) edges += edge(pos["m:" + id], pos["m:" + m.id]);
  const node = (p, cls, title, sub) => `<g class="nd ${cls}" transform="translate(${p.x},${p.y})"><rect width="${W}" height="${H}" rx="8"/><text x="12" y="20" class="n1">${esc(title)}</text><text x="12" y="37" class="n2">${esc(sub)}</text></g>`;
  const nodes = tables.map(t => node(pos["t:" + t], "tb", t, (j => j.length > 34 ? j.slice(0, 33) + "…" : j)([...cols[t]].filter(Boolean).join(" · "))))
    .concat(base.map(m => node(pos["m:" + m.id], "mt", m.name, `정의서 ${problems(m).length ? "미완성" : "완성"}`)))
    .concat(derived.map(m => node(pos["m:" + m.id], "dv", m.name, m.formula || "")));
  $("#lineage").innerHTML = `<div class="scroll"><svg class="lin" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="테이블에서 지표로 가는 계보">${edges}${nodes.join("")}</svg></div>`;
}

// ── 시작 ─────────────────────────────────────────────
document.querySelectorAll(".tabs button").forEach(b => b.addEventListener("click", () => {
  document.querySelectorAll(".tabs button").forEach(x => x.setAttribute("aria-selected", String(x === b)));
  for (const t of ["dashboard", "cards", "lineage"]) $(`#tab-${t}`).hidden = b.dataset.tab !== t;
}));
$("#month").innerHTML = MONTHS.map(m => `<option value="${m}"${m === S.month ? " selected" : ""}>${m}</option>`).join("");
$("#month").addEventListener("change", e => { S.month = e.target.value; renderCards(); renderDashboard(); });

(async () => {
  try {
    S.schema = await (await fetch("schema.json")).json();
    await loadMetrics();
    await loadDashboard();
    renderCards();
    renderDashboard();
    $("#engine").textContent = "데이터 엔진 준비 중…";
    await startEngine();
    let done = 0;
    for (const m of S.metrics) {
      $("#engine").textContent = `계산 중 — ${m.name} (${++done}/${S.metrics.length})`;
      await seriesOf(m.id);
      renderCards();
      renderDashboard();
    }
    renderLineage();
    $("#engine").textContent = `준비됨 · 지표 ${S.metrics.length}개 · 불러온 테이블 ${S.loaded.size}개`;
    $("#engine").classList.add("ready");
    document.body.dataset.ready = "1";
  } catch (err) {
    $("#engine").textContent = `시작하지 못했습니다: ${err.message}`;
    document.body.dataset.ready = "error";
  }
})();
