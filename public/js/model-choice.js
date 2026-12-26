// Automatic speaker switches must not change the model chosen in the top bar.
export function sharedModel(server) {
  return server.manualModel || (['ready', 'loading'].includes(server.status) ? server.modelPath : null);
}

export function configuredModel(agent, prompt) {
  return agent?.model || (prompt?.character?.enabled && prompt.character.model) || null;
}

export function usesCharacterModel(chat, prompt) {
  const rp = chat?.roleplay;
  return chat && (!chat.kind || chat.kind === 'chat') && !!(rp?.agentId || rp?.character || rp?.enabled || rp?.chatModel || prompt?.character?.enabled);
}

// Persisted chats from before the switch used saved model/prompt bindings
// and already have a copy of the agent's samplers in the chat layer.
const legacyChat = (chat) => chat.id != null && chat.roleplay?.useCharacterSettings === undefined;
export const usesSavedSettings = (chat) => legacyChat(chat) || !!chat.roleplay?.useCharacterSettings;

export function chatTurnModel(chat, agent, prompt, server) {
  if (!usesCharacterModel(chat, prompt)) return server.modelPath;
  const rp = chat.roleplay || {};
  const saved = usesSavedSettings(chat) && configuredModel(agent, prompt);
  return saved || rp.chatModel || sharedModel(server);
}

export function roomTurnModel(config, member, agent, prompt, server) {
  const override = config.useCharacterSettings && (configuredModel(agent, prompt) || member.model);
  return override || sharedModel(server);
}

// Both the panel and the request builder use the same precedence. The browser
// supplies its current per-model settings for this run only, never on the card.
export function generationLayers(chat, prompt, agent, active, path, field, clean) {
  const rp = chat.roleplay;
  const character = usesCharacterModel(chat, prompt);
  const inherit = chat.kind === 'room' || (character && !legacyChat(chat));
  const saved = chat.kind === 'room' ? chat.useCharacterSettings : !character || usesSavedSettings(chat);
  return {
    active: inherit && path && active?.model === path ? clean(active[field]) : {},
    prompt: saved && prompt?.overrides ? clean(prompt[field]) : {},
    agent: character && rp?.useCharacterSettings && agent ? clean(agent[field]) : {},
    chat: clean(chat[field]),
  };
}
