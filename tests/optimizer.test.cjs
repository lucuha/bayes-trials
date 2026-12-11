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
test("v1 backups without steps retain shape and historic off-grid observations survive", () => {
  const past = project([v("x","continuous",0,1)], [obs([0.4],3)]);
  A.deepEqual(O.validate(JSON.parse(JSON.stringify(past))), past);
  const next = { ...past, variables:[{...past.variables[0],step:0.3 }] };
  const resolved = O.validate(JSON.parse(JSON.stringify(next)));
  A.equal(resolved.runs[0].values[0],0.4);
  A.equal(resolved.variables[0].step,0.3);
  A.ok([0,0.3,0.6,0.9].includes(O.suggest(resolved).values[0]));
  A.throws(()=>O.validate({ ...past, variables:[{...past.variables[0],step:1e-20}] }));
});
test("decimal grids are anchored to min, endpoints and duplicate measures canonicalize", () => {
  const variable={...v("x","continuous",0.1,0.94),step:0.2};
  const p=project([variable], [obs([0.30000000000000004],2),obs([0.3],4),obs([0.1],4),
    skip([0.5]),skip([0.7])]);
  const outcome=O.suggest(p);
  A.deepEqual(outcome.values,[0.9]);
  A.equal(outcome.unique,2);
  A.equal(outcome.best.count,2);
  A.equal(outcome.best.mean,3);
  A.equal(O.suggest({...p,runs:[...p.runs,skip([0.9])]}).status,"exhausted");
  const exact=project([{...v("x","continuous",0,0.3),step:0.1}], [skip([0]),skip([0.1]),skip([0.2])]);
  A.deepEqual(O.suggest(exact).values,[0.3]);
});
test("large integer designs with step cannot select candidates between units", () => {
  const vari={...v("integer","integer",-17,49000),step:11};
  const p=project([vari],[-17,104,1184,7892,19816].map(x=>obs([x],x*x+10)));
  const s=O.suggest(p);
  A.equal(s.method,"gp");
  A.equal((s.values[0]+17)%11,0);
  A.ok(s.values[0]<=49000);
  A.throws(()=>O.validate({...p,variables:[{...vari,step:0.5}]}));
});
test("narrow rectangles at two exclusion boundaries are found despite sampling sparsity", () => {
  const p=project([v("a","continuous",0,1),v("b","continuous",0,1)],[],{
    rules: [[{index:0,min:0,max:0.31234567801}],[{index:0,min:0.312345678011,max:1}],
      [{index:1,min:0,max:0.92345678901}],[{index:1,min:0.923456789011,max:1}]]
  });
  const s=O.suggest(p);
  A.equal(s.status,"ok");
  A.equal(O.blocked(p,s.values),false);
  A.ok(s.values[0]>0.31234567801 && s.values[0]<0.312345678011 &&
       s.values[1]>0.92345678901 && s.values[1]<0.923456789011);
});
test("repeat noise has the same meaning after objective unit changes", () => {
  const v1=[v("x","continuous",0,8)], data=[[0,13],[2,4],[2,16],[4,7],[6,7],[8,15]];
  const a=O.suggest(project(v1,data.map(([x,y])=>obs([x],y))));
  for(const k of [1e-145,1e140]) {
    const b=O.suggest(project(v1,data.map(([x,y])=>obs([x],y*k))));
    A.deepEqual(a.values,b.values);
    A.ok(Math.abs(a.prediction.sd-b.prediction.sd/k)<1e-12);
  }
});
test("grid samples retain every safe integer digit even with a large offset", () => {
  const lo=9007199254740901;
  const vari={...v("wide","integer",lo,lo+7),step:2};
  const p=project([vari],[skip([lo]),skip([lo+2]),skip([lo+4])]);
  A.deepEqual(O.suggest(p).values,[lo+6]);
  A.equal(O.validate(project([v("large","continuous",-1e307,1e307)])).variables[0].step,undefined);
  A.throws(()=>O.validate(project([{...v("large","continuous",-1e307,1e307),step:1e289}])));
});
test("default and disabled advanced modes produce exactly the automatic suggestion", () => {
  const vars=[v("x","continuous",0,10)];
  const p=project(vars,[12,10,15,5,26,25].map((y,i)=>obs([i*2],y)));
  const expected=O.suggest(p);
  A.deepEqual(O.suggest({...p,advanced:{enabled:true}}),expected);
  A.deepEqual(O.suggest({...p,advanced:{...O.ADVANCED_DEFAULTS,enabled:true}}),expected);
  A.deepEqual(O.suggest({...p,advanced:{enabled:false,minDistinct:30,improvementPct:100,density:"thorough"}}),expected);
  A.equal(Object.hasOwn(O.validate(p),"advanced"),false);
});
test("min distinct observations, improvement margin and search density each affect intended decisions", () => {
  const d = [12,10,15,5,26,25];
  const p=project([v("x","continuous",0,10)],d.map((y,i)=>obs([i*2],y)));
  const p2={...p,runs:[...p.runs,obs([2],10),skip([3])]};
  const later=O.suggest({...p2,advanced:{enabled:true,minDistinct:7}});
  A.equal(later.method,"seed"); A.equal(later.unique,6);
  A.equal(O.suggest({...p2,advanced:{enabled:true,minDistinct:6}}).method,"gp");
  const more=O.suggest({...p,advanced:{enabled:true,improvementPct:100}});
  A.notDeepEqual(more.values,O.suggest(p).values);
  A.notDeepEqual(O.suggest({...p,advanced:{enabled:true,density:"quick"}}).values,
    O.suggest({...p,advanced:{enabled:true,density:"thorough"}}).values);
  const discrete=project([v("n","integer",0,9)], d.map((y,i)=>obs([i],y)));
  A.deepEqual(O.suggest({...discrete,advanced:{enabled:true,density:"thorough"}}),O.suggest(discrete));
});
test("advanced v1 backups normalize approved fields and reject invalid types or values", () => {
  const base=project([v("x","integer",1,10)]);
  const draft={...base,advanced:{enabled:true,minDistinct:3,improvementPct:12.25,density:"quick",unrecognized:"ignored"}};
  const parsed=O.validate(JSON.parse(JSON.stringify(draft)));
  A.deepEqual(parsed.advanced,{enabled:true,minDistinct:3,improvementPct:12.25,density:"quick"});
  A.deepEqual(O.validate(JSON.parse(JSON.stringify(parsed))),parsed);
  for(const entry of [null, false, {}, {enabled:"true"}, {enabled:true,minDistinct:31}, {enabled:true,minDistinct:3.5},
    {enabled:true,minDistinct:2}, {enabled:true,improvementPct:-1}, {enabled:false,improvementPct:100.01},
    {enabled:true,improvementPct:"1.5"}, {enabled:true,density:"__proto__"}, {enabled:true,density:["quick"]}])
    A.throws(()=>O.validate({...base,advanced:entry}));
  A.deepEqual(O.validate({...base,advanced:{enabled:false}}).advanced,O.ADVANCED_DEFAULTS);
});
test("graph keeps repeated measurements, excludes skipped rows, and never pools GP predictions", () => {
  const vars=[v("position","continuous",0,10),v("type","categorical",["A","B"]),v("runs","integer",1,3)];
  const p=project(vars,[obs([1,"A",1],4),obs([1,"A",1],6),obs([1,"B",1],9),obs([2,"A",1],3),
    skip([3,"A",1]),obs([8,"A",1],12),obs([9,"A",3],14)],
    { rules:[[{index:1,level:"B"}]] });
  const pooled=O.graph(p,0);
  A.equal(pooled.status,"pooled");
  A.equal(pooled.measured.length,6);
  A.equal(pooled.measured.filter(x=>x.excluded).length,1);
  A.deepEqual(pooled.series,[]);
  const slice=O.graph(p,0,[null,"A",1]);
  A.equal(slice.status,"model");
  A.ok(slice.series.flat().every(pt=>Number.isFinite(pt.mean)&&pt.sd>=0));
  A.deepEqual(slice.measured.map(x=>x.index),[1,2,4,6]);
  A.throws(()=>O.graph(p,0,[null,"C",1]));
  A.throws(()=>O.graph(p,100));
  const blocked=O.graph(p,0,[null,"B",1]);
  A.equal(blocked.status,"blocked");
  A.equal(blocked.measured[0].excluded,true);
});
test("graph never bridges a narrow excluded band or exact forbidden point", () => {
  const p=project([v("axis","continuous",0,1)], [0,.15,.35,.6,.8,1].map(x=>obs([x],x*x)),
    {rules:[[{index:0,min:.501,max:.50100000001}],[{index:0,min:.7,max:.7}]]});
  const g=O.graph(p,0);
  A.equal(g.status,"model");
  A.equal(g.series.length,3);
  A.equal(g.forbidden.length,2);
  for(const part of g.series) {
    A.ok(part.every(x=>!O.blocked(p,[x.x])));
    A.ok(!(part[0].x<.501 && part.at(-1).x>.50100000001));
    A.ok(!(part[0].x<.7 && part.at(-1).x>.7));
  }
});
test("discrete/category graph uses unconnected predictions and respects model thresholds", () => {
  const vars=[v("material","categorical",["A","B","C","D","E"]),{...v("temp","continuous",.1,1.1), step:.2}];
  const p=project(vars,[obs(["A",.1],1),obs(["A",.3],2),obs(["B",.3],3),obs(["C",.3],6)]);
  const cat=O.graph(p,0,[null,.3]);
  A.equal(cat.status,"model");
  A.equal(cat.kind,"point");
  A.deepEqual(cat.series.map(x=>x[0].x),["A","B","C","D","E"]);
  A.ok(cat.series.every(x=>x.length===1));
  const numeric=O.graph(p,1,["A",null]);
  A.equal(numeric.kind,"point");
  A.deepEqual(numeric.series.map(x=>x[0].x),[.1,.3,.5,.7,.9,1.1]);
  const advanced=O.graph({...p,advanced:{enabled:true,minDistinct:5}},0,[null,.3]);
  A.equal(advanced.status,"need-data");
  A.equal(advanced.series.length,0);
});
test("empty and flat graphs avoid fabricated uncertainty, large discrete axes stay bounded", () => {
  const empty=project([v("x","continuous",0,10)]);
  A.equal(O.graph(empty,0).status,"need-data");
  A.deepEqual(O.graph(empty,0).series,[]);
  const flat=project([v("x","integer",0,100000)], [0,1,2,3].map(x=>obs([x],2)));
  A.equal(O.graph(flat,0).status,"flat");
  const p={...flat,runs:[0,1,2,3].map(x=>obs([x],x))};
  const g=O.graph(p,0);
  A.equal(g.status,"model");
  A.equal(g.sampled,true);
  A.equal(g.series.length,96);
});
test("a sole representable continuous point at a slice edge is not dropped", () => {
  const e=Number.EPSILON;
  const vars=[v("x","continuous",1,1+e),v("mode","categorical",["A","B","C","D","E"])];
  const data=["B","C","D","E"].map((m,i)=>obs([1+e,m],i));
  const p=project(vars,data,{rules:[[{index:0,min:1,max:1},{index:1,level:"A"}]]});
  const g=O.graph(p,0,[null,"A"]);
  A.equal(g.status,"model");
  A.deepEqual(g.series.flat().map(p=>p.x),[1+e]);
});
test("analytic LogEI agrees with high precision reference in deep tails and typical range", () => {
  // Independent reference: 65-digit mpmath evaluation of log(phi(z)+z*Phi(z)).
  const logEI=O.logExpectedImprovement;
  const known=[[-80,-3209.6834602964677],[-20,-206.9178385094251],[-8,-37.12236426169263],
    [-2.01,-4.7956187275122675],[-2,-4.768783523917114],[-1,-2.4851210257126413],
    [0,-.9189385332046728],[1,.08002621884930694],[8,2.0794415416798357],[20,2.995732273553991]];
  let last=-Infinity;
  for(const [z,ref] of known) {
    const actual=logEI(z,1,0,0);
    A.ok(Number.isFinite(actual)&&actual>last);
    A.ok(Math.abs(actual-ref)<2e-5,`${z}: ${actual} != ${ref}`);
    last=actual;
  }
  A.equal(Math.exp(logEI(-80,1,0,0)),0);
  A.equal(logEI(-1,0,0,0),-Infinity);
  A.equal(logEI(3,0,0,1),Math.log(2));
});
test("log-scale scoring distinguishes otherwise underflowing acquisition candidates", () => {
  const f=O.logExpectedImprovement;
  A.ok(f(-81,1,0,0)<f(-80,1,0,0));
  A.equal(Math.exp(f(-81,1,0,0)),Math.exp(f(-80,1,0,0)));
  A.ok(f(-1,2,0,0)>f(-1,0.25,0,0));
});
test("LogEI near its tail switch is monotone and within a small continuity tolerance", () => {
  const f=z=>O.logExpectedImprovement(z,1,0,0);
  const left=f(-2-1e-10), right=f(-2+1e-10);
  A.ok(right>=left && right-left<2e-5);
  A.ok(Math.abs(left+4.768783523917114)<2e-7);
  A.ok(Math.abs(right+4.768783523917114)<2e-5);
});
test("an existing negative-tail ranking error is corrected, not just rescaled", () => {
  // Previous EI's 5-term tail-CDF approximation returns 0 for candidate A
  // and about 3.527e-22 for B. Independent high-precision math ranks A first.
  const a={z:-8.71,sd:1}, b={z:-8.64,sd:0.5359048594847037};
  function legacy({z,sd}) {
    const t=1/(1+0.2316419*Math.abs(z)), phi=Math.exp(-.5*z*z)/Math.sqrt(2*Math.PI);
    const cdf=phi*t*(.319381530+t*(-.356563782+t*(1.781477937+t*(-1.821255978+t*1.330274429))));
    return Math.max(0, (z*sd)*cdf + sd*phi);
  }
  A.equal(legacy(a),0);
  A.ok(legacy(b)>legacy(a));
  const result=p=>O.logExpectedImprovement(p.z*p.sd,p.sd,0,0);
  A.ok(result(a)>result(b));
  A.ok(Math.abs(result(a)+43.21779352225)<1e-9);
  A.ok(Math.abs(result(b)+43.21879402259)<1e-9);
});

