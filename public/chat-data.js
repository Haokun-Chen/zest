// A ref is an index into the selected day's snapshot. IDs, saved photos and
// catalog metadata never enter the model context or come back as instructions.
import {dateOf,defaults,localDay,mealNames,metrics,validate} from './data.js'

const nutrients=Object.keys(metrics)
const foodFields=['name','grams',...nutrients]
const entryFields=[...foodFields,'meal']
const photographedFields=[...entryFields,'hasPhoto']
const maxRows=100
const invalid=()=>{throw Error('INVALID')}
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&
  (Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null)
const exact=(v,keys)=>object(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))
const date=v=>typeof v==='string'&&/^\d{4}-\d\d-\d\d$/.test(v)&&v===localDay(dateOf(v))
const list=(v,max)=>Array.isArray(v)&&v.length<=max&&Object.keys(v).length===v.length
const fits=(v,max)=>Number.isFinite(v)&&v>=0&&v<=max
const unsafe=/[<>\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff\ud800-\udfff]/u

function entry(v){
  return (exact(v,entryFields)||(exact(v,photographedFields)&&v.hasPhoto===true))&&
    mealNames.includes(v.meal)&&typeof v.name==='string'&&
    v.name.trim().length>0&&v.name.length<=160&&!unsafe.test(v.name)&&
    fits(v.grams,10000)&&v.grams>=0.01&&
    nutrients.every(k=>k==='soluble'&&v[k]===null||fits(v[k],100000))
}

// Apply the same physical limits as the meal estimator to new values. Existing
// manually-entered data can still be inspected, corrected or removed.
function proposed(v){
  return entry(v)&&v.kcal<=v.grams*9.2+1&&v.sat<=v.fat&&v.fiber<=v.carbs&&
    (v.soluble===null||v.soluble<=v.fiber)&&Math.max(v.carbs,v.protein,v.fat)<=v.grams&&
    v.protein+v.carbs+v.fat<=v.grams*1.03+1
}

function portion(food,grams){
  const result={name:food.name,grams}
  for(const k of nutrients){
    const value=food[k]
    result[k]=value===null||grams===food.grams?value:Number((value*grams/food.grams).toPrecision(12))
  }
  return result
}

export function contextEntries(rows){
  if(!list(rows,maxRows))invalid()
  return rows.map(({food,grams,meal,photoId})=>{
    const value={...portion(food,grams),meal}
    if(photoId)value.hasPhoto=true
    if(!entry(value))invalid()
    return value
  })
}

// Both the server's model-output validation and the device's diary use this
// exact transformation. Explicit nutrient changes refer to the new portion.
function plan(entries,actions){
  if(!list(entries,maxRows)||!entries.every(entry)||!list(actions,30))invalid()
  const used=new Set()
  let count=entries.length
  const result=actions.map(action=>{
    if(!object(action))invalid()
    const {op,ref}=action
    if(op==='add'){
      if(!exact(action,['op','food','meal'])||!exact(action.food,foodFields))invalid()
      const after={...action.food,meal:action.meal}
      if(!proposed(after))invalid()
      count++
      return {op,before:null,after}
    }
    if(!Number.isInteger(ref)||ref<0||ref>=entries.length||used.has(ref))invalid()
    used.add(ref)
    const before=entries[ref]
    if(op==='delete'&&exact(action,['op','ref'])){
      count--
      return {op,before,after:null}
    }
    if(op==='removePhoto'&&exact(action,['op','ref'])&&before.hasPhoto){
      const {hasPhoto,...after}=before
      return {op,before,after}
    }
    const {changes}=action
    if(op!=='update'||!exact(action,['op','ref','changes'])||!object(changes)||
       !Object.keys(changes).length||!Object.keys(changes).every(k=>entryFields.includes(k)))invalid()
    if(Object.hasOwn(changes,'grams')&&!fits(changes.grams,10000))invalid()
    const after={...portion(before,changes.grams??before.grams),meal:before.meal,...changes}
    if(before.hasPhoto)after.hasPhoto=true
    if(!proposed(after))invalid()
    return {op,before,after}
  })
  if(count>maxRows)invalid()
  return result
}

export function validateActions(actions,entries){
  try{plan(entries,actions);return true}catch{return false}
}

export function validateContext(c){
  const fields=['day','today','meal','entries','history']
  if(object(c)&&Object.hasOwn(c,'goals')){
    if(!exact(c.goals,Object.keys(defaults))||!Object.values(c.goals).every(n=>fits(n,100000)&&n>0))return false
    fields.push('goals')
  }
  if(!exact(c,fields))return false
  return date(c.day)&&date(c.today)&&
    c.day<=c.today&&mealNames.includes(c.meal)&&list(c.history,12)&&c.history.every(m=>
      exact(m,['role','text'])&&['user','assistant'].includes(m.role)&&typeof m.text==='string'&&
      m.text.length<=2000&&m.text.trim().length>0)&&validateActions([],c.entries)
}

