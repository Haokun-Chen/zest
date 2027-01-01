// An outbound, single-owner connection. Only validated food data and fixed
// status codes travel back to the website. All OpenAI tokens stay on the Mac.
import {createHash} from 'node:crypto'
import {setTimeout as pause} from 'node:timers/promises'
import {estimateMeal} from '../meal.mjs'

function client(origin,code,fetcher){
  if(!/^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.up\.railway\.app$/.test(origin)||!/^[\w-]{32}$/.test(code))throw Error('SETUP')
  const bearer=createHash('sha256').update('zest-connector:'+code).digest('base64url')
  return async(path,body,signal)=>{
    const timeout=AbortSignal.timeout(path==='wait'?36500:10000)
    return fetcher(origin+'/bridge/'+path,{method:'POST',redirect:'error',
      headers:{Authorization:'Bearer '+bearer,'Content-Type':'application/json'},
      body:body?JSON.stringify(body):undefined,signal:signal?AbortSignal.any([signal,timeout]):timeout})
  }
}
export async function verifyPair(origin,code,fetcher=fetch){
  try{
    const r=await client(origin,code,fetcher)('verify')
    return r.status===200&&(await r.json()).paired===true
  }catch{return false}
}
const allowed=new Set(['INVALID_INPUT','PLAN_DISABLED','PLAN_INELIGIBLE','PLAN_LIMIT',
  'MODEL_UNAVAILABLE','SEARCH_UNAVAILABLE','MAX_UNAVAILABLE','TEMPORARY','INCOMPLETE','NETWORK','UNSUPPORTED','BUSY'])
async function readJob(response){
  const parts=[]
  let size=0
  for await(const chunk of response.body){
    if((size+=chunk.length)>1811000)throw Error()
    parts.push(chunk)
  }
  const job=JSON.parse(Buffer.concat(parts).toString())
  if(typeof job?.id!=='string'||!/^[\w-]{32}$/.test(job.id)||!['estimate','disconnect'].includes(job.action))throw Error()
  return job
}
export function serveRelay({origin,code,vault,onState,fetcher=fetch,openAI=fetch}){
  const call=client(origin,code,fetcher)
  const ctl=new AbortController(),signal=ctl.signal
  const state=s=>{if(!signal.aborted)onState(s)}
  async function run(){
    let failures=0
    while(!signal.aborted){
      try{
        if(!vault.current()){state('disconnected');return}
        const pending=call('wait',null,signal)
        state('online')
        const res=await pending
        if(signal.aborted)return
        if(res.status===403||res.status===401){state('rejected');return}
        if(res.status===204){failures=0;continue}
        if(!res.ok)throw Error()
        failures=0
        const {id,action,text,image}=await readJob(res)
        if(signal.aborted)return
        if(action==='disconnect'){
          const revoked=await vault.disconnect()
          try{await call('result',{id,disconnected:true,revoked},signal)}
          finally{state('disconnected')}
          return
        }
        let result
        try{
          const session=await vault.ensure()
          const meal=await estimateMeal(session.access,{text,image},async(url,opts)=>{
            if(signal.aborted||vault.current()!==session)throw Error('PLAN_DISABLED')
            return openAI(url,{...opts,signal:opts.signal?AbortSignal.any([signal,opts.signal]):signal})
          })
          if(signal.aborted||vault.current()!==session)throw Error('PLAN_DISABLED')
          result={id,ok:true,items:meal.items,model:meal.model,reasoning:meal.reasoning,
            webSearch:meal.webSearch,sources:meal.sources}
        }catch(e){
          result={id,error:allowed.has(e.message)?e.message:'UNKNOWN'}
          if(e.message==='PLAN_DISABLED'&&!signal.aborted)await vault.disconnect()
        }
        // Only one attempt. Never replay a meal against a plan after a lost response.
        const sent=await call('result',result,signal)
        if(!sent.ok)throw Error()
      }catch{
        if(signal.aborted)return
        state('offline')
        await pause(Math.min(15000,1200*2**Math.min(4,failures++)),null,{signal}).catch(()=>{})
      }
    }
  }
  const done=run().catch(()=>state('offline'))
  return {stop(){ctl.abort();return done}}
}