test("manual prediction agrees with suggestion and with the matching prediction slice", () => {
  const variables = [v("x", "integer", 0, 10), v("type", "categorical", ["A", "B"])];
  const runs = [obs([0, "A"], 10), obs([3, "A"], 3), obs([7, "B"], 20), obs([10, "B"], 24)];
  for (const direction of ["min", "max"]) {
    const p = project(variables, runs, { direction });
    const s = O.suggest(p);
    const result = O.predict(p, s.values);
    A.deepEqual(result, { status: "ok", ...s.prediction });
    const slice = O.graph(p, 0, s.values).series.flat().find(p => p.x === s.values[0]);
    A.deepEqual(result, {status:"ok", mean:slice.mean, sd:slice.sd});
    A.equal(p.runs.length, 4);
  }
});

test("manual prediction validates inputs, handles unavailable model and permits off-grid numeric values", () => {
  const p = project([{ ...v("x", "continuous", 0, 10), step: 2 }]);
  A.deepEqual(O.predict(p, [1.25]), { status: "need-data", unique: 0, threshold: 4 });
  A.throws(() => O.predict(p, [11]), /範囲/);
  A.throws(() => O.predict(p, []), /すべて/);
  A.throws(() => O.predict(project([v("x", "integer", 0, 10)]), [1.25]), /種類/);
  A.throws(() => O.predict(project([v("type", "categorical", ["A", "B"])]), ["C"]), /種類/);
  A.deepEqual(O.predict({ ...p, rules: [[{ index:0, min:0, max:2 }]] }, [1.25]), { status:"blocked" });
  const runs = [0, 2, 4, 6].map(x => obs([x], 4));
  A.deepEqual(O.predict({ ...p, runs }, [1.25]), { status:"flat" });
  A.equal(O.predict({ ...p, runs: runs.map((r, i) => ({...r, result: i})) }, [1.25]).status, "ok");
});

