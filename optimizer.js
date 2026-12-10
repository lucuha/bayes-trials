/* Dependency-free mixed-variable Gaussian-process optimizer. */
(function (root) {
  "use strict";
  const VERSION = 1;
  const MAX_RUNS = 120;
  const MAX_VARS = 10;
  const MAX_RULES = 50;
  const KINDS = ["continuous", "integer", "categorical"];
  function check(test, message) { if (!test) throw new Error(message); }
  function str(x) { return typeof x === "string"; }
  function num(x) { return typeof x === "number" && Number.isFinite(x); }
  function obj(x) { return x !== null && typeof x === "object" && !Array.isArray(x); }
  function name(x) { return str(x) && x.trim() === x && x.length > 0 && x.length <= 60; }
  function validValue(v, x) {
    return v.kind === "categorical" ? str(x) && v.levels.includes(x) :
      num(x) && x >= v.min && x <= v.max && (v.kind !== "integer" || Number.isSafeInteger(x));
  }
  function key(values) { return JSON.stringify(values); }
  function blocked(project, values) {
    return project.rules.some(rule => rule.every(term => {
      const v = project.variables[term.index], x = values[term.index];
      return v.kind === "categorical" ? x === term.level : x >= term.min && x <= term.max;
    }));
  }
  function validate(raw) {
    check(obj(raw) && raw.version === VERSION, "対応していないデータ形式です。");
    check(name(raw.objective) && ["min", "max"].includes(raw.direction), "目的名と最小化／最大化を設定してください。");
    check(["low", "medium", "high"].includes(raw.noise), "測定ばらつきの設定が不正です。");
    check(Array.isArray(raw.variables) && raw.variables.length > 0 && raw.variables.length <= MAX_VARS,
      `条件は1〜${MAX_VARS}個にしてください。`);
    const names = new Set();
    const variables = raw.variables.map(v => {
      check(obj(v) && name(v.name) && !names.has(v.name) && KINDS.includes(v.kind),
        "条件名を重複させず、各条件の種類を指定してください。");
      names.add(v.name);
      if (v.kind === "categorical") {
        check(Array.isArray(v.levels) && v.levels.length >= 2 && v.levels.length <= 24 &&
          v.levels.every(x => name(x) && !x.includes(",")) && new Set(v.levels).size === v.levels.length,
          `「${v.name}」には重複しない選択肢を2〜24個入力してください。`);
        return { name: v.name, kind: v.kind, levels: v.levels.slice() };
      }
      check(num(v.min) && num(v.max) && v.min < v.max && Number.isFinite(v.max - v.min) &&
        (v.kind !== "integer" || (Number.isSafeInteger(v.min) && Number.isSafeInteger(v.max) &&
          Number.isSafeInteger(v.max - v.min))),
        `「${v.name}」の入力範囲を確認してください（下限 < 上限、整数は安全な整数範囲内）。`);
      return { name: v.name, kind: v.kind, min: v.min, max: v.max };
    });
    check(Array.isArray(raw.rules) && raw.rules.length <= MAX_RULES, `除外ルールは最大${MAX_RULES}件です。`);
    const rules = raw.rules.map(rule => {
      check(Array.isArray(rule) && rule.length > 0 && rule.length <= variables.length, "空の除外ルールは使えません。");
      const fields = new Set();
      return rule.map(term => {
        check(obj(term) && Number.isInteger(term.index) && term.index >= 0 && term.index < variables.length &&
          !fields.has(term.index), "除外ルールの対象条件が不正または重複しています。");
        fields.add(term.index);
        const v = variables[term.index];
        if (v.kind === "categorical") {
          check(validValue(v, term.level), `「${v.name}」の除外対象が見つかりません。`);
          return { index: term.index, level: term.level };
        }
        check(validValue(v, term.min) && validValue(v, term.max) && term.min <= term.max,
          `「${v.name}」の除外範囲が探索範囲の外か、上下が逆です。`);
        return { index: term.index, min: term.min, max: term.max };
      }).sort((a, b) => a.index - b.index);
    });
    check(Array.isArray(raw.runs) && raw.runs.length <= MAX_RUNS, `試行の保存は最大${MAX_RUNS}件です。`);
    const runs = raw.runs.map(row => {
      check(obj(row) && Array.isArray(row.values) && row.values.length === variables.length &&
        row.values.every((x, i) => validValue(variables[i], x)),
        "記録した条件が現在の定義・範囲に合いません。記録を確認してください。");
      check(["observed", "skipped"].includes(row.status), "試行の種別が不正です。");
      check(str(row.note) && row.note.length <= 300, "メモは300文字以内です。");
      if (row.status === "observed")
        check(num(row.result) && Math.abs(row.result) <= 1e150, "測定値は有限の数（絶対値が1e150以下）を入力してください。");
      return { values: row.values.slice(), status: row.status, result: row.status === "observed" ? row.result : null, note: row.note };
    });
    return { version: VERSION, objective: raw.objective, direction: raw.direction, noise: raw.noise, variables, rules, runs };
  }

  function encode(variables, values) {
    return variables.map((v, i) => v.kind === "categorical" ? v.levels.indexOf(values[i]) :
      (values[i] - v.min) / (v.max - v.min));
  }
  function distance2(variables, a, b) {
    let d = 0;
    for (let j = 0; j < variables.length; j++) {
      if (variables[j].kind === "categorical") d += a[j] === b[j] ? 0 : 1;
      else { const dx = a[j] - b[j]; d += dx * dx; }
    }
    return d / variables.length;
  }
  function kernel(d2, ell) {
    const q = Math.sqrt(5 * d2) / ell;
    return (1 + q + q * q / 3) * Math.exp(-q);
  }
  function factor(matrix, n) {
    const L = new Float64Array(n * n);
    for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
      let v = matrix[i * n + j];
      for (let k = 0; k < j; k++) v -= L[i * n + k] * L[j * n + k];
      if (i === j) {
        if (!(v > 0)) return null;
        L[i * n + i] = Math.sqrt(v);
      } else L[i * n + j] = v / L[j * n + j];
    }
    return L;
  }
  function solveForward(L, vector, n) {
    const y = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = vector[i];
      for (let j = 0; j < i; j++) s -= L[i * n + j] * y[j];
      y[i] = s / L[i * n + i];
    }
    return y;
  }
  function dot(a, b) {
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
    return sum;
  }
  function fit(project, observed) {
    const n = observed.length;
    const encoded = observed.map(g => encode(project.variables, g.values));
    const sign = project.direction === "max" ? 1 : -1;
    const center = observed.reduce((s, g) => s + g.mean / n, 0);
    // Scale deviations before squaring so near-zero or very large measurable
    // units do not underflow/overflow while fitting.
    const maxDev = Math.max(...observed.map(g => Math.abs(g.mean - center)));
    if (!(maxDev > Math.max(Number.MIN_VALUE, Math.abs(center) * Number.EPSILON * 4))) return null;
    const spread = maxDev * Math.sqrt(observed.reduce((s, g) => s + ((g.mean - center) / maxDev) ** 2 / n, 0));
    const floor = Math.max(Number.MIN_VALUE, Math.abs(center) * Number.EPSILON * 2);
    if (!(spread > floor)) return null;
    const y = observed.map(g => sign * (g.mean - center) / spread);
    const noise = { low: 0.015, medium: 0.08, high: 0.24 }[project.noise];
    const distances = new Float64Array(n * n);
    let best = null;
    for (let i = 0; i < n; i++) for (let j = 0; j < i; j++)
      distances[i * n + j] = distance2(project.variables, encoded[i], encoded[j]);
    for (const ell of [0.12, 0.23, 0.4, 0.65, 1]) {
      const A = new Float64Array(n * n);
      for (let i = 0; i < n; i++) {
        const g = observed[i];
        const variance = g.variance / spread / spread / g.count;
        A[i * n + i] = 1 + noise ** 2 / g.count + Math.min(4, Math.max(0, variance)) + 1e-9;
        for (let j = 0; j < i; j++) A[i * n + j] = kernel(distances[i * n + j], ell);
      }
      const L = factor(A, n);
      if (!L) continue;
      const z = solveForward(L, y, n);
      let score = -0.5 * dot(z, z);
      for (let i = 0; i < n; i++) score -= Math.log(L[i * n + i]);
      // A weak length prior keeps tiny/noisy experiments from overfitting.
      score -= 0.15 * Math.log(ell / 0.4) ** 2;
      if (!best || score > best.score) best = { L, z, ell, score };
    }
    if (!best) return null;
    function predict(code) {
      const cov = encoded.map(row => kernel(distance2(project.variables, code, row), best.ell));
      const q = solveForward(best.L, cov, n);
      return { mean: dot(q, best.z), deviation: Math.sqrt(Math.max(0, 1 - dot(q, q))) };
    }
    const incumbent = Math.max(...encoded.map(code => predict(code).mean));
    return { predict, incumbent, center, spread, sign };
  }

  // Abramowitz-Stegun approximation; relative noise is modeled separately.
  function normalCdf(z) {
    const x = Math.abs(z);
    const t = 1 / (1 + 0.2316419 * x);
    const phi = Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
    const tail = phi * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 +
      t * (-1.821255978 + t * 1.330274429))));
    return z < 0 ? tail : 1 - tail;
  }
  function improvement(mean, deviation, incumbent) {
    const gap = mean - incumbent - 0.015;
    if (deviation < 1e-12) return Math.max(0, gap);
    const z = gap / deviation;
    return Math.max(0, gap * normalCdf(z) + deviation * Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI));
  }
  function halton(index, base) {
    let f = 1, r = 0;
    while (index > 0) { f /= base; r += f * (index % base); index = Math.floor(index / base); }
    return r;
  }
  const bases = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29];
  function rounded(x) { return Number(x.toPrecision(12)); }
  function sample(v, fraction) {
    if (v.kind === "categorical") return v.levels[Math.min(v.levels.length - 1, Math.floor(fraction * v.levels.length))];
    if (v.kind === "integer") return Math.min(v.max, v.min + Math.floor(fraction * (v.max - v.min + 1)));
    if (fraction <= 0) return v.min;
    if (fraction >= 1) return v.max;
    return Math.max(v.min, Math.min(v.max, rounded(v.min + fraction * (v.max - v.min))));
  }
  function candidates(project, ranked) {
    const vars = project.variables;
    const used = new Set(project.runs.map(r => key(r.values)));
    const seen = new Set();
    const output = [];
    function add(values) {
      const id = key(values);
      if (used.has(id) || seen.has(id) || blocked(project, values)) return;
      seen.add(id);
      output.push(values);
    }
    const sizes = vars.map(v => v.kind === "integer" ? v.max - v.min + 1 :
      v.kind === "categorical" ? v.levels.length : Infinity);
    const space = sizes.reduce((a, b) => a * b, 1);
    // Bound worst-case cost (partly discrete spaces are searched approximately).
    if (space <= 4096) {
      for (let i = 0; i < space; i++) {
        let offset = i;
        add(vars.map((v, j) => {
          const level = offset % sizes[j];
          offset = Math.floor(offset / sizes[j]);
          return v.kind === "categorical" ? v.levels[level] : v.min + level;
        }));
      }
      return { rows: output, exact: true };
    }
    add(vars.map(v => sample(v, 0.5)));
    for (let j = 0; j < vars.length; j++)
      for (const t of [0, 1]) add(vars.map((v, k) => sample(v, j === k ? t : 0.5)));
    for (const row of ranked.slice(0, 4)) {
      const z = encode(vars, row.values);
      for (let j = 0; j < vars.length; j++) {
        const v = vars[j];
        const proposals = v.kind === "categorical" ? v.levels :
          v.kind === "integer" ? [row.values[j] - 1, row.values[j] + 1, ...[-0.14, 0.14].map(d =>
            Math.round(row.values[j] + d * (v.max - v.min)))] :
            [-0.16, -0.06, -0.02, 0.02, 0.06, 0.16].map(d => sample(v, z[j] + d));
        for (const value of proposals) if (validValue(v, value)) {
          const comb = row.values.slice();
          comb[j] = value;
          add(comb);
        }
      }
    }
    // Keep enough global proposals when some subspaces are excluded.
    const target = 1500;
    for (let i = 1; i <= 18000 && output.length < target; i++)
      add(vars.map((v, j) => sample(v, halton(i, bases[j]))));
    return { rows: output, exact: false };
  }

  function suggest(raw) {
    const project = validate(raw);
    const groups = new Map();
    for (const row of project.runs) if (row.status === "observed" && !blocked(project, row.values)) {
      const id = key(row.values);
      if (!groups.has(id)) groups.set(id, { values: row.values, count: 0, mean: 0, m2: 0 });
      const g = groups.get(id);
      const dx = row.result - g.mean;
      g.mean += dx / ++g.count;
      g.m2 += dx * (row.result - g.mean);
    }
    const sign = project.direction === "max" ? 1 : -1;
    const observed = [...groups.values()].map(g => ({ ...g, variance: g.count > 1 ? g.m2 / (g.count - 1) : 0 }));
    const ranked = observed.slice().sort((a, b) => sign * (b.mean - a.mean));
    const { rows, exact } = candidates(project, ranked);
    if (!rows.length) return { status: exact ? "exhausted" : "no-candidate", unique: observed.length };
    const model = observed.length >= 4 ? fit(project, observed) : null;
    const tried = project.runs.map(row => encode(project.variables, row.values));
    let chosen;
    if (!model) {
      let best = -1;
      const middle = project.variables.map(v => v.kind === "categorical" ? Math.floor(v.levels.length / 2) : 0.5);
      for (const values of rows) {
        const code = encode(project.variables, values);
        const score = tried.length ? Math.min(...tried.map(t => distance2(project.variables, code, t))) :
          1 - distance2(project.variables, middle, code);
        if (score > best) { best = score; chosen = values; }
      }
      return { status: "ok", method: observed.length < 4 ? "seed" : "flat", values: chosen,
        prediction: null, unique: observed.length, best: ranked[0] || null };
    }
    let bestScore = -1, prediction;
    for (const values of rows) {
      const pred = model.predict(encode(project.variables, values));
      const score = improvement(pred.mean, pred.deviation, model.incumbent);
      if (score > bestScore) { bestScore = score; chosen = values; prediction = pred; }
    }
    return { status: "ok", method: "gp", values: chosen, unique: observed.length, best: ranked[0] || null,
      prediction: { mean: model.center + model.sign * model.spread * prediction.mean, sd: model.spread * prediction.deviation } };
  }

  const api = { VERSION, MAX_RUNS, MAX_VARS, MAX_RULES, validate, suggest, blocked };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.Optimizer = api;
})(globalThis);
