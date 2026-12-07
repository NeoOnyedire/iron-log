const { kvGet, kvSet } = require('./kv');
const CONFIG = require('../training-program.json').program;
const KEY = 'training_program_state';
const DAY_KEYS = ['push','pull','legs','upper','lower'];
function parseDate(s) { const [y,m,d] = s.split('-').map(Number); return new Date(Date.UTC(y,m-1,d)); }
function dateString(d) { return d.toISOString().slice(0,10); }
function isWeekday(d) { const n=d.getUTCDay(); return n>=1 && n<=5; }
function nextWeekday(d) { const x=new Date(d); do { x.setUTCDate(x.getUTCDate()+1); } while(!isWeekday(x)); return x; }
function addMonths(d,n) { const x=new Date(d); const day=x.getUTCDate(); x.setUTCDate(1); x.setUTCMonth(x.getUTCMonth()+n); const last=new Date(Date.UTC(x.getUTCFullYear(),x.getUTCMonth()+1,0)).getUTCDate(); x.setUTCDate(Math.min(day,last)); return x; }
function buildSchedule(startDate, startTime='17:00', duration=60) {
  let cursor=parseDate(startDate); if(!isWeekday(cursor)) { while(!isWeekday(cursor)) cursor.setUTCDate(cursor.getUTCDate()+1); }
  const end=addMonths(cursor,3), sessions=[]; let index=0;
  while(cursor<end) {
    const def=CONFIG.sessions[index%CONFIG.sessions.length];
    sessions.push({id:`${def.key}-${dateString(cursor)}`,sessionKey:def.key,dayNumber:def.day_number,title:`${def.emoji} ${def.name}`,date:dateString(cursor),startTime,durationMinutes:duration,status:'scheduled',exerciseIds:[...def.exercise_ids],adjustmentReason:null,calendarEventId:null});
    cursor.setUTCDate(cursor.getUTCDate()+1);
    while(!isWeekday(cursor)) cursor.setUTCDate(cursor.getUTCDate()+1);
    index++;
  }
  return sessions;
}
async function getState(){ return (await kvGet(KEY)) || {sessions:[],updatedAt:null}; }
async function saveState(state){ state.updatedAt=new Date().toISOString(); await kvSet(KEY,state); return state; }
async function initialize(startDate,startTime,duration){ const sessions=buildSchedule(startDate,startTime,duration); return saveState({sessions,updatedAt:null}); }
async function adjustSession(id,action,details={}) {
  const state=await getState(), idx=state.sessions.findIndex(s=>s.id===id);
  if(idx<0) throw Object.assign(new Error('Session not found'),{status:404});
  const current=state.sessions[idx];
  if(current.status==='completed') throw Object.assign(new Error('Completed sessions cannot be moved'),{status:409});
  if(action==='complete'){ current.status='completed'; }
  else if(action==='missed'||action==='recovery'||action==='reschedule') {
    current.status='rescheduled'; current.adjustmentReason=action;
    let date=parseDate(current.date);
    // Shift this and all later incomplete sessions as a sequence, preserving order.
    for(let i=idx;i<state.sessions.length;i++) {
      const s=state.sessions[i]; if(s.status==='completed'||s.status==='skipped') continue;
      if(i===idx) date=nextWeekday(date);
      else { date=parseDate(state.sessions[i-1].date); date.setUTCDate(date.getUTCDate()+1); while(!isWeekday(date)) date.setUTCDate(date.getUTCDate()+1); }
      s.date=dateString(date); s.status='scheduled'; s.calendarEventId=null;
    }
  } else if(action==='skip'){ current.status='skipped'; current.adjustmentReason='user_skipped'; }
  else if(action==='injury') {
    current.status='paused_injury'; current.adjustmentReason=details.bodyArea||'unspecified';
    current.injuryExerciseIds=Array.isArray(details.exerciseIds)?details.exerciseIds.filter(id=>CONFIG.exercise_catalog.some(e=>e[0]===id)):[];
  } else throw Object.assign(new Error('Unsupported adjustment action'),{status:400});
  return saveState(state);
}
module.exports={CONFIG,buildSchedule,getState,initialize,adjustSession};
