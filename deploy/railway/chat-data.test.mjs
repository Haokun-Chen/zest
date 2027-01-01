import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {defaults,totals} from '../../public/data.js'
import {foods} from '../../public/foods.js'
import {applyChanges,contextEntries,planChanges,readChat,sameDay,undoChanges,validateActions,validateContext} from '../../public/chat-data.js'

const day='2026-12-31'
const meal='Breakfast'
const food={name:'红豆沙',grams:100,kcal:86,protein:3,sat:0.04,soluble:null,fiber:2.6,carbs:18.4,fat:0.2}
const row=(extra={})=>({id:randomUUID(),date:day,meal,grams:250,food:{...food,source:'usda',fdcId:123},...extra})
const diary=(...entries)=>({version:1,goals:{...defaults},entries})
const entries=[{...food,meal}]
const context={day,today:'2027-01-01',meal,entries,history:[]}
const add={op:'add',meal,food}
const remove={op:'delete',ref:0}
const unlink={op:'removePhoto',ref:0}
const patch=(changes,ref=0)=>({op:'update',ref,changes})

test('wire entries expose portion totals and only photo presence, never IDs or photo data',()=>{
  const item=row({photoId:randomUUID(),note:'private'})
  assert.deepEqual(contextEntries([item]),[
    {name:'红豆沙',grams:250,meal,kcal:215,protein:7.5,sat:0.1,soluble:null,fiber:6.5,carbs:46,fat:0.5,hasPhoto:true}
  ])
  for(const food of foods){
    const wire=contextEntries([row({food,grams:food.grams})])
    assert.equal(validateContext({...context,entries:wire}),true,food.name)
    assert.equal(validateActions([patch({meal:'Lunch'})],wire),true,food.name)
  }
})

test('valid context is date scoped, bounded and excludes extra metadata or control roles',()=>{
  const message={role:'user',text:'a'.repeat(2000)}
  assert.ok(validateContext(context))
  assert.ok(validateContext({...context,entries:[{...entries[0],hasPhoto:true}]}))
  assert.ok(validateContext({...context,goals:{...defaults}}))
  assert.equal(validateContext({...context,goals:{...defaults,note:'private'}}),false)
  assert.equal(validateContext({...context,goals:{...defaults,sat:null}}),false)
  assert.ok(validateContext({...context,history:Array(12).fill(message)}))
  assert.ok(validateContext({day,today:day,meal,entries,history:[]}))
  assert.ok(validateContext({...context,history:[{role:'assistant',text:'Which one?'}]}))
  assert.ok(validateContext({...context,entries:Array(100).fill(entries[0])}))
  for(const change of [
    {day:'2026-02-29'},{day:'2027-01-02'},{today:'2027-01-1'},{meal:'Brunch'},
    {user:'private'},{entries:[{...entries[0],photoId:randomUUID()}]},{entries:Array(101).fill(entries[0])},
    {entries:[{...entries[0],hasPhoto:false}]},{entries:[{...entries[0],hasPhoto:'yes'}]},
    {entries:[{...entries[0],kcal:NaN}]},{entries:[{...entries[0],grams:0}]},{entries:[null]},
    {history:Array(13).fill(message)},{history:[{...message,role:'system'}]},
    {history:[{...message,text:message.text+'!'}]},{history:[{...message,text:'  '}]},
    {history:[{...message,image:'private'}]},{pending:[patch({soluble:1})]},{pending:null}
  ])assert.equal(validateContext({...context,...change}),false)
  assert.equal(validateContext(null),false)
})

