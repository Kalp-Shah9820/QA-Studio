import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare, rate, stages } from '../src/data.js';
import type { Case, Item } from '../src/data.js';

test('pipeline stages require the correct theme and a current approval',()=>{
  const item:Item = {id:'example',kind:'form',title:null,artifacts:['evidence','contract','spec','data'].map(type=>({
    type,theme:'modern',approvedAt:type==='contract'?'2026-01-01':null,
  }))};
  assert.ok(stages(item,'modern').generated);
  assert.equal(stages(item,'classic').discovered,false);
  item.artifacts[1]!.approvedAt=null;
  assert.equal(stages(item,'modern').generated,false);
});
test('comparison retains scope when case numbers repeat',()=>{
  const c:Case = {itemId:'x',theme:'classic',browser:'chromium',tcId:'TC_001',title:null,status:'pass',reason:null,checks:[]};
  const changes = compare([c,{...c,itemId:'y'}],[{...c,status:'fail'},{...c,theme:'modern'},{...c,browser:'firefox'}]);
  assert.equal(changes.length,4);
  assert.equal(changes[0]?.to,'fail');
  assert.equal(compare([c],[c]).length,0);
});
test('rates distinguish missing results from a fully failed suite',()=>{
  assert.equal(rate({tests:0,passed:0}),null);
  assert.equal(rate({tests:3,passed:0}),0);
  assert.equal(rate({tests:3,passed:2}),66.7);
});
