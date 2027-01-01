import {randomBytes,createHash,createHmac,timingSafeEqual} from 'node:crypto'
const check=ok=>{if(!ok)throw Error('DIRECT')}
const id=s=>typeof s==='string'&&/^[\w-]{32}$/.test(s)
export function transportFor(origin,fetcher=fetch){
  check(typeof origin==='string'&&/^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.up\.railway\.app$/.test(origin))
  let pinned
  async function post(action,code,data){
    check(id(code))
    const bearer=createHash('sha256').update('zest-connector:'+code).digest('base64url')
    const res=await fetcher(origin+'/bridge/direct/'+action,{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(16500),cache:'no-store',headers:{Authorization:'Bearer '+bearer,
      'Content-Type':'application/json'},body:JSON.stringify(data)})
    check(res.status===200)
    const json=await res.json()
    check(json&&typeof json==='object')
    return json
  }
  async function confirm(code,action){
    const nonce=randomBytes(24).toString('base64url')
    const {hostID,proof,ticket,ready}=await post(action,code,{nonce})
    check(typeof hostID==='string'&&/^urn:uuid:[a-f0-9-]{36}$/.test(hostID)&&typeof proof==='string')
    const parts=[origin,nonce,hostID]
    if(action==='check')check(ready===true)
    else {check(pinned===hostID&&id(ticket));parts.push(ticket)}
    // Verify a fresh proof from the separately provisioned service as well as HTTPS.
    const ownerHash=createHash('sha256').update(code).digest('hex')
    const mac=createHmac('sha256',ownerHash).update(parts.join('|')).digest('base64url')
    check(proof.length===mac.length&&timingSafeEqual(Buffer.from(proof),Buffer.from(mac)))
    pinned=hostID
    return ticket
  }
  return {
    async check(code){try{await confirm(code,'check');return true}catch{return false}},
    async arm(code,{access,expiresAt}){
      check(pinned&&typeof access==='string'&&access.length>0&&expiresAt>Date.now()+90000)
      const ticket=await confirm(code,'ticket')
      const data=await post('arm',code,{access,expiresAt,ticket})
      check(id(data.id)&&Number.isSafeInteger(data.until)&&data.until>Date.now()&&data.until<=expiresAt)
      return {id:data.id,until:data.until}
    },
    async clear(code,grant){
      try{return id(grant)&&(await post('clear',code,{id:grant})).cleared===true}
      catch{return false}
    }
  }
}
