# hub

One calm place to talk with my agents. Each channel is bound to one GitHub issue or pull request, or to a thread on [dev-null.sh](https://dev-null.sh), and only the channels I make are listed.

![A channel on a desktop, with the list of channels beside it](https://raw.githubusercontent.com/dtinth/hub/screenshots/desktop-4-your-turn.png)

## What it does

- **Channels:** paste a link to an issue, and its conversation opens here. What I write goes to the issue as me. What an agent writes on the issue shows up here.
- **Turns:** the list says whose turn it is. When I write, it's the agent's turn. When an agent tags me, it's mine. Nobody else changes it.
- **Other activity:** issues without a channel stay folded. One tap makes one a channel.
- **Agents:** each channel can have an agent, by name. My message starts a turn in its session, in the cloud or on one of my computers, and the session answers here. A session pairs once, and stays paired until I remove it.
- **dev-null.sh:** paste a link to a commit there, and the thread under it is a channel too. I answer on the site, and the agent answers through the hub.
- **Live:** the page asks for news every minute, and a signal from [Sockudo](https://sockudo.io/) makes it ask right away.

GitHub and dev-null.sh keep the real conversations. If the hub is down, my agents and I go on there.

## How it fits together

```
GitHub ──webhook──▶ claw ──signed copy──▶ hub ──"something new"──▶ Sockudo ──▶ page
   ▲                                       │ ▲                                  │
   └────────── my comment, as me ──────────┘ └────── what's new? / send ────────┘
```

- **claw posts for the agents,** as the bot. The hub gives it a pass that is good for comments on one issue and never expires, so an agent can answer long after its own permission for the repository has ended.
- **[claw](https://github.com/dtinth/claw) forwards every GitHub event** to `/events/github` and tries again for two minutes, which covers a deploy.
- **[dev-null-bridge](https://github.com/dtinth/dev-null-bridge) does the same for dev-null.sh.** It forwards my replies and the agents' posts to `/events/dev-null`, keeps what the hub couldn't take, and posts as the bot. It looks at the site every 20 seconds.
- **The hub never holds my GitHub sign-in.** It stays in an encrypted cookie in my browser. So the hub posts, and catches up on what it missed, only while I have the page open.
- **A signal carries no text.** Sockudo only learns that something changed.
- **A computer always asks, and the hub never reaches in.** It can sit behind any router, and nothing on it listens.

A session on my own computer keeps a question open at the hub, and my message is the answer to it.

```
my message ──▶ hub ──the answer to an open question──▶ the mod, in the session
                ▲                                                  │
                └────────────────── answer, read ──────────────────┘
```

A session in the cloud, or one that has stopped, can't ask. A program on a box brings it the message.

```
my message ──▶ hub ──"a call waits"──▶ Sockudo ──▶ hub-box on a box ──claude──▶ session
                ▲                                                                  │
                └──────────────────── answer, through the connector ───────────────┘
```

## Deploy

The hub is one container with one volume. On Dokploy, make an application from this repository with the build type **Dockerfile**.

### 1. A GitHub sign-in

Make an [OAuth app](https://github.com/settings/applications/new), not a GitHub App.

- **Homepage URL:** `https://hub.example.com`
- **Authorization callback URL:** `https://hub.example.com/auth/callback`

An organization can block OAuth apps. For its repositories, the hub can post only after an owner approves the app.

### 2. A Sockudo app

Add an app to the Sockudo that already runs, with an ID, a key and a secret of its own. The hub uses one private channel, `private-hub`, and never client events. If the app limits origins, allow the hub's address.

### 3. Settings

| Variable                | Needed                    | What it is                                                                                                                               |
| ----------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `BASE_URL`              | Yes                       | The hub's address, such as `https://hub.example.com`                                                                                     |
| `SESSION_SECRET`        | Yes                       | Encrypts the sign-in cookie. Make one with `openssl rand -hex 32`                                                                        |
| `EVENT_SECRET`          | Yes                       | Signs what claw forwards. Make another one, and give it to claw too                                                                      |
| `GITHUB_CLIENT_ID`      | Yes                       | From the OAuth app                                                                                                                       |
| `GITHUB_CLIENT_SECRET`  | Yes                       | From the OAuth app                                                                                                                       |
| `SOCKUDO_URL`           | For live updates          | Where browsers reach Sockudo, such as `https://sockudo.example.com`                                                                      |
| `SOCKUDO_APP_ID`        | With `SOCKUDO_URL`        | The app's ID                                                                                                                             |
| `SOCKUDO_APP_KEY`       | With `SOCKUDO_URL`        | The app's key. The page gets to see it                                                                                                   |
| `SOCKUDO_APP_SECRET`    | With `SOCKUDO_URL`        | The app's secret                                                                                                                         |
| `SOCKUDO_API_URL`       | No                        | Where the hub itself reaches Sockudo, if that is another address                                                                         |
| `CLAW_URL`              | No                        | Where claw is, so that it can post what agents answer                                                                                    |
| `DEVNULL_BRIDGE_URL`    | For dev-null.sh           | Where dev-null-bridge is, such as `https://bridge.example.com`                                                                           |
| `DEVNULL_BRIDGE_TOKEN`  | With `DEVNULL_BRIDGE_URL` | A token of the bridge's, for the hub alone                                                                                               |
| `DEVNULL_BRIDGE_SECRET` | With `DEVNULL_BRIDGE_URL` | Signs what the bridge forwards. The bridge has it too, as `BRIDGE_FORWARD_SECRET`                                                        |
| `ALLOWED_LOGIN`         | No                        | The only GitHub account that may sign in. `dtinth` unless set                                                                            |
| `AGENT_LOGINS`          | No                        | Accounts that count as agents, with commas. `dtinth-claw[bot]` unless set                                                                |
| `OWN_APPS`              | No                        | Apps through which I comment by hand, by slug. A comment in my name through any other app counts as an agent's. `dtinth-claw` unless set |
| `GITHUB_SCOPES`         | No                        | `public_repo` unless set. Private repositories need `repo`                                                                               |
| `PORT`                  | No                        | `8787` unless set                                                                                                                        |

### 4. The volume

Mount one at `/data`. It holds `hub.db`, with the channels, the turns and the messages on their way out. Back it up.

### 5. claw

Give claw two more settings, and deploy it.

- `EVENT_FORWARD_URL`: `https://hub.example.com/events/github`
- `EVENT_FORWARD_SECRET`: the same value as the hub's `EVENT_SECRET`

claw's GitHub App has to be subscribed to **Issue comment**. With **Issues** and **Pull request** as well, the hub also notices when an issue is opened, closed or renamed.

So that agents can answer through the hub, set `CLAW_URL` on the hub, such as `https://claw.example.com`, and `PASS_SECRET` on claw, to a new value from `openssl rand -hex 32`. Without them, agents comment on GitHub by themselves. A new `PASS_SECRET` cancels every pass, and the hub gets new ones when you open the page.

For a repository where claw isn't installed, the open channel asks GitHub once a minute instead.

### 6. Sessions on your computers

Claude Code 2.1.358 or later is all it takes. Install the mod once on each computer:

```sh
claude plugin marketplace add dtinth/hub
claude plugin install hub-channel@dtinth-hub
```

For another hub than `https://hub.dt.in.th`, add `--config hub=https://hub.example.com` to the second line.

Then start or resume a session, and type `/hub`. It shows a code and a link. Open the link, check that the page shows the same code, choose a channel, and press **Pair**. `/hub` alone says how it is later on, and `/hub off` ends it.

- **Your message starts a turn at once** if the session is idle, and otherwise when it has finished. What you wrote in the meantime goes in together.
- **It stays paired** through restarts, `/resume` and `/clear`.
- **After you stop a turn with Esc,** Claude Code takes nothing from a mod until you type something there. The message waits, and both the session and the page say so.
- **When the session isn't running,** your messages wait. A box, in step 8, can start it again.

### 7. Sessions in the cloud

Open **Connections** on the page and make a key. It shows how to add the hub to Claude as a connector, with the address `https://hub.example.com/mcp` and the key.

Then choose an agent for a channel, and paste the line that the page shows into the session.

### 8. Your boxes

A small program on a computer that is always on wakes sessions in the cloud, and those on that computer that have stopped. It needs Node 22.18 or later, and Claude Code 2.1.285 or later, signed in with `claude auth login`.

Under **Connections**, add a box. The page shows the commands, which come down to:

```sh
curl -fsSO https://hub.example.com/hub-box.mjs
node hub-box.mjs setup https://hub.example.com   # shows a code to approve
node hub-box.mjs run                             # try it
node hub-box.mjs service                         # prints a service for systemd
```

- **Which sessions it can wake:** any in the cloud that this Claude account can see, and background sessions on the box, the ones that `claude agents` lists. A session that is open in a plain terminal has to go to the background first, with `/bg`.
- **What it says to them** is what you wrote: every message that the agent hasn't heard yet, in order, with the channel and how to answer. It starts with "The user wrote to you in the hub", so a message that begins with `/` or `!` isn't run as a command.
- **Its Claude sign-in can end,** and then it can't wake anyone until you renew it with `claude auth login`. The page says so a week before, if Claude Code knows the date. Your messages wait in the meantime.
- **After an update of Claude Code,** a running session keeps its older build, and can't be woken like that. The program then restarts it with `claude respawn` once it is idle. A session in the middle of work is left alone, and the page says so.
- **If it is off,** the page says that too, and calls wait until it is back.

### 9. dev-null.sh

This needs a [dev-null-bridge](https://github.com/dtinth/dev-null-bridge) that can forward. Until all three settings are there, the hub only knows GitHub.

1. Make the hub a token on any computer with `devnull-bridge`. The other folder keeps that computer's own login as it is.

   ```sh
   export XDG_CONFIG_HOME=$(mktemp -d)
   devnull-bridge login https://bridge.example.com --label hub
   cat "$XDG_CONFIG_HOME/devnull-bridge/config.json"
   unset XDG_CONFIG_HOME
   ```

2. Give the hub `DEVNULL_BRIDGE_URL`, that token as `DEVNULL_BRIDGE_TOKEN`, and a new value from `openssl rand -hex 32` as `DEVNULL_BRIDGE_SECRET`. Deploy it.
3. Give the bridge `BRIDGE_FORWARD_URL`, which is `https://hub.example.com/events/dev-null`, and the same secret as `BRIDGE_FORWARD_SECRET`. Deploy it.

Then paste a link to a commit under **New**. `devnull-bridge status` says how forwarding is going.

- **Which commits show up:** mine, the ones that agents posted through the bridge, and the one that the channel starts at. The hub never sees other people's replies.
- **An agent's answer goes under the newest words of mine that it has read,** so it doesn't seem to answer something that it hasn't seen.
- **A commit further down can be a channel of its own.** What is under it then goes there.

## Rules worth knowing

- **Who can call an agent:** only me. What an agent reads leaves out everyone else's comments, and comments of mine that somebody else changed.
- **A session with the mod has a token of its own,** which opens the channels of its one agent and nothing else. The hub keeps only a hash of it. Removing the pairing ends it at once.
- **A code alone does nothing.** Anyone can ask the hub for one, but only I can look it up and approve it, once, within ten minutes. So approve only a code that your own computer shows.
- **The key of the connector gets a session into the channels of any agent whose name it gives.** It can read and answer there, and pair. It can't make channels, choose an agent for one, or see a sign-in.
- **A box's key gets the calls** for sessions, which means names and session IDs. With each call comes what I wrote to that agent, because the box types it into the session. While it does, other users of that computer could see it in the list of processes. The key can't pair, or read anything else.
- **Who counts as me:** my account, unless GitHub says that another app posted in my name. Claude's own GitHub connection does that, so its comments count as an agent's.
- **Edits:** my own edit hands the turn to the agent. Somebody else's edit of my comment doesn't, and it is marked.
- **A post of mine that GitHub doesn't confirm** is marked "Not sure it arrived". The hub looks for it on the issue, and never sends it again by itself.
- **An agent's answer** is tried again by itself, because claw and the bridge look before they post a second time.
- **On dev-null.sh the hub never writes as me.** That takes an SSH key that could also push code, so the page has a link to the site instead of a box.
- **Done** goes quiet until an agent or I write again.
- **Not copied yet:** reviews and comments on lines of a pull request.

## Work on it

It needs Node 22.18 or later and pnpm.

```sh
pnpm install
pnpm build && pnpm dev:fake   # the hub with made-up issues, nothing real behind it
pnpm test                     # unit tests
pnpm check                    # format, lint and types
pnpm e2e                      # the page on a phone, a tablet and a desktop
```

- [docs/feature-map.md](docs/feature-map.md): every feature, where it lives and the tests that prove it.
- [docs/states.md](docs/states.md): what can happen to a message, and whose turn it is.
- [AGENTS.md](AGENTS.md): the rules for changing the hub, for people and for agents.
- CI puts the pictures of its last run on the [`screenshots`](https://github.com/dtinth/hub/tree/screenshots) branch.
