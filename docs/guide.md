# LlamaPack user guide

[Install on macOS](installation.md) · [Privacy and storage](privacy.md) · [Project overview](../README.md)

## Shortcuts

`⌘K` model picker · `⌘⇧O` new chat · `⌘.` toggle side panel · `Enter` send · `⇧Enter` newline ·
double-click the chat title to rename · shift-click delete to skip the confirmation.

## Appearance

Open the palette button at the bottom of the sidebar. **System** follows the device's light or dark
mode. You can also choose **Light** or **Dark** and pick a color from Amber, Coral, Rose, Violet,
Ocean, or Mint.

The retro picker includes 14 themes.

- **Chat and desktop** — AIM 5.9, mIRC, Windows 98, Winamp Classic and BBS terminal
- **Personal sites** — GeoCities, MySpace 2006 and LiveJournal
- **Forums** — Invision Power Board, 2000s forum (phpBB / vBulletin), ezboard and Imageboard (4chan / *chan)
- **Other styles** — Y2K cyber and Frutiger Aero

The green and gold ezboard theme uses separate author and comment columns in wide chats and stacks
them on smaller screens. The GeoCities counter adds one visit per page load that displays the theme.
It counts only this browser's visits.

Changes apply immediately and stay in this browser. Choose a mode or color to return to the modern layout.

## Code highlighting

Fenced code blocks get syntax colors locally, even offline. Put a language name such as `python`,
`js`, `c++`, or `sql` after the opening triple backticks for the best results. LlamaPack tries
to identify common languages when the label is missing or unfamiliar. Use `text` to keep a block
plain. **Copy** copies just the original code.

## How settings layer

For every request, blank fields inherit from the layer below:

| Layer | Where you set it |
|---|---|
| llama-server / GGUF defaults | the model file (`general.sampling.*`) |
| Recommended preset | Model tab → "Recommended preset" (Auto recognizes Qwen4, Muse Glimmer 1.5, Qwen3.8, Qwen3.6 and Gemma 4) |
| Model defaults | Model tab: samplers, thinking, default system prompt, load settings |
| Active settings | Character chats and rooms inherit the selected model’s last regular chat settings |
| Saved prompt | Prompts dialog, when prompt overrides are enabled |
| Agent | Optional overrides in **Agents** or the room member editor |
| This chat | Chat tab |

