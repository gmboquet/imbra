import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeScientific } from "../dist/index.js";
const fixture=JSON.parse(readFileSync(new URL("../../../../contracts/upstream/imbra/v1/fixtures/scientific-assessment/roundtrip.json",import.meta.url)));
test("assessment contracts retain separate verdicts, original identity and scope",()=>{
  for(const key of ["collection","proposal","package"]) assert.deepEqual(decodeScientific(fixture[key],key),fixture[key]);
  const item=decodeScientific(fixture.collection,"collection").assessments[0];
  assert.equal(item.execution.status,"completed");assert.equal(item.numerical_assessment.verdict,"rejected");assert.equal(item.predictive_assessment.verdict,"not_evaluated");
  assert.equal(item.external_identity.platform_binding_status,"unbound");
});
test("unsupported versions, verdicts and unscoped extensions fail closed",()=>{
  for(const change of [v=>v.schema_version="9.0.0",v=>v.assessments[0].numerical_assessment.verdict="valid",v=>v.extensions={unscoped:true},v=>v.assessments[0].automatic_admission=true]){
    const value=structuredClone(fixture.collection);change(value);assert.throws(()=>decodeScientific(value,"collection"));
  }
  const extended=structuredClone(fixture.collection);extended.extensions={"science:display":{label:"研究"}};
  assert.deepEqual(decodeScientific(extended,"collection").extensions,extended.extensions);
});
