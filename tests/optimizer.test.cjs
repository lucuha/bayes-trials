"use strict";
const test = require("node:test");
const A = require("node:assert/strict");
const O = require("../optimizer.js");
const v = (name, kind, a, b) => kind === "categorical" ? { name, kind, levels: a } : { name, kind, min: a, max: b };
const obs = (values, result) => ({ values, result, status: "observed", note: "" });
const skip = values => ({ values, result: null, status: "skipped", note: "見送り" });
const project = (variables, runs = [], opts = {}) => ({ version: 1, objective: "測定値", direction: "min",
  noise: "medium", variables, rules: [], runs, ...opts });

test("validation rejects schema, non-finite values, mismatched rows and duplicate conditions", () => {
  const trial = project([v("x", "continuous", 0, 10)]);
  A.throws(() => O.validate({ ...trial, version: 2 }));
  A.throws(() => O.validate({ ...trial, direction: "sideways" }));
  A.throws(() => O.validate({ ...trial, runs: [obs([NaN], 4)] }));
  A.throws(() => O.validate({ ...trial, runs: [obs([2], Infinity)] }));
  A.throws(() => O.validate({ ...trial, runs: [obs([2, 3], 4)] }));
  A.throws(() => O.validate(project([v("x","integer",0,1),v("x","continuous",0,1)])));
  A.throws(() => O.validate(project([v("c","categorical",["A","A"])])));
  A.throws(() => O.validate(project([v("x","integer",0.2,3)])));
  A.throws(() => O.validate({ ...trial, rules: [[{ index: 0, min: 3, max: 1 }]] }));
});
test("initial run is central, next is spaced and skipped is not learned", () => {
  const p = project([v("x", "continuous", 2, 10)]);
  const first = O.suggest(p);
  A.equal(first.method, "seed");
  A.equal(first.prediction, null);
  A.deepEqual(first.values, [6]);
  const next = O.suggest({ ...p, runs: [skip([6])] });
  A.equal(next.unique, 0);
  A.equal(Math.abs(next.values[0] - 6), 4);
});
test("rules are inclusive AND inside and OR across and do not fabricate results", () => {
  const constraints = [[{ index: 0, min: 0, max: 2 }, { index: 1, level: "A" }], [{ index: 0, min: 5, max: 5 }]];
  const p = project([v("x","integer",0,5),v("type","categorical",["A","B"])], [obs([0,"A"],-999),obs([1,"B"],6)], { rules: constraints });
  A.equal(O.blocked(p, [2,"A"]), true);
  A.equal(O.blocked(p, [2,"B"]), false);
  A.equal(O.blocked(p, [5,"B"]), true);
  const s = O.suggest(p);
  A.equal(s.unique, 1);
  A.equal(s.best.mean, 6);
  A.equal(O.blocked(p, s.values), false);
});
test("min/max GP tends toward the correct region and predictions are finite and repeatable", () => {
  const vars = [v("x","continuous",0,10)];
  const p = project(vars, [0,2,4,6,8,10].map(x => obs([x], (x - 2.5) ** 2 + 4)));
  const q = O.suggest(p);
  A.equal(q.method, "gp");
  A.ok(q.values[0]>=1 && q.values[0]<=4.5, q.values[0]);
  A.ok(Number.isFinite(q.prediction.mean) && q.prediction.sd > 0);
  A.deepEqual(q,O.suggest(p));
  const negRuns=p.runs.map(x => ({ ...x, result: -x.result }));
  const r = O.suggest({ ...p, direction:"max", runs:negRuns });
  A.deepEqual(r.values,q.values);
  A.equal(r.prediction.mean,-q.prediction.mean);
  A.equal(r.prediction.sd,q.prediction.sd);
});
test("replicates aggregate measured values; constant results use coverage", () => {
  const p = project([v("x","integer",0,7)],
    [obs([0],4),obs([0],6),obs([1],5),obs([2],5),obs([3],5),skip([4])]);
  const s = O.suggest(p);
  A.equal(s.unique,4);
  A.equal(s.method,"flat");
  A.deepEqual(s.values,[7]);
  A.equal(s.best.mean,5);
  A.equal(s.best.count,2);
});
test("recognizes exhaustive discrete spaces but not sampled continuous no-candidate", () => {
  const p=project([v("type","categorical",["A","B"]),v("x","integer",1,2)],
    [obs(["A",1],4),skip(["A",2]),obs(["B",1],5)],
    { rules:[[ { index:0,level:"B" },{ index:1,min:2,max:2 } ]] });
  A.equal(O.suggest(p).status,"exhausted");
  const q=project([v("x","continuous",0,10)],[],{rules:[[{ index:0,min:0,max:10 }]]});
  A.equal(O.suggest(q).status,"no-candidate");
});
test("mixed conditions remain valid and new, with large and tiny finite measured units", () => {
  for (const scale of [1e-145, 1e140]) {
    const vars=[v("x","continuous",-2,2),v("count","integer",0,20),v("switch","categorical",["on","off"])];
    const p=project(vars,[-2,-1,0,1,2].map((x,i)=>obs([x,i*4,i%2?"on":"off"],(x*x+0.1*i)*scale)),{noise:"high"});
    const s=O.suggest(p);
    A.equal(s.method,"gp");
    A.ok(Number.isFinite(s.prediction.mean));
    A.ok(s.prediction.sd>0);
    A.equal(Number.isInteger(s.values[1]),true);
    A.ok(!p.runs.some(row=>JSON.stringify(row.values)===JSON.stringify(s.values)));
  }
});
