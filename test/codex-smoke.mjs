import assert from 'node:assert/strict';
import { file, fileContents, smoke, sse } from './smoke-fixture.mjs';

const model = 'gpt-6-astra';
const tool = 'exec';
const callId = 'call_fixture_read';
const encryptedSummary = 'fixture-encrypted-compaction-summary';
const initialPrompt = 'Read the fixture file';
const resumePrompt = 'Continue the compacted fixture session';
const firstReply = 'Fixture read complete';
const resumedReply = 'Compacted fixture continued';
const command = JSON.stringify({ cmd: `cat ${file}` });
const readCall = { type: 'custom_tool_call', id: 'ctc_read', call_id: callId, namespace: 'functions', name: tool,
  input: `const result = await tools.exec_command(${command}); text(result.output);` };
const message = (id, text) => ({ type: 'message', role: 'assistant', status: 'completed', id, content: [{ type: 'output_text', text, annotations: [] }] });

function respond(res, body, step) {
  assert.equal(body.model, model);
  const items = [readCall, message('msg_read', firstReply), { type: 'compaction', encrypted_content: encryptedSummary }, message('msg_resume', resumedReply)];
  const item = items[step];
  assert.ok(item, 'unexpected Responses request');
  const inputTokens = step === 1 ? 250_000 : 20;
  const usage = { input_tokens: inputTokens, output_tokens: 3, total_tokens: inputTokens + 3, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } };
  const response = { id: `resp_fixture_${step}`, object: 'response', created_at: 1, status: 'completed', model, output: [item], usage };
  const events = [{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } }];
  if (item.type === 'message') {
    const part = item.content[0];
    events.push(
      { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } },
      { type: 'response.content_part.added', item_id: item.id, output_index: 0, content_index: 0, part: { ...part, text: '' } },
      { type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: part.text },
      { type: 'response.output_text.done', item_id: item.id, output_index: 0, content_index: 0, text: part.text },
      { type: 'response.content_part.done', item_id: item.id, output_index: 0, content_index: 0, part },
    );
  }
  events.push({ type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response });
  sse(res, events.map((event, sequence_number) => ({ ...event, sequence_number })));
}

await smoke({
  client: 'codex', tool, respond,
  async verify({ launch, requests, evaluations, routing, metrics }) {
    const options = ['--skip-git-repo-check', '--json', '--model', model,
      '-c', 'model_reasoning_effort="high"', '-c', 'sandbox_mode="read-only"', '-c', 'approval_policy="never"',
      '-c', 'model_auto_compact_token_limit=200000', '-c', 'model_post_turn_compact_threshold_percent=0',
      '-c', 'model_providers.metis.capabilities.remote_compaction="v2"'];
    const initial = (await launch('exec', ...options, initialPrompt)).trim().split('\n').map(line => JSON.parse(line));
    const sessionId = initial.find(event => event.type === 'thread.started')?.thread_id;
    assert.ok(sessionId, 'Codex did not save a session ID');
    assert.ok(initial.some(event => event.item?.type === 'agent_message' && event.item.text === firstReply));
    assert.equal(initial.at(-1).type, 'turn.completed');

    const resumed = (await launch('exec', 'resume', ...options, sessionId, resumePrompt)).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(resumed.find(event => event.type === 'thread.started')?.thread_id, sessionId);
    assert.ok(resumed.some(event => event.item?.type === 'agent_message' && event.item.text === resumedReply));
    assert.equal(resumed.at(-1).type, 'turn.completed');
    assert.equal(requests.length, 4);

    const toolResult = requests[1].input.find(item => item.type === 'custom_tool_call_output' && item.call_id === callId);
    assert.ok(toolResult && JSON.stringify(toolResult.output).includes(fileContents), 'Codex did not return the fixture read result for this call');
    assert.ok(requests[2].input.some(item => item.type === 'compaction_trigger'), 'resumed Codex did not request Responses compaction');
    assert.ok(JSON.stringify(requests[2].input).includes(firstReply), 'compaction did not receive the resumed history');
    assert.equal(requests[3].input.find(item => item.type === 'compaction')?.encrypted_content, encryptedSummary);
    assert.ok(JSON.stringify(requests[3].input).includes(resumePrompt), 'resumed prompt is missing after compaction');

    const enabled = routing === 'on';
    assert.deepEqual(requests[0].tool_choice, enabled ? { type: 'custom', name: tool } : 'auto');
    assert.deepEqual(requests.map(request => request.reasoning.effort), enabled ? ['low', 'low', 'high', 'high'] : ['high', 'high', 'high', 'high']);
    assert.equal(evaluations.length, enabled ? 2 : 0);
    const snapshot = await metrics();
    assert.deepEqual(snapshot.requests.map(request => request.jevCalled), [enabled, enabled, false, false]);
    assert.deepEqual(snapshot.requests.map(request => request.kind), ['generation', 'generation', 'compaction', 'generation']);
    if (enabled) assert.equal(snapshot.requests[3].reason, 'incomplete_history');
    assert.equal(snapshot.tasks.length, 2);
    assert.deepEqual(snapshot.requests.map(request => request.taskId), snapshot.tasks.flatMap(task => [task.id, task.id]));
    assert.ok(snapshot.requests.every(request => request.outcome === 'completed'));
  },
});