test("single-condition exclusions shrink huge grids before checking combinations and history", () => {
  const vars = ["x", "y", "z"].map(name => v(name, "integer", 0, 1e6));
  const rules = vars.flatMap((_, index) => [
    [{ index, min: 0, max: 10 + index }], [{ index, min: 12 + index, max: 1e6 }]
  ]);
  const p = project(vars, [], { rules });
  const s = O.suggest(p);
  A.equal(s.status, "ok");
  A.deepEqual(s.values, [11, 12, 13]);
  A.equal(O.suggest({ ...p, runs: [skip(s.values)] }).status, "exhausted");
  const paired = [{ index: 0, min: 11, max: 11 }, { index: 1, min: 12, max: 12 }];
  A.equal(O.suggest({ ...p, rules: [...rules, paired] }).status, "exhausted");
});

test("discrete slice samples surviving grid islands, including conditional exclusions", () => {
  const vars = [v("x", "integer", 0, 1e6), v("material", "categorical", ["A", "B"])];
  const rules = [[0, 10], [13, 13], [17, 1e6]].map(([min, max]) =>
    [{ index: 0, min, max }, { index: 1, level: "A" }]);
  const p = project(vars, [0, 2, 4, 8].map(x => obs([x, "B"], x)), { rules });
  const a = O.graph(p, 0, [null, "A"]);
  A.equal(a.status, "model");
  A.deepEqual(a.series.flat().map(pt => pt.x), [11, 12, 14, 15, 16]);
  A.equal(a.sampled, false);
  const b = O.graph(p, 0, [null, "B"]);
  A.equal(b.series.length, 96);
  A.equal(b.sampled, true);
  A.equal(b.forbidden.length, 0);
  const blocked = O.graph({ ...p, rules: [[{ index: 1, level: "A" }]] }, 0, [null, "A"]);
  A.equal(blocked.status, "blocked");
});

