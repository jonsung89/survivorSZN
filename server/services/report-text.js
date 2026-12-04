const Anthropic = require('@anthropic-ai/sdk');

const pending = new Map();

async function generateReportText(prompt, maxTokens) {
  const model = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY not configured');
  const key = JSON.stringify([model, maxTokens, prompt]);
  if (pending.has(key)) return pending.get(key);

  const client = new Anthropic();
  const request = client.messages.create({
    model, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }],
  }).then(message => {
    const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n').trim();
    if (message.stop_reason !== 'end_turn' || !text) throw new Error('Incomplete AI report');
    return text;
  }).finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}

module.exports = { generateReportText };