test('reject invalid operations as a batch before making any changes',()=>{
  const target=row({grams:100}),record=diary(target),before=structuredClone(record)
  assert.ok(validateActions([],entries))
  assert.ok(validateActions(Array(30).fill(add),entries))
  for(const actions of [
    null,{},[null],Array(31).fill(add),[{op:'reset'}],[{...add,ref:0}],[{...add,food:{...food,id:'ID'}}],
    [{...remove,ref:-1}],[{...remove,ref:'0'}],[{...remove,ref:0.5}],[{...remove,ref:1}],
    [{...remove,id:target.id}],[remove,remove],[patch({meal:'Lunch'}),remove],
    [patch({})],[patch({date:day})],[patch({id:'other'})],[patch({photoId:randomUUID()})],
    [unlink],[patch({hasPhoto:true})],[{...add,food:{...food,hasPhoto:true}}],
    [patch({grams:0})],[patch({grams:'10'})],[patch({protein:Infinity})],[patch({name:' '})],
    [patch({name:'<script>'})],[patch({name:'ab\u202ecc'})],[patch({meal:'Morning'})],
    [patch({kcal:99999})],[patch({protein:99})],[patch({kcal:null})],[patch({sat:5})],
    [patch({soluble:3})],[patch({fiber:21})],[patch({soluble:-1})],[add,patch({fat:-1})]
  ]){
    assert.equal(validateActions(actions,entries),false)
    assert.throws(()=>applyChanges(record,day,[target],actions),/INVALID/)
    assert.deepEqual(record,before)
  }
})

test('a mixed batch maps original references, preserves existing IDs and uses one photo for additions',()=>{
  const existing=row({photoId:randomUUID()}),deleted=row(),untouched=row(),other=row({date:'2026-12-30'})
  const record=diary(deleted,other,existing,untouched),before=structuredClone(record)
  const rows=structuredClone([deleted,existing,untouched]),photoId=randomUUID()
  const actions=[add,remove,patch({grams:150,soluble:1.1,meal:'Dinner'},1),{...add,meal:'Lunch'}]
  const plan=planChanges(rows,actions)
  assert.deepEqual(plan[0],{op:'add',before:null,after:entries[0]})
  assert.deepEqual(plan[1],{op:'delete',before:contextEntries([deleted])[0],after:null})
  assert.deepEqual(plan[2].after,{
    name:food.name,meal:'Dinner',grams:150,kcal:129,protein:4.5,sat:0.06,soluble:1.1,fiber:3.9,carbs:27.6,fat:0.3,hasPhoto:true
  })
  const next=applyChanges(record,day,rows,actions,photoId)
  assert.deepEqual(record,before)
  assert.deepEqual(next.entries.slice(0,3).map(e=>e.id),[other.id,existing.id,untouched.id])
  assert.deepEqual(next.entries[0],other)
  assert.deepEqual(next.entries[2],untouched)
  assert.equal(next.entries[1].photoId,existing.photoId)
  assert.equal(Object.hasOwn(next.entries[1].food,'hasPhoto'),false)
  assert.equal(next.entries[1].food.source,'chatgpt')
  assert.equal(next.entries[1].food.fdcId,undefined)
  assert.deepEqual(contextEntries([next.entries[1]])[0],plan[2].after)
  for(const item of next.entries.slice(3)){
    assert.equal(item.photoId,photoId)
    assert.equal(item.date,day)
    assert.equal(item.food.source,'chatgpt')
  }
  assert.notEqual(next.entries[3].id,next.entries[4].id)
  assert.deepEqual(contextEntries(next.entries.slice(3)),[plan[0].after,plan[3].after].map(e=>({...e,hasPhoto:true})))
})

test('removePhoto unlinks just the selected reference, preserving identity, nutrition and other photo links',()=>{
  const photoId=randomUUID(),original=row(),first={...original,photoId},second=row({photoId})
  const other=row({date:'2026-12-30',photoId}),rows=[first,second],record=diary(other,...rows)
  const selected=contextEntries(rows)
  assert.ok(validateActions([unlink],selected))
  assert.deepEqual(planChanges(rows,[unlink]),[{op:'removePhoto',before:selected[0],after:contextEntries([original])[0]}])
  const next=applyChanges(record,day,rows,[unlink])
  assert.deepEqual(next.entries,[other,original,second])
  assert.equal(Object.hasOwn(next.entries[1],'photoId'),false)
  assert.equal(record.entries[1].photoId,photoId)
  assert.deepEqual(undoChanges(next,day,[original,second],rows),record)
  const both=applyChanges(record,day,rows,[unlink,{...unlink,ref:1}])
  assert.equal(both.entries[0].photoId,photoId)
  assert.deepEqual(both.entries.slice(1).map(e=>e.photoId),[undefined,undefined])
  const stale=diary(other,{...first,photoId:randomUUID()},second)
  assert.throws(()=>applyChanges(stale,day,rows,[unlink]),/STALE/)
})

