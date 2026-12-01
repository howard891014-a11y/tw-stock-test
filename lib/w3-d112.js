'use strict';
/**
 * StockZone W3-D.1.2 — baseline 2026-10-20; strong-thrust dual gate revised in v2.7.0.55.
 * Compose three independent layers:
 * 1. Main ON/OFF: W3-D.1.1-derived core with 20D+5D institutional-deduction
 *    confirmation applied only to the progressive OFF trigger.
 * 2. Entry: byte-identical warning-v01.js (A/B entry routes).
 * 3. Exit: byte-identical warning-exit-v01.js (strong rebound / broad repair).
 *
 * OFF masks warning display but does NOT prevent the independent lifecycle
 * from operating. Warning NEVER changes market regime.
 * Every output uses data available at THAT trading day's close or earlier.
 */
const {computeW3D112OnOff,RECOVERY_REVISION}=require('./w3-d112-onoff');
const {computeWarningV01}=require('./warning-v01');
const {runWarningLifecycleV01}=require('./warning-exit-v01');

const numeric=v=>v===null||v===undefined||v===''?null:Number.isFinite(Number(v))?Number(v):null;

function computeW3D112(input){
  if(!Array.isArray(input))throw new Error('W3-D.1.2 requires an array of market days');
  // The exact ON/OFF fork validates dates and reproduces original D.1.1 inputs.
  const onoff=computeW3D112OnOff(input);
  const feed=input.map((r,i)=>{
    const state=onoff.records[i];
    return {
      date:state.date,
      taiex:numeric(r.taiex??r.close),
      advance_ratio:numeric(r.advance_ratio??r.advance),
      breadth5:numeric(r.breadth5??r.breadth_5),
      institutional_value_twd:numeric(r.institutional_value_twd??r.inst_value_twd??r.institutionalValue),
      financing_value_twd:numeric(r.financing_value_twd??r.financingMV),
      z_flow20:state.flowZ20,
      off_regime:state.regime,
    };
  });
  const entries=computeWarningV01(feed);
  const lifecycle=runWarningLifecycleV01(feed,entries);
  const records=onoff.records.map((main,i)=>{
    const life=lifecycle.daily[i],entry=entries[i];
    return {...main,modelVersion:'W3-D.1.2',recoveryRevision:RECOVERY_REVISION,
      warning:life.visible_warning,
      warningActive:life.warning_active,
      offCovered:life.off_covered,
      warningEvent:life.event,
      warningExitReason:life.exit_reason,
      warningEntryRaw:entry.raw_warning,
      warningEntryPath:entry.path,
      warningEntryEligible:entry.eligible,
      warningFactors:entry.factors};
  });
  return {
    version:'W3-D.1.2',
    frozenOn:'2026-10-20',strongThrustRevision:'2.7.0.55',recoveryRevision:RECOVERY_REVISION,
    lastTurnConditions:onoff.lastTurnConditions,
    mainModel:'W3-D.1.1-based OFF + 20D/5D deduction + dual-gate strong-thrust ON + dual-stage recovery qualification',
    warningEntryModel:'warning-v01',warningExitModel:'warning-exit-v01',
    records,
    switches:onoff.switches,
    episodes:lifecycle.episodes,
    warnings:records.filter(x=>x.warning).map(x=>({date:x.date,score:x.score})),
    offCovered:records.filter(x=>x.offCovered).map(x=>({date:x.date})),
    lastInputDate:onoff.lastInputDate,
    validDays:onoff.validDays,
    summary:{days:records.length,validDays:onoff.validDays,
      onOffSwitches:onoff.switches.length,
      warningEpisodes:lifecycle.episodes.length,
      visibleWarningDays:records.filter(x=>x.warning).length,
      offCoveredDays:records.filter(x=>x.offCovered).length},
  };
}
module.exports={computeW3D112,RECOVERY_REVISION};
