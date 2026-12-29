import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FlowSet, validateFlows, type Flow, type FlowsFile } from '../src/flows.ts';
import { commentHook, makeBot, messageHook } from './helpers.ts';

const flow = (id: string, mediaIds?: string[]): Flow => ({ id, triggers: { commentKeywords: ['skill'], dmKeywords: ['skill'], match: 'word', mediaIds }, start: 'opener',
  steps: { opener: { text: `ask ${id}`, collectEmail: { next: 'deliver' } }, deliver: { text: `link ${id}`, buttons: [{ title: 'Open', url: `https://example.com/${id}` }] } } });
const file: FlowsFile = { flows: [flow('all'), flow('a', ['m1']), flow('b', ['m2', 'm3'])] };

test('same keyword, different posts: each post sends its own message, others get the general one', () => {
  for (const f of [file, { flows: [...file.flows].reverse() }]) {
    assert.deepEqual(validateFlows(f), []);
    const s = new FlowSet(f);
    assert.deepEqual(['m1', 'm2', 'm3', 'm9', undefined].map((m) => s.matchComment('Skill!', m)?.id), ['a', 'b', 'b', 'all', 'all']);
    assert.equal(s.matchDm('skill')?.id, 'all');
  }
  assert.equal(new FlowSet({ flows: [flow('a', ['m1'])] }).matchComment('skill', 'm9'), undefined);
  assert.match(validateFlows({ flows: [flow('a', ['m1']), flow('b', ['m1'])] }).join(), /same post/);
  assert.match(validateFlows({ flows: [flow('a'), flow('b')] }).join(), /used by both/);
});

test('one email answers every video the person is waiting for', async () => {
  const b = makeBot({ flows: file });
  b.engine.handleWebhook(commentHook({ id: 'c1', text: 'skill', fromId: 'p1', mediaId: 'm1' }));
  b.engine.handleWebhook(commentHook({ id: 'c2', text: 'skill', fromId: 'p1', mediaId: 'm2' }));
  await b.drain();
  b.engine.handleWebhook(messageHook({ senderId: 'p1', mid: 'm1', text: 'ada@gmail.com' }));
  await b.drain();
  const sent = b.db.all<{ flow_id: string; step_id: string }>("select flow_id, step_id from sends where kind = 'dm' order by flow_id").map((s) => `${s.flow_id}:${s.step_id}`);
  assert.deepEqual(sent, ['a:deliver', 'b:deliver']);
  assert.equal(b.db.listEmails().length, 1);
});
