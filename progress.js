/* Registration-order history; independent of the prediction model. */
((root) => {
  "use strict";
  function build(project, optimizer) {
    const rows = [];
    let best = null, first = null;
    let observed = 0, excluded = 0, skipped = 0, updates = 0;
    project.runs.forEach((run, i) => {
      const measured = run.status === "observed";
      const blocked = optimizer.blocked(project, run.values);
      const eligible = measured && !blocked;
      let improved = false;
      if (!measured) skipped++;
      else if (blocked) excluded++;
      else {
        observed++;
        const better = !best || (project.direction === "min" ? run.result < best.result : run.result > best.result);
        if (better) {
          improved = !!best;
          if (improved) updates++;
          best = { index: i + 1, result: run.result };
          if (!first) first = best;
        }
      }
      rows.push({ index: i + 1, result: measured ? run.result : null, blocked, eligible,
        improved, best: best?.result ?? null });
    });
    return { rows, first, best, observed, excluded, skipped, updates };
  }

  const NS = "http://www.w3.org/2000/svg";
  const short = x => Math.abs(x) >= 1e8 || (x !== 0 && Math.abs(x) < 1e-4)
    ? x.toExponential(2) : String(Number(x.toPrecision(6)));
  function el(tag, text, css) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (css) node.className = css;
    return node;
  }
  function svg(tag, attrs, text) {
    const node = document.createElementNS(NS, tag);
    for (const [k, value] of Object.entries(attrs)) node.setAttribute(k, value);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function marker(mark, title, click) {
    mark.classList.add("chart-point-action");
    mark.setAttribute("role", "button");
    mark.setAttribute("aria-label", title);
    mark.setAttribute("tabindex", "0");
    mark.setAttribute("focusable", "true");
    mark.addEventListener("click", click);
    mark.addEventListener("keydown", event => {
      if (event.repeat || (event.key !== "Enter" && event.key !== " ")) return;
      event.preventDefault();
      click();
    });
    return mark;
  }
  function render(container, project, optimizer, open) {
    container.replaceChildren();
    if (!project?.runs.length) {
      container.append(el("p", "試行を記録すると、ここに推移が表示されます。", "hint"));
      return;
    }
    const data = build(project, optimizer);
    const info = data.best ? `最良実測 ${data.best.result}（登録 #${data.best.index}、${project.direction === "min" ? "小さいほど良い" : "大きいほど良い"}）・最良値を${data.updates}回更新`
      : "除外されていない測定はまだありません。";
    container.append(el("p", info, "progress-summary"),
      el("p", `対象の実測 ${data.observed}件 ／ 除外対象の実測 ${data.excluded}件 ／ 未測定 ${data.skipped}件`, "small"));
    const measured = data.rows.filter(row => row.result !== null);
    if (measured.length) {
      const width = container.clientWidth && container.clientWidth < 520 ? 420 : 690, height = 260;
      const left = 73, right = width - 24, top = 20, bottom = height - 48;
      const spanX = right - left, spanY = bottom - top;
      const rawLo = Math.min(...measured.map(row => row.result));
      const rawHi = Math.max(...measured.map(row => row.result));
      const pad = rawLo === rawHi ? Math.max(Math.abs(rawLo) * 0.07, 1e-12) : (rawHi - rawLo) * 0.07;
      const lo = rawLo - pad, hi = rawHi + pad;
      const n = data.rows.length;
      const X = i => n === 1 ? (left + right) / 2 : left + spanX * ((i - 1) / (n - 1));
      const Y = value => bottom - spanY * ((value - lo) / (hi - lo));
      const chart = svg("svg", { viewBox: `0 0 ${width} ${height}`, role: "group", "aria-label": "登録順の実測と、それまでの最良実測値の推移" });
      for (let i = 0; i <= 3; i++) {
        const y = lo + (hi - lo) * i / 3;
        chart.append(svg("line", { x1: left, x2: right, y1: Y(y), y2: Y(y), class: "chart-grid" }),
          svg("text", { x: left - 6, y: Y(y) + 4, class: "chart-text", "text-anchor": "end" }, short(y)));
      }
      for (const i of new Set([1, Math.ceil(n / 3), Math.ceil(n * 2 / 3), n])) {
        chart.append(svg("text", { x: X(i), y: bottom + 17, class: "chart-text", "text-anchor": "middle" }, String(i)));
      }
      chart.append(svg("text", { x: left, y: 13, class: "chart-label" }, project.objective.slice(0, width === 420 ? 24 : 42)),
        svg("text", { x: (left + right) / 2, y: height - 8, class: "chart-label", "text-anchor": "middle" }, "試行の登録順"));
      let path = "", last;
      for (const row of data.rows) {
        if (row.best === null) continue;
        const x = X(row.index), y = Y(row.best);
        path += last === undefined ? `M ${x} ${y}` : ` H ${x} V ${y}`;
        last = row.best;
      }
      if (path) chart.append(svg("path", { d: path, class: "chart-progress-best" }));
      // The best line is a carried-forward summary. A skipped row never
      // creates a measurement point at any objective value.
      for (const row of measured) {
        const x = X(row.index), y = Y(row.result);
        const title = `試行 ${row.index}：${row.result}${row.blocked ? "（除外）" : ""}`;
        const point = svg("circle", { cx: x, cy: y, r: 6,
          class: row.blocked ? "chart-excluded-dot" : "chart-measured",
          "data-run-index": row.index });
        point.append(svg("title", {}, title));
        chart.append(marker(point, title, () => open([row.index], point)));
        if (row === measured.at(-1)) chart.append(svg("circle", { cx:x, cy:y, r:9, class:"chart-latest" }));
      }
      container.append(chart, el("p", "橙点：実測　○：除外対象　青緑の外枠：直近の実測　青い階段線：その時点までの最良実測。未測定に点は描きません。", "small"));
    }
    const details = el("details");
    details.append(el("summary", "登録順の数値表を表示"));
    const scroller = el("div", undefined, "table-scroll progress-table");
    scroller.tabIndex = 0;
    scroller.setAttribute("aria-label", "試行順の数値表");
    const table = el("table"), thead = el("thead"), head = el("tr"), tbody = el("tbody");
    for (const title of ["試行", "実測結果", "それまでの最良実測"]) {
      const th = el("th", title); th.scope = "col"; head.append(th);
    }
    thead.append(head);
    data.rows.forEach(row => {
      const tr = el("tr"), first = el("td"), button = el("button", `#${row.index} 詳細`, "quiet");
      button.type = "button";
      button.addEventListener("click", () => open([row.index], button));
      first.append(button);
      tr.append(first, el("td", row.result === null ? "未測定" : `${row.result}${row.blocked ? "（除外）" : ""}`),
        el("td", row.best === null ? "—" : `${row.best}${row.improved ? "（更新）" : ""}`));
      tbody.append(tr);
    });
    table.append(thead, tbody); scroller.append(table); details.append(scroller);
    container.append(details);
  }

  const api = { build, marker, render };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.BayesProgress = api;
})(globalThis);