test('removePhoto rejects extra data, invalid references and conflicting changes in the same batch',()=>{
  const target=row({photoId:randomUUID()}),rows=[target,row()],wire=contextEntries(rows)
  for(const actions of [
    [add,{...unlink,ref:1}],[{...unlink,ref:2}],[{...unlink,ref:'0'}],[{...unlink,photoId:target.photoId}],
    [{...unlink,changes:{}}],[unlink,unlink],[remove,unlink],[unlink,patch({grams:80})],
    [patch({hasPhoto:false})],[patch({photoId:null})]
  ]){
    assert.equal(validateActions(actions,wire),false)
    assert.throws(()=>applyChanges(diary(...rows),day,rows,actions),/INVALID/)
  }
})

test('portion-only and meal-only corrections preserve catalog facts and sparse edits preserve unknowns',()=>{
  const first=row(),second=row(),third=row()
  const record=diary(first,second,third)
  const next=applyChanges(record,day,record.entries,[
    patch({grams:50}),patch({meal:'Snacks'},1),patch({name:'Bean dessert',kcal:218},2)
  ])
  assert.deepEqual(next.entries[0].food,first.food)
  assert.equal(totals([next.entries[0]]).kcal,43)
  assert.deepEqual(next.entries[1].food,second.food)
  assert.equal(next.entries[1].meal,'Snacks')
  assert.equal(next.entries[2].food.kcal,218)
  assert.equal(next.entries[2].food.protein,7.5)
  assert.equal(next.entries[2].food.soluble,null)
  assert.equal(next.entries[2].food.name,'Bean dessert')
})

test('reject stale selections, including replaced IDs or photos, while keeping unrelated edits',()=>{
  const item=row(),second=row(),other=row({date:'2026-12-30'})
  const rows=[item,second]
  for(const current of [[item],[item,second,row()],[second,item],[row(),second],
    [{...item,grams:120},second],[{...item,photoId:randomUUID()},second]]){
    assert.throws(()=>applyChanges(diary(...current),day,rows,[remove]),/STALE/)
  }
  const reordered={meal:item.meal,food:item.food,grams:item.grams,date:item.date,id:item.id}
  const record=diary(other,reordered,second)
  record.goals.protein=185
  assert.throws(()=>applyChanges(record,day,rows,[add],'bad photo ID'),/INVALID/)
  const next=applyChanges(record,day,rows,[remove])
  assert.equal(next.goals.protein,185)
  assert.deepEqual(next.entries,[other,second])
})

test('undo is atomic and confined to the day, including empty days and later edits elsewhere',()=>{
  const before=[row({photoId:randomUUID()}),row()]
  const old=diary(...before)
  for(const actions of [[remove,{op:'delete',ref:1}],[remove,patch({grams:75},1),add],[add,add]]){
    const current=applyChanges(old,day,before,actions)
    const after=structuredClone(current.entries)
    const other=row({date:'2026-12-30'})
    current.entries.push(other)
    current.goals.protein=130
    assert.equal(sameDay(current,day,after),true)
    const reverted=undoChanges(current,day,after,before)
    assert.equal(sameDay(reverted,day,before),true)
    assert.equal(reverted.goals.protein,130)
    assert.deepEqual(reverted.entries.filter(r=>r.date!==day),[other])
    assert.equal(sameDay(current,day,after),true)
    current.entries.push(row())
    assert.equal(sameDay(current,day,after),false)
    assert.throws(()=>undoChanges(current,day,after,before),/STALE/)
  }
  const added=applyChanges(diary(),day,[],[add])
  assert.deepEqual(undoChanges(added,day,added.entries,[]),diary())
})

test('undo refuses cross-day injection, duplicate IDs, invalid restorations or changed entries',()=>{
  const other=row({date:'2026-12-30'}),item=row()
  const current=diary(other)
  for(const before of [[other],[item,item],[{...item,id:other.id}],[{...item,grams:-1}]]){
    assert.throws(()=>undoChanges(current,day,[],before),/INVALID/)
    assert.deepEqual(current.entries,[other])
  }
  const changed=diary({...item,meal:'Dinner'})
  assert.throws(()=>undoChanges(changed,day,[item],[]),/STALE/)
})

