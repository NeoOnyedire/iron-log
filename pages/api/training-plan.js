const { CONFIG, getState, initialize, adjustSession } = require('../../lib/training');
export default async function handler(req,res){
  try {
    if(req.method==='GET') return res.status(200).json({config:CONFIG,state:await getState()});
    if(req.method!=='POST') return res.status(405).json({error:'Method not allowed'});
    const body=req.body||{};
    if(body.action==='initialize') {
      if(!/^\d{4}-\d{2}-\d{2}$/.test(body.startDate||'')) return res.status(400).json({error:'startDate must be YYYY-MM-DD'});
      const state=await initialize(body.startDate,body.startTime||'17:00',Math.min(180,Math.max(30,Number(body.durationMinutes)||60)));
      return res.status(200).json({ok:true,state});
    }
    if(body.action==='adjust') {
      if(typeof body.sessionId!=='string') return res.status(400).json({error:'sessionId required'});
      const state=await adjustSession(body.sessionId,body.adjustment,body.details||{});
      return res.status(200).json({ok:true,state});
    }
    return res.status(400).json({error:'Unknown action'});
  } catch(e){ return res.status(e.status||500).json({error:String(e.message||e)}); }
}
