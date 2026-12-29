import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEEP_MS } from '../src/db.ts';
import { commentHook, makeBot, messageHook, START } from './helpers.ts';

const DAY = 86_400_000;
const count = (b: ReturnType<typeof makeBot>, t: string) => b.db.get<{ n: number }>(`select count(*) n from ${t}`)!.n;
const dump = (b: ReturnType<typeof makeBot>) => ['events', 'contacts', 'triggers', 'jobs', 'sends'].map((t) => JSON.stringify(b.db.all(`select * from ${t}`))).join('\n');

test('data is deleted after 12 months and not before; old comments are not answered again', async () => {
  const b = makeBot();
  b.db.setKv('poll_since', String(START - DAY), START);
  b.engine.handleWebhook(commentHook({ id: 'c1', text: 'guide', fromId: 'p1', username: 'ada' }));
  b.engine.handleWebhook(messageHook({ senderId: 'p1', mid: 'm1', text: 'hello' }));
  await b.drain();
  b.engine.handleWebhook(messageHook({ senderId: 'p2', mid: 'm2', text: 'stop' }));
  await b.drain();

  const before = dump(b);
  b.clock.t = START + KEEP_MS - DAY;
  assert.equal(b.db.purgeOld(b.clock.t), true);
  assert.equal(dump(b), before);
  assert.equal(b.db.purgeOld(b.clock.t + 1000), false, 'once a day');

  b.clock.t = START + KEEP_MS + 2 * DAY;
  b.engine.handleWebhook(commentHook({ id: 'c9', text: 'guide', fromId: 'p9', username: 'new', time: b.clock.t }));
  assert.equal(b.db.purgeOld(b.clock.t), true);
  assert.equal(count(b, 'events'), 1);
  assert.equal(count(b, 'sends'), 0);
  assert.equal(count(b, 'jobs'), 2); // the new comment's DM and public reply still wait
  assert.equal(count(b, 'triggers'), 1);
  assert.equal(b.db.getContact('p1'), undefined);
  assert.equal(b.db.getContact('p2')?.opted_out, 1);
  assert.ok(Number(b.db.getKv('poll_since')) > START, 'poll ignores the forgotten comment');
});

test('deleting a person removes them only, and their old comment is not answered again', async () => {
  for (const who of ['@Ada', 'p1', 'c1']) {
    const b = makeBot();
    b.engine.handleWebhook(commentHook({ id: 'c1', text: 'guide SECRET', fromId: 'p1', username: 'ada' }));
    b.engine.handleWebhook(commentHook({ id: 'c2', text: 'guide', fromId: 'p2', username: 'bola' }));
    await b.drain();
    b.engine.handleWebhook(messageHook({ senderId: 'p1', mid: 'm1', postback: 'flow:guide:deliver' }));
    b.engine.handleWebhook(messageHook({ senderId: 'p2', mid: 'm2', postback: 'flow:guide:deliver' }));
    await b.drain(); // leaves a follow-up waiting for each
    assert.equal(b.db.deletePerson(who), 1);
    const after = dump(b);
    for (const s of ['"p1"', 'ada', 'SECRET', '\\"p1\\"']) assert.ok(!after.includes(s), `${who}: ${s} is gone`);
    assert.ok(b.db.getContact('p2') && after.includes('bola'));
    assert.equal(b.db.all(`select 1 from jobs where status = 'pending'`).length, 1);
    b.engine.handleComment({ id: 'c1', text: 'guide', fromId: 'p1', createdAt: START, source: 'poll' });
    assert.equal(b.db.all(`select 1 from jobs where status = 'pending'`).length, 1);
  }
});

test('a non-matching commenter can be deleted; STOP is remembered; unknown and empty names delete nothing', async () => {
  const b = makeBot();
  b.engine.handleWebhook(commentHook({ id: 'c1', text: 'nice', fromId: 'p1', username: 'ada' }));
  const before = dump(b);
  assert.equal(b.db.deletePerson('nobody'), 0);
  assert.equal(b.db.deletePerson(' @ '), 0);
  assert.equal(b.db.deletePerson("' or 1=1 --"), 0);
  assert.equal(dump(b), before);
  assert.equal(b.db.deletePerson('ada'), 1);
  assert.ok(!dump(b).includes('nice'));
  b.engine.handleWebhook(messageHook({ senderId: 'p3', mid: 'm3', text: 'stop' }));
  assert.equal(b.db.deletePerson('p3'), 1);
  assert.equal(b.db.getContact('p3')?.opted_out, 1);
});
