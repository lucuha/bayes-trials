const test = require("node:test");
const assert = require("node:assert/strict");
const {pca} = require("../plot-overview.js");
const vars = Array.from({length:3}, () => ({kind:"continuous", min:-1000,max:1000}));
const rows = values => values.map(values => ({values, result:0, excluded:false}));
const input = rows([[-1,-1000,0],[-1,-1000,9],[1,1000,0],[1,1000,9]]);
test("standardized PCA resolves correlated conditions independently of units", () => {
  const {components:[a,b]} = pca(input, vars);
  assert.ok(Math.abs(a.share - 2/3) < 1e-12);
  assert.ok(Math.abs(b.share - 1/3) < 1e-12);
  assert.ok(Math.abs(a.weights[0].value - a.weights[1].value) < 1e-12);
  assert.ok(Math.abs(a.at(input[0].values) - a.at(input[1].values)) < 1e-12);
});
test("repeat counts, measurement scores and excluded runs do not rotate components", () => {
  const before = pca(input, vars);
  const after = pca([...input, {...input[0],result:99}, {values:[0,0,0], excluded:true}], vars);
  assert.deepEqual(before.components.map(c => c.weights), after.components.map(c => c.weights));
});
test("PCA handles insufficient or collinear data and does not encode categorical ordering", () => {
  assert.equal(pca(input.slice(0,2), vars), null);
  assert.equal(pca(input, vars.with(0,{kind:"categorical",levels:["A","B"]})), null);
  assert.equal(pca(rows([[0,0,0],[1,1,1],[2,2,2]]), vars), null);
});
