import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,randomUUID} from 'node:crypto'
import {chmodSync,mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {defaults} from '../../public/data.js'
import {openDiary} from './diary.mjs'

const jpeg=Buffer.from([255,216,255,224,1,2,3,255,217])
const example={name:'Example porridge',grams:100,kcal:120,protein:7,sat:1,soluble:null,
  carbs:18,fiber:3,fat:3,id:'demo',source:'usda',portion:'half cup',group:'Grains',fdcId:123,mextId:'01234'}
const row=(extra={})=>({id:randomUUID(),date:'2026-02-20',meal:'Breakfast',food:{...example},grams:120,...extra})
const record=(...entries)=>({version:1,goals:{...defaults},entries})
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'zest-synthetic-'))
  const secret=randomBytes(32).toString('hex')
  const files=new Map(),writes=[],deletes=[],handles=[]
  const photos={
    async get(id){if(!files.has(id))throw Error('MISSING');return files.get(id)},
    async put(id,body){writes.push(id);files.set(id,body)},
    async remove(id){deletes.push(id);files.delete(id)}
  }
  function open(extra={}){
    const diary=openDiary({dir,secret,photos,...extra})
    handles.push(diary)
    return diary
  }
  t.after(async()=>{
    for(const d of handles)await d.close()
    rmSync(dir,{recursive:true,force:true})
  })
  return {open,photos,files,writes,deletes,secret,path:join(dir,'diary.sqlite')}
}

test('only confirmed fields survive the encrypted snapshot and restart',async t=>{
  const {open,path,secret}=fixture(t),diary=open()
  assert.deepEqual(diary.read(),{revision:0,record:null})
  const item=row({photoId:randomUUID()})
  const expected=record(item),input=structuredClone(expected)
  input.draft='unused draft'
  input.goals.prompt='unused prompt'
  input.entries[0].photo='data:image/jpeg;base64,AAAA'
  input.entries[0].food.sources=[{url:'https://example.invalid'}]
  assert.deepEqual(diary.save({revision:0,record:input}),{revision:1})
  input.entries[0].food.name='modified request'
  diary.read().record.entries.pop()
  assert.deepEqual(diary.read(),{revision:1,record:expected})
  assert.throws(()=>diary.save({revision:0,record:record()}),{message:'CONFLICT'})
  await diary.close()
  const bytes=readFileSync(path)
  assert.equal(statSync(path).mode&0o777,0o600)
  for(const value of [secret,example.name,item.id,item.photoId])assert.equal(bytes.includes(value),false)
  assert.throws(()=>open({secret:randomBytes(32).toString('hex')}),{message:'STORAGE'})
  const restarted=open()
  assert.deepEqual(restarted.read(),{revision:1,record:expected})
  assert.deepEqual(restarted.save({revision:1,record:record()}),{revision:2})
})

test('invalid records, malformed dates, duplicate entries and invalid photo IDs leave no changes',t=>{
  const diary=fixture(t).open(),entry=row()
  for(const invalid of [null,{},record(null),record(entry,entry),record(row({grams:0})),
    record(row({date:'2026-02-31'})),record(row({photoId:'../foreign'})),record(row({photoId:null})),
    record(row({photoId:'aaaaaaaa-bbbb-1ccc-8ddd-eeeeeeeeeeee'})),record(row({meal:'invalid'})),
    record(row({food:{...example,soluble:Infinity}})),{...record(),goals:{...defaults,sat:0}}]){
    assert.throws(()=>diary.save({revision:0,record:invalid}),{message:'INVALID'})
  }
  assert.throws(()=>diary.save({revision:'0',record:record()}),{message:'INVALID'})
  assert.deepEqual(diary.read(),{revision:0,record:null})
})

test('unsafe permissions and tampered SQLite data fail closed',async t=>{
  const {open,path}=fixture(t)
  assert.throws(()=>open({secret:'bad'}),{message:'STORAGE'})
  const diary=open()
  diary.save({revision:0,record:record(row())})
  await diary.close()
  chmodSync(path,0o644)
  assert.throws(()=>open(),{message:'STORAGE'})
  chmodSync(path,0o600)
  const db=new DatabaseSync(path)
  db.exec('UPDATE diary SET body=zeroblob(length(body))')
  db.close()
  assert.throws(()=>open(),{message:'STORAGE'})
})

