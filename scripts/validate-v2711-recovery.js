'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {advanceRecoveryGate:step,computeW3D112OnOff,RECOVERY_REVISION}=require('../lib/w3-d112-onoff');
const {computeW3D112}=require('../lib/w3-d112');
const start={qualified:false,weakDays:0};
let g=step(start,52,true,true);assert.deepEqual(g,{qualified:true,weakDays:0});
g=step(g,51,true,false);assert.equal(g.qualified,true);
g=step(g,49,false,false);assert.deepEqual(g,{qualified:true,weakDays:1});
g=step(g,48,false,true);assert.deepEqual(g,{qualified:false,weakDays:2});
g=step(g,51,true,false);assert.equal(g.qualified,false);
g=step(g,52,true,true);assert.equal(g.qualified,true);
assert.deepEqual(step(g,NaN,false,true),start);
assert.equal(RECOVERY_REVISION,require('../package.json').version);
if(process.argv[2]){
 const data=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
 const out=computeW3D112(data);
 assert.deepEqual(out.switches.map(x=>[x.date,x.reason]),[
 ['2026-03-04','rapid_panic'],['2026-04-08','strong_thrust'],['2026-06-24','risk_progression'],['2026-07-31','strong_thrust'],['2026-10-08','risk_progression'],['2026-11-30','comprehensive_recovery']]);
 assert.deepEqual(out.episodes.map(x=>[x.start_date,x.exit_date]),[['2025-11-03','2025-11-20'],['2026-05-14','2026-05-21'],['2026-06-04','2026-06-12'],['2026-09-08','2026-09-17']]);
 for(let i=0;i<data.length;i++){
  const prefix=computeW3D112(data.slice(0,i+1));
  assert.deepEqual(prefix.records.at(-1),out.records[i],`causal replay ${data[i].date}`);
 }
 assert.equal(out.lastTurnConditions.routes[1].matched,true);
 console.log(`PASS ${data.length} daily prefixes, 6 switches, 4 warning episodes`);
}
console.log('PASS v2.7.1.1 recovery gate, maintenance, reset priority, missing-input reset, revision');
