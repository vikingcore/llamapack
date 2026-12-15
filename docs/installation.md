# Install LlamaPack on macOS

[Overview](../README.md) · [User guide](guide.md) · [Privacy](privacy.md)

## 1. Install the runtime

Use a recent macOS release. Apple silicon is recommended for chat and required for the optional MLX speech setup below. Install [Homebrew](https://brew.sh) if you don't have it, then open Terminal.

```sh
brew install node@24 llama.cpp
export PATH="$(brew --prefix node@24)/bin:$PATH"
node --version
npm --version
command -v llama-server
llama-server --version
```

[Node 24](https://formulae.brew.sh/formula/node@24) is a versioned Homebrew package. The export selects it in the current shell. Repeat that line in new shells or add it once to `~/.zshrc` if you want to keep it as your default. Existing Node installations from 22.13 onward can use the built-in `node:sqlite` module.

The [llama.cpp formula](https://formulae.brew.sh/formula/llama.cpp) supplies `llama-server`. A recent [upstream build](https://github.com/ggml-org/llama.cpp/releases) also works if you set **Settings → llama-server binary** to the full executable path. LlamaPack starts its own server when you load a model. Leave port **8181** free or change **llama-server port** in Settings.

## 2. Get the app and a model

1. Use **Code → Download ZIP** on GitHub and extract the archive, or copy the HTTPS URL from **Code** and run `git clone` with that URL. Keep the folder somewhere writable and outside cloud sync if you want local-only storage.
2. In Terminal, type `cd` followed by a space, drag the extracted folder into the window, and press Return. Check that `ls package.json` finds the file.
3. Reuse a local GGUF model or download a chat/instruct GGUF from a publisher you trust. Check the model card and license. For a first test, try a small quantized model such as [Qwen2.5 1.5B Instruct GGUF](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF) in Q4_K_M. Choose a size that leaves memory for macOS, context and cache.
4. Put the GGUF in a folder outside this repository. To create a folder and print its absolute path, run the following commands.

```sh
mkdir -p "$HOME/models"
echo "$HOME/models"
```

LlamaPack checks for existing `~/models`, `~/.lmstudio/models` and `~/.cache/lm-studio/models` directories when no model folders have been configured. For split GGUFs, keep all the parts together. A vision model may also need its matching `mmproj` projector. No weights are included.

## 3. Start chatting

```sh
npm run open
```

Use `npm start` to start without opening a browser. No `npm install`, compilation or Python environment is needed for chat.

1. Open [http://127.0.0.1:7860](http://127.0.0.1:7860). Settings opens automatically if no model folder was found. Otherwise, use the gear at the bottom of the sidebar.
2. Check **Model folders** and enter absolute paths, one per line. Paste the expanded path from Terminal, without quotes, dollar signs or a leading tilde. Click **Save**.
3. Press **⌘K**, select your model and wait for loading to finish. Try asking for three names for a lunar rover. The reply footer shows speed and cache use.
4. To compare models, enable **Settings → Behavior → Head to head mode**, save and click the columns button next to **New chat**.

Keep Terminal running while you use the app. Stop it with **Control-C**. Return to the same folder and run the start command again to reopen your chats.

## Optional text to speech

On Apple silicon, [MLX Audio](https://pypi.org/project/mlx-audio/0.4.5/) runs Qwen3-TTS locally. The worker uses a separate Python interpreter. Run these commands in the LlamaPack source folder.

```sh
brew install python@3.12
"$(brew --prefix python@3.12)/bin/python3.12" -m venv .venv-tts
.venv-tts/bin/python -m pip install -r requirements-tts.txt
.venv-tts/bin/python -c 'import numpy; from mlx_audio.tts.utils import load_model; from mlx_audio.utils import load_audio; import sys; print(sys.executable)'
```

1. Copy the full interpreter path printed by the last command into **Settings → Text to speech → Python**. Keep the `.venv-tts/bin/python` part of the path. You don't have to activate the environment.
2. Check **Show a Speak button under replies**, leave **Voice** on **None**, keep the default [Qwen3-TTS Base model](https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit) and click **Save**.
3. Click **Speak** on a short reply. The first use may download model files from Hugging Face and take longer. Allow extra disk space and memory. The worker unloads after ten idle minutes.
4. Optionally set **Voice folder** to a separate folder containing clips you have permission to use. A matching transcript, such as `sample.txt` beside `sample.wav`, supplies the reference text. Keep these files outside the source folder.

## Troubleshooting

| Symptom | What to try |
| --- | --- |
| Missing `node:sqlite` or an unknown Node option | Check `node -v` and the PATH line in step 1 in the same Terminal window. |
| `spawn llama-server ENOENT` | Paste the output of `command -v llama-server` into **llama-server binary**. |
| Backend rejects a flag | Run `brew upgrade llama.cpp` and check the configured binary. An old custom build on PATH can shadow Homebrew. |
| Empty model picker | Use **Folders** in the picker. Check the expanded path, file extension and read permissions, then reopen the picker. |
| Port in use | Run `LLAMAPACK_PORT=7861 npm run open` to change the UI port. The backend port is separate. |
| Model fails to fit | Try a smaller quantization or context, lower prompt cache RAM, or disable vision if unneeded. |
| Missing Python module or Metal device | Verify the printed interpreter path and imports above. Use a native Apple silicon shell on a Mac with Metal access. Recreate the virtual environment after moving the folder or replacing Python. |

## Updates and backups

Stop LlamaPack first. Back up your entire private [data directory](privacy.md), including images, outside the repository. For a Git clone, run `git pull --ff-only` in the source directory. For a fresh ZIP, point `LLAMAPACK_DATA` at the same private directory before starting. Recreate the optional virtual environment for the new folder. Never submit your backup with a bug report.
