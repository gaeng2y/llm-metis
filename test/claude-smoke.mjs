import assert from 'node:assert/strict';
import { join } from 'node:path';
import { file, fileContents, json, smoke, sse } from './smoke-fixture.mjs';

const model = 'claude-sonnet-4-6';
const tool = 'Read';
const callId = 'toolu_fixture_read';
const firstReply = 'Fixture read complete';
const summary = 'Fixture session summary after reading the file';
const resumedReply = 'Compacted fixture continued';
const initialPrompt = 'Read the fixture file';
const resumePrompt = 'Continue the compacted fixture session';

function respond(res, body, step, dir) {
  assert.equal(body.model, model);
  assert.ok(step < 4, 'unexpected Messages request');
  const read = step === 0;
  const toolInput = { file_path: join(dir, file) };
  const text = [null, firstReply, `<summary>${summary}</summary>`, resumedReply][step];
  const content = read ? { type: 'tool_use', id: callId, name: tool, input: {} } : { type: 'text', text: '' };
  const delta = read ? { type: 'input_json_delta', partial_json: JSON.stringify(toolInput) } : { type: 'text_delta', text };
  const usage = { input_tokens: 20, output_tokens: 3, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const message = { id: `msg_fixture_${step}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage };
  const stopReason = read ? 'tool_use' : 'end_turn';
  if (!body.stream) {
    const block = read ? { ...content, input: toolInput } : { ...content, text };
    return json(res, { ...message, content: [block], stop_reason: stopReason });
  }
  sse(res, [
    { type: 'message_start', message },
    { type: 'content_block_start', index: 0, content_block: content },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } },
    { type: 'message_stop' },
  ]);
}

await smoke({
  client: 'claude', tool, respond,
  async verify({ launch, requests, evaluations, routing, metrics }) {
    const options = ['--bare', '-p', '--model', model, '--effort', 'high', '--tools', tool,
      '--allowedTools', tool, '--permission-mode', 'dontAsk', '--output-format', 'json'];
    const initial = JSON.parse(await launch(...options, '--', initialPrompt));
    assert.equal(initial.result, firstReply);
    const sessionId = initial.session_id;
    assert.ok(sessionId, 'Claude did not save a session ID');

    const compacted = JSON.parse(await launch(...options, '--resume', sessionId, '--', '/compact'));
    assert.equal(compacted.is_error, false);
    assert.equal(compacted.session_id, sessionId);
    const resumed = JSON.parse(await launch(...options, '--resume', sessionId, '--', resumePrompt));
    assert.equal(resumed.result, resumedReply);
    assert.equal(resumed.session_id, sessionId);
    assert.equal(requests.length, 4);

    const contents = body => body.messages.flatMap(({ content }) => typeof content === 'string' ? [{ type: 'text', text: content }] : content);
    const toolResult = contents(requests[1]).find(item => item.type === 'tool_result' && item.tool_use_id === callId);
    assert.ok(toolResult && !toolResult.is_error && JSON.stringify(toolResult.content).includes(fileContents), 'Claude did not return the fixture read result for this call');
    assert.ok(JSON.stringify(requests[2].messages).includes(initialPrompt));
    assert.ok(contents(requests[2]).some(item => item.type === 'tool_result' && item.tool_use_id === callId), 'compaction did not receive the resumed tool history');
    assert.ok(JSON.stringify(requests[3].messages).includes(summary), 'Claude did not carry the local compacted summary into the resumed request');
    assert.ok(JSON.stringify(requests[3].messages).includes(resumePrompt));

    const enabled = routing === 'on';
    assert.ok(requests.every(request => request.thinking.type === 'adaptive' && request.tool_choice === undefined));
    assert.ok(requests.every(request => request.output_config.effort === (enabled ? 'low' : 'high')));
    assert.equal(evaluations.length, enabled ? 4 : 0);
    const snapshot = await metrics();
    assert.equal(snapshot.requests[0].selectedTool, enabled ? tool : undefined);
    assert.ok(snapshot.requests.every(request => request.jevCalled === enabled && request.mode === 'passthrough' && request.outcome === 'completed'));
    assert.equal(snapshot.tasks.length, 3);
    const [read, compact, resume] = snapshot.tasks.map(task => task.id);
    assert.deepEqual(snapshot.requests.map(request => request.taskId), [read, read, compact, resume]);
  },
});
