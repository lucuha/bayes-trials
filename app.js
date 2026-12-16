(() => {
  "use strict";
  const O = window.Optimizer;
  const $ = id => document.getElementById(id);
  // Keep the original key so existing records survive the repository/Pages rename.
  const STORAGE_KEY = "bayes-koji-project-v1";
  const labels = { continuous: "連続値", integer: "整数", categorical: "選択肢" };
  const blank = () => ({ name: "", kind: "continuous", min: 0, max: 1, levels: [] });
  const display = x => typeof x === "number" ? String(Number(x.toPrecision(6))) : x;
  let project = null;
  let editing = [];
  let runFields = [], predictFields = [], predictSchema;
  let ruleFields = [];
  let volatile = false;
  let setupDirty = false;
  let suggestionEpoch = 0;
  let overviewProject, currentSuggestion, updateOverviewMarker;

  function feedback(message, error = false, section) {
    const box = $("feedback");
    if (section) $(section).after(box);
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
  function saveProject(next, message, section) {
    project = O.validate(next);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(project)); volatile = false; }
    catch { volatile = true; }
    feedback(message + (volatile ? " 自動保存できません。JSONを書き出してください。" : ""), volatile, section);
  }
  function updateEditing() {
    editing = editing.map(fields => ({
      name: fields.name.value.trim(), kind: fields.kind.value,
      min: fields.min ? readNumber(fields.min) : 0,
      max: fields.max ? readNumber(fields.max) : 1,
      step: fields.step && fields.step.value !== "" ? readNumber(fields.step) : undefined,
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
      const remove = button("削除", () => {
        const rows = updateEditing();
        rows.splice(i, 1); renderVariables(rows); markSetupDirty();
      }, "quiet danger");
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
        fields.step = input("number", v.step, { step, placeholder: v.kind === "integer" ? "未指定なら 1" : "例：0.5" });
        field.append(label("下限", fields.min), label("上限", fields.max), label("提案の刻み幅（任意）", fields.step));
      }
      k.addEventListener("change", () => {
        const rows = updateEditing();
        const row = rows[i];
        if (row.kind === "integer") {
          row.min = Number.isFinite(row.min) ? Math.floor(row.min) : 0;
          row.max = Number.isFinite(row.max) ? Math.ceil(row.max) : 1;
          row.step = Number.isSafeInteger(row.step) ? row.step : undefined;
        }
        renderVariables(rows);
        markSetupDirty();
        editing[i].kind.focus();
      });
      card.append(head, field);
      host.append(card);
      return fields;
    });
    $("add-variable").disabled = !!locked || list.length >= O.MAX_VARS;
  }
  function renderAdvanced(value) {
    const config = value ?? O.ADVANCED_DEFAULTS;
    $("advanced-enabled").checked = config.enabled;
    $("advanced-min").value = config.minDistinct;
    $("advanced-margin").value = config.improvementPct;
    $("advanced-density").value = config.density;
    updateAdvancedControls();
  }
  function updateAdvancedControls() {
    const enabled = $("advanced-enabled").checked;
    $("advanced-fields").disabled = !enabled;
    $("advanced-indicator").textContent = enabled ? "手動" : "自動";
  }
  function readAdvanced() {
    const enabled = $("advanced-enabled").checked;
    if (!enabled && !project?.advanced) return undefined;
    if (!enabled) return { ...project.advanced, enabled: false };
    return { enabled: true, minDistinct: readNumber($("advanced-min")),
      improvementPct: readNumber($("advanced-margin")), density: $("advanced-density").value };
  }
  function renderSetup() {
    setupDirty = false;
    $("setup-pending").textContent = "";
    $("objective").value = project?.objective || "";
    $("direction").value = project?.direction || "min";
    $("noise").value = project?.noise || "medium";
    renderAdvanced(project?.advanced);
    if (project?.advanced?.enabled) $("advanced-details").open = true;
    renderVariables(project?.variables || [blank()]);
  }
  function renderInstructions() {
    const locked = project && (project.runs.length > 0 || project.rules.length > 0);
    $("setup-lock").textContent = locked ?
      "試行・ルールがあるため、条件の追加、削除、種類変更はできません。範囲を変えるときは既存の記録・ルールも収まるようにしてください。" :
      "履歴がない間は条件を追加・削除し、種類を変えられます。";
  }
  function markSetupDirty() {
    setupDirty = true;
    $("setup-pending").textContent = "設定の変更はまだ保存されていません。";
    clearSuggestion();
  }
  function refreshPrediction() {
    const schema = project ? JSON.stringify(project.variables) : null;
    const host = $("predict-values");
    if (schema !== predictSchema || !project) {
      predictSchema = schema;
      host.replaceChildren();
      predictFields = conditionInputs(host);
    }
    $("predict-fields").disabled = !project || setupDirty;
    $("predict-prefill").hidden = !currentSuggestion;
    $("predict-result").textContent = !project ? "探索範囲を保存すると使えます。" :
      setupDirty ? "変更した設定を保存してから予測してください。" : "";
  }
  function conditionInputs(host) {
    return (project?.variables || []).map(v => {
      const field = v.kind === "categorical" ? select([["", "選択してください"], ...v.levels.map(x => [x, x])]) :
        input("number", "", { min: v.min, max: v.max, step: v.kind === "integer" ? "1" : "any", placeholder: `${v.min} 〜 ${v.max}` });
      field.required = true;
      host.append(label(v.name, field));
      return field;
    });
  }
  $("predict-form").addEventListener("input", () => { $("predict-result").textContent = ""; });
  $("predict-prefill").addEventListener("click", () => {
    if (!currentSuggestion || setupDirty) return;
    predictFields.forEach((field, i) => { field.value = currentSuggestion.values[i]; });
    $("predict-result").textContent = "";
  });
  $("predict-form").addEventListener("submit", event => {
    event.preventDefault();
    if (!project || setupDirty) return;
    const host = $("predict-result");
    host.replaceChildren();
    try {
      const values = predictFields.map((field, i) => project.variables[i].kind === "categorical" ? field.value : readNumber(field));
      const result = O.predict(project, values);
      if (result.status === "blocked") host.textContent = "この組み合わせは除外ルールに該当するため、予測しません。";
      else if (result.status === "need-data")
        host.textContent = `予測には異なる条件での実測があと${result.threshold - result.unique}件必要です（${result.unique} / ${result.threshold}件）。`;
      else if (result.status === "flat") host.textContent = "測定値の差を区別できないため、まだ予測できません。";
      else host.append(el("h3", `予測：${project.objective}`),
        el("p", `予測平均：${display(result.mean)}`),
        el("p", `予測の幅（±1標準偏差）：${display(result.mean - result.sd)} 〜 ${display(result.mean + result.sd)}`),
        el("p", "モデルの不確かさの目安です。実測値や安全範囲を保証するものではありません。", "small"));
    } catch (error) { host.textContent = error.message; }
  });
  function renderRun() {
    const host = $("run-fields");
    host.replaceChildren();
    runFields = conditionInputs(host);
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
    return values.map((value, i) => `${project.variables[i].name}＝${value}`).join("、");
  }
  function renderDashboard() {
    $("start").hidden = !!project;
    $("dashboard").hidden = !project;
    const values = $("summary-values");
    values.replaceChildren();
    if (!project) return;
    const { rows, best, observed } = window.BayesProgress.build(project, O);
    const snapshot = project;
    $("summary-title").textContent = project.objective;
    $("summary-count").textContent = [
      project.direction === "min" ? "最小化" : "最大化",
      `${project.variables.length}変数`, `有効な実測 ${observed} / 全${rows.length}件`
    ].join(" ・ ");
    function metric(label, row) {
      const item = row ? button("", () => {
        if (snapshot === project) openRunDetail([row.index], item);
      }, "metric") : el("div", undefined, "metric");
      const value = !row ? "—" : row.result === null ? "未測定" : String(row.result);
      item.append(el("span", label, "small"), el("strong", value));
      if (row) item.append(el("span", `#${row.index}${row.blocked ? "（除外）" : ""} 詳細 ›`, "metric-link"));
      values.append(item);
    }
    metric("最良実測（単発）", best);
    metric("直近の記録", rows.at(-1));
  }

  // Corrections must not replace the draft in the new-trial form.
  const editor = $("run-edit");
  $("edit-cancel").addEventListener("click", () => editor.close());
  function editRun(index) {
    const snapshot = project;
    const row = snapshot.runs[index];
    $("edit-title").textContent = `試行 #${index + 1} を編集`;
    $("edit-error").textContent = "";
    $("edit-values").replaceChildren();
    const fields = conditionInputs($("edit-values"));
    fields.forEach((field, i) => { field.value = row.values[i]; });
    const status = $("edit-status"), result = $("edit-result");
    status.value = row.status;
    $("edit-objective").textContent = snapshot.objective;
    result.value = row.result ?? "";
    $("edit-note").value = row.note;
    status.onchange = () => {
      result.disabled = result.parentElement.hidden = status.value === "skipped";
    };
    status.onchange();
    $("edit-form").onsubmit = event => {
      event.preventDefault();
      if (snapshot !== project || setupDirty) {
        $("edit-error").textContent = "設定を保存してから編集し直してください。";
        return;
      }
      const values = fields.map((field, i) => project.variables[i].kind === "categorical" ? field.value : readNumber(field));
      if (O.blocked(project, values) && !window.confirm("この条件は除外対象です。学習には使いません。記録だけ残しますか？")) return;
      if (row.status === "observed" && status.value === "skipped" &&
          !window.confirm("未測定に変更すると、保存済みの測定値が消えます。変更しますか？")) return;
      const replacement = { values, status: status.value, result: result.disabled ? null : readNumber(result), note: $("edit-note").value };
      const runs = project.runs.slice();
      runs[index] = replacement;
      try {
        saveProject({ ...project, runs }, `試行 #${index + 1} を更新しました。`, "run-form");
      } catch (error) {
        $("edit-error").textContent = error.message;
        return;
      }
      editor.close();
      const { scrollLeft, scrollTop } = $("history").querySelector(".table-scroll");
      renderHistory();
      clearSuggestion();
      $(`edit-run-${index + 1}`).focus({ preventScroll: true });
      $("history").querySelector(".table-scroll").scrollTo(scrollLeft, scrollTop);
    };
    editor.showModal();
  }

  function renderHistory() {
    renderDashboard();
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
    for (const text of ["試行", "条件", "結果", "メモ", "操作"]) {
      const head = el("th", text);
      head.scope = "col";
      heads.append(head);
    }
    thead.append(heads);
    const tbody = el("tbody");
    const shownProject = project;
    for (let i = project.runs.length - 1; i >= 0; i--) {
      const row = project.runs[i];
      const tr = el("tr");
      const value = row.status === "observed" ? display(row.result) : "未測定";
      const muted = O.blocked(project, row.values);
      const index = el("td");
      const open = button(`#${i+1} 詳細`, () => { if (shownProject === project) openRunDetail([i+1],open); });
      index.append(open);
      tr.append(index, el("td", descriptions(row.values)), el("td", muted ? `${value}（除外）` : value), el("td", row.note || "—"));
      const cell = el("td");
      const edit = button("編集", () => { if (shownProject === project) editRun(i); });
      edit.id = `edit-run-${i + 1}`;
      cell.append(edit, button("転記", () => prefill(row.values, "過去の条件を転記しました。測定値は未入力です。")),
        button("削除", () => {
          if (!window.confirm("この試行を削除しますか？")) return;
          saveProject({ ...project, runs: project.runs.filter((_, k) => k !== i) }, "試行を削除しました。", "run-form");
          renderHistory(); refreshSetupLocks(); clearSuggestion();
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
          saveProject({ ...project, rules: project.rules.filter((_, k) => k !== i) }, "除外ルールを削除しました。", "rule-form");
          renderRules(); renderHistory(); refreshSetupLocks(); clearSuggestion();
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
  let progressProject;
  let detailOpener = null;
  function openRunDetail(indices, opener) {
    if (!project) return;
    const chosen = project;
    const dialog = $("run-detail"), content = $("run-detail-content");
    const valid = indices.filter(i => Number.isInteger(i) && i >= 1 && i <= chosen.runs.length);
    if (!valid.length) return;
    content.replaceChildren();
    $("run-detail-title").textContent = valid.length === 1 ? `試行 #${valid[0]}` : `同じ位置の試行（${valid.length}件）`;
    valid.forEach(i => {
      const row = chosen.runs[i - 1];
      const excluded = O.blocked(chosen,row.values);
      const section = el("section", undefined, "run-detail-item");
      if (valid.length > 1) section.append(el("h3", `試行 #${i}`));
      const entries = el("dl");
      chosen.variables.forEach((v, j) => entries.append(el("dt",v.name),el("dd",String(row.values[j]))));
      entries.append(el("dt",chosen.objective),el("dd",row.status === "observed" ? String(row.result) : "未測定"));
      if (row.note) entries.append(el("dt","メモ"),el("dd",row.note));
      section.append(entries);
      if (excluded) section.append(el("p", "現在の除外ルールに該当します。", "small"));
      const retry = button("同じ条件を再測定欄に転記", () => {
        if (chosen !== project) return dialog.close();
        prefill(row.values, "過去と同じ条件を転記しました。新しく測定して結果を入力してください。", dialog);
      }, "secondary");
      retry.disabled = excluded || chosen.runs.length >= O.MAX_RUNS;
      section.append(retry); content.append(section);
    });
    detailOpener = opener;
    if (!dialog.open) dialog.showModal();
  }
  const runDetail = $("run-detail");
  $("run-detail-close").addEventListener("click", () => runDetail.close());
  // The native dialog also receives clicks from its backdrop. Keep clicks
  // in dialog padding and gestures that started inside from closing it.
  const onBackdrop = event => {
    if (event.target !== runDetail) return false;
    const { left, right, top, bottom } = runDetail.getBoundingClientRect();
    return event.clientX < left || event.clientX >= right ||
      event.clientY < top || event.clientY >= bottom;
  };
  let startedOnBackdrop = false;
  runDetail.addEventListener("pointerdown", event => {
    startedOnBackdrop = event.isPrimary && event.button === 0 && onBackdrop(event);
  });
  const clearBackdropGesture = () => { startedOnBackdrop = false; };
  runDetail.addEventListener("pointercancel", clearBackdropGesture);
  runDetail.addEventListener("close", clearBackdropGesture);
  runDetail.addEventListener("click", event => {
    const dismiss = startedOnBackdrop && event.detail > 0 && onBackdrop(event);
    clearBackdropGesture();
    if (dismiss && runDetail.open) runDetail.close();
  });
  $("run-detail").addEventListener("close", () => {
    if (detailOpener?.isConnected) detailOpener.focus({ preventScroll: true });
    detailOpener = null;
  });
  function updateProgress() {
    if (!$("progress-details").open || progressProject === project) return;
    const snapshot = project;
    const existingTable = $("plot-progress").querySelector("details");
    window.BayesProgress.render($("plot-progress"), snapshot, O, (indices, source) => {
      if (snapshot === project) openRunDetail(indices, source);
    });
    if (existingTable?.open) {
      const refreshedTable = $("plot-progress").querySelector("details");
      if (refreshedTable) refreshedTable.open = true;
    }
    progressProject = snapshot;
  }
  $("progress-details").addEventListener("toggle", updateProgress);
  window.BayesPlot.onRunsSelected(openRunDetail);
  function updateOverview() {
    if (!$("overview-details").open) return;
    if (overviewProject === project) {
      updateOverviewMarker?.(currentSuggestion);
      return;
    }
    updateOverviewMarker = window.BayesPlotOverview.render($("plot-overview"), project, currentSuggestion);
    overviewProject = project;
  }
  $("overview-details").addEventListener("toggle", updateOverview);
  function clearSuggestion() {
    currentSuggestion = null;
    refreshPrediction();
    window.BayesPlot.update(project);
    window.BayesPlot.setSuggestion(null);
    updateProgress();
    updateOverview();
    suggestionEpoch++;
    $("compute").disabled = !project || setupDirty;
    $("recommendation").replaceChildren(el("p",
      setupDirty ? "設定を保存してから候補を計算してください。" :
        project ? "「候補を提案」で、現在の設定と記録から計算します。" : "設定を保存すると、候補を計算できます。"));
  }
  function refreshSetupLocks() {
    // Updating another form must not silently replace pending setup edits.
    const list = setupDirty ? updateEditing() : project.variables;
    const locked = project.runs.length > 0 || project.rules.length > 0;
    if (!setupDirty || !locked || (list.length === project.variables.length &&
      list.every((row, i) => row.kind === project.variables[i].kind))) renderVariables(list);
    renderInstructions();
  }
  function renderAll() {
    predictSchema = undefined;
    renderSetup(); renderInstructions(); renderRules(); renderRun(); renderHistory(); clearSuggestion();
  }
  function prefill(values, message, dialog) {
    // Incomplete numbers such as "-" expose an empty value, but still contain a draft.
    const touched = $("note").value !== "" || $("run-status").value === "skipped" ||
      [$("result"), ...runFields].some(field => field.value !== "" || field.validity.badInput);
    if (touched && !window.confirm("試行欄の未保存の条件・測定値・メモを置き換えますか？")) return;
    if (dialog) {
      detailOpener = null;
      dialog.close();
    }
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
    currentSuggestion = result.status === "ok" ? result : null;
    $("predict-prefill").hidden = !currentSuggestion;
    window.BayesPlot.setSuggestion(currentSuggestion);
    updateOverview();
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

  // Mark the visible section even when navigating without the shortcut links.
  const links = [...document.querySelectorAll(".flow a")];
  const sections = links.map(link => document.querySelector(link.hash));
  function updateLocation() {
    const threshold = document.querySelector(".flow").offsetHeight + 24;
    let active = 0;
    sections.forEach((section, index) => {
      if (section.getBoundingClientRect().top <= threshold) active = index;
    });
    if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1)
      active = links.length - 1;
    links.forEach((link, i) => {
      if (i === active) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    });
  }
  window.addEventListener("scroll", updateLocation, { passive: true });
  window.addEventListener("resize", updateLocation);
  $("try-example").addEventListener("click", () => {
    $("example").click();
    if (project) $("summary-title").focus({ preventScroll: true });
  });


  $("setup-form").addEventListener("input", markSetupDirty);
  $("advanced-enabled").addEventListener("change", updateAdvancedControls);
  $("advanced-defaults").addEventListener("click", () => {
    renderAdvanced({ ...O.ADVANCED_DEFAULTS, enabled: true });
    markSetupDirty();
  });
  $("add-variable").addEventListener("click", () => {
    const list = updateEditing();
    list.push(blank());
    renderVariables(list);
    markSetupDirty();
    editing.at(-1).name.focus();
  });
  $("setup-form").addEventListener("submit", event => {
    event.preventDefault();
    try {
      const previous = project;
      const settings = { version: O.VERSION, objective: $("objective").value.trim(), direction: $("direction").value,
        noise: $("noise").value, variables: updateEditing(), rules: previous?.rules || [], runs: previous?.runs || [] };
      const advanced = readAdvanced();
      if (advanced) settings.advanced = advanced;
      if (previous && (previous.runs.length || previous.rules.length) &&
          (settings.variables.length !== previous.variables.length ||
            settings.variables.some((v, i) => v.kind !== previous.variables[i].kind)))
        throw new Error("試行やルールがある状態では、条件の追加・削除・種類変更はできません。");
      if (previous?.runs.length && settings.objective !== previous.objective &&
          !window.confirm("目的の名前・単位が変わります。既存の測定値は変換されません。同じ指標・単位の名称修正ですか？")) return;
      saveProject(settings, "探索範囲を保存しました。", "setup-form");
      renderAll();
    } catch (error) { feedback(error.message, true, "setup-form"); }
  });
  $("rule-form").addEventListener("submit", event => {
    event.preventDefault();
    if (!project) return;
    if (setupDirty) { feedback("除外ルールを追加する前に、設定を保存してください。", true, "rule-form"); return; }
    try {
      const rule = ruleFields.flatMap((r, index) => !r.enabled.checked ? [] :
        [r.level ? { index, level: r.level.value } : { index, min: readNumber(r.min), max: readNumber(r.max) }]);
      saveProject({ ...project, rules: [...project.rules, rule] }, "除外ルールを追加しました。", "rule-form");
      renderRules(); renderHistory(); refreshSetupLocks(); clearSuggestion();
    } catch (error) { feedback(error.message, true, "rule-form"); }
  });
  $("run-status").addEventListener("change", renderRunStatus);
  $("run-form").addEventListener("submit", event => {
    event.preventDefault();
    if (!project) return;
    if (setupDirty) { feedback("試行を追加する前に、設定を保存してください。", true, "run-form"); return; }
    const values = runFields.map((field, i) => project.variables[i].kind === "categorical" ? field.value : readNumber(field));
    const status = $("run-status").value;
    try {
      if (O.blocked(project, values) && !window.confirm("この条件は除外対象です。学習には使いません。記録だけ残しますか？")) return;
      const row = { values, status, result: status === "observed" ? readNumber($("result")) : null, note: $("note").value.trim() };
      saveProject({ ...project, runs: [...project.runs, row] }, "試行を記録しました。", "run-form");
      $("result").value = ""; $("note").value = ""; $("prefill").textContent = "";
      renderHistory(); refreshSetupLocks(); clearSuggestion();
    } catch (error) { feedback(error.message, true, "run-form"); }
  });
  $("compute").addEventListener("click", () => {
    if (!project || setupDirty) return;
    const epoch = ++suggestionEpoch;
    const snapshot = project;
    $("compute").disabled = true;
    $("recommendation").replaceChildren(el("p", "候補を計算中…"));
    setTimeout(() => {
      if (epoch !== suggestionEpoch) return;
      try { showSuggestion(O.suggest(snapshot)); }
      catch (error) { feedback(error.message, true, "recommendation"); clearSuggestion(); }
      finally { $("compute").disabled = !project || setupDirty; }
    }, 20);
  });
  $("export").addEventListener("click", () => {
    if (!project) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(project, null, 2) + "\n"], { type: "application/json" }));
    const a = el("a");
    a.href = url; a.download = "bayes-koji-backup.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    feedback(setupDirty ? "保存済みの記録をダウンロードしました。未保存の設定変更は含みません。" :
      "バックアップをダウンロードしました。", false, "backup");
  });
  let importSource = "backup";
  for (const [id, source] of [["import", "backup"], ["restore", "dashboard"]]) {
    $(id).addEventListener("click", () => {
      importSource = source;
      $("import-file").click();
    });
  }
  $("import-file").addEventListener("change", async () => {
    const file = $("import-file").files[0];
    $("import-file").value = "";
    if (!file) return;
    try {
      if (file.size > 524288) throw new Error("512KB以下のJSONバックアップを選んでください。");
      const imported = O.validate(JSON.parse(await file.text()));
      if ((project || setupDirty) && !window.confirm("現在の設定と記録を、読み込んだJSONで置き換えますか？")) return;
      saveProject(imported, "バックアップを読み込みました。", importSource); renderAll();
      if (importSource === "dashboard") $("summary-title").focus({ preventScroll: true });
    } catch (error) { feedback(`読み込めませんでした：${error.message}`, true, importSource); }
  });
  $("reset").addEventListener("click", () => {
    if ((!project && !setupDirty) || !window.confirm("このブラウザの設定と試行記録をすべて削除しますか？")) return;
    try { localStorage.removeItem(STORAGE_KEY); volatile = false; }
    catch { volatile = true; }
    project = null; renderAll();
    feedback(volatile ? "画面を初期化しましたが、保存領域を削除できませんでした。ブラウザ設定からサイトデータを削除してください。" : "設定と試行記録を初期化しました。", volatile, "backup");
  });
  $("example").addEventListener("click", () => {
    if ((project || setupDirty) && !window.confirm("現在の設定・記録を架空のサンプルで置き換えますか？")) return;
    saveProject({
      version: O.VERSION, objective: "架空の試行時間（分）", direction: "min", noise: "medium",
      variables: [{ name: "供給量（L/min）", kind: "continuous", min: 2, max: 12, step: 0.2 },
        { name: "試行回数", kind: "integer", min: 1, max: 4 },
        { name: "材料種", kind: "categorical", levels: ["架空A", "架空B"] }],
      rules: [[{ index: 0, min: 10, max: 12 }, { index: 2, level: "架空B" }]],
      runs: [[2,1,"架空A",35],[5.2,3,"架空B",23],[8,2,"架空A",25],[11,4,"架空A",30]].map(
        ([x,n,c,result]) => ({ values: [x,n,c], result, status: "observed", note: "架空の試行データ。使い方の確認用です。" }))
    }, "架空の試行データを読み込みました。", project ? "backup" : "dashboard");
    renderAll();
  });
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) project = O.validate(JSON.parse(stored));
  } catch { feedback("ブラウザの保存データを開けませんでした。JSONがあれば復元できます。", true); }
  renderAll();
  updateLocation();
})();
