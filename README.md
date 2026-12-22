![LlamaPack — Local chat for llama.cpp](docs/media/banner.svg)

<p align="center">
  <strong>A local LLM playground for your Mac.</strong><br>
  Chat with GGUF models, test prompts side by side and watch inference as it happens.
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/installation.md">Installation</a> ·
  <a href="docs/guide.md">User guide</a> ·
  <a href="#themes">Themes</a> ·
  <a href="docs/privacy.md">Privacy</a> ·
  <a href="LICENSE">MIT license</a>
</p>

![LlamaPack answering a physics question with a table, rendered math, generation stats and per-chat controls](docs/media/overview.png)

LlamaPack runs [llama.cpp](https://github.com/ggml-org/llama.cpp) for you and opens a chat interface in your browser. Point it at a folder of GGUFs, including models you've already downloaded in LM Studio. No account, npm dependencies or build step.

## Quick start

On macOS, install [Homebrew](https://brew.sh) and have a chat or instruct GGUF ready. Open Terminal in the extracted or cloned LlamaPack folder.

```sh
brew install node@24 llama.cpp
export PATH="$(brew --prefix node@24)/bin:$PATH"
npm run open
```

Already have Node.js 22.13+ and a recent `llama-server` on your PATH? Just run `npm run open`.

1. Open [127.0.0.1:7860](http://127.0.0.1:7860) if the browser doesn't open automatically.
2. In **Settings → Model folders**, check the detected folders or enter a full path per line. Click **Save**.
3. Press **⌘K**, pick a model and send a message. Press **Control-C** in Terminal to stop the app.

See the [installation guide](docs/installation.md) for a starter model, optional speech and troubleshooting.

## Watch a reply come together

### Thinking and inference

Watch a supported model reason through a problem, then inspect time to first token, generation speed, cache hits and context use. Tune the thinking budget and samplers for a chat or save them with a prompt or model.

![Qwen4 streams its thinking, computes a 36-minute interval and lists five satellite passes](docs/media/thinking.gif)

### Tools with approval

Enable tools individually. Turn on **Ask first** to review the arguments before a call runs. Here the local calculator works out the storage a rover needs for its photos.

![A calculator call waits for approval before Qwen4 reports 4,200 MB](docs/media/calculator.gif)

*Recorded in LlamaPack with Qwen4-35B-A3B and fresh example chats. Playback timing is adjusted for readability.*

## Compare two answers

Turn on **Head to head** in Settings. Try two models with the same prompt, or hold the model fixed and change the instructions. Only one model needs to fit in memory at a time.

Here the same model gets two writing briefs for the first alien transmission. One asks for dry comedy, the other for eerie science fiction.

![Two versions of first contact, written side by side with separate prompts and timing stats](docs/media/compare.png)

Regenerate without losing the previous answer, switch between alternatives in a regular chat, or duplicate a conversation to explore another direction. [More about reply alternatives](docs/guide.md#reply-alternatives)

## Characters and group chats

**Bring your own characters, or just talk to the models normally.** Import a PNG or JSON character card, give an agent an avatar, or invite several agents into a room. In this short isekai scene, a commuter on the Tokyo express ends up in the floating city of Bellspire.

| One-on-one with Lyra | A room with Lyra and Pip |
| :---: | :---: |
| [![A traveler meets an elven mage on the wrong train](docs/media/character.png)](docs/media/character.png) | [![Two agents with distinct avatars suggest routes to the castle](docs/media/room.png)](docs/media/room.png) |

## Themes

Open the palette in the sidebar to follow your system, choose light or dark mode, or try one of six accent colors and 14 retro themes. The same chat is shown below. Select any screenshot to enlarge it.

| Dark · Amber | Light · Violet |
| :---: | :---: |
| [![Dark mode with amber controls](docs/media/dark.png)](docs/media/dark.png) | [![Light mode with violet controls](docs/media/light.png)](docs/media/light.png) |
| **2000s forum** | **ezboard** |
| [![Blue vintage forum with numbered posts](docs/media/forum.png)](docs/media/forum.png) | [![Green and gold ezboard with author and comment columns](docs/media/ezboard.png)](docs/media/ezboard.png) |

## Text to speech on Mac

On Apple silicon, [MLX Audio](https://github.com/Blaizzy/mlx-audio) reads replies aloud locally. Follow the [optional speech setup](docs/installation.md#optional-text-to-speech), enable **Speak** in Settings and try **Qwen3-TTS**, the default. To experiment with [Chatterbox Turbo](https://huggingface.co/mlx-community/chatterbox-turbo-fp16), enter `mlx-community/chatterbox-turbo-fp16` in the **Model** field. Chatterbox playback is experimental in this release.

**Support for more TTS engines, Windows and Linux coming soon.**

## Privacy

LlamaPack saves chats in `data/` by default. There are no analytics or automatic chat uploads. Both local servers lack authentication, so keep them on loopback on a trusted computer.

Tools and speech start disabled. Network tools can send model-generated queries that include private context. Speech can download model weights on first use. [See what is stored and what can leave your Mac](docs/privacy.md).

## Development

Run `npm test` for the synthetic test suite. The Node.js server uses built-in SQLite. The browser UI is plain JavaScript and CSS. The optional Python speech worker runs separately. The first release targets macOS. Planned Windows and Linux builds will omit the MLX worker and its dependencies.

[MIT](LICENSE). Bundled [KaTeX](public/vendor/katex/LICENSE) and [Highlight.js](public/vendor/highlight/LICENSE) retain their upstream licenses. llama.cpp, MLX Audio, models and recordings have their own terms.
