// Only one owner may enroll, and only after a local sign-in. The phone never
// receives a plan credential. No scheduled requests or paid API fallback.
import {openVault} from '../../plan-check/vault.mjs'
import {identifier,newID,proof,unpack} from '../../plan-check/transfer.mjs'
import {diaryChat,estimateMeal,verifyPlanAccess} from '../../plan-check/meal.mjs'

export function openLink({dir,secret,hostID,ownerHash,origin,fetcher}){
  if(!hostID||!dir||!secret||secret===ownerHash)throw Error('STORAGE')
  const vault=openVault({dir,secret,hostID,fetcher})
  let ticket=null,loading=false,closing=false,stopping=null,request=null,generation=0
  // Only remember the sequence counters of recent tabs. A delayed upload must
  // not displace a newer message, even if the newer reply has already finished.
  const latest=new Map()
  const unavailable=[409,{error:'Unavailable'}]
  async function admin(action,{nonce,linkID,record,ticket:claim}){
    if(!identifier(nonce)||stopping||closing)return unavailable
    function confirm(fields={}){
      const result={ready:true,hostID,linked:!!vault.current(),...fields}
      return [200,{...result,proof:proof(ownerHash,origin,action,nonce,result)}]
    }
    if(action==='check')return confirm()
    if(action==='receipt')return identifier(linkID)&&vault.current()?.linkID===linkID?confirm({linkID}):unavailable
    if(loading||vault.current())return unavailable
    if(action==='ticket'){
      ticket={id:newID(),until:Date.now()+60000}
      return confirm({ticket:ticket.id})
    }
    if(action!=='install'||!identifier(linkID)||!ticket||ticket.id!==claim||Date.now()>=ticket.until)return unavailable
    ticket=null
    loading=true
    const version=generation
    try{
      const input=unpack(ownerHash,{origin,hostID,linkID,ticket:claim},record)
      if(!Number.isSafeInteger(input?.expiresAt)||input.expiresAt<=Date.now()+30000)return unavailable
      await verifyPlanAccess(input.access,fetcher)
      if(closing||generation!==version)return unavailable
      vault.import({...input,linkID})
      return confirm({linkID})
    }catch{return unavailable}
    finally{loading=false}
  }
  function status(){
    const s=vault.current()
    return {host:'railway',connected:!!s,renewable:true,provider:'plan',
      expiresAt:s?.expiresAt??null,renewedAt:s?.renewedAt??null}
  }
  function cancel(){
    generation++
    ticket=null
    request?.control.abort(Error('PLAN_DISABLED'))
  }
  function disconnect(){
    if(!stopping){
      cancel()
      stopping=vault.disconnect().finally(()=>{stopping=null})
    }
    return stopping
  }
  async function estimate(data,signal,emit){
    if(stopping||closing)throw Error('PLAN_DISABLED')
    const prior=request,{steer}=data
    if(steer&&steer.seq<=(latest.get(steer.id)??0))throw Error('SUPERSEDED')
    if(prior&&(!steer||prior.id!==steer.id))throw Error('BUSY')
    if(steer){
      latest.delete(steer.id)
      latest.set(steer.id,steer.seq)
      if(latest.size>64)latest.delete(latest.keys().next().value)
    }
    // Reserve the slot before awaiting cleanup so another correction can
    // supersede this one too. Never interrupt an OAuth token rotation.
    const {promise:done,resolve:release}=Promise.withResolvers()
    const control=new AbortController()
    const slot=request={id:steer?.id,control,done}
    const active=AbortSignal.any([control.signal,signal].filter(Boolean))
    prior?.control.abort(Error('SUPERSEDED'))
    let session
    try{
      if(prior)await prior.done
      active.throwIfAborted()
      session=await vault.ensure()
      active.throwIfAborted()
      const run=data.context?diaryChat:estimateMeal
      const result=await run(session.access,data,(url,options)=>{
        if(vault.current()!==session)throw Error('PLAN_DISABLED')
        const combined=AbortSignal.any([active,options.signal])
        combined.throwIfAborted()
        return fetcher(url,{...options,signal:combined})
      },emit?event=>{if(!active.aborted)emit(event)}:null)
      active.throwIfAborted()
      if(vault.current()!==session)throw Error('PLAN_DISABLED')
      return result
    }catch(e){
      // A superseded request has no authority to disconnect the current one.
      active.throwIfAborted()
      if(session&&vault.current()===session&&e?.message==='PLAN_DISABLED')await disconnect()
      throw e
    }finally{
      if(request===slot)request=null
      release()
    }
  }
  async function close(){
    closing=true
    cancel()
    await vault.close()
  }
  return {admin,estimate,status,disconnect,close}
}
