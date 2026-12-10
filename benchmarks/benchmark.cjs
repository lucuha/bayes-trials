/* Paired designs: same starts, observation budget, and noise innovation per step. */
const {performance} = require("node:perf_hooks");
const before = require(process.env.BASELINE || "./baseline/optimizer.js"), after = require("../optimizer.js");
const V=(n,min=0,max=1,step)=>({name:n,kind:"continuous",min,max,...(step?{step}:{})});
const I=(n,min,max)=>({name:n,kind:"integer",min,max});
const C=(n,levels)=>({name:n,kind:"categorical",levels});
const cat=["A","B","C"];
const defs = [
  {name:"shifted-smooth-2d",v:[V("a"),V("b")], opt:0, noise:0, objective:([x,y],a,b)=>1.3*(x-a)**2+0.8*(y-b)**2},
  {name:"narrow-valley-2d",v:[V("a"),V("b")],opt:0,noise:0,objective:([x,y],a,b)=>0.16*(x-a)**2+9*((y-b)-0.65*(x-a))**2},
  {name:"multimodal-3d",v:[V("a"),V("b"),V("c")],opt:0,noise:0,objective:(x,a,b)=>{
    const p=[a,b,0.62];return x.reduce((s,z,i)=>s+(z-p[i])**2+0.025*(1-Math.cos(28*(z-p[i]))),0);
  }},
  {name:"noisy-4d",v:[V("a"),V("b"),V("c"),V("d")],opt:0,noise:.037,objective:(x,a,b)=>
    (x[0]-a)**2+.65*(x[1]-b)**2+.3*(x[2]-.27)**2+.15*(x[3]-.76)**2},
  {name:"mixed-exact-noisy",v:[I("a",0,16),I("b",0,7),C("material",cat)],opt:0,noise:.04,
   objective:([x,y,c],a,b)=> (x/16-Math.round(16*a)/16)**2+(y/7-Math.round(7*b)/7)**2+0.10*cat.indexOf(c)},
  {name:"mixed-grid-4d",v:[V("a"),V("b",0,1,.04),I("count",0,8),C("material",cat)],opt:0,noise:0,
   objective:([x,y,k,c],a,b)=> (x-a)**2+(y-Math.round(b/.04)*.04)**2+.3*(k/8-.75)**2+.1*Math.abs(cat.indexOf(c)-1)},
  {name:"constrained-2d",v:[V("a"),V("b")],opt:0,noise:0,
   rules:[[{index:0,min:0,max:.22}],[{index:1,min:.79,max:1}],[{index:0,min:.825,max:1},{index:1,min:0,max:.4}]],
   objective:([x,y],a,b)=> (x-a)**2+(y-b)**2},
  {name:"irrelevant-6d",v:[V("a"),V("b"),V("c"),V("d"),V("e"),V("f")],opt:0,noise:.017,
   objective:([x,y],a,b)=>(x-a)**2+0.65*(y-b)**2}
];
const BUDGET=Number(process.env.BUDGET||24), SEEDS=Number(process.env.SEEDS||12);
const MIN=Number(process.env.SEED_OFFSET || 0), total={before:[],after:[]};
const metrics=new Map();
let failures=0, changedCampaigns=0;
function rng(seed) { let x=seed|0; return ()=>{ x^=x<<13;x^=x>>>17;x^=x<<5;return (x>>>0)/4294967296; }; }
const quantile=(v,p)=>v.slice().sort((a,b)=>a-b)[Math.min(v.length-1,Math.floor((v.length-1)*p))];
const avg=a=>a.reduce((s,x)=>s+x,0)/a.length;
function dataset(d,seed) {
  const r=rng(71933+seed*619), a=.29+r()*.5,b=.23+r()*.47;
  const truth=x=>d.objective(x,a,b);
  const p={version:1,objective:"Synthetic",direction:(seed%2?"min":"max"),noise:d.noise>.02?"high":d.noise?"medium":"low",
    variables:d.v,rules:d.rules||[],runs:[]};
  const sign=p.direction==="min"?1:-1;
  const z=Array.from({length:BUDGET},()=>d.noise*Math.sqrt(-2*Math.log(Math.max(r(),1e-16)))*Math.cos(2*Math.PI*r()));
  const row=(values,i)=>({values,result:sign*(truth(values)+z[i]),status:"observed",note:""});
  while(p.runs.length<4) {
    const point=d.v.map(v=>{
      if(v.kind==="categorical")return v.levels[Math.floor(r()*v.levels.length)];
      const x=v.min+r()*(v.max-v.min);
      return v.kind==="integer"?Math.round(x):v.step?Number((v.min+v.step*Math.round((x-v.min)/v.step)).toFixed(9)):x;
    });
    if(before.blocked(p,point)||p.runs.some(x=>JSON.stringify(x.values)===JSON.stringify(point))) continue;
    p.runs.push(row(point,p.runs.length));
  }
  return {p,truth,row};
}
function trial(alg,d,seed) {
  const {p,truth,row}=dataset(d,seed);
  let best=Math.min(...p.runs.map(x=>truth(x.values)));
  // Evaluate both sample efficiency over the sequential campaign (area
  // under simple regret) and final regret at a fixed query budget.
  const history=[], times=[], path=[];
  while(p.runs.length<BUDGET) {
    const t=performance.now(), out=alg.suggest(p);
    times.push(performance.now()-t);
    if(out.status!=="ok"||alg.blocked(p,out.values)||p.runs.some(r=>JSON.stringify(r.values)===JSON.stringify(out.values))) {
      failures++;
      break;
    }
    best=Math.min(best,truth(out.values));
    history.push(best-d.opt);
    path.push(out.values);
    p.runs.push(row(out.values,p.runs.length));
  }
  return {end:best-d.opt, area:avg(history), times, path};
}
for(const [i,d] of defs.entries()) {
  const trials=[[],[]];
  for(let seed=MIN;seed<MIN+SEEDS;seed++) {
    if((seed+i)%2) {trials[1].push(trial(after,d,seed));trials[0].push(trial(before,d,seed));}
    else {trials[0].push(trial(before,d,seed));trials[1].push(trial(after,d,seed));}
  }
  metrics.set(d.name,trials);
  changedCampaigns += trials[0].filter((t,i)=>JSON.stringify(t.path)!==JSON.stringify(trials[1][i].path)).length;
  const score=trials.map(t=>[avg(t.map(x=>x.end)),avg(t.map(x=>x.area)),quantile(t.flatMap(x=>x.times),.5),quantile(t.flatMap(x=>x.times),.95)]);
  const wins=trials[1].filter((t,i)=>t.end<trials[0][i].end-1e-12).length;
  const losses=trials[1].filter((t,i)=>t.end>trials[0][i].end+1e-12).length;
  console.log(d.name,score.map(row=>row.map(x=>x.toPrecision(5)).join(" ")).join(" => "),`paired ${wins}W/${losses}L/${SEEDS-wins-losses}T`);
  total.before.push(...trials[0].flatMap(x=>x.times));total.after.push(...trials[1].flatMap(x=>x.times));
}
const ratios=(name)=>[...metrics.values()].map(t=>(avg(t[1].map(x=>x[name]))+1e-12)/(avg(t[0].map(x=>x[name]))+1e-12));
const geometric=a=>Math.exp(avg(a.map(x=>Math.log(Math.max(x,1e-20)))));
console.log({budget:BUDGET,seeds:SEEDS,failures,changedCampaigns,endRatio:geometric(ratios("end")),aucRatio:geometric(ratios("area")),
  p50:[quantile(total.before,.5),quantile(total.after,.5)],p95:[quantile(total.before,.95),quantile(total.after,.95)]});
if(failures) process.exitCode=1;