export function planChanges(rows,actions){
  return plan(contextEntries(rows),actions)
}

// A sync may have reconstructed the same rows with a different key order.
function same(a,b){
  if(a===b)return true
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false
  const keys=Object.keys(a)
  return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&same(a[k],b[k]))
}

export function sameDay(record,day,rows){
  return date(day)&&Array.isArray(record?.entries)&&Array.isArray(rows)&&
    same(record.entries.filter(row=>row?.date===day),rows)
}

function checkSnapshot(record,day,rows){
  if(!date(day)||!validate(record))invalid()
  if(!sameDay(record,day,rows))throw Error('STALE')
}

export function applyChanges(record,day,rows,actions,photoId=null){
  checkSnapshot(record,day,rows)
  const replacements=new Map(),added=[]
  const changes=planChanges(rows,actions)
  for(const [i,{op,after}] of changes.entries()){
    const action=actions[i],row=rows[action.ref]
    if(op==='delete'){replacements.set(row.id,null);continue}
    if(op==='removePhoto'){
      const {photoId:removed,...entry}=row
      replacements.set(row.id,entry)
      continue
    }
    const {meal,hasPhoto,...food}=after
    const portionOnly=op==='update'&&Object.keys(action.changes).every(k=>k==='meal'||k==='grams')
    const values={meal,grams:food.grams,food:portionOnly?row.food:{...food,source:'chatgpt'}}
    if(op==='add'){
      added.push({id:crypto.randomUUID(),date:day,...values,...(photoId===null?{}:{photoId})})
    }else replacements.set(row.id,{...row,...values})
  }
  const entries=record.entries.map(row=>replacements.has(row.id)?replacements.get(row.id):row).filter(Boolean)
  const next={...record,entries:[...entries,...added]}
  if(!validate(next))invalid()
  return next
}

// Undo only this batch's day. Later edits to other days or goals must survive.
export function undoChanges(record,day,afterRows,beforeRows){
  checkSnapshot(record,day,afterRows)
  if(!list(beforeRows,maxRows)||!beforeRows.every(row=>row?.date===day))invalid()
  const entries=[]
  let i=0
  for(const row of record.entries){
    if(row.date!==day)entries.push(row)
    else if(i<beforeRows.length)entries.push(beforeRows[i++])
  }
  entries.push(...beforeRows.slice(i))
  const next={...record,entries}
  if(!validate(next))invalid() // includes ID collisions with rows on other days
  return next
}

// Streaming text is display-only. A single terminal object and a clean EOF
// are required before the caller can validate any actions against its snapshot.
const stages=['thinking','search','reading']
const incomplete=()=>{throw Error('INCOMPLETE')}
function parseObject(text){
  let value
  try{value=JSON.parse(text)}catch{incomplete()}
  if(!object(value))incomplete()
  return value
}

export async function readChat(response,emit=()=>{}){
  const type=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  const stream=type==='application/x-ndjson'
  if((!stream&&type!=='application/json')||!response.body)incomplete()
  const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true})
  let budget=stream?1048576:262144,visible=0,events=0,buffer='',result=null,ended=false
  function receive(line){
    if(!line.trim())return
    if(result||line.length>262144||++events>16384)incomplete()
    const event=parseObject(line)
    if(event.type==='done'&&exact(event,['type','data'])&&object(event.data)){
      result=event.data
    }else if(event.type==='error'&&typeof event.error==='string'&&event.error.trim()&&
             event.error.length<=512&&(event.check===undefined||typeof event.check==='string')){
      result={error:event.error,check:event.check}
    }else if(event.type==='status'&&exact(event,['type','stage'])&&stages.includes(event.stage)){
      emit(event)
    }else if(['delta','summary'].includes(event.type)&&exact(event,['type','text'])&&typeof event.text==='string'){
      visible+=event.text.length
      if(visible>32768)incomplete()
      emit(event)
    }else incomplete()
  }
  try{
    while(!ended){
      const {value,done}=await reader.read().catch(error=>{
        if(error?.name==='AbortError')throw error
        throw Error('STREAM_LOST')
      })
      ended=done
      if(value&&(budget-=value.byteLength)<0)incomplete()
      try{buffer+=decoder.decode(value,{stream:!ended})}catch{incomplete()}
      if(stream){
        const lines=buffer.split('\n')
        buffer=lines.pop()
        for(const line of lines)receive(line)
      }
      if(buffer.length>262144)incomplete()
    }
    if(stream)receive(buffer)
    else result=parseObject(buffer)
    if(!result||(!response.ok&&!result.error))incomplete()
    return result
  }finally{
    if(!ended)void reader.cancel().catch(()=>{})
    reader.releaseLock()
  }
}
