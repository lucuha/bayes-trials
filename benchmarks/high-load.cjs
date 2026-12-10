/* Accurate same-query latency stress test; time each side in alternating order. */
const {performance} = require("node:perf_hooks");
const A = require("node:assert/strict"), baseline=require(process.env.BASELINE || "./baseline/optimizer.js"), next=require("../optimizer.js");
const n=10, runs=120;
const project={
  version:1, objective:"stress", direction:"min", noise:"medium",
  variables:Array.from({length:n},(_,i)=> i%4===2 ?
    {name:`cat${i}`,kind:"categorical",levels:["A","B","C","D"]} : {name:`v${i}`,kind:"continuous",min:0,max:1}),
  rules:[],
  runs:Array.from({length:runs},(_,i)=> {
    const values=Array.from({length:n},(_,k)=>k%4===2?
      "ABCD"[(i+3*k)%4] : (.5+.5*Math.cos(i*i*.521+k*.391+i*k*.527)));
    return {values,status:"observed",result:values.reduce((acc,x,j)=>acc+(typeof x==="string"?x.charCodeAt(0)-65:(x-.47)**2)*(j%5+1),0),note:""};
  })
};
const results=[[],[]], variants=[baseline,next];
for(let i=0;i<14;i++) {
  const output=[];
  for(const side of (i%2?[1,0]:[0,1])) {
    const start=performance.now();
    output[side]=variants[side].suggest(project);
    if(i>=4)results[side].push(performance.now()-start);
  }
  A.deepEqual(output[0],output[1]);
}
function q(v,p) {return v.toSorted((a,b)=>a-b)[Math.floor((v.length-1)*p)];}
console.log({dimensions:n,runs,sameResult:true,p50:results.map(x=>q(x,.5)),p90:results.map(x=>q(x,.9))});
