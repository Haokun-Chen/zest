// One private diary. The current device remains authoritative for unsent edits.
// IndexedDB holds a merge base and only photos awaiting upload.
import {defaults, validate} from './data.js'

const empty=()=>({version:1,entries:[],goals:{...defaults}})
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const jpeg='data:image/jpeg;base64,'
const fail=reason=>{throw Error(reason)}
function same(a,b){
  if(a===b)return true
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false
  const keys=Object.keys(a)
  return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&same(a[k],b[k]))
}
function choose(base,local,remote){
  if(same(local,remote)||same(base,remote))return local
  if(same(local,base))return remote
  fail('CONFLICT')
}
// Independent edits can be merged. Never resolve an edit/delete race by timestamp.
export function mergeDiary(base,local,remote){
  const result=empty()
  for(const key of Object.keys(defaults))result.goals[key]=choose(base.goals[key],local.goals[key],remote.goals[key])
  const [b,l,r]=[base,local,remote].map(d=>new Map(d.entries.map(e=>[e.id,e])))
  for(const id of new Set([...r.keys(),...l.keys()])){
    const entry=choose(b.get(id),l.get(id),r.get(id))
    if(entry)result.entries.push(entry)
  }
  return result
}

function offlineStore(){
  let opening
  function db(){
    if(!opening)opening=new Promise((resolve,reject)=>{
      const req=indexedDB.open('zest-backup-v1',1)
      req.onupgradeneeded=()=>{
        req.result.createObjectStore('photos')
        req.result.createObjectStore('sync')
      }
      req.onerror=req.onblocked=()=>reject(Error('LOCAL'))
      req.onsuccess=()=>resolve(req.result)
    }).catch(e=>{opening=null;throw e})
    return opening
  }
  return async(name,method,...args)=>{
    const connection=await db()
    return new Promise((resolve,reject)=>{
      const tx=connection.transaction(name,method==='put'||method==='delete'?'readwrite':'readonly')
      const req=tx.objectStore(name)[method](...args)
      tx.oncomplete=()=>resolve(req.result)
      tx.onabort=()=>reject(Error('LOCAL'))
    })
  }
}
function bytes(data){
  if(!data.startsWith(jpeg)||data.length>1800000)fail('PHOTO')
  return Uint8Array.from(atob(data.slice(jpeg.length)),ch=>ch.charCodeAt(0))
}
function asImage(data){
  let s=''
  for(let i=0;i<data.length;i+=16384)s+=String.fromCharCode(...data.subarray(i,i+16384))
  return jpeg+btoa(s)
}

