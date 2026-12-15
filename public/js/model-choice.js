// Agents and character cards can fix a model. Each chat keeps its own optional
// selection, and automatic speaker switches never change the manual default.
export function configuredModel(agent, prompt) {
  return agent?.model || (prompt?.character?.enabled && prompt.character.model) || null;
}

export function usesCharacterModel(chat, prompt) {
  const rp = chat?.roleplay;
  return chat && (!chat.kind || chat.kind === 'chat') && !!(rp?.agentId || rp?.character || rp?.enabled || rp?.chatModel || prompt?.character?.enabled);
}

export function chatTurnModel(chat, agent, prompt, server) {
  if (!usesCharacterModel(chat, prompt)) return server.modelPath;
  return configuredModel(agent, prompt) || chat.roleplay?.chatModel || server.manualModel || null;
}