test("sampled integer slices show isolated survivors too, without drawing through exclusions", () => {
  const p = project([v("x", "integer", 0, 1e6)], [0, 2, 4, 8].map(x => obs([x], x)), {
    rules: [[{ index: 0, min: 100, max: 150 }], [{ index: 0, min: 110, max: 180 }],
      [{ index: 0, min: 182, max: 200 }]]
  });
  const points = O.graph(p, 0).series.flat().map(pt => pt.x);
  A.equal(points.length, 96);
  A.ok(points.includes(181));
  A.ok(points.every((x, i) => !O.blocked(p, [x]) && (i === 0 || x > points[i - 1])));
});

test("decimal and choice restrictions stay inclusive, ignoring intervals entirely between steps", () => {
  const vars = [{ ...v("x", "continuous", 0.1, 10000), step: 0.2 }, v("t", "categorical", ["A", "B", "C"])];
  const rules = [[{ index: 0, min: 0.1, max: 0.3 }], [{ index: 0, min: 0.51, max: 0.69 }],
    [{ index: 0, min: 0.7, max: 10000 }], [{ index: 1, level: "A" }], [{ index: 1, level: "C" }]];
  const p = project(vars, [], { rules });
  A.deepEqual(O.suggest(p).values, [0.5, "B"]);
  A.equal(O.suggest({ ...p, runs: [obs([0.5, "B"], 1)] }).status, "exhausted");
});
