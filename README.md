# 🦇 unsaid

_Take back what you said._

A small Node.js CLI that deletes **your own messages** from a Discord DM or group DM, either all of them or only those sent before a given date.

No dependencies, just Node.

> [!WARNING]
> This script uses your **user token** to call the Discord API on your behalf. Automating a user account goes against [Discord's Terms of Service](https://discord.com/terms) and can get your account suspended. It's rate limited on purpose, but use it at your own risk.
>
> Your token gives full access to your account: never share it, never commit it.

## Features

- Deletes only **your** messages, never anyone else's
- Works with DMs and group DMs
- Optional cutoff date (`--before`), or everything (`--all`)
- Dry run by default, with a preview and a time estimate
- Interactive prompts for anything you don't pass as a flag
- Hidden token input, or `DISCORD_TOKEN` environment variable
- Handles rate limits and network errors, stops cleanly on `Ctrl+C`

## Requirements

- Node.js 18.3 or later

## Usage

### Interactive

```sh
node unsaid.mjs
```

```
🥮 Channel ID or URL:
🥮 Only delete messages before a date? (YYYY-MM-DD, empty = all):
🥮 Mode: [d]ry run or [r]un? (d):
🥮 Token (hidden):
```

### With flags

```sh
# Preview every message you sent before Christmas Eve
node unsaid.mjs <CHANNEL_ID> --before 2026-12-24 --dry

# Delete all your messages
node unsaid.mjs <CHANNEL_ID> --all --run
```

| Option            | Description                                                               |
| ----------------- | ------------------------------------------------------------------------- |
| `<CHANNEL_ID>`    | Channel ID, or the full URL `https://discord.com/channels/@me/<ID>`       |
| `--before <date>` | Only delete messages sent before this date (local midnight, `YYYY-MM-DD`) |
| `--all`           | Delete all your messages                                                  |
| `--dry`           | List matching messages without deleting anything                          |
| `--run`           | Delete matching messages                                                  |
| `-h`, `--help`    | Show help                                                                 |

Real runs start with a 5 second countdown. Press `Ctrl+C` once to stop after the current message, twice to quit immediately.

### Install as a command

```sh
npm link
unsaid --help
```

## Finding the values

**Channel ID**: open the conversation on [discord.com/app](https://discord.com/app) and copy the number at the end of the URL (`/channels/@me/<ID>`). You can also paste the whole URL.

**Token**: on discord.com/app, open the developer tools, go to the **Network** tab, filter on `messages`, click any request to `discord.com/api` and copy the value of the `Authorization` request header.

To avoid pasting it on every run:

```sh
read -s "DISCORD_TOKEN?Token: "; export DISCORD_TOKEN   # zsh
read -s -p "Token: " DISCORD_TOKEN; export DISCORD_TOKEN # bash
```

Log out of discord.com when you're done to invalidate the token.

## Tips

- Deleting takes about 1.75 s per message to stay under Discord's rate limits, so a few thousand messages means a few hours. The dry run gives you an estimate.
- On macOS, keep the computer awake during long runs:

  ```sh
  caffeinate -i node unsaid.mjs <CHANNEL_ID> --all --run
  ```

- If a run gets interrupted, just start it again: it only finds the messages that are left.

## Limitations

- Other people's messages can't be deleted.
- System messages (calls, pins, members joining or leaving a group) are skipped, since Discord doesn't allow deleting them.
