import {test} from 'node:test'
import assert from 'node:assert/strict'
import {estimateMeal} from './meal.mjs'

const astra = 'gpt-6.3-astra'
const model = slug => ({visibility:'list',slug})
const catalog = [model('gpt-6.2-sol'),model('gpt-6.3-astra-pro'),model(astra),model('gpt-5-mini')]
const ingredient = {name:'煮小豆',grams:100,kcal:125,protein:8,carbs:25,fat:0.6,sat:0.1,fiber:11.8,soluble:0.8}
const json = obj => JSON.stringify(obj)
const meal = json({items:[ingredient]})
const source = {type:'url_citation',url:'https://nutrition.example.org/tables',title:'Food table'}
const search = {type:'web_search_call',status:'completed',action:{type:'search',
  queries:['private query'],sources:[{url:'https://composition.example.org/beans',type:'url'}]}}
const message = (text=meal,annotations=[]) => ({type:'message',role:'assistant',status:'completed',
  phase:'final_answer',content:[{type:'output_text',text,annotations}]})
const done = (output=[search,message()],extra={}) => ({type:'response.completed',
  response:{status:'completed',model:astra,reasoning:{effort:'max'},output,...extra}})
const stream = (...events) => new Response(events.map(e=>'data: '+json(e)+'\r\n\r\n').join(''))
function run({models=catalog,input={text:'boiled beans'},response=()=>stream(done())}={}){
  const calls=[]
  const result=estimateMeal('test-grant',input,async (url,opts)=>{
    if(url==='https://api.openai.com/v1/models')return Response.json({models})
    calls.push({url,body:JSON.parse(opts.body)})
    return response()
  })
  return {calls,result}
}

test('text and photo estimates require standard Astra, max reasoning, and real web search in the same call',async()=>{
  const image='data:image/jpeg;base64,/9j/AN//2Q=='
  for(const input of [{text:'boiled beans'},{image},{image,text:'あずき'}]){
    const {calls,result}=run({input})
    const actual=await result
    assert.equal(calls.length,1)
    const [{url,body}]=calls
    assert.equal(url,'https://api.openai.com/v1/responses')
    assert.equal(body.model,astra)
    assert.deepEqual(body.reasoning,{effort:'max'})
    assert.deepEqual(body.tools,[{type:'web_search'}])
    assert.equal(body.tool_choice,'required')
    assert.deepEqual(body.include,['web_search_call.action.sources'])
    assert.equal(body.store,false)
    assert.equal(body.stream,true)
    assert.equal(body.input.length,1)
    assert.equal(body.input[0].content[0].text,input.text||'Estimate the meal in the photo.')
    if(input.image)assert.deepEqual(body.input[0].content[1],{type:'input_image',image_url:image,detail:'high'})
    assert.match(body.instructions,/soluble dietary fiber specifically/i)
    assert.equal(body.instructions.includes('04002'),input.text==='あずき')
    assert.equal(actual.model,astra)
    assert.equal(actual.reasoning,'max')
    assert.equal(actual.webSearch,true)
    assert.equal(actual.items[0].food.soluble,0.8)
    assert.equal(actual.sources[0].url,search.action.sources[0].url)
    assert.doesNotMatch(json(actual),/private query|test-grant|confidence/)
  }
})

test('never substitutes a different model or a text-only variant for a photo',async()=>{
  for(const entry of [{...model(astra),visibility:'hidden'},model('gpt-6.3-astra-pro'),
      {...model(astra),input_modalities:['text']},model('gpt-6.3-astra-mini')]){
    const {calls,result}=run({models:[model('gpt-5-mini'),entry],input:{image:'data:image/jpeg;base64,/9j/AN//2Q=='}})
    await assert.rejects(result,/MODEL_UNAVAILABLE/)
    assert.equal(calls.length,0)
  }
})
test('SSE commentary, fenced meal and clickable citation metadata stay separate',async()=>{
  const citations=[source,source,{...source,url:'javascript:void(0)'},{...source,url:'http://unsafe.test'},
    {...source,url:'https://u:p@unsafe.test'}, {...source,url:'https://127.0.0.1/'}]
  const answer=message('```json\n'+meal+'\n```\nSource [table](https://made-up.example.org)',citations)
  const commentary={...message('Reading tables'),phase:'commentary'}
  const result=await run({response:()=>stream({type:'response.output_item.done',item:search},
    done([commentary,{type:'reasoning'},answer]))}).result
  assert.equal(result.items[0].food.name,'煮小豆')
  assert.deepEqual(result.sources,[{url:source.url,title:source.title}])
  assert.doesNotMatch(json(result),/made-up|Reading tables|unsafe/)
})
test('a completed search can arrive before the final event and serve a delta-only response',async()=>{
  const {result}=run({response:()=>stream(
    {type:'response.web_search_call.completed'},
    {type:'response.output_text.delta',delta:meal},
    {type:'response.output_text.annotation.added',annotation:source},
    done([]))})
  assert.equal((await result).sources[0].url,source.url)
})
test('missing or failed searches, changed settings and incomplete streams cannot masquerade as success',async()=>{
  for(const [event,reason] of [
    [done([message()]),/SEARCH_UNAVAILABLE/],
    [done([{...search,status:'failed'},message()]),/SEARCH_UNAVAILABLE/],
    [done(undefined,{reasoning:{effort:'high'}}),/MAX_UNAVAILABLE/],
    [done(undefined,{model:'gpt-5-mini'}),/MODEL_UNAVAILABLE/],
    [{type:'response.incomplete'},/INCOMPLETE/],
    [{type:'response.output_text.delta',delta:meal},/INCOMPLETE/]
  ]){
    const {result,calls}=run({response:()=>stream(event)})
    await assert.rejects(result,reason)
    assert.equal(calls.length,1)
  }
})
test('capability denials never cause a silent paid retry or request a new sign-in',async()=>{
  for(const [status,param,reason] of [[400,'reasoning.effort',/MAX_UNAVAILABLE/],
      [403,'tools[0].type',/SEARCH_UNAVAILABLE/],[403,'tool_choice',/SEARCH_UNAVAILABLE/]]){
    const {result,calls}=run({response:()=>Response.json({error:{code:'subscription_sharing_unsupported_capability',param}},{status})})
    await assert.rejects(result,reason)
    assert.equal(calls.length,1)
  }
})
test('invalid totals, extra keys, duplicate keys and injected markup remain rejected',async()=>{
  for(const raw of [meal.replace('0.8','13'),meal.replace('"fat":','"extra":1,"fat":'),
    meal.replace('"fat":','"fat":0,"fat":'),meal.replace('煮小豆','<script>')]){
    const {result}=run({response:()=>stream(done([search,message(raw)]))})
    await assert.rejects(result,/INCOMPLETE/)
  }
})
