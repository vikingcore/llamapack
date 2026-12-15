// Pure prompt helpers shared by the browser and server. No per-turn timestamps:
// unchanged character/scene settings leave the cached prompt prefix unchanged.
export const ROLEPLAY_INSTRUCTIONS = 'Stay in character and respond to the scene. Describe your character’s words, actions, and observations. Leave the user’s dialogue, thoughts, and decisions to the user. Do not resolve their actions for them. Keep the scene open for their next response.';

export function characterFor(chat, prompt) {
  return chat?.roleplay?.character !== undefined ? chat.roleplay.character : (prompt?.character?.enabled ? { ...prompt.character, name: prompt.character.name || prompt.name } : null);
}
export const userFor = (chat, fallback = 'User') => chat?.roleplay?.persona?.name?.trim() || fallback || 'User';
export function substitute(text, chat, prompt, fallback) {
  const char = characterFor(chat, prompt)?.name || prompt?.name || 'Assistant';
  return (text || '').replace(/\{\{(user|char)\}\}/gi, (_, key) => key.toLowerCase() === 'user' ? userFor(chat, fallback) : char);
}
export function promptText(prompt) {
  const c = prompt?.character;
  const parts = [prompt?.text || ''];
  if (c?.enabled) {
    if (c.description) parts.push(`Character description:\n${c.description}`);
    if (c.personality) parts.push(`Personality:\n${c.personality}`);
    if (c.scenario) parts.push(`Scenario:\n${c.scenario}`);
    if (c.examples) parts.push(`Example dialogue:\n${c.examples}`);
    if (c.instructions) parts.push(c.instructions);
  }
  return parts.filter(Boolean).join('\n\n');
}
export function chatSystem(base, chat, prompt, fallback) {
  const rp = chat?.roleplay || {}, char = characterFor(chat, prompt);
  const parts = [base];
  if (char?.name?.trim()) parts.push(`Your character name is ${char.name.trim()}.`);
  if (rp.persona?.name?.trim() || rp.persona?.description?.trim()) {
    parts.push(`About the user (${userFor(chat, fallback)}):\n${rp.persona?.description?.trim() || 'Use this name for the user.'}`);
  }
  if (rp.scene?.trim()) parts.push(`Scene notes / context:\n${rp.scene.trim()}`);
  if (rp.enabled) {
    parts.push(rp.instructions ?? ROLEPLAY_INSTRUCTIONS);
    if (rp.perspective === 'first') parts.push('Write your character in first person.');
    if (rp.perspective === 'third') parts.push('Write your character in third person.');
    const lengths = { short: 'Aim for 1–2 short paragraphs per reply.', medium: 'Aim for 2–4 paragraphs per reply.', long: 'Aim for 4–6 paragraphs per reply.' };
    if (lengths[rp.length]) parts.push(lengths[rp.length]);
  }
  return substitute(parts.filter(Boolean).join('\n\n'), chat, prompt, fallback);
}
export const openingsFor = (prompt) => [prompt?.greeting || '', ...(Array.isArray(prompt?.greetings) ? prompt.greetings : [])].filter((s) => typeof s === 'string' && s.trim());
export function openingFor(chat, prompt, fallback) {
  const openings = openingsFor(prompt);
  return substitute(openings[chat?.roleplay?.greetingIndex || 0] || openings[0] || '', chat, prompt, fallback);
}

// Preserve character fields instead of flattening imported cards into one string.
export function cardPrompt(json) {
  const d = json.data || json, name = d.name || d.char_name || 'Character';
  const sub = (s) => typeof s === 'string' ? s.replace(/<BOT>/gi, '{{char}}').replace(/<USER>/gi, '{{user}}').trim() : '';
  return {
    name, text: sub(d.system_prompt), greeting: sub(d.first_mes || d.char_greeting),
    greetings: (Array.isArray(d.alternate_greetings) ? d.alternate_greetings : []).map(sub).filter(Boolean),
    character: { enabled: true, name, description: sub(d.description || d.char_persona), personality: sub(d.personality),
      scenario: sub(d.scenario || d.world_scenario), examples: sub(d.mes_example || d.example_dialogue).replace(/<START>\s*/gi, ''), instructions: sub(d.post_history_instructions) },
    overrides: false, sampler: {}, thinking: {},
  };
}
