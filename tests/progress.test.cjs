"use strict";
const test = require("node:test");
const A = require("node:assert/strict");
const O = require("../optimizer.js");
const { build } = require("../progress.js");

const data = (direction = "min") => ({
  version: 1, objective: "試験計測", direction, noise: "medium",
  variables: [{ name: "x", kind: "integer", min: 0, max: 100 }],
  rules: [[{ index: 0, min: 17, max: 20 }]],
  runs: [
    { values:[20], status:"skipped", result:null, note:"停止" },
    { values:[0], status:"observed", result:30, note:"初回実測" },
    { values:[17], status:"observed", result:-100, note:"除外" },
    { values:[1], status:"observed", result:10, note:"更新" },
    { values:[1], status:"observed", result:10, note:"同値" },
    { values:[3], status:"skipped", result:null, note:"未測定" },
    { values:[1], status:"observed", result:2, note:"反復" },
    { values:[4], status:"observed", result:70, note:"悪化" }
  ]
});

test("minimize: registrations keep missing and excluded records but don't award best",()=>{
  const p=O.validate(data());
  const before=JSON.stringify(p);
  const g=build(p,O);
  A.equal(JSON.stringify(p),before);
  A.deepEqual(g.rows.map(r=>r.best),[null,30,30,10,10,10,2,2]);
  A.deepEqual(g.rows.map(r=>r.result),[null,30,-100,10,10,null,2,70]);
  A.deepEqual(g.first,{index:2,result:30});
  A.deepEqual(g.best,{index:7,result:2});
  A.deepEqual([g.observed,g.excluded,g.skipped,g.updates],[5,1,2,2]);
});
test("maximize: ties retain earliest best and repeated conditions keep separate runs",()=>{
  const p=O.validate(data("max"));
  p.runs[3].result=30;
  const g=build(p,O);
  A.deepEqual(g.rows.map(r=>r.best),[null,30,30,30,30,30,30,70]);
  A.deepEqual(g.best,{index:8,result:70});
  A.equal(g.updates,1);
});
test("reapplying rules changes eligibility without inventing data for exclusions or skips",()=>{
  const p=O.validate(data());
  p.rules=[];
  const g=build(p,O);
  A.deepEqual(g.best,{index:3,result:-100});
  A.equal(g.observed,6);
  A.equal(g.rows[0].result,null);
  const empty=build({...p,runs:[]},O);
  A.equal(empty.best,null);
  A.deepEqual(empty.rows,[]);
});
test("marked points expose a button label and support Enter/Space, but ignore held keys",()=>{
  const attrs={}, handlers={}; let clicked=0, cancelled=0;
  const mark={ classList:{add(){}}, setAttribute(key,value){attrs[key]=value;}, addEventListener(key,fn){handlers[key]=fn;} };
  require("../progress.js").marker(mark,"試行1",()=>clicked++);
  A.deepEqual({...attrs},{role:"button","aria-label":"試行1",tabindex:"0",focusable:"true"});
  for (const [key,repeat] of [["Enter",false],[" ",false],["Enter",true],["Escape",false]])
    handlers.keydown({key,repeat,preventDefault(){cancelled++;}});
  handlers.click();
  A.equal(clicked,3);
  A.equal(cancelled,2);
});