const headers={'Content-Type':'application/x-ndjson; charset=utf-8'}
const data={reply:'红豆沙 🍵',actions:[add]}
const terminal={type:'done',data}
const line=event=>JSON.stringify(event)+'\r\n'
test('chat accepts plain JSON success and structured API errors',async()=>{
  assert.deepEqual(await readChat(Response.json(data)),data)
  assert.deepEqual(await readChat(Response.json({error:'Unavailable'},{status:403})),{error:'Unavailable'})
  await assert.rejects(readChat(Response.json(data,{status:500})))
  await assert.rejects(readChat(new Response('unavailable')))
})

test('streaming progress decodes UTF-8 and CRLF split at every byte, terminal data is returned only once',async()=>{
  const events=[
    ...['thinking','search','reading'].map(stage=>({type:'status',stage})),
    {type:'summary',text:'正在查找\n🔍'},{type:'delta',text:data.reply}
  ]
  const bytes=new TextEncoder().encode(events.map(line).join('')+JSON.stringify(terminal))
  const chunks=new ReadableStream({start(c){
    for(const byte of bytes)c.enqueue(Uint8Array.of(byte))
    c.close()
  }})
  const progress=[]
  const result=await readChat(new Response(chunks,{headers}),event=>progress.push(event))
  assert.deepEqual(progress,events)
  assert.deepEqual(result,data)
  const failure={type:'error',check:'01A2BCDF',error:'Unable to finish.'}
  assert.deepEqual(await readChat(new Response(line(failure),{headers})),
    {check:failure.check,error:failure.error})
})

test('a partial stream, malformed event, oversized reply or trailing events never commits changes',async()=>{
  const end=line(terminal),delta=line({type:'delta',text:'sample'})
  for(const body of [
    ...['model','checking','diary','writing','saving','photos'].map(stage=>line({type:'status',stage})+end),
    '',delta,delta+end.slice(0,-4),delta+end+end,end+delta,end+'oops',
    line({type:'status',stage:'invalid'})+end,line({type:'tool',actions:[add]})+end,
    line({type:'delta',text:'sample',actions:[add]})+end,line({type:'done',data:null}),
    line({type:'summary',text:'X'.repeat(32769)})+end,' '.repeat(1048577),
    new Uint8Array([0xe2,0x82])
  ])await assert.rejects(readChat(new Response(body,{headers})))
  await assert.rejects(readChat(Response.json({...data,reply:'x'.repeat(262144)})))
})

test('an interrupted connection after a done event still fails closed',async()=>{
  let pulls=0
  const chunks=new ReadableStream({pull(c){
    if(pulls++===0)c.enqueue(new TextEncoder().encode(line(terminal)))
    else c.error(new DOMException('Cancelled','AbortError'))
  }})
  await assert.rejects(readChat(new Response(chunks,{headers})),{name:'AbortError'})
})

test('a dropped connection is distinct from a truncated reply and idle heartbeats never appear in chat',async()=>{
  const lost=new ReadableStream({start(c){c.error(new TypeError('Load failed'))}})
  await assert.rejects(readChat(new Response(lost,{headers})),/STREAM_LOST/)
  for(const body of ['\n\n',line({type:'delta',text:'Partial'})+'\n',new Uint8Array([0xe2,0x82])]){
    await assert.rejects(readChat(new Response(body,{headers})),/INCOMPLETE/)
  }
  const seen=[]
  const result=await readChat(new Response('\n\n'+line(terminal)+'\n',{headers}),event=>seen.push(event))
  assert.deepEqual(result,data)
  assert.deepEqual(seen,[])
})

import {markdown} from '../../public/markdown.js'
test('chat formats Markdown and tables without activating HTML, links or media from model output',()=>{
  const out=markdown('**Protein**\n\n- Oats\n- Milk\n\n|Food|g|\n|---|---:|\n|Oats|12|')
  assert.match(out,/<strong>Protein<\/strong>/)
  assert.match(out,/<li>Milk<\/li>/)
  assert.match(out,/<table>/)
  assert.match(out,/<td[^>]*>12<\/td>/)
  const untrusted=markdown('<img src="https://example.org/pixel" onerror="bad()"> [x](https://example.org/) ![alt](https://example.org/) <script>bad()</script>')
  assert.doesNotMatch(untrusted,/<(?:a |img|script|iframe)/)
  assert.match(untrusted,/&lt;script&gt;/)
})
