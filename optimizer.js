/* Dependency-free mixed-variable Gaussian-process optimizer. */
(function (root) {
  "use strict";
  const VERSION = 1;
  const MAX_RUNS = 120;
  const MAX_VARS = 10;
  const MAX_RULES = 50;
  const KINDS = ["continuous", "integer", "categorical"];
  const ADVANCED_DEFAULTS = Object.freeze({
    enabled: false, minDistinct: 4, improvementPct: 1.5, density: "standard"
  });
  const DENSITIES = Object.freeze({
    quick: { probes: 500, attempts: 7500 },
    standard: { probes: 1100, attempts: 18000 },
    thorough: { probes: 3000, attempts: 45000 }
  });
  function check(test, message) { if (!test) throw new Error(message); }
  function str(x) { return typeof x === "string"; }
  function num(x) { return typeof x === "number" && Number.isFinite(x); }
  function obj(x) { return x !== null && typeof x === "object" && !Array.isArray(x); }
  function name(x) { return str(x) && x.trim() === x && x.length > 0 && x.length <= 60; }
  // Numerical designs can optionally snap to a grid anchored at the lower
  // limit. A tiny tolerance covers ordinary decimal representation only.
  function nearGrid(a, b, step) {
    return Math.abs(a - b) <= Math.min(step * 1e-5,
      4 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b), step));
  }
  function gridSize(v) {
    if (v.kind === "categorical") return v.levels.length;
    const step = v.step ?? (v.kind === "integer" ? 1 : null);
    if (step === null) return Infinity;
    const q = (v.max - v.min) / step;
    if (!Number.isFinite(q)) return Infinity;
    const nearest = Math.round(q);
    const gaps = nearGrid(v.min + nearest * step, v.max, step) ? nearest : Math.floor(q);
    return gaps + 1;
  }
  function gridValue(v, index) {
    if (v.kind === "categorical") return v.levels[index];
    const step = v.step ?? 1;
    if (index === 0) return v.min;
    const x = v.min + index * step;
    // 0.30000000000000004 should be displayed and saved as 0.3; don't
    // shorten numbers when the lost precision changes their grid value.
    if (v.kind === "integer") return x;
    const decimal = Number(x.toPrecision(15));
    const y = nearGrid(x, decimal, step) ? decimal : x;
    return Math.max(v.min, Math.min(v.max, y));
  }
  function canonical(v, x) {
    if (v.step === undefined) return x;
    const i = Math.round((x - v.min) / v.step);
    const y = i >= 0 && i < gridSize(v) ? gridValue(v, i) : NaN;
    return nearGrid(x, y, v.step) ? y : x;
  }
  function onGrid(v, x) {
    if (v.step === undefined) return true;
    const i = Math.round((x - v.min) / v.step);
    return i >= 0 && i < gridSize(v) && nearGrid(x, gridValue(v, i), v.step);
  }

  function validValue(v, x) {
    return v.kind === "categorical" ? str(x) && v.levels.includes(x) :
      num(x) && x >= v.min && x <= v.max && (v.kind !== "integer" || Number.isSafeInteger(x));
  }
  function key(values) { return JSON.stringify(values); }
  function matches(v, term, x) {
    return v.kind === "categorical" ? x === term.level : x >= term.min && x <= term.max;
  }
  function blocked(project, values) {
    return project.rules.some(rule => rule.every(term => matches(project.variables[term.index], term, values[term.index])));
  }

  // Half-open index ranges on a finite grid. Binary-search the displayed
  // values, not (boundary - min) / step, to keep decimal endpoints inclusive.
  function gridDomain(v, terms) {
    const size = gridSize(v);
    if (!Number.isFinite(size)) return null;
    function bound(x, strict) {
      let lo = 0, hi = size;
      while (lo < hi) {
        const mid = lo + Math.floor((hi - lo) / 2);
        const value = gridValue(v, mid);
        if (value < x || (strict && value === x)) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    }
    const cuts = terms.map(t => {
      if (!t) return [0, size]; // The fixed conditions alone exclude this slice.
      if (v.kind === "categorical") {
        const i = v.levels.indexOf(t.level);
        return [i, i + 1];
      }
      return [bound(t.min, false), bound(t.max, true)];
    }).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
    const ranges = [];
    let start = 0;
    for (const [a, b] of cuts) {
      if (a > start) ranges.push([start, a]);
      start = Math.max(start, b);
    }
    if (start < size) ranges.push([start, size]);
    function at(rank) {
      for (const [a, b] of ranges) {
        if (rank < b - a) return gridValue(v, a + rank);
        rank -= b - a;
      }
    }
    return { count: ranges.reduce((n, [a, b]) => n + (b - a), 0), ranges, at };
  }
  function validateAdvanced(value) {
    check(obj(value) && typeof value.enabled === "boolean", "詳細設定モードの状態が不正です。");
    const minDistinct = value.minDistinct ?? ADVANCED_DEFAULTS.minDistinct;
    const improvementPct = value.improvementPct ?? ADVANCED_DEFAULTS.improvementPct;
    const density = value.density ?? ADVANCED_DEFAULTS.density;
    check(Number.isInteger(minDistinct) && minDistinct >= 3 && minDistinct <= 30,
      "初期探索の実測点数は3〜30の整数にしてください。");
    check(num(improvementPct) && improvementPct >= 0 && improvementPct <= 100,
      "改善余裕は0〜100%にしてください。");
    check(typeof density === "string" && Object.hasOwn(DENSITIES, density), "候補探索の密度が不正です。");
    return { enabled: value.enabled, minDistinct, improvementPct, density };
  }
  function effectiveAdvanced(project) {
    return project.advanced?.enabled ? project.advanced : ADVANCED_DEFAULTS;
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
      const field = { name: v.name, kind: v.kind, min: v.min, max: v.max };
      if (v.step !== undefined && v.step !== null) {
        check(num(v.step) && v.step > 0 && v.step <= v.max - v.min &&
          v.min + v.step > v.min && v.max - v.step < v.max &&
          (v.kind !== "integer" || Number.isSafeInteger(v.step)),
          `「${v.name}」の刻み幅は正で、範囲内で表現できる値を指定してください。`);
        field.step = v.step;
        check(Number.isSafeInteger(gridSize(field)), `「${v.name}」の刻み幅が細かすぎます。`);
      }
      return field;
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
      return { values: row.values.map((x, i) => canonical(variables[i], x)), status: row.status,
        result: row.status === "observed" ? row.result : null, note: row.note };
    });
    const result = { version: VERSION, objective: raw.objective, direction: raw.direction,
      noise: raw.noise, variables, rules, runs };
    if (Object.hasOwn(raw, "advanced")) result.advanced = validateAdvanced(raw.advanced);
    return result;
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
  function solveForward(L, vector, n, y = new Float64Array(n)) {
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
        const ratio = g.repeatDeviation / spread;
        const variance = g.count > 1 ? ratio ** 2 / (g.count - 1) / g.count : 0;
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
    const vars = project.variables;
    const cov = new Float64Array(n), q = new Float64Array(n);
    function predict(code) {
      for (let i = 0; i < n; i++) cov[i] = kernel(distance2(vars, code, encoded[i]), best.ell);
      solveForward(best.L, cov, n, q);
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
  // Log of analytic EI. In the negative tail, compute 1 - |z| Phi(z)/phi(z)
  // from Laplace's Mills-ratio continued fraction as u/(|z|+u). This avoids
  // both cancellation in the subtraction and underflow of the density.
  function improvement(mean, deviation, incumbent, margin) {
    const gap = mean - incumbent - margin;
    if (!(deviation > 0)) return gap > 0 ? Math.log(gap) : -Infinity;
    const z = gap / deviation;
    if (z > 8) return Math.log(gap);
    const logPhiDensity = -0.5 * z * z - 0.5 * Math.log(2 * Math.PI);
    if (z < -2) {
      const t = -z;
      let u = 0;
      for (let k = 32; k > 0; k--) u = k / (t + u);
      return Math.log(deviation) + logPhiDensity + Math.log(u) - Math.log(t + u);
    }
    const normal = z * normalCdf(z) + Math.exp(logPhiDensity);
    return Math.log(deviation) + Math.log(Math.max(Number.MIN_VALUE, normal));
  }
  function halton(index, base) {
    let f = 1, r = 0;
    while (index > 0) { f /= base; r += f * (index % base); index = Math.floor(index / base); }
    return r;
  }
  const bases = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29];
  function aroundBoundary(v, edge) {
    if (v.kind === "categorical") return [edge];
    const step = v.step ?? (v.kind === "integer" ? 1 : null);
    if (step !== null) {
      const index = Math.floor((edge - v.min) / step);
      return [-1, 0, 1, 2].map(d => index + d).filter(i => i >= 0 && i < gridSize(v))
        .map(i => gridValue(v, i));
    }
    const delta = Math.max((v.max - v.min) / 1e8, Math.abs(edge) * Number.EPSILON * 8, Number.MIN_VALUE);
    return [edge - delta, edge, edge + delta].filter(x => x >= v.min && x <= v.max);
  }
  function sample(v, fraction) {
    const size = gridSize(v);
    if (Number.isFinite(size)) {
      const index = Math.max(0, Math.min(size - 1, Math.floor(fraction * size)));
      return gridValue(v, index);
    }
    if (fraction <= 0) return v.min;
    if (fraction >= 1) return v.max;
    return v.min + fraction * (v.max - v.min);
  }
  function candidates(project, ranked, density) {
    const vars = project.variables;
    const used = new Set(project.runs.map(r => key(r.values)));
    const seen = new Set();
    const output = [];
    const stepped = vars.flatMap((v, i) => v.step === undefined ? [] : [i]);
    function add(values) {
      for (let i = 0; i < vars.length; i++) if (!validValue(vars[i], values[i])) return;
      for (const i of stepped) {
        if (!onGrid(vars[i], values[i])) return;
        values[i] = canonical(vars[i], values[i]);
      }
      const id = key(values);
      if (used.has(id) || seen.has(id) || blocked(project, values)) return;
      seen.add(id);
      output.push(values);
    }
    // Only unconditional single-axis rules can be applied before combining
    // axes. add() still checks every rule, including multi-axis exclusions.
    const single = project.rules.filter(r => r.length === 1).map(r => r[0]);
    const domains = vars.map((v, i) => gridDomain(v, single.filter(t => t.index === i)));
    const sizes = domains.map(domain => domain ? domain.count : Infinity);
    if (sizes.includes(0)) return { rows: [], exact: true };
    const space = sizes.reduce((a, b) => a * b, 1);
    // Bound worst-case cost (partly discrete spaces are searched approximately).
    if (Number.isSafeInteger(space) && space <= 4096) {
      for (let i = 0; i < space; i++) {
        let offset = i;
        add(vars.map((v, j) => {
          const level = offset % sizes[j];
          offset = Math.floor(offset / sizes[j]);
          return domains[j].at(level);
        }));
      }
      return { rows: output, exact: true };
    }
    function sampleAxis(j, fraction) {
      const d = domains[j];
      if (!single.length || !d) return sample(vars[j], fraction);
      return d.at(Math.min(d.count - 1, Math.floor(fraction * d.count)));
    }
    const midpoint = vars.map((_, j) => sampleAxis(j, 0.5));
    add(midpoint);
    // Exclusion boundaries are explicit information. Probe them and their
    // interval midpoints rather than relying only on a quasi-random cloud.
    const boundaries = project.rules.flat();
    const axes = vars.map((v, index) => {
      if (v.kind === "categorical") return v.levels.slice();
      const endpoints = [...new Set([v.min, v.max, ...boundaries
        .filter(t => t.index === index).flatMap(t => [t.min, t.max])])].sort((a, b) => a - b);
      const proposed = endpoints.flatMap(edge => aroundBoundary(v, edge));
      for (let j = 1; j < endpoints.length; j++) {
        const mid = endpoints[j - 1] + (endpoints[j] - endpoints[j - 1]) / 2;
        if (Number.isFinite(gridSize(v))) proposed.push(...aroundBoundary(v, mid));
        else proposed.push(mid);
      }
      return [...new Set([midpoint[index], ...proposed])];
    });
    const intersections = axes.reduce((n, axis) => n * axis.length, 1);
    if (intersections <= 4096) {
      for (let i = 0; i < intersections; i++) {
        let offset = i;
        add(axes.map(axis => { const value = axis[offset % axis.length]; offset = Math.floor(offset / axis.length); return value; }));
      }
    } else {
      for (let j = 0; j < axes.length; j++) for (const value of axes[j]) {
        const point = midpoint.slice();
        point[j] = value;
        add(point);
      }
    }
    for (let j = 0; j < vars.length; j++)
      for (const t of [0, 1]) add(vars.map((_, k) => sampleAxis(k, j === k ? t : 0.5)));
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
    const { probes, attempts } = DENSITIES[density];
    const target = output.length + probes;
    for (let i = 1; i <= attempts && output.length < target; i++)
      add(vars.map((_, j) => sampleAxis(j, halton(i, bases[j]))));
    return { rows: output, exact: false };
  }

  function observations(project) {
    const groups = new Map();
    for (const row of project.runs) if (row.status === "observed" && !blocked(project, row.values)) {
      const id = key(row.values);
      if (!groups.has(id)) groups.set(id, { values: row.values, samples: [] });
      groups.get(id).samples.push(row.result);
    }
    return [...groups.values()].map(({ values, samples }) => {
      const count = samples.length;
      const mean = samples.reduce((sum, y) => sum + y / count, 0);
      const scale = Math.max(...samples.map(y => Math.abs(y - mean)));
      const repeatDeviation = scale > 0 ? scale * Math.sqrt(samples.reduce((sum, y) =>
        sum + ((y - mean) / scale) ** 2, 0)) : 0;
      return { values, count, mean, repeatDeviation };
    });
  }

  function suggest(raw) {
    const project = validate(raw);
    const settings = effectiveAdvanced(project);
    const sign = project.direction === "max" ? 1 : -1;
    const observed = observations(project);
    const ranked = observed.slice().sort((a, b) => sign * (b.mean - a.mean));
    const { rows, exact } = candidates(project, ranked, settings.density);
    if (!rows.length) return { status: exact ? "exhausted" : "no-candidate", unique: observed.length };
    // Tiny feasible grids can be exhausted before reaching this threshold;
    // until then coverage is preferable to pretending a fitted GP exists.
    const threshold = settings.minDistinct;
    const model = observed.length >= threshold ? fit(project, observed) : null;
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
      return { status: "ok", method: observed.length < threshold ? "seed" : "flat", values: chosen,
        prediction: null, unique: observed.length, best: ranked[0] || null };
    }
    let bestScore = -Infinity, prediction;
    for (const values of rows) {
      const pred = model.predict(encode(project.variables, values));
      const score = improvement(pred.mean, pred.deviation, model.incumbent, settings.improvementPct / 100);
      if (chosen === undefined || score > bestScore) { bestScore = score; chosen = values; prediction = pred; }
    }
    return { status: "ok", method: "gp", values: chosen, unique: observed.length, best: ranked[0] || null,
      prediction: { mean: model.center + model.sign * model.spread * prediction.mean, sd: model.spread * prediction.deviation } };
  }

  function predict(raw, input) {
    const project = validate(raw);
    check(Array.isArray(input) && input.length === project.variables.length, "すべての条件を入力してください。");
    const values = project.variables.map((v, i) => {
      check(validValue(v, input[i]), `「${v.name}」を設定した範囲・種類に合わせて入力してください。`);
      return canonical(v, input[i]);
    });
    if (blocked(project, values)) return { status: "blocked" };
    const observed = observations(project);
    const threshold = effectiveAdvanced(project).minDistinct;
    if (observed.length < threshold) return { status: "need-data", unique: observed.length, threshold };
    const model = fit(project, observed);
    if (!model) return { status: "flat" };
    const prediction = model.predict(encode(project.variables, values));
    return { status: "ok", mean: model.center + model.sign * model.spread * prediction.mean,
      sd: model.spread * prediction.deviation };
  }

  function sliceFits(variables, values, axis, fixed) {
    return !fixed || variables.every((v, i) => {
      if (i === axis) return true;
      const x = fixed[i], y = values[i];
      if (v.kind !== "continuous") return x === y;
      // Permit decimal representation noise, not nearby experimental points.
      return Math.abs(x - y) <= Math.min((v.max - v.min) * 1e-9,
        4 * Number.EPSILON * Math.max(Math.abs(x), Math.abs(y)));
    });
  }
  function graph(raw, axis, fixed = null, showAll = false) {
    const p = validate(raw);
    check(Number.isInteger(axis) && axis >= 0 && axis < p.variables.length, "横軸の条件を選んでください。");
    const v = p.variables[axis];
    const settings = effectiveAdvanced(p);
    const otherFixed = p.variables.length === 1 || fixed !== null;
    if (fixed !== null) check(Array.isArray(fixed) && fixed.length === p.variables.length &&
      p.variables.every((field, i) => i === axis || validValue(field, fixed[i])),
      "固定条件の値・範囲を確認してください。");
    const measured = p.runs.flatMap((row, i) => {
      if (row.status !== "observed") return [];
      const matches = sliceFits(p.variables, row.values, axis, fixed);
      if (!matches && !showAll) return [];
      return [{ x: row.values[axis], y: row.result, values: row.values,
        excluded: blocked(p, row.values), index: i + 1, ...(!matches && { otherSlice: true }) }];
    });
    const observed = observations(p);
    const kind = v.kind === "continuous" && v.step === undefined ? "curve" : "point";
    const series = [];
    const forbidden = [];
    const answer = { variable: v, measured, series, forbidden, kind, status: "pooled",
      unique: observed.length, threshold: settings.minDistinct };
    if (!otherFixed) return answer;
    const values = fixed ? fixed.slice() : [null];
    function allowed(x) {
      values[axis] = x;
      return !blocked(p, values);
    }
    const size = gridSize(v);
    // Keep only exclusions that apply on this particular slice.
    const terms = p.rules.filter(rule => rule.every(t =>
      t.index === axis || matches(p.variables[t.index], t, values[t.index]))).map(rule => rule.find(t => t.index === axis));
    let sampleSeries;
    if (kind === "point") {
      const cap = 96;
      let xs;
      if (size <= cap) {
        xs = Array.from({ length: size }, (_, i) => gridValue(v, i));
        answer.sampled = false;
      } else {
        const { count, ranges } = gridDomain(v, terms);
        answer.sampled = count > cap;
        // At most MAX_RULES + 1 islands. Reserve one point per island,
        // then allocate the remaining budget to the sparsest ranges.
        const quota = ranges.map(() => 1);
        for (let n = ranges.length; n < Math.min(cap, count); n++) {
          let winner = 0;
          for (let i = 1; i < ranges.length; i++) {
            if ((ranges[i][1] - ranges[i][0]) / quota[i] >
                (ranges[winner][1] - ranges[winner][0]) / quota[winner]) winner = i;
          }
          quota[winner]++;
        }
        xs = [];
        let start = 0;
        for (const [i, [a, b]] of ranges.entries()) {
          if (a > start) forbidden.push({ lo: gridValue(v, start), hi: gridValue(v, a - 1) });
          start = b;
          for (let j = 0; j < quota[i]; j++) {
            const fraction = quota[i] === 1 ? 0.5 : j / (quota[i] - 1);
            xs.push(gridValue(v, a + Math.round((b - a - 1) * fraction)));
          }
        }
        if (start < size) forbidden.push({ lo: gridValue(v, start), hi: gridValue(v, size - 1) });
      }
      sampleSeries = xs.filter(x => {
        if (allowed(x)) return true;
        forbidden.push({ x });
        return false;
      }).map(x => [x]);
    } else {
      // A bounded set of regular probes alone could bridge a very thin
      // excluded interval or miss a small feasible island.
      const edges = [v.min, v.max];
      for (const band of terms) {
        const lo = band ? band.min : v.min, hi = band ? band.max : v.max;
        forbidden.push({ lo, hi });
        edges.push(lo, hi);
      }
      edges.sort((a, b) => a - b);
      const xs = [...new Set(edges)];
      sampleSeries = [];
      let lastOpen = null;
      for (let i = 1; i < xs.length; i++) {
        const from = xs[i - 1], to = xs[i], span = to - from;
        const mid = from + span / 2;
        // Two adjacent representable numbers have no strict midpoint. Test
        // their endpoints independently; do not drop a sole feasible value.
        if (mid === from || mid === to) {
          const endpoints = [from, to].filter(allowed);
          if (endpoints.length) {
            if (lastOpen && lastOpen.at(-1) === endpoints[0]) lastOpen.push(...endpoints.slice(1));
            else { sampleSeries.push(endpoints); lastOpen = endpoints; }
          } else lastOpen = null;
          continue;
        }
        if (!allowed(mid)) { lastOpen = null; continue; }
        const count = Math.max(2, Math.ceil(72 * (span / (v.max - v.min))));
        const part = Array.from({ length: count + 1 }, (_, j) => j === count ? to : from + span * (j / count))
          .map((x, j) => allowed(x) ? x : j === 0 ? from + span * 1e-7 : j === count ? to - span * 1e-7 : x)
          .filter(allowed);
        if (!part.length) continue;
        if (lastOpen && allowed(from) && lastOpen.at(-1) === part[0]) lastOpen.push(...part.slice(1));
        else { sampleSeries.push(part); lastOpen = part; }
      }
    }
    if (!sampleSeries.length) { answer.status = "blocked"; return answer; }
    if (observed.length < settings.minDistinct) { answer.status = "need-data"; return answer; }
    const model = fit(p, observed);
    if (!model) { answer.status = "flat"; return answer; }
    for (const part of sampleSeries) {
      series.push(part.map(x => {
        values[axis] = x;
        const pred = model.predict(encode(p.variables, values));
        return { x, mean: model.center + model.sign * model.spread * pred.mean, sd: model.spread * pred.deviation };
      }));
    }
    answer.status = "model";
    return answer;
  }

  const api = { VERSION, MAX_RUNS, MAX_VARS, MAX_RULES, ADVANCED_DEFAULTS, validate, suggest, predict, blocked, graph, sliceFits, logExpectedImprovement: improvement };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.Optimizer = api;
})(globalThis);
