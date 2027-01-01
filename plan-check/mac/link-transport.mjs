import {createHash,timingSafeEqual} from 'node:crypto'
import {identifier,newID,proof,seal} from '../transfer.mjs'
const check=ok=>{if(!ok)throw Error('LINK')}
const hash=code=>createHash('sha256').update(code).digest('hex')

export function transportFor(origin,fetcher=fetch){
  check(typeof origin==='string'&&/^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.up\.railway\.app$/.test(origin))
  let pinned
  async function post(action,code,data={}){
    check(identifier(code))
    const nonce=newID()
    const bearer=createHash('sha256').update('zest-connector:'+code).digest('base64url')
    const res=await fetcher(origin+'/bridge/link/'+action,{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(30000),cache:'no-store',headers:{Authorization:'Bearer '+bearer,
      'Content-Type':'application/json'},body:JSON.stringify({...data,nonce})})
    check(res.status===200)
    const result=await res.json()
    const {hostID,proof:mac,linked,ready,ticket,linkID}=result
    check(ready===true&&typeof linked==='boolean'&&typeof hostID==='string'&&/^urn:uuid:[a-f0-9-]{36}$/.test(hostID))
    check(action==='check'||hostID===pinned)
    check(typeof mac==='string'&&/^[\w-]{43}$/.test(mac)&&
      timingSafeEqual(Buffer.from(mac),Buffer.from(proof(hash(code),origin,action,nonce,result))))
    if(action==='ticket')check(!linked&&identifier(ticket))
    if(data.linkID)check(linked&&linkID===data.linkID)
    return {hostID,ready,linked,ticket}
  }
  return {
    async check(code){
      const result=await post('check',code)
      pinned=result.hostID
      return result
    },
    async link(code,grant){
      check(pinned&&grant?.expiresAt>Date.now()+90000)
      const {ticket}=await post('ticket',code)
      const linkID=newID()
      const record=seal(hash(code),{ticket,linkID,origin,hostID:pinned},grant)
      // A lost acknowledgement must never cause a second grant upload.
      try{await post('install',code,{ticket,linkID,record})}
      catch{await post('receipt',code,{linkID})}
      return {linked:true}
    }
  }
}
