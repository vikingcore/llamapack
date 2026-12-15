# Privacy and storage

[Overview](../README.md) · [Installation](installation.md) · [User guide](guide.md)

## What stays on this Mac

LlamaPack is a single-user application. It saves conversations so you can reopen them. It has no account, analytics service or automatic upload of chats or crash reports.

| Location | What to protect |
| --- | --- |
| `data/llamapack.db` and SQLite sidecars | Chats, reasoning, alternative replies, tool calls and results, prompts, rooms, agents, personas, settings, model paths and configured search API keys |
| `data/images/` | Attachments, avatars and imported artwork |
| `data/files/` | Default folder for opt-in file tools |
| `data/diagnostics.jsonl` and `.1` | Rotating local [generation diagnostics](guide.md#diagnosing-interrupted-generation), including timestamps, counters, random request IDs and status codes |
| Terminal and in-memory backend output | Diagnostics and operational details. Treat raw output, error messages and screenshots as sensitive. |
| Browser site data | Appearance, recent chat ID, model settings, room and comparison configuration, which can include prompt text |
| Folders you choose | GGUFs, voice clips and transcripts. Downloaded speech models also use the Hugging Face cache. |

The database has no app-level encryption. Deleting a chat does not guarantee deletion of attachments, cached data or backups. Clear site data for the app's origin separately when needed.

By default `data/` sits beside `package.json`. To keep new data outside the checkout, use the same environment variable every time you start the app. This example creates a separate private directory.

```sh
export LLAMAPACK_DATA="$HOME/Library/Application Support/LlamaPack"
mkdir -p -m 700 "$LLAMAPACK_DATA"
npm run open
```

Changing the path does not migrate old data. Stop the app before moving or backing up the entire directory. Never store private files under `public/`, which the server serves to browsers. Keep private directories out of shared drives and cloud sync.

## Network access

- The UI listens on `127.0.0.1:7860` and the managed model server uses `127.0.0.1:8181` by default. There is no authentication. Other processes on the Mac may access these services. Leave `LLAMAPACK_HOST` at its default and avoid port forwarding, tunnels and public hosting.
- Regular generation uses a local GGUF and a local server. Remote Markdown images appear as links. Following a link contacts its destination.
- All tools start disabled. Web search, page reads, Wikipedia, dictionary, weather, quotes and currency conversion can send requests to external services. Tool arguments are model-generated and may contain parts of your chat or file contents. Review arguments with **Ask first**. For offline use, leave those tools off.
- Share only a dedicated folder with file tools. They can put file contents into chat history and model context. Be especially careful when also enabling network tools.
- Speech starts disabled. When enabled, synthesis runs in a local Python process. Loading a model can contact Hugging Face to fetch metadata and weights. Leave speech off if you need to avoid these requests.

## Sharing code or reporting a bug

Use invented examples in a fresh data directory and a separate browser profile. Keep your actual chats, prompts, keys, raw logs, voice recordings and screenshots of personal sessions private. Do not attach an archive of your working folder.

`npm run release:source` creates a new folder under `dist/` from an explicit list of source files, tests, docs and bundled assets. It omits Git history and runtime data. It does not commit or upload anything. Review the exported files before publishing. The automated checks cannot recognize every personal detail someone might put in source code.

A Git commit includes author and committer metadata. Check [GitHub's email privacy settings](https://docs.github.com/en/account-and-profile/how-tos/email-preferences/setting-your-commit-email-address) and use a public project identity before making public commits. A public repository still displays its GitHub owner.
