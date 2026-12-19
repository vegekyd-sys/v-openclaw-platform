import http from 'node:http';
export async function mock() {
  let count = 0;
  const slept = new Set();
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (!raw || !req.url.endsWith('/responses')) {
      res.writeHead(404);
      res.end();
      return;
    }
    const data = JSON.parse(raw),
      id = ++count;
    const user = data.input.filter((x) => x.role === 'user').at(-1);
    const text =
      JSON.stringify(user)
        .match(/\b[A-Z]+_OK\b/g)
        ?.at(-1) || 'NONE';
    const last = data.input.at(-1);
    console.log('fixture', id, data.model, text, last.type);
    const sleep = ['TIMER_OK', 'DELAY_OK', 'CANCEL_OK'].includes(text) && !slept.has(text);
    if (sleep) slept.add(text);
    const item = sleep
      ? {
          type: 'function_call',
          namespace: 'clock',
          name: 'sleep',
          arguments: JSON.stringify({ duration_ms: text === 'TIMER_OK' ? 3500 : 30000 }),
          call_id: 'call_' + id,
          id: 'fc_' + id,
          status: 'completed',
        }
      : {
          type: 'message',
          id: 'msg_' + id,
          role: 'assistant',
          status: 'completed',
          phase: 'final_answer',
          content: [{ type: 'output_text', text, annotations: [] }],
        };
    const out = (type, d) => 'event: ' + type + '\ndata: ' + JSON.stringify({ type, ...d }) + '\n\n';
    const response = { id: 'resp_' + id, object: 'response', model: data.model };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      out('response.created', { response: { ...response, status: 'in_progress', output: [] } }) +
        out('response.output_item.added', {
          output_index: 0,
          item: { ...item, status: 'in_progress', ...(sleep ? { arguments: '' } : { content: [] }) },
        }) +
        out('response.output_item.done', { output_index: 0, item }) +
        out('response.completed', {
          response: {
            ...response,
            status: 'completed',
            output: [item],
            usage: { input_tokens: 44, output_tokens: 8, total_tokens: 52 },
          },
        }),
    );
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return 'http://127.0.0.1:' + server.address().port + '/v1';
}
