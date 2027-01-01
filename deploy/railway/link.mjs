// Only one owner may enroll, and only after a local sign-in. The phone never
// receives a plan credential. No scheduled requests or paid API fallback.
import {openVault} from '../../plan-check/vault.mjs'
import {identifier,newID,proof,unpack} from '../../plan-check/transfer.mjs'
import {diaryChat,estimateMeal,verifyPlanAccess} from '../../plan-check/meal.mjs'

export function openLink({dir,secret,hostID,ownerHash,origin,fetcher}){
  if(!hostID||!dir||!secret||secret===ownerHash)throw Error('STORAGE')
  const vault=openVault({dir,secret,hostID,fetcher})
  let ticket=null,loading=false,closing=false,stopping=null,request=null,generation=0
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
    request?.abort()
  }
  function disconnect(){
    if(!stopping){
      cancel()
      stopping=vault.disconnect().finally(()=>{stopping=null})
    }
    return stopping
  }
  async function estimate(data,signal,emit){
    if(request)throw Error('BUSY')
    const control=request=new AbortController()
    let session
    try{
      // OAuth rotation must persist even if the iPhone cancels the meal.
      session=await vault.ensure()
      signal?.throwIfAborted()
      const run=data.context?diaryChat:estimateMeal
      const result=await run(session.access,data,(url,options)=>{
        if(vault.current()!==session)throw Error('PLAN_DISABLED')
        const combined=AbortSignal.any([options.signal,control.signal,signal].filter(Boolean))
        combined.throwIfAborted()
        return fetcher(url,{...options,signal:combined})
      },emit)
      if(vault.current()!==session)throw Error('PLAN_DISABLED')
      return result
    }catch(e){
      if(session&&vault.current()===session&&e?.message==='PLAN_DISABLED')await disconnect()
      if(control.signal.aborted)throw Error('PLAN_DISABLED')
      throw e
    }finally{request=null}
  }
  async function close(){
    closing=true
    cancel()
    await vault.close()
  }
  return {admin,estimate,status,disconnect,close}
}
