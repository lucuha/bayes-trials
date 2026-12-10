(() => {
  "use strict";
  const O = window.Optimizer;
  const $ = id => document.getElementById(id);
  const STORAGE_KEY = "bayes-koji-project-v1";
  const labels = { continuous: "連続値", integer: "整数", categorical: "選択肢" };
  const blank = () => ({ name: "", kind: "continuous", min: 0, max: 1, levels: [] });
  const display = x => typeof x === "number" ? String(Number(x.toPrecision(6))) : x;
  let project = null;
  let editing = [];
  let runFields = [];
  let ruleFields = [];
  let volatile = false;

  function feedback(message, error = false) {
    const box = $("feedback");
    box.textContent = message;
    box.classList.toggle("error", error);
  }
  function el(tag, text, cls) {
    const item = document.createElement(tag);
    if (text !== undefined) item.textContent = text;
    if (cls) item.className = cls;
    return item;
  }
  function label(text, field) {
    const tag = el("label", text);
    tag.append(field);
    return tag;
  }
  function input(type, value, options = {}) {
    const field = el("input");
    field.type = type;
    if (value !== undefined) field.value = value;
    for (const [p, v] of Object.entries(options)) field[p] = v;
    return field;
  }
  function select(options, picked) {
    const field = el("select");
    options.forEach(([value, text]) => {
      const option = el("option", text);
      option.value = value;
      field.append(option);
    });
    if (picked !== undefined) field.value = picked;
    return field;
  }
  function button(text, action, cls = "quiet") {
    const b = el("button", text, cls);
    b.type = "button";
    b.addEventListener("click", action);
    return b;
  }
  function readNumber(field) { return field.value === "" ? NaN : field.valueAsNumber; }
  function saveProject(next, message) {
    project = O.validate(next);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(project)); volatile = false; }
    catch { volatile = true; }
    feedback(message + (volatile ? " 自動保存できません。JSONを書き出してください。" : ""), volatile);
  }
  function updateEditing() {
    editing = editing.map(fields => ({
      name: fields.name.value.trim(), kind: fields.kind.value,
      min: fields.min ? readNumber(fields.min) : 0,
      max: fields.max ? readNumber(fields.max) : 1,
      levels: fields.levels ? fields.levels.value.split(",").map(x => x.trim()) : []
    }));
    return editing.slice();
  }
  function renderVariables(list) {
    const host = $("variables");
    host.replaceChildren();
    const locked = project && (project.runs.length > 0 || project.rules.length > 0);
    editing = list.map((v, i) => {
      const card = el("div", undefined, "variable");
      const head = el("div", undefined, "variable-head");
      const field = el("div", undefined, "grid");
      const value = input("text", v.name, { required: true, maxLength: 60, placeholder: "例：供給量（L/min）" });
      const k = select(Object.entries(labels), v.kind);
      const remove = button("削除", () => { const rows = updateEditing(); rows.splice(i, 1); renderVariables(rows); }, "quiet danger");
      remove.disabled = locked || list.length <= 1;
      k.disabled = !!locked;
      head.append(el("p", `条件 ${i + 1}`), remove);
      field.append(label("名前・単位", value), label("種類", k));
      const fields = { name: value, kind: k };
      if (v.kind === "categorical") {
        fields.levels = input("text", v.levels.join(", "), { required: true, maxLength: 1500, placeholder: "例：材料A, 材料B" });
        const item = label("選択肢（半角カンマで区切る）", fields.levels);
        item.className = "full";
        field.append(item);
      } else {
        const step = v.kind === "integer" ? "1" : "any";
        fields.min = input("number", v.min, { step, required: true });
        fields.max = input("number", v.max, { step, required: true });
        field.append(label("下限", fields.min), label("上限", fields.max));
      }
      k.addEventListener("change", () => {
        const rows = updateEditing();
        const row = rows[i];
        if (row.kind === "integer") {
          row.min = Number.isFinite(row.min) ? Math.floor(row.min) : 0;
          row.max = Number.isFinite(row.max) ? Math.ceil(row.max) : 1;
        }
        renderVariables(rows);
        editing[i].kind.focus();
      });
      card.append(head, field);
      host.append(card);
      return fields;
    });
    $("add-variable").disabled = !!locked || list.length >= O.MAX_VARS;
  }
  function renderSetup() {
    $("objective").value = project?.objective || "";
    $("direction").value = project?.direction || "min";
    $("noise").value = project?.noise || "medium";
    renderVariables(project?.variables || [blank()]);
  }
  function renderRun() {
    const host = $("run-fields");
    host.replaceChildren();
    runFields = (project?.variables || []).map(v => {
      const field = v.kind === "categorical" ? select([["", "選択してください"], ...v.levels.map(x => [x, x])]) :
        input("number", "", { min: v.min, max: v.max, step: v.kind === "integer" ? "1" : "any", placeholder: `${v.min} 〜 ${v.max}` });
      field.required = true;
      host.append(label(v.name, field));
      return field;
    });
    $("run-status").value = "observed";
    $("result").value = "";
    $("note").value = "";
    $("result-title").textContent = project?.objective || "測定値";
    $("prefill").textContent = "";
    $("save-run").disabled = !project || project.runs.length >= O.MAX_RUNS;
    $("compute").disabled = !project;
    $("export").disabled = !project;
    renderRunStatus();
  }
  function renderRunStatus() {
    const observed = $("run-status").value === "observed";
    $("result").disabled = !observed;
    $("result").required = observed;
    $("result-label").hidden = !observed;
  }
  function descriptions(values) {
    return values.map((value, i) => `${project.variables[i].name}＝${display(value)}`).join("、");
  }
  function renderHistory() {
    const host = $("history");
    host.replaceChildren();
    $("run-count").textContent = project ? `${project.runs.length} / ${O.MAX_RUNS}件` : "0件";
    $("save-run").disabled = !project || project.runs.length >= O.MAX_RUNS;
    if (!project?.runs.length) {
      host.append(el("p", "記録はまだありません。", "small"));
      return;
    }
    const scroll = el("div", undefined, "table-scroll");
    scroll.tabIndex = 0;
    scroll.setAttribute("aria-label", "試行の記録");
    const table = el("table");
    const thead = el("thead");
    const heads = el("tr");
    for (const text of ["条件", "結果", "メモ", "操作"]) {
      const head = el("th", text);
      head.scope = "col";
      heads.append(head);
    }
    thead.append(heads);
    const tbody = el("tbody");
    for (let i = project.runs.length - 1; i >= 0; i--) {
      const row = project.runs[i];
      const tr = el("tr");
      const value = row.status === "observed" ? display(row.result) : "未測定";
      const muted = O.blocked(project, row.values);
      tr.append(el("td", descriptions(row.values)), el("td", muted ? `${value}（除外）` : value), el("td", row.note || "—"));
      const cell = el("td");
      cell.append(button("転記", () => prefill(row.values, "過去の条件を転記しました。測定値は未入力です。")),
        button("削除", () => {
          if (!window.confirm("この試行を削除しますか？")) return;
          saveProject({ ...project, runs: project.runs.filter((_, k) => k !== i) }, "試行を削除しました。");
          renderHistory(); renderVariables(project.variables); clearSuggestion();
        }, "quiet danger"));
      tr.append(cell);
      tbody.append(tr);
    }
    table.append(thead, tbody);
    scroll.append(table);
    host.append(scroll);
  }
  function renderRules() {
    const choices = $("rule-fields"), host = $("rules");
    choices.replaceChildren();
    host.replaceChildren();
    $("rule-form").hidden = !project;
    if (!project) return;
    if (!project.rules.length) host.append(el("p", "除外ルールはまだありません。", "small"));
    project.rules.forEach((rule, i) => {
      const row = el("div", undefined, "rule-row");
      const terms = rule.map(t => `${project.variables[t.index].name}：${t.level ?? (t.min + "〜" + t.max)}`);
      row.append(el("p", `ルール ${i + 1}　${terms.join(" かつ ")}`),
        button("削除", () => {
          saveProject({ ...project, rules: project.rules.filter((_, k) => k !== i) }, "除外ルールを削除しました。");
          renderRules(); renderHistory(); renderVariables(project.variables); clearSuggestion();
        }, "quiet danger"));
      host.append(row);
    });
    ruleFields = project.variables.map(v => {
      const row = el("div", undefined, "rule-field");
      const enabled = input("checkbox");
      const toggle = label(v.name, enabled);
      toggle.prepend(enabled);
      const grid = el("div", undefined, "grid");
      const fields = { enabled };
      if (v.kind === "categorical") {
        fields.level = select(v.levels.map(x => [x, x]));
        grid.append(label("一致する選択肢", fields.level));
      } else {
        const step = v.kind === "integer" ? "1" : "any";
        fields.min = input("number", v.min, { min: v.min, max: v.max, step });
        fields.max = input("number", v.max, { min: v.min, max: v.max, step });
        grid.append(label("除外の下限", fields.min), label("除外の上限", fields.max));
      }
      row.append(toggle, grid);
      choices.append(row);
      const on = () => { for (const field of Object.values(fields)) if (field !== enabled) { field.disabled = !enabled.checked; field.required = enabled.checked; } };
      enabled.addEventListener("change", on);
      on();
      return fields;
    });
  }
  function clearSuggestion() {
    $("recommendation").replaceChildren(el("p",
      project ? "「候補を提案」で、現在の設定と記録から計算します。" : "設定を保存すると、候補を計算できます。"));
  }
  function renderAll() {
    renderSetup(); renderRules(); renderRun(); renderHistory(); clearSuggestion();
  }
  function prefill(values, message) {
    runFields.forEach((field, i) => { field.value = values[i]; });
    $("run-status").value = "observed";
    $("result").value = "";
    $("note").value = "";
    $("prefill").textContent = message;
    renderRunStatus();
    $("result").focus({ preventScroll: true });
    $("record").scrollIntoView();
  }
  function showSuggestion(result) {
    const host = $("recommendation");
    host.replaceChildren();
    if (result.status !== "ok") {
      host.append(el("p", result.status === "exhausted" ?
        "設定した全候補を確認しました。未実施かつ除外されていない条件がありません。範囲や除外条件を見直すか、手入力で再測定を記録できます。" :
        "近似探索で実施可能な未試行条件を見つけられませんでした。除外や探索範囲を確認してください。すべて試したとは限りません。"));
      return;
    }
    const detail = el("dl");
    function entry(k, v) { detail.append(el("dt", k), el("dd", v)); }
    result.values.forEach((x, i) => entry(project.variables[i].name, typeof x === "number" ? String(x) : x));
    if (result.prediction) entry(`予測：${project.objective}`, `${display(result.prediction.mean)} ± ${display(result.prediction.sd)}（モデル上の標準偏差）`);
    if (result.best) entry("実測の最良平均", `${display(result.best.mean)}（同条件の測定 ${result.best.count}件）`);
    const message = { gp: "期待改善量からの提案", seed: "初期探索（範囲を広く確認）", flat: "測定値の差を区別できないため、別条件を探索" }[result.method];
    host.append(el("h3", message), el("p", `学習に使える異なる条件：${result.unique}件`, "small"), detail);
    host.append(button("条件を記録欄に転記", () => prefill(result.values, "提案した条件を転記しました。実行後に測定値を入力してください。"), "secondary"));
  }

  $("add-variable").addEventListener("click", () => {
    const list = updateEditing();
    list.push(blank());
    renderVariables(list);
    editing.at(-1).name.focus();
  });
  $("setup-form").addEventListener("submit", event => {
    event.preventDefault();
    try {
      const previous = project;
      const settings = { version: O.VERSION, objective: $("objective").value.trim(), direction: $("direction").value,
        noise: $("noise").value, variables: updateEditing(), rules: previous?.rules || [], runs: previous?.runs || [] };
      if (previous?.runs.length && settings.objective !== previous.objective &&
          !window.confirm("目的の名前・単位が変わります。既存の測定値は変換されません。同じ指標・単位の名称修正ですか？")) return;
      saveProject(settings, "探索範囲を保存しました。");
      renderAll();
    } catch (error) { feedback(error.message, true); }
  });
  $("rule-form").addEventListener("submit", event => {
    event.preventDefault();
    if (!project) return;
    try {
      const rule = ruleFields.flatMap((r, index) => !r.enabled.checked ? [] :
        [r.level ? { index, level: r.level.value } : { index, min: readNumber(r.min), max: readNumber(r.max) }]);
      saveProject({ ...project, rules: [...project.rules, rule] }, "除外ルールを追加しました。");
      renderRules(); renderHistory(); renderVariables(project.variables); clearSuggestion();
    } catch (error) { feedback(error.message, true); }
  });
  $("run-status").addEventListener("change", renderRunStatus);
  $("run-form").addEventListener("submit", event => {
    event.preventDefault();
    if (!project) return;
    const values = runFields.map((field, i) => project.variables[i].kind === "categorical" ? field.value : readNumber(field));
    const status = $("run-status").value;
    try {
      if (O.blocked(project, values) && !window.confirm("この条件は除外対象です。学習には使いません。記録だけ残しますか？")) return;
      const row = { values, status, result: status === "observed" ? readNumber($("result")) : null, note: $("note").value.trim() };
      saveProject({ ...project, runs: [...project.runs, row] }, "試行を記録しました。");
      $("result").value = ""; $("note").value = ""; $("prefill").textContent = "";
      renderHistory(); renderVariables(project.variables); clearSuggestion();
    } catch (error) { feedback(error.message, true); }
  });
  $("compute").addEventListener("click", () => {
    if (!project) return;
    $("compute").disabled = true;
    $("recommendation").replaceChildren(el("p", "候補を計算中…"));
    setTimeout(() => {
      try { showSuggestion(O.suggest(project)); }
      catch (error) { feedback(error.message, true); clearSuggestion(); }
      finally { $("compute").disabled = !project; }
    }, 20);
  });
  $("export").addEventListener("click", () => {
    if (!project) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(project, null, 2) + "\n"], { type: "application/json" }));
    const a = el("a");
    a.href = url; a.download = "bayes-koji-backup.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    feedback("バックアップをダウンロードしました。");
  });
  $("import").addEventListener("click", () => $("import-file").click());
  $("import-file").addEventListener("change", async () => {
    const file = $("import-file").files[0];
    $("import-file").value = "";
    if (!file) return;
    try {
      if (file.size > 524288) throw new Error("512KB以下のJSONバックアップを選んでください。");
      const imported = O.validate(JSON.parse(await file.text()));
      if (project && !window.confirm("現在の設定と記録を、読み込んだJSONで置き換えますか？")) return;
      saveProject(imported, "バックアップを読み込みました。"); renderAll();
    } catch (error) { feedback(`読み込めませんでした：${error.message}`, true); }
  });
  $("reset").addEventListener("click", () => {
    if (!project || !window.confirm("このブラウザの設定と試行記録をすべて削除しますか？")) return;
    try { localStorage.removeItem(STORAGE_KEY); volatile = false; }
    catch { volatile = true; }
    project = null; renderAll();
    feedback(volatile ? "画面を初期化しましたが、保存領域を削除できませんでした。ブラウザ設定からサイトデータを削除してください。" : "設定と試行記録を初期化しました。", volatile);
  });
  $("example").addEventListener("click", () => {
    if (project && !window.confirm("現在の設定・記録を架空のサンプルで置き換えますか？")) return;
    saveProject({
      version: O.VERSION, objective: "架空の試行時間（分）", direction: "min", noise: "medium",
      variables: [{ name: "供給量（L/min）", kind: "continuous", min: 2, max: 12 },
        { name: "試行回数", kind: "integer", min: 1, max: 4 },
        { name: "材料種", kind: "categorical", levels: ["架空A", "架空B"] }],
      rules: [[{ index: 0, min: 10, max: 12 }, { index: 2, level: "架空B" }]],
      runs: [[2,1,"架空A",35],[5.2,3,"架空B",23],[8,2,"架空A",25],[11,4,"架空A",30]].map(
        ([x,n,c,result]) => ({ values: [x,n,c], result, status: "observed", note: "架空例。実際の施工には使用しないでください。" }))
    }, "架空のサンプルを読み込みました。実際の施工条件ではありません。");
    renderAll();
  });
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) project = O.validate(JSON.parse(stored));
  } catch { feedback("ブラウザの保存データを開けませんでした。JSONがあれば復元できます。", true); }
  renderAll();
})();