export function createSync({read,apply,onStatus,hasRecord=()=>true,store=offlineStore(),fetcher=fetch}){
  let status={state:'Checking backup',detail:'Your diary stays available on this device.'}
  let work,rerun=false,scheduled,conflict,started=false,resetBase=false
  const pending=new Map()
  function report(state,detail,clash=false){
    status={state,detail,conflict:clash}
    onStatus?.(status)
  }
  async function request(path,body,photo=false){
    const options={cache:'no-store',redirect:'error',signal:AbortSignal.timeout(35000)}
    if(body!==undefined){
      options.method='POST'
      options.headers={'Content-Type':photo?'image/jpeg':'application/json'}
      options.body=photo?body:JSON.stringify(body)
    }
    let res
    try{res=await fetcher('/api/'+path,options)}catch{fail(photo?'PHOTO':'SERVER')}
    if(res.status===401||res.status===403)fail('LOGIN')
    if(res.status===409)fail('STALE')
    if(!res.ok)fail(photo?'PHOTO':'SERVER')
    return photo?res:res.json()
  }
  async function upload(record){
    const ids=new Set(record.entries.map(e=>e.photoId).filter(Boolean))
    const queued=new Set([...await store('photos','getAllKeys'),...pending.keys()])
    for(const id of queued){
      if(!uuid.test(id))continue
      if(!ids.has(id)){
        // A new meal may have been saved while this request was in flight.
        if(read()?.entries.some(e=>e.photoId===id))continue
      }else{
        const image=pending.get(id)||await store('photos','get',id)
        if(image)await request('photos/'+id,bytes(image),true)
      }
      await store('photos','delete',id)
      pending.delete(id)
    }
  }
  async function reconcile(choice){
    const local=read()
    if(!local||!validate(local))fail('LOCAL')
    report('Syncing…','Your log is saved on this device.')
    // Discard the old merge base even offline. Otherwise the first meal
    // logged after losing localStorage could replace the whole server diary.
    if(!hasRecord())resetBase=true
    if(resetBase){
      await store('sync','delete','base')
      resetBase=false
    }
    const [base,remote]=await Promise.all([store('sync','get','base'),request('diary')])
    if(!Number.isSafeInteger(remote?.revision)||remote.revision<0||
       (remote.revision===0?remote.record!==null:!validate(remote.record)))fail('SERVER')
    if(base&&!validate(base.record))fail('LOCAL')
    if(read()!==local){rerun=true;return}
    if(choice&&(!conflict||conflict.revision!==remote.revision||!same(conflict.local,local)))choice=null
    const other=remote.record||empty()
    let next
    try{
      // A cleared localStorage key is not an instruction to delete the server diary.
      if(!hasRecord()&&same(local,empty()))next=other
      else if(choice)next=choice==='server'?other:local
      else if(base&&remote.revision<base.revision)fail('CONFLICT')
      else next=mergeDiary(base?.record||empty(),local,other)
    }catch(e){
      conflict={revision:remote.revision,local}
      throw e
    }
    conflict=null
    if(!validate(next))fail('SERVER')
    // Apply only to the exact snapshot just read. A concurrent server edit
    // makes the compare-and-swap fail and is merged on the next pass.
    let revision=remote.revision
    if(!same(next,other)){
      const saved=await request('diary',{revision,record:next})
      if(saved?.revision!==revision+1)fail('SERVER')
      revision=saved.revision
      if(read()!==local){
        // This device's submitted edits were accepted, but it hasn't seen
        // any remote additions yet. Merge intervening edits from that point.
        await store('sync','put',{revision,record:local},'base')
        rerun=true
        return
      }
    }
    if(read()!==local){rerun=true;return}
    if(!same(local,next)&&!apply(next))fail('LOCAL')
    if(!base||base.revision!==revision||!same(base.record,next))
      await store('sync','put',{revision,record:next},'base')
    await upload(next)
    report('Up to date','Meals and goals are backed up. Saved photos open when you’re online.')
  }
  function run(choice){
    clearTimeout(scheduled)
    if(work){rerun=true;return work}
    work=(async()=>{
      let tries=0
      do{
        rerun=false
        try{await reconcile(choice)}
        catch(e){
          if(e.message==='STALE'&&tries++<2){rerun=true;choice=null;continue}
          if(e.message==='CONFLICT')report('Choose a copy','An entry or goal has conflicting changes. Both copies are safe.',true)
          else if(e.message==='LOGIN')report('Unlock to sync','Open Zest online and sign in again.')
          else if(e.message==='PHOTO')report('Photo pending','Your meal is saved. Retry to upload its photo.')
          else if(e.message==='LOCAL')report('Check device storage','Free space and retry. Keep any unsent photos on this device.')
          else report('Backup pending','Your local log is available. Try again when you’re online.')
          return false
        }
        choice=null
      }while(rerun)
      return true
    })().finally(()=>{work=null})
    return work
  }
  function changed(){
    clearTimeout(scheduled)
    if(work)rerun=true
    scheduled=setTimeout(()=>run(),300)
  }
  return {
    start(){
      if(started)return
      started=true
      window.addEventListener('online',()=>run())
      document.addEventListener('visibilitychange',()=>{if(!document.hidden)run()})
      return run()
    },
    status:()=>status,changed,run:()=>run(),
    resolve:which=>conflict&&['device','server'].includes(which)?run(which):Promise.resolve(false),
    async queuePhoto(id,image){
      if(!uuid.test(id)||!image?.startsWith(jpeg))return
      pending.set(id,image)
      try{await store('photos','put',image,id)}
      catch{report('Photo pending','Keep this tab open. Free space or retry while online.')}
      changed()
    },
    async photo(id){
      if(!uuid.test(id))fail('PHOTO')
      const local=pending.get(id)||await store('photos','get',id)
      if(local)return local
      const res=await request('photos/'+id,undefined,true)
      if(res.headers.get('content-type')!=='image/jpeg')fail('PHOTO')
      return asImage(new Uint8Array(await res.arrayBuffer()))
    }
  }
}
