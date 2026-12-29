import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findEmail, validateFlows, type FlowsFile } from '../src/flows.ts';
import { emailsCsv } from '../src/pages.ts';
import { commentHook, makeBot, messageHook, START } from './helpers.ts';

const FLOWS: FlowsFile = { flows: [{ id: 'skill', triggers: { commentKeywords: ['skill'], dmKeywords: ['skill'], match: 'word' }, start: 'opener', publicReplies: ['Check your DM'],
  steps: { opener: { text: 'Send your email', collectEmail: { next: 'deliver' } }, deliver: { text: 'Here you go', buttons: [{ title: 'Get the skill', url: 'https://example.com/s' }] } } }] };
const sends = (b: ReturnType<typeof makeBot>) => b.db.all<{ kind: string; step_id: string | null }>('select kind, step_id from sends order by id').filter((s) => s.kind !== 'public_reply').map((s) => `${s.kind}:${s.step_id}`);
const at = (b: ReturnType<typeof makeBot>, mins: number) => (b.clock.t = START + mins * 60_000);

test('the link is only sent after an email; it is saved, and not asked for twice', async () => {
  assert.deepEqual(validateFlows(FLOWS), []);
  const b = makeBot({ flows: FLOWS });
  b.engine.handleWebhook(commentHook({ id: 'c1', text: 'SKILL', fromId: 'p1', username: 'ada' }));
  await b.drain();
  assert.deepEqual(sends(b), ['private_reply:opener']);
  b.engine.handleWebhook(messageHook({ senderId: 'p1', mid: 'm1', text: 'ok how?', time: at(b, 1) }));
  await b.drain();
  assert.deepEqual(sends(b).slice(1), ['dm:null'], 'one reminder');
  b.engine.handleWebhook(messageHook({ senderId: 'p1', mid: 'm2', text: 'what is this', time: at(b, 2) }));
  assert.equal(await b.drain(), 0, 'reminded once only');
  // The address contains the keyword on purpose: it must count as an email, not start the flow again.
  b.engine.handleWebhook(messageHook({ senderId: 'p1', mid: 'm3', text: 'Sure, Skill.Ada @gmail.com.', time: at(b, 3) }));
  await b.drain();
  assert.deepEqual(sends(b).slice(2), ['dm:deliver']);
  assert.equal(b.db.listEmails()[0]?.email, 'skill.ada@gmail.com');
  assert.equal(b.db.listEmails()[0]?.username, 'ada');
  b.engine.handleWebhook(messageHook({ senderId: 'p1', mid: 'm4', text: 'other@gmail.com', time: at(b, 4) }));
  assert.equal(await b.drain(), 0);
  b.clock.t = START + 2 * 86_400_000;
  b.engine.handleWebhook(commentHook({ id: 'c2', text: 'skill', fromId: 'p1', username: 'ada', time: b.clock.t }));
  await b.drain();
  assert.equal(sends(b).at(-1), 'private_reply:deliver', 'known email: link straight away');
});

test('DM keyword, STOP and HUMAN still work, and deleting by email removes the address', async () => {
  const b = makeBot({ flows: FLOWS });
  b.engine.handleWebhook(messageHook({ senderId: 'p1', mid: 'a1', text: 'skill' }));
  await b.drain();
  assert.deepEqual(sends(b), ['dm:opener']);
  b.engine.handleWebhook(messageHook({ senderId: 'p1', mid: 'a2', text: 'ada@gmail.com' }));
  await b.drain();
  assert.deepEqual(sends(b), ['dm:opener', 'dm:deliver']);
  assert.equal(b.db.deletePerson('ADA@gmail.com'), 1);
  assert.equal(b.db.listEmails().length, 0);
  assert.ok(!JSON.stringify(b.db.all('select * from events')).includes('ada@'));
  for (const [who, word] of [['p2', 'stop'], ['p3', 'human']] as const) {
    b.engine.handleWebhook(messageHook({ senderId: who, mid: who + '1', text: 'skill' }));
    b.engine.handleWebhook(messageHook({ senderId: who, mid: who + '2', text: word }));
    b.engine.handleWebhook(messageHook({ senderId: who, mid: who + '3', text: 'x@y.com' }));
  }
  assert.equal(b.db.listEmails().length, 0);
});

test('email detection, validation and spreadsheet safety', () => {
  assert.equal(findEmail('my mail is A.b+c@mail.yahoo.co.uk thanks'), 'a.b+c@mail.yahoo.co.uk');
  for (const t of ['no', '@kash', 'me@gmail', 'a@b']) assert.equal(findEmail(t), undefined, t);
  const bad = structuredClone(FLOWS);
  bad.flows[0]!.steps.opener!.collectEmail!.next = 'nope';
  assert.match(validateFlows(bad).join(), /collectEmail/);
  const csv = emailsCsv([{ email: 'a@b.com', username: 'x', name: '=1+1 "hi"', flow_id: 'f', created_at: 0 }]);
  assert.match(csv, /"'=1\+1 ""hi"""/);
});
