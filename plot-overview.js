/* Overview charts: independent of the optimizer and of saved project data. */
(function (root) {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  function measured(project) {
    return project.runs.flatMap((run, i) => run.status === "observed" ? [{
      ...run, number: i + 1, excluded: root.Optimizer?.blocked(project, run.values) ?? false
    }] : []);
  }
  function pca(rows, variables) {
    const d = variables.length;
    if (d < 3 || variables.some(v => v.kind === "categorical")) return null;
    // Use each setting once, so repeating a result does not rotate the axes.
    const unique = [...new Map(rows.filter(r => !r.excluded).map(r => [JSON.stringify(r.values), r.values])).values()];
    if (unique.length < 3) return null;
    const columns = variables.map((_, i) => {
      const vals = unique.map(values => values[i]);
      const min = Math.min(...vals), max = Math.max(...vals), span = max - min;
      if (!(span > 0)) return null;
      const centered = vals.map(v => (v - min) / span);
      const mean = centered.reduce((a, v) => a + v, 0) / vals.length;
      const sd = Math.sqrt(centered.reduce((a, v) => a + (v - mean) ** 2, 0) / vals.length);
      return { i, z: values => ((values[i] - min) / span - mean) / sd };
    }).filter(Boolean);
    const n = columns.length;
    if (n < 2) return null;
    const Z = unique.map(values => columns.map(c => c.z(values)));
    const A = columns.map((_, i) => columns.map((_, j) => Z.reduce((sum, row) => sum + row[i] * row[j], 0) / Z.length));
    const V = columns.map((_, i) => columns.map((__, j) => i === j ? 1 : 0));
    // Jacobi eigensolver for the <=10x10 symmetric correlation matrix.
    for (let it = 0; it < 60 * n * n; it++) {
      let p = 0, q = 1;
      for (let j = 1; j < n; j++) for (let i = 0; i < j; i++)
        if (Math.abs(A[i][j]) > Math.abs(A[p][q])) { p = i; q = j; }
      const apq = A[p][q];
      if (Math.abs(apq) < 1e-12) break;
      const a = A[p][p], b = A[q][q];
      const t = Math.atan2(2 * apq, b - a) / 2, c = Math.cos(t), s = Math.sin(t);
      for (let k = 0; k < n; k++) {
        if (k !== p && k !== q) {
          const u = A[k][p], v = A[k][q];
          A[k][p] = A[p][k] = c * u - s * v;
          A[k][q] = A[q][k] = s * u + c * v;
        }
        const x = V[k][p], y = V[k][q];
        V[k][p] = c * x - s * y;
        V[k][q] = s * x + c * y;
      }
      A[p][p] = c*c*a - 2*c*s*apq + s*s*b;
      A[q][q] = s*s*a + 2*c*s*apq + c*c*b;
      A[p][q] = A[q][p] = 0;
    }
    const order = columns.map((_, i) => i).sort((a, b) => A[b][b] - A[a][a]);
    if (!(A[order[1]][order[1]] > n * 1e-10)) return null;
    const components = order.slice(0, 2).map(j => ({
      share: Math.max(0, A[j][j]) / n,
      weights: columns.map((col, i) => ({ index: col.i, value: V[i][j] })),
      at: values => columns.reduce((a, col, i) => a + V[i][j] * col.z(values), 0)
    }));
    return { components };
  }
  const show = n => String(Number(n.toPrecision(5)));
  function node(tag, value, parent) {
    const element = parent.ownerDocument.createElement(tag);
    if (value !== null) element.textContent = value;
    parent.append(element);
    return element;
  }
  function shape(tag, props, parent, text) {
    const element = parent.ownerDocument.createElementNS(NS, tag);
    for (const [name, value] of Object.entries(props)) element.setAttribute(name, value);
    if (text !== undefined) element.textContent = text;
    parent.append(element);
    return element;
  }
  function axis(v) {
    if (v.kind === "categorical") return {
      low: -.5, high: v.levels.length - .5, at: row => v.levels.indexOf(row),
      ticks: v.levels.map((x, i) => [i, x]).filter((_, i) => i % Math.ceil(v.levels.length / 5) === 0 || i === v.levels.length - 1)
    };
    const low = v.min, high = v.max;
    return { low, high, at: x => x, ticks: [0, .5, 1].map(k => {
      const x = low + (high - low) * k;
      return [x, show(x)];
    }) };
  }
  function componentAxis(points, component) {
    const values = points.map(row => component.at(row.values));
    const low = Math.min(...values), high = Math.max(...values), pad = (high - low) * .06 || 1;
    return { low: low - pad, high: high + pad, ticks: [low, low + (high - low) / 2, high].map(v => [v, show(v)]) };
  }
  function renderPlot(host, project, rows, x, y, getXY, names, suggestion, showExcluded = true) {
    const W = 600, H = 370, L = 104, R = 569, T = 20, B = 306;
    const svg = shape("svg", {viewBox: `0 0 ${W} ${H}`, role:"group", "aria-label": "実測条件と結果の散布図", class:"bo-overview-svg"}, host);
    const xp = value => L + (value - x.low) / (x.high - x.low) * (R - L);
    const yp = value => B - (value - y.low) / (y.high - y.low) * (B - T);
    const short = str => str.length > 12 ? str.slice(0, 11) + "…" : str;
    const line = (x1, y1, x2, y2, stroke = "#ccd9d2") => shape("line", {x1,y1,x2,y2,stroke}, svg);
    for (const [pos, label] of x.ticks) {
      const px = xp(pos);
      line(px,T,px,B);
      const tick = shape("text", {x:px, y:B+22, "text-anchor":"middle"},svg,short(label));
      if (short(label) !== label) shape("title",{},tick,label);
    }
    for (const [pos, label] of y.ticks) {
      const py = yp(pos);
      line(L,py,R,py);
      const tick = shape("text", {x:L-8, y:py+4, "text-anchor":"end"},svg,short(label));
      if (short(label) !== label) shape("title",{},tick,label);
    }
    line(L,T,L,B,"#648177"); line(L,B,R,B,"#648177");
    shape("text",{x:(L+R)/2,y:363,"text-anchor":"middle"},svg,short(names[0]));
    shape("text",{x:17,y:(T+B)/2,transform:`rotate(-90 17 ${(T+B)/2})`,"text-anchor":"middle"},svg,short(names[1]));
    const lo = Math.min(...rows.map(r => r.result)), hi = Math.max(...rows.map(r => r.result));
    const best = (project.direction === "max" ? Math.max : Math.min)(...rows.filter(r => !r.excluded).map(r => r.result));
    const color = value => {
      if (hi === lo) return "#2563a1";
      const t = (value - lo) / (hi - lo);
      return `rgb(${Math.round(37+142*t)} ${Math.round(99-25*t)} ${Math.round(161-155*t)})`;
    };
    const details = node("p", "点を選ぶと、元の条件と結果を表示します。", host);
    details.className = "small bo-overview-detail";
    details.setAttribute("aria-live", "polite");
    const latest = project.runs.findLastIndex(row => row.status === "observed") + 1;
    for (const row of rows.slice().sort((a,b) => Number(b.excluded) - Number(a.excluded) || Number(a.result === best) - Number(b.result === best))) {
      const [u,v] = getXY(row);
      const isBest = !row.excluded && row.result === best;
      const description = `#${row.number}　${row.values.map((value,i) => `${project.variables[i].name}=${value}`).join(" / ")}　→ ${row.result}${row.excluded ? "（除外対象）" : isBest ? "（最良の実測）" : ""}`;
      const marker = shape("circle",{cx:xp(u),cy:yp(v),r:isBest?7:5,fill:row.excluded?"white":color(row.result),stroke:isBest?"#20332b":"#375f50","stroke-width":isBest?2:1,tabindex:0,role:"button","aria-label":description},svg);
      shape("title",{},marker,description);
      if (row.number === latest) {
        shape("circle", {cx:xp(u),cy:yp(v),r:10,class:"chart-latest"}, svg);
      }
      const choose = () => { details.textContent = description; };
      marker.addEventListener("click",choose);
      marker.addEventListener("focus",choose);
      marker.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); choose(); }
      });
    }
    if (suggestion) {
      const [u,v] = getXY(suggestion);
      const x = xp(u), y = yp(v), r = 10;
      const description = `次に試す条件（未測定）：${suggestion.values.map((value,i) => `${project.variables[i].name}=${value}`).join(" / ")}`;
      const marker = shape("polygon", {points:`${x},${y-r} ${x+r},${y} ${x},${y+r} ${x-r},${y}`,
        class:"chart-next chart-point-action", tabindex:0, role:"button", "aria-label":description}, svg);
      shape("title",{},marker,description);
      const choose = () => { details.textContent = description; };
      marker.addEventListener("click", choose);
      marker.addEventListener("focus", choose);
      marker.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); choose(); }
      });
    }
    const key = node("p", null, host);
    key.className = "bo-overview-key small";
    if (rows.some(r => r.number === latest)) node("span", "青緑の外枠＝直近の実測",key);
    if (suggestion) node("span", "◆ 紫＝次に試す条件（未測定）",key).className = "chart-next-label";
    if (rows.length) node("span", hi === lo ? `実測結果：${show(lo)}（すべて同じ）` : `青＝低い ${show(lo)} → 橙＝高い ${show(hi)}`,key);
    if (rows.length) node("span", "太枠＝最良の実測" + (showExcluded ? "　白抜き＝除外対象" : ""),key);
  }
  function render(host, project, suggestion = null) {
    host.replaceChildren();
    if (!project || project.variables.length < 2) {
      node("p", "条件が2個以上になると、ここに比較用の散布図を表示できます。", host);
      return;
    }
    const rows = measured(project);
    const controls = node("div", null, host);
    controls.className = "grid";
    const panel = node("div", null, host);
    function selector(title, options) {
      const label = node("label", title, controls);
      const select = node("select", null, label);
      options.forEach(([value, name]) => { node("option", name, select).value = value; });
      return { label, select };
    }
    const projection = pca(rows, project.variables);
    const modes = [["conditions","2つの条件を比較"],["pca","全体を俯瞰（主成分分析）"]];
    const {select: mode} = selector("表示方法", modes);
    let unavailable = "";
    if (!projection) {
      mode.options[1].disabled = true;
      unavailable = project.variables.length < 3 || project.variables.some(v => v.kind === "categorical") ?
        "全体俯瞰（PCA）は数値条件だけで3個以上ある場合に使えます。" :
        "全体俯瞰（PCA）には、異なる実測条件が3点以上あり、条件が2方向以上に変化している必要があります。";
    }
    const vars = project.variables.map((v,i) => [String(i),v.name]);
    const X = selector("横軸の条件", vars), Y = selector("縦軸の条件", vars);
    Y.select.value = "1";
    function paint() {
      const isPca = mode.value === "pca" && projection;
      X.label.hidden = Y.label.hidden = Boolean(isPca);
      panel.replaceChildren();
      if (!rows.length && !suggestion) {
        node("p", "実測結果を記録するか、次の条件を提案すると表示できます。", panel);
        return;
      }
      if (isPca) {
        const [a,b] = projection.components;
        const percent = x => `${(x * 100).toFixed(1)}%`;
        const factors = c => c.weights.slice().sort((x,y) => Math.abs(y.value)-Math.abs(x.value)).slice(0,2)
          .map(w => `${project.variables[w.index].name} ${w.value.toFixed(2)}`).join("、");
        const caption = node("p", `条件のばらつきのうち2軸で ${percent(a.share+b.share)} を説明します（結果の説明率ではありません）。第1主成分：${factors(a)}。第2主成分：${factors(b)}。`, panel);
        caption.className = "hint";
        const eligible = rows.filter(row => !row.excluded);
        if (eligible.length < rows.length) node("p", "除外対象の実測はこの図に表示しません。", panel).className = "small";
        const extent = suggestion ? [...eligible, suggestion] : eligible;
        renderPlot(panel, project, eligible, componentAxis(extent,a),componentAxis(extent,b),
          row => [a.at(row.values),b.at(row.values)], [`PC1 ${percent(a.share)}`,`PC2 ${percent(b.share)}`], suggestion, false);
      } else {
        const i = Number(X.select.value), j = Number(Y.select.value);
        const a = axis(project.variables[i]), b = axis(project.variables[j]);
        const caption = node("p", `横：${project.variables[i].name} / 縦：${project.variables[j].name} / 色：${project.objective}。${project.variables.length > 2 ? "残りの条件が違う実測も含みます。" : ""}`, panel);
        caption.className = "hint";
        renderPlot(panel, project, rows, a,b, row => [a.at(row.values[i]), b.at(row.values[j])],
          [project.variables[i].name, project.variables[j].name], suggestion);
        if (unavailable) node("p", unavailable, panel).className = "small";
      }
    }
    X.select.addEventListener("change", () => {
      if (X.select.value === Y.select.value) Y.select.value = vars.find(([value]) => value !== X.select.value)[0];
      paint();
    });
    Y.select.addEventListener("change", () => {
      if (X.select.value === Y.select.value) X.select.value = vars.find(([value]) => value !== Y.select.value)[0];
      paint();
    });
    mode.addEventListener("change", paint);
    paint();
    return next => {
      if (suggestion === next) return;
      suggestion = next;
      paint();
    };
  }
  const api = { pca, render };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.BayesPlotOverview = api;
})(globalThis);
