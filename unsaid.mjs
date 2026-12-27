#!/usr/bin/env node
import { parseArgs } from 'node:util';

const API_URL = 'https://discord.com/api/v9';
const DISCORD_EPOCH = 1420070400000n;
const PAGE_SIZE = 100;
const PAGE_DELAY_MS = 800;
const DELETE_DELAY_MS = 1500;
const DELETE_JITTER_MS = 500;
const NETWORK_RETRY_MS = 10_000;
const COUNTDOWN_SECONDS = 5;
const PROGRESS_EVERY = 25;

// Default messages and replies. System messages (calls, pins...) can't be deleted.
const DELETABLE_TYPES = new Set([0, 19]);

const USAGE = `Usage: unsaid [CHANNEL_ID | URL] [--before YYYY-MM-DD | --all] [--dry | --run]

Options:
  --before <date>  Only delete messages sent before this date (local midnight)
  --all            Delete all your messages
  --dry            List matching messages without deleting anything
  --run            Delete matching messages
  -h, --help       Show this help

Missing options are asked interactively.
The token is read from DISCORD_TOKEN, or asked with hidden input.`;

const COLORS = {
  mauve: [203, 166, 247],
  green: [166, 227, 161],
  red: [243, 139, 168],
  peach: [250, 179, 135],
  grey: [108, 112, 134],
};

const ICONS = {
  mauve: '🦇',
  grey: '🌙',
  green: '🍡',
  peach: '🌸',
  red: '🍜',
  prompt: '🥮',
};

const paint = (color, text) =>
  `\x1b[38;2;${COLORS[color].join(';')}m${text}\x1b[0m`;
const log = (text, color = 'mauve') =>
  console.log(paint(color, `${ICONS[color]} ${text}`));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const toDay = (iso) => iso.slice(0, 10);

function fail(text) {
  log(text, 'red');
  process.exit(1);
}

// ---------- Input ----------

function prompt(question, { hidden = false } = {}) {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) {
    fail('No interactive terminal, pass every option as a flag.');
  }

  return new Promise((resolve) => {
    let input = '';
    stdout.write(paint('mauve', `${ICONS.prompt} ${question}`));

    const onData = (chunk) => {
      const keys = chunk.replace(/\x1b\[[0-9;]*[~A-Za-z]/g, '');
      for (const key of keys) {
        if (key === '\r' || key === '\n') {
          done();
          resolve(input.trim());
          return;
        }
        if (key === '\u0003') {
          done();
          process.exit(130);
        }
        if (key === '\u007f') {
          if (input && !hidden) stdout.write('\b \b');
          input = input.slice(0, -1);
          continue;
        }
        if (key < ' ') continue;
        input += key;
        if (!hidden) stdout.write(key);
      }
    };

    const done = () => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
    };

    stdin.setEncoding('utf8');
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

async function ask(question, parse) {
  while (true) {
    const value = parse(await prompt(question));
    if (value !== undefined) return value;
    log('Invalid value, try again.', 'red');
  }
}

// ---------- Parsing ----------

const parseChannelId = (value) => value.match(/(\d{17,20})\/?$/)?.[1];

function parseDate(value) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;

  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  const isRealDate =
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day;

  return isRealDate ? date : undefined;
}

function parseMode(value) {
  const mode = value.toLowerCase();
  if (['', 'd', 'dry'].includes(mode)) return false;
  if (['r', 'run'].includes(mode)) return true;
  return undefined;
}

const sanitizeToken = (value) => value.replace(/[^\w.-]/g, '');

const toSnowflake = (date) =>
  ((BigInt(date.getTime()) - DISCORD_EPOCH) << 22n).toString();

function formatDuration(minutes) {
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}min`;
}

// ---------- Options ----------

function readArgs() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        before: { type: 'string' },
        all: { type: 'boolean' },
        dry: { type: 'boolean' },
        run: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    log(error.message, 'red');
    console.log(USAGE);
    process.exit(1);
  }
}

async function resolveOptions() {
  const { values, positionals } = readArgs();

  if (values.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (values.run && values.dry) fail('Use either --run or --dry, not both.');
  if (values.all && values.before !== undefined) {
    fail('Use either --all or --before, not both.');
  }

  const [target] = positionals;
  const channelId =
    target === undefined
      ? await ask('Channel ID or URL: ', parseChannelId)
      : (parseChannelId(target) ??
        fail(`Invalid channel ID or URL: ${target}`));

  let cutoff = null;
  if (values.before !== undefined) {
    cutoff =
      parseDate(values.before) ?? fail('Invalid date, expected YYYY-MM-DD.');
  } else if (!values.all) {
    cutoff = await ask(
      'Only delete messages before a date? (YYYY-MM-DD, empty = all): ',
      parseDate,
    );
  }

  const run =
    values.run ??
    (values.dry
      ? false
      : await ask('Mode: [d]ry run or [r]un? (d): ', parseMode));

  const token =
    process.env.DISCORD_TOKEN ||
    sanitizeToken(await prompt('Token (hidden): ', { hidden: true }));
  if (!token) fail('No token provided.');

  return { channelId, cutoff, run, token };
}

// ---------- Discord API ----------

function createClient(token) {
  const headers = { Authorization: token, 'Content-Type': 'application/json' };

  async function request(method, path) {
    while (true) {
      let response;
      try {
        response = await fetch(`${API_URL}${path}`, { method, headers });
      } catch (error) {
        const reason = error.cause?.code ?? error.message;
        log(`Network error (${reason}), retrying in 10s`, 'peach');
        await sleep(NETWORK_RETRY_MS);
        continue;
      }

      if (response.status !== 429) return response;

      const { retry_after = 5 } = await response.json().catch(() => ({}));
      log(`Rate limited, waiting ${retry_after}s`, 'peach');
      await sleep(retry_after * 1000 + 250);
    }
  }

  async function getJson(path, errorMessage) {
    const response = await request('GET', path);
    if (!response.ok) throw new Error(`${errorMessage} (${response.status})`);
    return response.json();
  }

  return {
    getMe: () => getJson('/users/@me', 'Token rejected'),

    getChannel: (channelId) =>
      getJson(`/channels/${channelId}`, 'Channel not found or not accessible'),

    getMessages: (channelId, before) => {
      const query = new URLSearchParams({ limit: PAGE_SIZE });
      if (before) query.set('before', before);
      return getJson(
        `/channels/${channelId}/messages?${query}`,
        'Could not fetch messages',
      );
    },

    deleteMessage: (channelId, messageId) =>
      request('DELETE', `/channels/${channelId}/messages/${messageId}`),
  };
}

function describeChannel(channel) {
  const members = (channel.recipients ?? []).map((user) => user.username);
  if (channel.type === 1) return `DM with ${members.join(', ') || '?'}`;
  if (channel.type === 3)
    return `group "${channel.name || members.join(', ')}"`;
  return `#${channel.name ?? channel.id}`;
}

