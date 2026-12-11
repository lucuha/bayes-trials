(() => {
  "use strict";
  const O = window.Optimizer;
  const $ = id => document.getElementById(id);
  let runSelection;
  const NS = "http://www.w3.org/2000/svg";
  const short = x => typeof x !== "number" ? x : Math.abs(x) > 1e6 || (x && Math.abs(x) < 1e-4)
    ? x.toExponential(2) : String(Number(x.toPrecision(5)));
  let project = null, suggestion = null;
  let frame = null, playing = false, timer, cached;
  let summaryKey, mode = "all", axis = 0, fixed, epoch = 0;
  function el(tag, title, cls) {
    const node = document.createElement(tag);
    if (title !== undefined) node.textContent = title;
    if (cls) node.className = cls;
    return node;
  }
  function svg(tag, attrs = {}, title) {
    const node = document.createElementNS(NS, tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    if (title !== undefined) node.textContent = title;
    return node;
  }
  function options(control, entries, current) {
    control.replaceChildren(...entries.map(([value, label]) => {
      const opt = el("option", label);
      opt.value = value;
      return opt;
    }));
    control.value = current;
  }
  function initFixed() {
    // Latest allowed measurement anchors the first slice; otherwise start
    // at a midpoint/first category the operator can edit.
    const reference = project.runs.slice().reverse().find(row =>
      row.status === "observed" && !O.blocked(project, row.values));
    fixed = project.variables.map((v, i) => reference ? reference.values[i] :
      v.kind === "categorical" ? v.levels[0] :
        v.kind === "integer" ? Math.floor(v.min + (v.max - v.min) / 2) : v.min + (v.max - v.min) / 2);
  }
  function renderControls() {
    const host = $("plot-fixed");
    host.replaceChildren();
    host.hidden = mode !== "slice" || project.variables.length === 1;
    $("plot-all-label").hidden = host.hidden;
    $("plot-mode-label").hidden = project.variables.length === 1;
    if (host.hidden) return;
    project.variables.forEach((v, i) => {
      if (i === axis) return;
      const label = el("label", v.name);
      const input = el(v.kind === "categorical" ? "select" : "input");
      if (v.kind === "categorical") options(input, v.levels.map(x => [x, x]), fixed[i]);
      else {
        input.type = "number";
        input.min = v.min; input.max = v.max;
        input.step = v.kind === "integer" ? "1" : "any";
        input.value = fixed[i];
      }
      input.addEventListener("change", () => {
        fixed[i] = v.kind === "categorical" ? input.value : input.valueAsNumber;
        schedule();
      });
      label.append(input);
      host.append(label);
    });
    const reset = el("button", "最後の有効な実測条件に合わせる", "quiet");
    reset.type = "button";
    reset.disabled = !project.runs.some(row => row.status === "observed" && !O.blocked(project, row.values));
    reset.addEventListener("click", () => { initFixed(); renderControls(); schedule(); });
    const match = el("button", "提案条件に合わせる", "quiet");
    match.type = "button";
    match.id = "plot-match-suggestion";
    match.hidden = !suggestion;
    match.addEventListener("click", () => {
      if (!suggestion) return;
      fixed = suggestion.values.slice();
      renderControls();
      $("plot-match-suggestion")?.focus();
      schedule();
    });
    host.append(reset, match);
  }
  const messages = {
    pooled: "他の条件が異なる測定も含めて表示しています。横軸の条件だけが結果を変えたとは限りません。予測を見るには固定条件を選んでください。",
    blocked: "この固定条件の組合せでは表示できる許容点がありません。除外ルールと固定条件を確認してください。",
    "need-data": "予測に必要な異なる条件での実測がまだ揃っていません。測定点のみ表示します。",
    flat: "測定値の違いを識別できないため、予測線は表示しません。",
    model: "この断面に対するモデル平均と±1標準偏差です。測定値の予測区間・安全範囲ではありません。"
  };
  function addTable(data, next) {
    const box = $("plot-values");
    const predictions = data.series.flat();
    if (!data.measured.length && !predictions.length && !next) { box.replaceChildren(); return; }
    const outer = el("div", undefined, "table-scroll");
    outer.tabIndex = 0;
    outer.setAttribute("aria-label", "グラフの値一覧");
    const table = el("table"), header = el("thead"), body = el("tbody"), row = el("tr");
    for (const title of ["種別", data.variable.name, project.objective, "モデル標準偏差", "条件"]) {
      const th = el("th", title);
      th.scope = "col"; row.append(th);
    }
    header.append(row);
    const snapshot = project;
    const append = (values, index, cls) => {
      const line = el("tr", undefined, cls);
      line.append(...values.map(v => el("td", v)));
      if (index && runSelection) {
        const cell = line.firstElementChild, title = cell.textContent;
        const button = el("button", title, "quiet");
        button.type = "button";
        button.addEventListener("click", () => { if (snapshot === project) runSelection([index], button); });
        cell.replaceChildren(button);
      }
      body.append(line);
    };
    data.measured.forEach(m => append([`試行 ${m.index}${m.excluded ? "（除外）" : ""}${m.otherSlice ? "（断面外）" : ""}`, m.x, m.y,
      "—", m.values.map((x, i) => `${project.variables[i].name}＝${x}`).join("、")], m.index));
    predictions.forEach(p => append(["モデル", p.x, short(p.mean), short(p.sd), "固定条件の断面"]));
    if (next) append([next.label, next.x, next.prediction ? short(next.prediction.mean) + "（予測）" : "—",
      next.prediction ? short(next.prediction.sd) : "—", next.conditions], null, "chart-next-row");
    table.append(header, body);
    outer.append(table); box.replaceChildren(outer);
  }
  function nextPoint() {
    if (!suggestion) return null;
    const { values, prediction } = suggestion;
    const outside = mode === "slice" && !O.sliceFits(project.variables, values, axis, fixed);
    return { x: values[axis], prediction, outside,
      label: `次に試す条件（未測定${outside ? "・断面外" : ""}）`,
      conditions: values.map((x, i) => `${project.variables[i].name}＝${x}`).join("、") };
  }
  function draw(data, next, fullData, fullNext, latest) {
    const host = $("plot-svg");
    const note = $("plot-note");
    note.textContent = frame === null ? messages[data.status] :
      `この時点までの実測を表示しています。 ${data.status === "model" ?
        "青い帯は、この時点までの実測から計算したモデル平均±1標準偏差です。安全範囲ではありません。" :
        data.status === "pooled" ? "予測の幅を見るには、表示方法を「ほかの条件を固定（予測断面）」に切り替えてください。" : messages[data.status]}`;
    $("plot-latest-key").hidden = !data.measured.some(p => p.index === latest);
    $("plot-model-key").hidden = $("plot-band-key").hidden = !data.series.length;
    if (data.sampled) note.textContent += " 候補が多いため、除外範囲を除いて最大96点を抽出しています。";
    if (data.status === "need-data") note.textContent += `（有効な条件 ${data.unique} / ${data.threshold}）`;
    $("plot-point-hint").hidden = !data.measured.length;
    const outside = data.measured.filter(p => p.otherSlice).length;
    $("plot-other-key").hidden = outside === 0;
    if (outside) {
      note.textContent += ` 四角の${outside}件は固定条件が異なる実測です。`;
      if (data.series.length) note.textContent += " 青い予測は固定条件で計算しています。";
    }
    if (data.status === "model" && data.measured.length === outside)
      note.textContent += " この固定条件と一致する実測はありません。";
    $("plot-suggestion-key").hidden = !next;
    if (next) {
      if (next.outside) note.textContent += " 紫の印は固定条件が異なるため横軸の位置だけを示します。";
      else if (!next.prediction) note.textContent += " 紫の印は予測値がないため横軸の位置だけを示します。";
      else note.textContent += " 紫の印の高さは提案条件での予測値で、実測ではありません。";
    }
    if (frame === null && !data.measured.length && !data.series.length && !next) {
      note.textContent += " この表示に該当する実測はありません。";
      host.replaceChildren();
      return;
    }
    const ys = [];
    fullData.measured.forEach(p => ys.push(p.y));
    const extend = series => {
      for (const part of series) for (const p of part) ys.push(p.mean - p.sd, p.mean + p.sd);
    };
    extend(fullData.series);
    // Keep the usual scale unless it would clip the historical uncertainty.
    if (data !== fullData) extend(data.series);
    const predicted = next && !next.outside ? next.prediction : null;
    if (fullNext?.prediction && !fullNext.outside) ys.push(fullNext.prediction.mean);
    const hasY = ys.length > 0;
    if (!hasY) ys.push(0, 1);
    const axisOnly = next && !predicted;
    let lo = Math.min(...ys), hi = Math.max(...ys);
    const pad = hi === lo ? Math.max(Math.abs(lo) * 0.08, 1e-12) : (hi - lo) * 0.07;
    lo -= pad; hi += pad;
    const narrow = host.clientWidth > 0 && host.clientWidth < 560;
    const width = narrow ? 420 : 720, height = narrow ? 350 : 380;
    const bounds = { left: narrow ? 69 : 82, right: width - 19, top: fullNext && (!fullNext.prediction || fullNext.outside) ? 52 : 24, bottom: height - 62 };
    const spanX = bounds.right - bounds.left, spanY = bounds.bottom - bounds.top;
    const levels = data.variable.levels;
    const fx = levels
      ? value => bounds.left + spanX * ((levels.indexOf(value) + 0.5) / levels.length)
      : value => bounds.left + spanX * ((value - data.variable.min) / (data.variable.max - data.variable.min));
    const fy = value => bounds.bottom - spanY * ((value - lo) / (hi - lo));
    const root = svg("svg", { viewBox: `0 0 ${width} ${height}`, role: "group", "aria-labelledby": "plot-svg-title" });
    root.append(svg("title", { id: "plot-svg-title" }, `${data.variable.name}と${project.objective}の実測・予測。数値は下の表でも見られます。`));
    for (let i = 0; hasY && i <= 4; i++) {
      const y = lo + (hi - lo) * (i / 4), py = fy(y);
      root.append(svg("line", { x1: bounds.left, x2: bounds.right, y1: py, y2: py, class: "chart-grid" }),
        svg("text", { x: bounds.left - 6, y: py + 4, "text-anchor": "end", class: "chart-text" }, short(y)));
    }
    if (levels) {
      const showEvery = Math.max(1, Math.ceil(levels.length / (narrow ? 3 : 6)));
      levels.forEach((value, i) => {
        if (i % showEvery === 0 || i === levels.length - 1)
          root.append(svg("text", { x: fx(value), y: bounds.bottom + 18, "text-anchor": "middle", class: "chart-text" },
            value.length > (narrow ? 8 : 12) ? value.slice(0, narrow ? 7 : 11) + "…" : value));
      });
    } else {
      for (let i = 0; i <= 4; i++) {
        const x = data.variable.min + (data.variable.max - data.variable.min) * (i / 4);
        root.append(svg("text", { x: fx(x), y: bounds.bottom + 18, "text-anchor": "middle", class: "chart-text" }, short(x)));
      }
    }
    const trimLabel = (s, n) => s.length <= n ? s : s.slice(0, n - 1) + "…";
    root.append(svg("text", { x: bounds.left, y: 15, class: "chart-label" }, trimLabel(project.objective, narrow ? 31 : 50)),
      svg("text", { x: (bounds.left + bounds.right) / 2, y: height - 12, "text-anchor": "middle", class: "chart-label" },
        trimLabel(data.variable.name, narrow ? 31 : 50)));
    for (const f of data.forbidden) {
      const x = fx(f.lo ?? f.x), end = f.hi === undefined ? x : fx(f.hi);
      const half = f.x !== undefined && levels ? spanX / levels.length / 2 : 0;
      const band = svg("rect", { x: Math.max(bounds.left, x - half - (end === x && !half ? 1 : 0)),
        y: bounds.top, width: Math.max(2, end - x + half * 2), height: spanY, class: "chart-forbidden" });
      band.append(svg("title", {}, f.x !== undefined ? `除外: ${f.x}` : `除外: ${f.lo}〜${f.hi}`));
      root.append(band);
    }
    const points = (part, fn) => part.map(p => `${fx(p.x)},${fy(fn(p))}`).join(" ");
    const predictedX = [...new Set(data.series.flat().map(p => fx(p.x)))].sort((a, b) => a - b);
    // Give discrete conditions separate filled intervals, without suggesting a
    // prediction between levels or an uncertainty in the horizontal coordinate.
    const slot = levels ? spanX / levels.length :
      data.variable.step !== undefined || data.variable.kind === "integer" ?
        spanX * ((data.variable.step ?? 1) / (data.variable.max - data.variable.min)) : Infinity;
    const intervalWidths = new Map(predictedX.map((x, i) => [x, Math.min(8, 0.36 * slot,
      0.36 * (x - (predictedX[i - 1] ?? -Infinity)), 0.36 * ((predictedX[i + 1] ?? Infinity) - x))]));
    function interval(p) {
      const x = fx(p.x), upper = fy(p.mean + p.sd), lower = fy(p.mean - p.sd);
      const half = intervalWidths.get(x);
      const left = Math.max(bounds.left, x - half), right = Math.min(bounds.right, x + half);
      if (right > left && lower > upper)
        root.append(svg("rect", { x: left, y: upper, width: right - left, height: lower - upper, class: "chart-band chart-interval" }));
      root.append(svg("line", { x1: x, x2: x, y1: upper, y2: lower, class: "chart-model chart-whisker" }),
        svg("line", { x1: left, x2: right, y1: upper, y2: upper, class: "chart-model" }),
        svg("line", { x1: left, x2: right, y1: lower, y2: lower, class: "chart-model" }),
        svg("circle", { cx: x, cy: fy(p.mean), r: 3, class: "chart-mean-dot" }));
    }
    for (const part of data.series) {
      if (data.kind !== "curve" || part.length < 2) { part.forEach(interval); continue; }
      const upper = points(part, p => p.mean + p.sd);
      const lower = points(part.slice().reverse(), p => p.mean - p.sd);
      root.append(svg("polygon", { points: `${upper} ${lower}`, class: "chart-band" }),
        svg("polyline", { points: points(part, p => p.mean), class: "chart-model" }));
    }
    const hits = new Map();
    for (const p of data.measured) {
      const id = JSON.stringify([p.x, p.y, Boolean(p.otherSlice)]);
      if (!hits.has(id)) hits.set(id, { ...p, indices: [], excludedCount: 0 });
      const bin = hits.get(id);
      bin.excludedCount += p.excluded ? 1 : 0;
      hits.get(id).indices.push(p.index);
    }
    for (const p of [...hits.values()].sort((a, b) => Number(Boolean(b.otherSlice)) - Number(Boolean(a.otherSlice)))) {
      const x = fx(p.x), y = fy(p.y);
      const mark = p.otherSlice ? svg("rect", { x: x - 4, y: y - 4, width: 8, height: 8, rx: 1,
        class: p.excludedCount === p.indices.length ? "chart-other-excluded" : p.excludedCount > 0 ? "chart-other-mixed" : "chart-other" }) :
        svg("circle", { cx: x, cy: y, r: p.indices.length > 1 ? 7 : 5.5,
          class: p.excludedCount === p.indices.length ? "chart-excluded-dot" : p.excludedCount > 0 ? "chart-mixed-dot" : "chart-measured" });
      mark.append(svg("title", {}, `試行 ${p.indices.join("・")}：${p.x} / ${p.y}${p.otherSlice ? "（断面外）" : ""}${p.excludedCount ? `（除外 ${p.excludedCount}件）` : ""}`));
      if (runSelection) {
        const snapshot = project;
        const indices = data.measured.filter(point => point.x === p.x && point.y === p.y).map(point => point.index);
        const title = `試行 ${indices.join("・")} の詳細`;
        window.BayesProgress.marker(mark, title, () => { if (snapshot === project) runSelection(indices, mark); });
      }
      root.append(mark);
      if (p.indices.includes(latest)) {
        const halo = p.otherSlice ? svg("rect", { x:x-8, y:y-8, width:16, height:16, rx:2, class:"chart-latest" }) :
          svg("circle", { cx:x, cy:y, r:p.indices.length > 1 ? 10 : 8.5, class:"chart-latest" });
        root.append(halo);
      }
      if (p.indices.length > 1) root.append(svg("text", { x: fx(p.x) + 9, y: fy(p.y) - 7, class: "chart-text chart-point-count" }, `×${p.indices.length}`));
    }
    if (next) {
      const x = fx(next.x), y = predicted ? fy(predicted.mean) : 33;
      const r = 9;
      if (axisOnly) root.append(svg("line", { x1: bounds.left, x2: bounds.right, y1: y, y2: y, class: "chart-next-track" }));
      const mark = svg("polygon", { points: `${x},${y-r} ${x+r},${y} ${x},${y+r} ${x-r},${y}`, class: "chart-next chart-next-main" });
      mark.append(svg("title", {}, `${next.label}：${next.conditions}${next.prediction ? ` ／予測 ${short(next.prediction.mean)}` : ""}`));
      root.append(mark);
    }
    host.replaceChildren(root);
  }
  function paint() {
    if (!cached || cached.project !== project || cached.epoch !== epoch) return;
    const fullData = cached.data, fullNext = nextPoint();
    let data = fullData;
    if (frame !== null && frame < project.runs.length) {
      if (fullData.status === "pooled") {
        data = { ...fullData, measured: fullData.measured.filter(p => p.index <= frame) };
      } else {
        // Fit using a prefix, not a filter on measurements from the final fit.
        if (!cached.replay.has(frame)) cached.replay.set(frame, O.graph(
          { ...project, runs: project.runs.slice(0, frame) }, axis,
          mode === "slice" ? fixed : null, $("plot-all").checked));
        data = cached.replay.get(frame);
      }
    }
    const next = frame === null ? fullNext : null;
    const limit = frame ?? project.runs.length;
    const latest = project.runs.findLastIndex((r,i) => i < limit && r.status === "observed") + 1;
    draw(data, next, fullData, fullNext, latest);
    addTable(data, next);
  }
  function renderPlayback() {
    const count = project?.runs.length ?? 0;
    $("plot-replay").hidden = count === 0;
    const slider = $("plot-frame");
    slider.max = count;
    slider.value = frame ?? count;
    const entry = frame && project.runs[frame - 1];
    const context = entry?.status === "skipped" ? "（未測定）" : "";
    slider.setAttribute("aria-valuetext", frame === null ? `最新・全${count}件` : `${frame} / ${count} 試行目${context}`);
    $("plot-frame-count").textContent = frame === null ? `最新・全${count}件` :
      frame === 0 ? `開始前・全${count}件` : `登録 #${frame} / ${count}${context}`;
    $("plot-play").textContent = playing ? "一時停止" : frame !== null && frame < count ? "再生を続ける" : "最初から再生";
    $("plot-live").disabled = frame === null;
  }
  function pause() {
    playing = false;
    clearTimeout(timer);
  }
  function setFrame(value) {
    frame = value;
    renderPlayback();
    paint();
  }
  function tick() {
    if (!playing) return;
    const next = frame + 1;
    if (next >= project.runs.length) pause();
    setFrame(next);
    if (playing) timer = setTimeout(tick, 650);
  }
  $("plot-play").addEventListener("click", () => {
    if (!project?.runs.length) return;
    if (playing) { pause(); renderPlayback(); return; }
    playing = true;
    setFrame(frame === null || frame >= project.runs.length ? 0 : frame);
    timer = setTimeout(tick, 650);
  });
  $("plot-frame").addEventListener("input", () => { pause(); setFrame(Number($("plot-frame").value)); });
  $("plot-live").addEventListener("click", () => { pause(); setFrame(null); $("plot-play").focus(); });
  let pending;
  function schedule() {
    const token = ++epoch;
    clearTimeout(pending);
    const host = $("plot-svg");
    host.setAttribute("aria-busy", "true");
    if (!host.firstChild && !$("plot-note").textContent.startsWith("グラフを計算中"))
      $("plot-note").textContent = "グラフを計算中…";
    // Keep the old graph and table visible until both replacements are ready
    // to paint. A short debounce coalesces rapid changes and resize events.
    pending = setTimeout(() => {
      if (token !== epoch || !project) return;
      try {
        const data = O.graph(project, axis, mode === "slice" ? fixed : null, $("plot-all").checked);
        cached = { data, project, epoch:token, replay:new Map() };
        paint();
      } catch (error) {
        host.replaceChildren();
        $("plot-values").replaceChildren();
        $("plot-other-key").hidden = $("plot-suggestion-key").hidden = true;
        $("plot-model-key").hidden = $("plot-band-key").hidden = $("plot-latest-key").hidden = true;
        $("plot-point-hint").hidden = true;
        $("plot-note").textContent = error.message;
      } finally { host.removeAttribute("aria-busy"); }
    }, 35);
  }
  function update(value) {
    if (value === project) return;
    setSuggestion(null);
    pause(); frame = null; cached = null;
    project = value;
    renderPlayback();
    if (!project) {
      ++epoch;
      clearTimeout(pending);
      $("plot-svg").removeAttribute("aria-busy");
      summaryKey = undefined;
      $("plot-controls").hidden = $("plot-legend").hidden = $("plot-details").hidden = true;
      $("plot-svg").replaceChildren(); $("plot-values").replaceChildren();
      $("plot-point-hint").hidden = true;
      $("plot-note").textContent = "設定を保存すると表示できます。";
      return;
    }
    const key = JSON.stringify(project.variables);
    if (summaryKey !== key) {
      summaryKey = key;
      axis = Math.min(axis, project.variables.length - 1);
      mode = project.variables.length > 1 ? "all" : "slice";
      initFixed();
    }
    $("plot-controls").hidden = $("plot-legend").hidden = $("plot-details").hidden = false;
    options($("plot-axis"), project.variables.map((v, i) => [i, v.name]), axis);
    $("plot-mode").value = mode;
    renderControls(); schedule();
  }
  $("plot-axis").addEventListener("change", () => { axis = Number($("plot-axis").value); renderControls(); schedule(); });
  $("plot-mode").addEventListener("change", () => { mode = $("plot-mode").value; renderControls(); schedule(); });
  $("plot-all").addEventListener("change", schedule);
  let lastNarrow;
  if ("ResizeObserver" in window) new ResizeObserver(entries => {
    const current = entries[0].contentRect.width < 560;
    if (current !== lastNarrow) { lastNarrow = current; if (project) schedule(); }
  }).observe($("plot-svg"));
  function setSuggestion(value) {
    if (suggestion === value) return;
    suggestion = value;
    const match = $("plot-match-suggestion");
    if (match) match.hidden = !value;
    if (!value) {
      $("plot-svg").querySelectorAll(".chart-next-main, .chart-next-track").forEach(node => node.remove());
      $("plot-values").querySelector(".chart-next-row")?.remove();
      $("plot-suggestion-key").hidden = true;
    }
    if (project && frame === null) paint();
  }
  window.BayesPlot = { update, setSuggestion, onRunsSelected(callback) { runSelection = callback; } };
})();