test('only referenced JPEG uploads succeed and duplicate submissions cannot replace a photo',async t=>{
  const {open,files,writes}=fixture(t),diary=open(),id=randomUUID(),other=randomUUID()
  await assert.rejects(diary.putPhoto(id,jpeg),{message:'MISSING'})
  await assert.rejects(diary.getPhoto(id),{message:'MISSING'})
  diary.save({revision:0,record:record(row({photoId:id}),row({photoId:other}))})
  await assert.rejects(diary.getPhoto(id),{message:'MISSING'})
  for(const invalid of [null,'text',Buffer.from('not a JPEG'),jpeg.subarray(0,-1),Buffer.alloc(1350001)])
    await assert.rejects(diary.putPhoto(id,invalid),{message:'INVALID'})
  await Promise.all([diary.putPhoto(id,jpeg),diary.putPhoto(id,jpeg)])
  assert.deepEqual(writes,[id])
  assert.equal(files.get(id).length,jpeg.length+28)
  assert.equal(files.get(id).includes(jpeg),false)
  assert.deepEqual(await diary.getPhoto(id),jpeg)
  await assert.rejects(diary.putPhoto(id,Buffer.from([255,216,255,224,7,255,217])),{message:'CONFLICT'})
  files.set(other,files.get(id))
  await assert.rejects(diary.getPhoto(other),{message:'STORAGE'})
  files.get(id)[0]^=1
  await assert.rejects(diary.putPhoto(id,jpeg),{message:'STORAGE'})
  assert.deepEqual(writes,[id])
})

test('deleting the last shared reference retires access and retries failed cleanup on restart',async t=>{
  const {open,photos,files,deletes}=fixture(t),id=randomUUID(),diary=open()
  const first=row({photoId:id}),second=row({photoId:id})
  diary.save({revision:0,record:record(first,second)})
  await diary.putPhoto(id,jpeg)
  diary.save({revision:1,record:record(second)})
  assert.deepEqual(await diary.getPhoto(id),jpeg)
  assert.deepEqual(deletes,[])
  const remove=photos.remove
  photos.remove=async()=>{throw Error('offline')}
  diary.save({revision:2,record:record()})
  await assert.rejects(diary.getPhoto(id),{message:'MISSING'})
  await diary.close()
  assert.equal(files.has(id),true)
  photos.remove=remove
  const restarted=open()
  assert.deepEqual(restarted.read(),{revision:3,record:record()})
  await restarted.close()
  assert.deepEqual(deletes,[id])
  assert.equal(files.has(id),false)
  await open().close()
  assert.deepEqual(deletes,[id])
})

test('a late upload cannot leave an orphan or restore access after deletion',async t=>{
  const {open,photos,deletes,files}=fixture(t),id=randomUUID(),diary=open()
  const started=Promise.withResolvers(),release=Promise.withResolvers()
  const put=photos.put
  photos.put=async(...args)=>{started.resolve();await release.promise;await put(...args)}
  diary.save({revision:0,record:record(row({photoId:id}))})
  const upload=assert.rejects(diary.putPhoto(id,jpeg),{message:'MISSING'})
  await started.promise
  diary.save({revision:1,record:record()})
  release.resolve()
  await upload
  await diary.close()
  assert.deepEqual(deletes,[id])
  assert.equal(files.size,0)
})

test('a bucket read failure cannot authorize an overwrite or leak an upstream error',async t=>{
  const {open,photos,writes}=fixture(t),id=randomUUID(),diary=open()
  diary.save({revision:0,record:record(row({photoId:id}))})
  const get=photos.get
  photos.get=async()=>{throw Error('private simulated upstream detail')}
  await assert.rejects(diary.putPhoto(id,jpeg),{message:'STORAGE'})
  assert.deepEqual(writes,[])
  photos.get=get
  await diary.putPhoto(id,jpeg)
  assert.deepEqual(writes,[id])
})

test('restoring a reference cancels queued deletion but cannot race a deletion already underway',async t=>{
  const {open,photos,deletes}=fixture(t),id=randomUUID(),diary=open()
  const restored=record(row({photoId:id}))
  diary.save({revision:0,record:restored})
  await diary.putPhoto(id,jpeg)
  diary.save({revision:1,record:record()})
  diary.save({revision:2,record:restored})
  assert.deepEqual(await diary.getPhoto(id),jpeg)
  assert.deepEqual(deletes,[])
  const started=Promise.withResolvers(),release=Promise.withResolvers()
  const remove=photos.remove
  photos.remove=async id=>{started.resolve();await release.promise;await remove(id)}
  diary.save({revision:3,record:record()})
  await started.promise
  try{
    assert.throws(()=>diary.save({revision:4,record:restored}),{message:'CONFLICT'})
  }finally{release.resolve()}
  await diary.close()
  assert.deepEqual(deletes,[id])
})
