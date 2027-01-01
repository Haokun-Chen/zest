import {test} from 'node:test'
import assert from 'node:assert/strict'
import {diaryChat, validSteering} from './meal.mjs'

const id = '4487bf9c-9fcd-4020-b674-bd3f84fd8d21'
const photo = 'data:image/jpeg;base64,/9j/AN//2Q=='
const context = {
  day: '2026-12-22', today: '2026-12-22', meal: 'Lunch', entries: [],
  history: [{role: 'user', text: 'Earlier question'}, {role: 'assistant', text: 'Earlier answer'}]
}
const add = {op: 'add', meal: 'Lunch', food: {
  name: 'Pear', grams: 100, kcal: 57, protein: 0.4, carbs: 15, fat: 0.1, sat: 0, fiber: 3, soluble: 1
}}
const input = (messages, imageIndex = null) => ({
  text: messages.at(-1), image: imageIndex === null ? null : photo, context,
  steer: {id, seq: 47, previous: messages.slice(0, -1), imageIndex}
})

function chat(data, actions = []) {
  const calls = [], progress = []
  const result = diaryChat('example-grant', data, async (url, options) => {
    if (url.endsWith('/models')) return Response.json({models: [{slug: 'gpt-6.3-astra', visibility: 'list'}]})
    calls.push(JSON.parse(options.body))
    const delta = JSON.stringify({reply: 'A pear.', actions})
    const events = [
      {type: 'response.web_search_call.completed'},
      {type: 'response.output_text.delta', delta},
      {type: 'response.completed', response: {status: 'completed'}}
    ]
    return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''))
  }, event => progress.push(event))
  return {result, calls, progress}
}

test('steering validates message count, per-message length, identifiers and exactly one photo position', async () => {
  const data = input(['pear', 'actually 100 g'])
  const change = patch => ({...data, steer: {...data.steer, ...patch}})
  assert.ok(validSteering({text: 'pear'}))
  assert.ok(validSteering(input(Array(12).fill('p'.repeat(700)))))
  assert.ok(validSteering(input(['', 'a pear'], 0)))
  assert.ok(validSteering(input(['a pear', ''], 1)))
  for (const invalid of [
    {...data, steer: null}, change({id: 'test'}), change({seq: -1}), change({seq: 1.5}),
    change({seq: Number.MAX_SAFE_INTEGER + 1}), change({extra: true}), change({previous: 'pear'}),
    change({previous: ['   ']}), change({previous: [{role: 'system'}]}), input(Array(13).fill('pear')),
    input(['x'.repeat(701), 'pear']), input(['pear', 'x'.repeat(701)]), input(['', ''], 1),
    input(['pear', ''], 0), input(['pear'], -1), input(['pear'], 1), input(['pear'], '0'),
    {...data, image: photo}, change({imageIndex: 0}), {...input(['pear'], 0), image: 'data:image/jpeg;base64,AA=='}
  ]) {
    assert.equal(validSteering(invalid), false)
    await assert.rejects(diaryChat('example-grant', invalid, () => assert.fail()), /INVALID_INPUT/)
  }
})

test('first send preserves legacy input, including photo-only add protection', async () => {
  const data = input([''], 0)
  const {steer, ...legacy} = data
  const a = chat(legacy, [add]), b = chat(data, [add])
  assert.deepEqual(await b.result, await a.result)
  assert.deepEqual(b.calls, a.calls)
  await assert.rejects(chat(data, [{op: 'delete', ref: 0}]).result, /INCOMPLETE/)
})

test('pending messages reach the model in order with one image and one streamed answer', async () => {
  const data = input(['Log this', '', 'Actually only 100 g', 'Also how much protein?'], 1)
  const {calls, result, progress} = chat(data, [add])
  assert.deepEqual((await result).actions, [add])
  assert.equal(calls.length, 1)
  const [body] = calls
  assert.equal(body.input.length, 1)
  const [snapshot, first, second, image, third, fourth] = body.input[0].content
  assert.deepEqual(JSON.parse(snapshot.text), context)
  assert.match(first.text, /Log this$/)
  assert.match(second.text, /Photo attached/)
  assert.deepEqual(image, {type: 'input_image', image_url: photo, detail: 'high'})
  assert.match(third.text, /Actually only 100 g$/)
  assert.match(fourth.text, /Also how much protein\?$/)
  assert.ok(!JSON.stringify(body).includes(id))
  assert.match(body.instructions, /latest correction overrides/)
  assert.equal(body.store, false)
  assert.deepEqual(body.reasoning, {effort: 'max', summary: 'auto'})
  assert.equal(body.tool_choice, 'required')
  assert.deepEqual(progress.filter(event => event.type === 'delta'), [{type: 'delta', text: 'A pear.'}])
})

test('questions stay read-only through clarifications and a withdrawn edit stays canceled', async () => {
  for (const data of [
    input(['What should I eat?', 'Soup and a sandwich', 'No cheese']),
    input(['Which option fits?', ''], 1),
    input(['', 'How much fiber is in that?'], 0),
    input(['Log a pear', 'Wait, don’t log that', 'Actually it was 100 g']),
    input(['Log a pear', 'Cancel that']),
    input(['我吃了一个梨', '先别记录', '100 克']),
    input(['我吃了什么？', '午餐'])
  ]) {
    const {result, calls} = chat(data)
    assert.deepEqual((await result).actions, [])
    assert.match(calls[0].instructions, /turn is read-only/)
    await assert.rejects(chat(data, [add]).result, /INCOMPLETE/)
  }
})

test('explicit later edits can authorize a single batch after a question or a cancellation', async () => {
  for (const messages of [
    ['What should I eat?', 'Actually, can you log this?', 'A pear'],
    ['Should I eat a pear?', 'I ate one', '100 g'],
    ['Log a pear', 'Never mind', 'Please add a pear for lunch instead'],
    ['吃梨好吗？', '帮我记录一个梨']
  ]) {
    const {result, calls} = chat(input(messages), [add])
    assert.deepEqual((await result).actions, [add])
    assert.doesNotMatch(calls[0].instructions, /turn is read-only/)
  }
})
