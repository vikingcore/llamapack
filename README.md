# LlamaPack

Run GGUF models on your Mac, chat in your browser, and compare how different models answer the same question. LlamaPack starts and manages [llama.cpp](https://github.com/ggml-org/llama.cpp) for you. Bring an existing model folder, including one you already use with LM Studio.

**macOS preview · MIT · No account or build step**

[Install on macOS](docs/installation.md) · [User guide](docs/guide.md) · [Privacy and storage](docs/privacy.md)

## What you can do

- **Compare two models side by side.** Send the same prompt to both and continue each conversation independently. LlamaPack loads one model at a time so both don't need to fit in memory together.
- **See what changed.** Inspect time to first token, generation speed, context use and prompt cache hits. Save sampler and thinking settings by model, prompt or chat.
- **Explore different answers.** Regenerate a reply, switch between alternatives and duplicate a chat before taking it in a new direction.
- **Build a cast.** Import character cards, save personas or put several agents in a room with their own prompts and turn order.
- **Add capabilities as needed.** Attach images with a supported vision model, render math offline, enable individual tools or read replies aloud with [optional Apple silicon speech](docs/installation.md#optional-text-to-speech).

## Quick start

You need a Mac, [Homebrew](https://brew.sh), and a chat or instruct model in GGUF format. Download the source with **Code → Download ZIP**, unzip it and open Terminal in the folder containing `package.json`. You can also clone the repository.

```sh
brew install node@24 llama.cpp
export PATH="$(brew --prefix node@24)/bin:$PATH"
npm run open
```

Open [127.0.0.1:7860](http://127.0.0.1:7860) if the browser doesn't open. In **Settings → Model folders**, enter the full path to your GGUF folder, one folder per line. Save, select **Load a model** or press **⌘K**, then choose a model and send a message. Press **Control-C** in Terminal to stop LlamaPack.

Already have Node.js 22.13+ and `llama-server` on your PATH? Just run `npm run open`. There are no npm packages to install. See the [installation guide](docs/installation.md) for model selection, persistent setup, optional Python dependencies and troubleshooting.

## Privacy

LlamaPack saves chats locally in `data/` by default. The app has no analytics or automatic chat uploads. It has **no login**. Keep it on loopback and use it on a trusted computer.

Network tools are off by default. If enabled, model-generated searches and other tool arguments can include private context. Speech is optional and can download weights on first use. Read [what stays on disk and what can leave your Mac](docs/privacy.md) before enabling integrations or sharing a bug report.

## Development and roadmap

Run `npm test` for the synthetic test suite. The server uses Node's built-in SQLite support. The browser UI in `public/` is plain JavaScript and CSS. The optional Python speech worker runs separately.

The first release targets macOS. Windows and Linux ports are planned, with native setup and launch instructions and no MLX Audio worker, dependencies or speech controls in those builds.

## License

[MIT](LICENSE). The bundled [KaTeX](https://katex.org/) assets retain their [upstream license](public/vendor/katex/LICENSE). llama.cpp, MLX Audio, models and voice recordings are separate and have their own terms.