// ---------- Purge ----------

async function* findOwnMessages(client, channelId, userId, cutoff, stats) {
  // Starting from the cutoff's snowflake skips every newer message
  let before = cutoff ? toSnowflake(cutoff) : null;

  while (true) {
    const page = await client.getMessages(channelId, before);
    if (!page.length) return;

    stats.scanned += page.length;
    before = page.at(-1).id;

    for (const message of page) {
      const isOwn = message.author.id === userId;
      const isDeletable = DELETABLE_TYPES.has(message.type);
      const isBeforeCutoff = !cutoff || new Date(message.timestamp) < cutoff;
      if (isOwn && isDeletable && isBeforeCutoff) yield message;
    }

    await sleep(PAGE_DELAY_MS);
  }
}

async function purge({ client, channelId, userId, cutoff, run, shouldStop }) {
  const stats = {
    scanned: 0,
    matched: 0,
    failed: 0,
    oldest: null,
    newest: null,
  };
  const messages = findOwnMessages(client, channelId, userId, cutoff, stats);

  try {
    for await (const message of messages) {
      if (shouldStop()) break;

      stats.newest ??= message.timestamp;
      stats.oldest = message.timestamp;

      if (!run) {
        stats.matched++;
        const preview = (message.content || '[attachment / embed]')
          .replace(/\s+/g, ' ')
          .slice(0, 80);
        console.log(
          paint('grey', `   [dry] ${toDay(message.timestamp)}  ${preview}`),
        );
        continue;
      }

      const response = await client.deleteMessage(channelId, message.id);
      if (response.ok) {
        stats.matched++;
        if (stats.matched % PROGRESS_EVERY === 0) {
          const last = toDay(message.timestamp);
          log(`${stats.matched} messages deleted... (last: ${last})`, 'green');
        }
      } else {
        stats.failed++;
        log(`Failed to delete ${message.id} (${response.status})`, 'red');
      }

      await sleep(DELETE_DELAY_MS + Math.random() * DELETE_JITTER_MS);
    }
  } catch (error) {
    log(error.message, 'red');
  }

  return stats;
}

async function countdown(shouldStop) {
  for (let s = COUNTDOWN_SECONDS; s > 0 && !shouldStop(); s--) {
    const text = `\r${ICONS.peach} Deleting for real in ${s}s... (Ctrl+C to cancel) `;
    process.stdout.write(paint('peach', text));
    await sleep(1000);
  }
  process.stdout.write('\n');
}

function printSummary(stats, run, stopped) {
  const action = run ? 'deleted' : 'to delete';
  const range = stats.newest
    ? `, from ${toDay(stats.oldest)} to ${toDay(stats.newest)}`
    : '';
  const suffix = stopped ? ' (stopped manually)' : '';

  log(
    `Done: ${stats.scanned} scanned, ${stats.matched} ${action}${range}, ${stats.failed} failed${suffix}`,
    'green',
  );

  if (!run && stats.matched > 0) {
    const averageMs = DELETE_DELAY_MS + DELETE_JITTER_MS / 2;
    const minutes = Math.ceil((stats.matched * averageMs) / 60_000);
    log(
      `Estimated time for a real run: about ${formatDuration(minutes)}`,
      'grey',
    );
  }
}

// ---------- Main ----------

async function main() {
  const { channelId, cutoff, run, token } = await resolveOptions();

  let stopRequested = false;
  const shouldStop = () => stopRequested;
  process.on('SIGINT', () => {
    if (stopRequested) process.exit(130);
    stopRequested = true;
    console.log();
    log(
      'Stopping after the current message... (Ctrl+C again to force)',
      'peach',
    );
  });

  const client = createClient(token);
  const me = await client.getMe();
  const channel = await client.getChannel(channelId);

  const scope = cutoff
    ? `messages before ${cutoff.toLocaleDateString('en-GB')}`
    : 'all your messages';
  log(`Logged in as ${me.username}`);
  log(`${describeChannel(channel)}, ${scope}${run ? '' : ' (dry run)'}`);

  if (run) await countdown(shouldStop);

  const stats = await purge({
    client,
    channelId,
    userId: me.id,
    cutoff,
    run,
    shouldStop,
  });

  printSummary(stats, run, stopRequested);
}

main().catch((error) => fail(error.message));
