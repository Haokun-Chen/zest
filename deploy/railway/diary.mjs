// One owner and one app replica. The snapshot and pending deletions commit together.
import {createCipheriv,createDecipheriv,createSecretKey,randomBytes} from 'node:crypto'
import {closeSync,constants,fstatSync,lstatSync,openSync} from 'node:fs'
import {isAbsolute,join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {defaults,metrics,validate} from '../../public/data.js'

const maxJPEG=1_350_000
const photoID=id=>typeof id==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)
const jpeg=b=>Buffer.isBuffer(b) && b.length>=6 && b.length<=maxJPEG &&
  b[0]===255 && b[1]===216 && b[2]===255 && b.at(-2)===255 && b.at(-1)===217
const fail=(code='STORAGE')=>{throw Error(code)}
const pick=(obj,keys)=>Object.fromEntries(keys.map(k=>[k,obj[k]]))
const refs=record=>new Set(record?.entries.map(e=>e.photoId).filter(Boolean))

// Never persist draft inputs, raw images, search results or other extra fields.
function sanitize(record){
  try{
    if(!validate(record))fail('INVALID')
    const entries=record.entries.map(({id,date,meal,grams,food:f,photoId})=>{
      if(!/^\d{4}-\d\d-\d\d$/.test(date) || (photoId!==undefined && !photoID(photoId)))fail('INVALID')
      const food=pick(f,['name','grams',...Object.keys(metrics)])
      for(const key of ['id','portion','group','source','mextId']){
        if(typeof f[key]==='string' && f[key].length<=160)food[key]=f[key]
      }
      if(Number.isSafeInteger(f.fdcId))food.fdcId=f.fdcId
      return {id,date,meal,grams,food,...(photoId===undefined?{}:{photoId})}
    })
    return {version:1,goals:pick(record.goals,Object.keys(defaults)),entries}
  }catch{fail('INVALID')}
}

function database(dir){
  if(!isAbsolute(dir))fail()
  const root=lstatSync(dir),uid=process.getuid()
  if(!root.isDirectory() || root.uid!==uid || (root.mode&0o777)!==0o700)fail()
  const path=join(dir,'diary.sqlite')
  const fd=openSync(path,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW|constants.O_NONBLOCK,0o600)
  try{
    const file=fstatSync(fd)
    if(!file.isFile() || file.uid!==uid || file.nlink!==1 || (file.mode&0o777)!==0o600)fail()
  }finally{closeSync(fd)}
  return new DatabaseSync(path)
}

export function openDiary({dir,secret,photos}){
  if(typeof secret!=='string' || !/^[a-f0-9]{64}$/i.test(secret))fail()
  const key=createSecretKey(Buffer.from(secret,'hex'))
  function seal(label,bytes){
    const iv=randomBytes(12)
    const cipher=createCipheriv('aes-256-gcm',key,iv,{authTagLength:16})
    cipher.setAAD(Buffer.from('Zest diary v1/'+label))
    return Buffer.concat([iv,cipher.update(bytes),cipher.final(),cipher.getAuthTag()])
  }
  function unseal(label,bytes){
    try{
      const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12),{authTagLength:16})
      decipher.setAAD(Buffer.from('Zest diary v1/'+label))
      decipher.setAuthTag(bytes.subarray(-16))
      return Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()])
    }catch{fail()}
  }
  let db,write,state
  try{
    db=database(dir)
    db.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS diary(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,body BLOB NOT NULL) STRICT;`)
    const row=db.prepare('SELECT revision,body FROM diary WHERE id=1').get()
    if(row){
      const {record,pending}=JSON.parse(unseal('record/'+row.revision,row.body))
      if(!Array.isArray(pending) || !pending.every(photoID))fail()
      state={revision:row.revision,record:record===null?null:sanitize(record),pending}
    }else{
      state={revision:0,record:null,pending:[]}
      db.prepare('INSERT INTO diary VALUES(1,0,?)').run(seal('record/0',JSON.stringify(state)))
    }
    write=db.prepare('UPDATE diary SET revision=?,body=? WHERE id=1 AND revision=?')
  }catch{db?.close();fail()}

  let referenced=refs(state.record),queue=Promise.resolve(),closing,timer,deleting,scheduled=false
  function commit(next){
    let changed
    try{
      const body=seal('record/'+next.revision,JSON.stringify(next))
      changed=write.run(next.revision,body,state.revision).changes
    }catch{fail()}
    if(!changed)fail('CONFLICT')
    state=next
  }
  function serial(work){
    const result=queue.then(work)
    queue=result.catch(()=>{})
    return result
  }
  // Don't drop a deletion until the bucket acknowledged it. Failed cleanup
  // survives shutdown, and stale references cannot read a retired object.
  function cleanup(){
    if(closing || scheduled || !state.pending.length)return
    scheduled=true
    clearTimeout(timer)
    serial(async()=>{
      const removed=new Set()
      try{
        for(const id of state.pending){
          if(referenced.has(id))continue
          deleting=id
          try{await photos.remove(id);removed.add(id)}
          catch(e){if(e?.message==='MISSING')removed.add(id)}
          finally{deleting=undefined}
        }
        if(removed.size)commit({...state,pending:state.pending.filter(id=>!removed.has(id))})
      }finally{
        scheduled=false
        if(!closing && state.pending.length)timer=setTimeout(cleanup,30000).unref()
      }
    })
  }
  function read(){
    if(closing)fail()
    return {revision:state.revision,record:structuredClone(state.record)}
  }
  function save(input){
    if(closing)fail()
    if(!Number.isSafeInteger(input?.revision) || input.revision<0)fail('INVALID')
    if(input.revision!==state.revision)fail('CONFLICT')
    const record=sanitize(input.record),next=refs(record),revision=state.revision+1
    if(next.has(deleting))fail('CONFLICT')
    const pending=new Set([...state.pending,...referenced])
    for(const id of next)pending.delete(id)
    commit({revision,record,pending:[...pending]})
    referenced=next
    cleanup()
    return {revision}
  }
  function check(id){
    if(!photoID(id) || !referenced.has(id))fail('MISSING')
  }
  async function download(id){
    check(id)
    let body
    try{body=await photos.get(id)}
    catch(e){if(e?.message==='MISSING')return null;fail()}
    if(body===null)return null
    if(!Buffer.isBuffer(body) || body.length>maxJPEG+28)fail()
    const bytes=unseal('photo/'+id,body)
    if(!jpeg(bytes))fail()
    return bytes
  }
  async function getPhoto(id){
    if(closing)fail()
    check(id)
    return serial(async()=>{
      const bytes=await download(id)
      check(id)
      return bytes??fail('MISSING')
    })
  }
  async function putPhoto(id,bytes){
    if(closing)fail()
    check(id)
    if(!jpeg(bytes))fail('INVALID')
    const copy=Buffer.from(bytes)
    return serial(async()=>{
      const existing=await download(id)
      check(id)
      if(existing){
        if(!existing.equals(copy))fail('CONFLICT')
        return
      }
      try{await photos.put(id,seal('photo/'+id,copy))}catch{fail()}
      check(id)
    })
  }
  function close(){
    clearTimeout(timer)
    return closing??=queue.then(()=>db.close())
  }
  cleanup()
  return {read,save,getPhoto,putPhoto,close}
}