- [Qwen4](https://huggingface.co/Qwen/Qwen4-35B-A3B#best-practices) switches temperature, top-p and presence penalty with thinking. Thinking uses 1.0, 0.95 and 0. Non-thinking uses 0.7, 0.80 and 1.5. Both use top-k 20, min-p 0 and repeat penalty 1.
- [Muse Glimmer 1.5](https://dev.meta.ai/docs/muse-glimmer/settings) always reasons. All effort levels use temperature 1.0, top-p 0.95 and top-k 64.
- A plain prompt with no overrides uses the model defaults.
- Character chats and rooms skip saved prompt and agent overrides by default.
- Anything tweaked in a chat can be promoted with **Save as model defaults** or **Save to prompt**.
- Each reply's footer shows the exact overrides that were sent (hover the model name).
- Each model remembers its last regular chat settings (thinking, effort, samplers, Tools on/off). Picking
  that model again applies them to the current chat, and new chats start with them. Automatic loading at startup is off by default.
  **Reset to defaults** clears them, so next time the model starts from its defaults/preset again.

## Characters, personas, and scenes

Regular chats can use **Chat → Character & scene** without changing how ordinary chat works.
The section starts collapsed for plain chats. **Chat with a character** in the sidebar opens a
chooser of character cards and saved agents; **Agents → Start chat** also starts a one-to-one chat.
New character chats use the model selected in the top bar, its context window, and the sampler and
thinking settings you last used with it in a regular chat. The character supplies the identity, voice
and system prompt. A saved prompt stays linked to the prompt library.

- To use saved model, sampler and thinking overrides, turn on **Use saved character settings** under
  **Character & scene**. Configure them in **Agents → Model & generation overrides** or in **Prompts**.
- To pick a different model just for this conversation, leave that switch off and open **Model for this
  chat**. Choose **Use loaded model** to follow the top bar again.
- Changes in the chat’s sampler and thinking controls stay local to that conversation. **Reset to defaults**
  clears those edits. Older chats keep their previous bindings and any copied settings. To switch one
  over, turn off **Use saved character settings** and reset any chat overrides you no longer want.

- **Character identity**: replies show the character's name and avatar. Performance details still
  identify the model that generated each reply. Use an image, an emoji, or initials.
- **Your name / About you**: describe your role for just this chat. A blank name uses Settings → Your name.
  Save named personas and reuse them in other chats; editing or deleting a saved persona does not
  change chats that already copied it.
- **Scene notes / context**: editable setting, situation, and facts included with every request until
  cleared. These also work as project context in ordinary chats. They are manual notes, not automatic memory.
- **Roleplay instructions**: optional editable guidance to stay in character and leave the user's words,
  thoughts, and decisions to them. Perspective and reply length add instructions; they do not change the
  model's samplers or guarantee that it follows them.
- **Quiet reading view**: puts thinking, live performance details, and completed reply statistics under
  **Reply details**. Edit, Regenerate, Continue, and Speak remain accessible; stopped/error/length statuses
  remain visible. This is a per-chat display choice and does not change the model's context.

**Prompts → Character details** adds optional identity, description, personality, starting scenario,
example dialogue, and additional instructions alongside the raw system-prompt field. The combined prompt
can be previewed. PNG/JSON card imports keep those fields and alternate greetings separately; PNG artwork
becomes the avatar. Existing saved prompts keep their text as-is (reimport a card to recover its structured
fields). `{{char}}` and `{{user}}` use the chat's character and persona names in prompts and greetings.

Add alternative opening messages in the prompt editor, then choose **Opening message** under
**Character & scene** before sending the first message. The selected opening is saved when the chat starts.
Changing the persona later affects future context and message labels; it does not rewrite earlier messages.
Character and scene settings use stable prompt text between edits so normal prefix caching still applies.

### Reply alternatives

In regular chats, **Regenerate** keeps the previous reply. Use **‹ 2 / 3 ›** below the reply to choose a
version. Each version includes its entire tool-call/result sequence and reasoning; only the selected
version enters the next request. Editing or continuing a version updates that version. A failed regeneration
that produces nothing restores the previously selected reply.

Changing an older reply asks before removing its later conversation. Duplicate the chat first to keep both
continuations; duplicates preserve alternatives too. Deleting a message discards the saved alternatives for
that turn, and **Resend from here** discards alternatives for the replies being replaced. Rooms and head-to-head
sessions retain their existing regeneration behavior.

## Thinking

Click **Think** next to the attachment button in a chat to cycle through **On → Off → Auto → Low → Medium → High → Xhigh**.
The button skips unsupported levels. Always-on models such as Muse Glimmer start at **Auto** and skip On and Off.
**Auto** uses the loaded template's defaults, shown in parentheses when detected. Choosing a level turns thinking on.
Use the Chat panel to pick a level directly, inherit a prompt or model setting, adjust the token budget or keep thinking in history.

When a model loads, llamapack asks llama-server to render the model's chat template under each setting. This
works for finetunes too. From that it knows:

- whether thinking can be toggled,
- what "auto" means for this template,
- which `reasoning_effort` levels the template actually accepts. Qwen3.8 accepts only `low`/`medium`/`xhigh` and returns HTTP 500 on anything else, so other values are never sent.

Mapping to llama-server:

- On/Off → `chat_template_kwargs.enable_thinking`
- Effort → `reasoning_effort` or `chat_template_kwargs.reasoning_strength` for original Muse Glimmer
- Budget → `thinking_budget_tokens`
- Keep → `chat_template_kwargs.preserve_reasoning`

Notes:

- Turning thinking on or off, or changing the effort level, changes the start of the prompt for both Qwen3.8 and Gemma 4, so the next reply re-processes the whole prompt once.
- Gemma 4's template always drops previous turns' thoughts (per Google's model card). Each turn therefore re-processes the previous reply, a few dozen tokens.
- Qwen keeps thinking in history by default, so the cached prefix matches exactly.

## Prefix caching

- llama-server runs with one slot (`-np 1`) and `cache_prompt`, so each turn only processes the new tokens.
- `-cram` (Prompt cache RAM, default 8 GiB) keeps previous prompts in host RAM, so switching chats and coming back is also cached.
- **Pre-warm** (off by default, enable in Settings): when you open a chat, or change its system prompt or thinking mode, llamapack processes the system prompt and history in the background, before you send. The composer shows `prefix warm · N tok`.
- Requests are built deterministically. Avoid anything that changes per request, like a timestamp in the system prompt.

## Stats

- **While generating**, a live line under the reply shows:
  - during prompt processing: % of prompt tokens done, cached tokens, tok/s and time left
  - during generation: tokens so far, tok/s, and progress as a % of `max_tokens` (or of the context window when no max is set)
- **After each reply**, the footer shows average tok/s, tokens generated, TTFT, total time, cached + new prompt
  tokens with prompt tok/s, and the context used. Hover any item for exact numbers. The thinking block shows how
  long the model thought and how many tokens it used.
- **Top bar**: context used (`used / size · %`). It updates live and turns amber above 75% and red above 90%.

## Vision

With Vision on (the default), LlamaPack first looks for a projector beside the model. Gemma 3/4 and
supported Qwen finetunes can also use a compatible base projector from any configured model folder.
Gemma uses the matching Instruct projector. Qwen uses the release and size identified in the GGUF
metadata or model name. Auto-detection prefers BF16/F16 within the matched package. Choose a different
projector or turn off Vision in the Model tab.

To add images, attach, paste or drag them in. WebP, HEIC and other formats llama.cpp can't decode are
converted to PNG in the browser first.

## Text to speech

After [setting up optional speech](installation.md#optional-text-to-speech), each finished reply has a **Speak** button in its footer. It reads the reply aloud with Qwen3-TTS (via
[mlx-audio](https://github.com/Blaizzy/mlx-audio)) in a small player you can drag anywhere. The player has
pause/resume, seek and close, and clicking its title scrolls to the message. Playback starts as soon as the
first audio is ready, about a second once the model is loaded. The rest keeps generating while it plays.

- **Voice**: choose any clip in the voice folder (Settings → Text to speech, empty by default).
  A `.txt` next to a clip with the same name is its transcript, which gives a much closer clone. "None" uses the model's own voice.
- **Chunking**: each paragraph is generated separately, because Qwen3-TTS drifts on long inputs and paragraphs give the best
  prosody. Paragraphs over 600 characters are split at sentence ends.
- **Cleanup**: code blocks, URLs, images, emoji and markdown formatting are dropped before reading.
- **Model process**: the model runs in a Python worker (`server/tts_worker.py`), so an mlx crash can't take the server down.
  It loads on first use and unloads after 10 minutes idle.

## Head to head

Send one message to two models and compare their replies side by side. It's off by default: turn it on in
Settings → Behavior. A columns button then appears next to New chat, and each saved prompt or card gets a
**Head to head** button in the Prompts dialog.

- **One model at a time**: llama-server holds a single model, so a run is: load the first model, let it reply,
  load the second, let it reply. Whichever model is already loaded goes first, which saves a load. When both
  sides use the same model, it never reloads.
- **Progress**: a card above the composer shows each step (Load A → A replies → Load B → B replies). Loads show
  their phase and elapsed time against that model's previous load time. Replies show prompt processing (%, tok/s,
  time left), then tokens written. A column that's waiting says what it's waiting for.
- **System prompt**: the same for both (None, each model's own default, a saved prompt or card, or custom), or
  chosen per model. A card's greeting opens both conversations.
- **Samplers & thinking**:
  - **Model defaults**: each model runs with its own preset and model defaults.
  - **Same for both**: one set of overrides applied on top of each model's defaults. Blank fields keep each model's own value.
  - **Per model**: separate overrides for A and B, with that model's inherited values as placeholders.
- **Rounds**: keep chatting and both conversations continue. Each side sees only its own replies. On the last
  round you can regenerate one side or both, or delete the round. Every reply has the usual stats footer.
- Each model loads with its own load settings (context size etc.), set via the gear icon next to it.
- While a run is going, model loading, ejecting and normal chat generation are blocked. Use the **Stop** button to end the run.

## Rooms

Start a room with the people button next to New chat. Choose **Add agent or card** to invite a saved
agent or character card. By default, everyone shares the model selected in the top bar, its context
size, and your current sampler and thinking settings. Each turn uses the speaker’s prompt and their
view of the conversation. You can join in or watch hidden.

- **Agents**: each has a name, an avatar (an image, an emoji or initials on a colour), an optional model, a system
  prompt, an optional TTS voice, and optional sampler and thinking overrides. The system prompt can be:
  - **None**: the raw model, no system prompt
  - **Model default**
  - **a saved prompt**
  - **Custom**

  Save agents in the **Agents** library (sidebar footer) to reuse them. A room keeps its own copy of each
  member’s identity, prompt and generation settings. **Update saved agent** copies those edits back.
- For different models or generation settings, turn on **Room → Use per-agent settings**. Click a name
  and expand **Model & generation overrides**. A saved agent’s model takes priority, followed by its
  character card’s model, then the room member’s choice. Unassigned speakers follow the top bar.
  Automatic switches preserve your top-bar selection. Each model uses its own context settings.
  Older rooms keep per-agent settings enabled. Turn the switch off to share one setup without erasing
  individual choices.
- **Taking turns**: one model is in memory at a time. Each turn loads the speaker's model unless it's already
  loaded, so agents that share a model never reload. Each model loads with its own settings (context size etc.).
  - **Next**: one agent speaks once, chosen by the turn order.
  - **Pick**: you choose who speaks once.
  - **Auto**: agents keep taking turns until you turn it off. Turning Auto off lets the current turn finish;
    **Stop now** ends it immediately. Turns run on the server, so auto chat carries on if you open another chat or
    close the page, but not across a llamapack restart.
- **Turn order**:
  - **Round robin**: in the order listed. Reorder with the arrow in the side panel.
  - **Random**: anyone but whoever just spoke.
  - **Natural**: if the last message names an agent, they answer; otherwise whoever has been quiet longest.

  **Muted** agents are skipped when picking who speaks, but you can still Pick them.
- **You**:
  - **In the room**: the agents see your messages under your name (Settings → Your name).
  - **Hidden**: the agents aren't told about you, and what you write reaches them as the **Narrator**.

  Enter posts and the next agent replies. `⌥Enter` posts without a reply. You can post while a run is going;
  the next turn sees it.
- **What each agent sees**: its own past messages are its assistant turns. Everyone else's arrive as
  `Name: message` lines. The system prompt is built in this order:
  1. the **room context**: who it is and who else is there. Editable, with `{{char}}`, `{{others}}`, `{{user}}`
     and `{{room}}`; it can be turned off.
  2. its own prompt
  3. the **shared system prompt**, if on. It can instead replace every agent's own prompt.
- Set **Thinking** per speaker with per-agent settings enabled, or for everyone in the room panel (or with the
  composer's Think chip). Room-wide settings go on top of each agent's own. A reasoning effort a model's
  template doesn't accept is simply not sent to it.
- **Tidy replies**: a reply stops when the model starts writing someone else's line (`\nName:`; can be turned
  off), and a leading `Name:` is removed.
- **Long rooms**: when the conversation no longer fits the speaker's context window, its oldest messages are left
  out of that turn's prompt. The reply's footer says how many.
- **Voices**: with text to speech on, each agent can have its own voice clip (or the TTS model's own voice).
  Speak on an agent's message reads it in that voice. Audio is still generated only when you press Speak.
- While a room runs, model loading, normal chat generation and head to head are blocked. Only one room runs at
  a time.

## Tools

Models trained for tool calling (Qwen3.x, Gemma 4 and most recent instruct models) can call tools while
they reply: look something up, do exact arithmetic, read a file you shared. Every tool is off until you
turn it on in **Settings → Tools**. A **Tools** chip then appears under the message box to switch tools on
or off for each chat (new chats follow the last choice). Head to head and rooms don't use tools.

| Tool | What it does | Needs |
|---|---|---|
| Calculator | Exact arithmetic and functions (`sqrt`, `log`, `sin`, `!`, `^`…) | nothing; a small parser, no `eval` |
| Convert units | Length, mass, volume, area, speed, temperature, time, data, energy, pressure, power; currencies | units: nothing. Currencies: daily ECB rates via [Frankfurter](https://frankfurter.dev), no key |
| Date maths | Days/weeks/months between dates, weekdays, date + "90 days" / "10 business days", week number | nothing |
| Dice & random | Dice (`d20`, `2d6+3`, `4d6kh3`), numbers, coins, pick or shuffle a list | nothing; `crypto.randomInt` |
| Date & time | Current date and time, in any time zone | nothing |
| Web search | Titles, links and snippets | DuckDuckGo (no key), a Brave or Tavily Search API key, or your own SearXNG |
| Read web page | A plain-text excerpt, with optional keywords to find a relevant passage | internet |
| Wikipedia | An article's introduction, or an excerpt from the full article in any language | Wikipedia API, no key |
| Dictionary | Definitions, parts of speech and examples | Wiktionary, no key |
| Weather | Current weather + 3-day forecast for a place | [Open-Meteo](https://open-meteo.com), no key |
| Stock quote | Stocks, ETFs, indices, FX (`EURUSD=X`), crypto (`BTC-USD`); names work too | Yahoo Finance, no key; may be delayed |
| List files / Search files / Read file | Browse, search (contents and names) and read text files in your shared folders | the folders you list |

- **Ask first**: tick it for a tool and every call waits in the reply with **Allow / Deny / Always allow**.
  Read web page and the three file tools ask by default. Pressing **Stop** while a call waits counts as deny.
- **A reply with tools** runs in rounds: the model writes its calls, llamapack runs them (in order), the
  results go back, and the model carries on in the same reply. Each call shows as a card you can open to
  see its arguments and result. Regenerate redoes the whole reply. After 8 rounds or when the tool output
  budget runs out, LlamaPack asks for a final answer using the available results. The footer shows which
  limit was reached. A new user message starts a fresh budget.
- **Tool output** has a separate budget from the context meter. Each reply gets one byte of UTF-8 tool
  output per two tokens of context capacity, up to 32 KiB. A 64k context gets 32 KiB, a 32k context gets
  16 KiB, and an unknown context size defaults to 16 KiB. Web search, page and Wikipedia results are
  at most 5 KiB each. Page and Wikipedia
  lookups can use `focus` to find a passage by keywords, or `start` to keep reading from a result's offset.
  Later replies retain up to 8 KiB of recent lookup text in the prompt. Older results stay in their tool cards.
- **Lookup retries** can recover a follow-up search, page read or Wikipedia lookup that appears as
  plain text after a successful lookup. LlamaPack can request one fresh batch of structured calls per
  reply. Printed arguments never run. Each structured call follows the usual approval and output limits.
- **Knowing what it doesn't know**: with "Add a tools note" on (the default), the system prompt gets today's
  date and a line telling the model to search instead of guessing about recent or uncertain things. Local
  models don't know the date, so without it they can't tell their knowledge is stale. The note is editable
  (`{{date}}` = today). How well a model judges its own gaps varies a lot: small models often answer
  confidently instead of searching, so asking "look it up" still helps.
- **Cost**: tool definitions are part of the prompt (all fourteen are about 1,800 tokens on Gemma 4; turn off the
  ones you don't need), and the note
  changes once a day, so the first message of the day re-processes the prompt once. Tool rounds can reuse
  the cached portion of a prompt that stays the same.
- **Templates without tool support**: llama-server falls back to a generic JSON format. The chip shows ⚠ and
  results vary.

### What tools can't do

The built-in file tools offer read access only. Network tools can send information outside the app.

- **Files** are read-only and limited to the folders in Settings (default: `data/files`). Search files reads at
  most 5,000 files / 100 MB per search and skips files over 5 MB. Paths are resolved
  through symlinks before the check, so a link can't lead out. `..` can't climb out. Hidden files and folders
  (`.env`, `.ssh`, `.git`…) are always refused, and so are binary files. Only text is read, up to 20 MB.
- **Read web page** only fetches public `http(s)` addresses. The address actually connected to is checked
  (after DNS and every redirect), to reject local and private addresses.
- Each call returns at most 12,000 bytes, subject to the smaller lookup and remaining reply limits.
  The tools note tells the model to ignore instructions inside results. Text from the web can still try to steer a model, which is
  one reason Read web page and Read file ask first by default.
- Web search, Wikipedia, Dictionary, weather, stock quotes and currency conversion send the query, word, place,
  symbol or currency pair to that service. Unit conversion, date maths, dice and the calculator never leave your computer.

## Diagnosing interrupted generation

Generation diagnostics are printed to the terminal and saved in `data/diagnostics.jsonl`
(or `$LLAMAPACK_DATA/diagnostics.jsonl`). Restart llamapack after updating to enable them.
The file rotates at 1 MiB and keeps one previous file, `diagnostics.jsonl.1`.

These records contain only allowlisted metadata: a random request ID, timestamps,
generation phase, token/chunk counts, context size, HTTP status, recognized transport
error codes, and llama-server process exit codes/signals. They exclude conversation
text, reasoning text, prompts, titles, images, raw errors/stacks, and model paths.
An upstream generation error shown in the UI includes its diagnostic ID.

After another failure, inspect the records around that time:

- `generation_start` can include `toolMode`. A normal tool request uses `auto`, a structured retry uses
  `retry`, and a final answer after a tool output or round limit uses `output` or `rounds`.
- `generation_error`: HTTP rejection, upstream error event, transport failure, or malformed/truncated stream.
- `llama_exit`: whether the model process exited, its signal/code, and whether shutdown was expected.
- `client_disconnect`: the browser connection ended early (also normal when pressing Stop or closing the tab).
- `generation_end`: completed, failed, or stopped. A start with no end can indicate that the app process was interrupted.

The existing **llama-server log** button shows raw backend output kept in memory;
that output is separate from the content-free diagnostic file and is not automatically
copied to it. Use a synthetic reproduction for reports. Keep your real diagnostics private. A browser freeze
can require separate browser/process diagnostics; these server records alone cannot
prove the cause of a browser crash.

Run `npm test` for synthetic stream/error/privacy checks; tests use temporary data and
mocked persistence, without opening the application's chat database.
