import assert from 'node:assert/strict'
import test from 'node:test'
import { makeModel } from '../src/model.js'

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const message = (text, stop_reason = 'end_turn') => ({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-6', stop_reason, content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 5 } })

function model(answer) {
  const calls = [], saved = []
  const ai = { gateway: (id) => ({ run: async (request) => { calls.push({ id, ...request }); return answer() } }) }
  const made = makeModel({ config: { model: 'claude-opus-5-6', gateway: 'ours' }, db: { run: async (_, ...values) => saved.push(values) }, now: () => 'now', ai })
  return { made, calls, saved }
}
const facts = { site: 's', name: 'S', problem: 'Terms', reason: 'r', wording: [], page: null, documents: [], advice: 'a', notes: [{ who: 'you', text: 'Why?' }] }

test('the model is asked through the gateway, without a key', async () => {
  const { made, calls, saved } = model(() => reply(message('{"answer":"Because.","quotes":[]}')))
  assert.deepEqual(await made.answer(facts), { answer: 'Because.', quotes: [] })
  const [{ id, provider, endpoint, headers, query }] = calls
  assert.deepEqual([id, provider, endpoint, query.model, query.fallbacks], ['ours', 'anthropic', 'v1/messages', 'claude-opus-5-6', 'default'])
  assert.deepEqual(Object.keys(headers).sort(), ['anthropic-beta', 'anthropic-version', 'content-type'])
  assert.equal(saved[0][4], 1)
})

test('a refusal by the gateway is an error, and the call is still counted', async () => {
  const { made, saved } = model(() => reply({ error: { message: 'no credits' } }, 402))
  await assert.rejects(made.answer(facts), /402/)
  assert.equal(saved[0][4], 0)
})

test('without the gateway there is no model', () => assert.equal(makeModel({ config: {} }), null))
