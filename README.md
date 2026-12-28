# hub

One calm place to talk with my agents. Each channel is bound to one GitHub issue or pull request, and only the channels I make are listed.

![A channel on a desktop, with the list of channels beside it](https://raw.githubusercontent.com/dtinth/hub/screenshots/desktop-4-your-turn.png)

## What it does

- **Channels:** paste a link to an issue, and its conversation opens here. What I write goes to the issue as me. What an agent writes on the issue shows up here.
- **Turns:** the list says whose turn it is. When I write, it's the agent's turn. When an agent tags me, it's mine. Nobody else changes it.
- **Other activity:** issues without a channel stay folded. One tap makes one a channel.
- **Live:** the page asks for news every minute, and a signal from [Sockudo](https://sockudo.io/) makes it ask right away.

GitHub keeps the real conversation. If the hub is down, my agents and I go on there.

## How it fits together

```
GitHub ──webhook──▶ claw ──signed copy──▶ hub ──"something new"──▶ Sockudo ──▶ page
   ▲                                       │ ▲                                  │
   └────────── my comment, as me ──────────┘ └────── what's new? / send ────────┘
```

- **[claw](https://github.com/dtinth/claw) forwards every GitHub event** to `/events/github` and tries again for two minutes, which covers a deploy.
- **The hub never holds my GitHub sign-in.** It stays in an encrypted cookie in my browser. So the hub posts, and catches up on what it missed, only while I have the page open.
- **A signal carries no text.** Sockudo only learns that something changed.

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

| Variable               | Needed             | What it is                                                                                                                               |
| ---------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `BASE_URL`             | Yes                | The hub's address, such as `https://hub.example.com`                                                                                     |
| `SESSION_SECRET`       | Yes                | Encrypts the sign-in cookie. Make one with `openssl rand -hex 32`                                                                        |
| `EVENT_SECRET`         | Yes                | Signs what claw forwards. Make another one, and give it to claw too                                                                      |
| `GITHUB_CLIENT_ID`     | Yes                | From the OAuth app                                                                                                                       |
| `GITHUB_CLIENT_SECRET` | Yes                | From the OAuth app                                                                                                                       |
| `SOCKUDO_URL`          | For live updates   | Where browsers reach Sockudo, such as `https://sockudo.example.com`                                                                      |
| `SOCKUDO_APP_ID`       | With `SOCKUDO_URL` | The app's ID                                                                                                                             |
| `SOCKUDO_APP_KEY`      | With `SOCKUDO_URL` | The app's key. The page gets to see it                                                                                                   |
| `SOCKUDO_APP_SECRET`   | With `SOCKUDO_URL` | The app's secret                                                                                                                         |
| `SOCKUDO_API_URL`      | No                 | Where the hub itself reaches Sockudo, if that is another address                                                                         |
| `ALLOWED_LOGIN`        | No                 | The only GitHub account that may sign in. `dtinth` unless set                                                                            |
| `AGENT_LOGINS`         | No                 | Accounts that count as agents, with commas. `dtinth-claw[bot]` unless set                                                                |
| `OWN_APPS`             | No                 | Apps through which I comment by hand, by slug. A comment in my name through any other app counts as an agent's. `dtinth-claw` unless set |
| `GITHUB_SCOPES`        | No                 | `public_repo` unless set. Private repositories need `repo`                                                                               |
| `PORT`                 | No                 | `8787` unless set                                                                                                                        |

### 4. The volume

Mount one at `/data`. It holds `hub.db`, with the channels, the turns and the messages on their way out. Back it up.

### 5. claw

Give claw two more settings, and deploy it.

- `EVENT_FORWARD_URL`: `https://hub.example.com/events/github`
- `EVENT_FORWARD_SECRET`: the same value as the hub's `EVENT_SECRET`

claw's GitHub App has to be subscribed to **Issue comment**. With **Issues** and **Pull request** as well, the hub also notices when an issue is opened, closed or renamed.

For a repository where claw isn't installed, the open channel asks GitHub once a minute instead.

## Rules worth knowing

- **Who counts as me:** my account, unless GitHub says that another app posted in my name. Claude's own GitHub connection does that, so its comments count as an agent's.
- **Edits:** my own edit hands the turn to the agent. Somebody else's edit of my comment doesn't, and it is marked.
- **A post that GitHub doesn't confirm** is marked "Not sure it arrived". The hub looks for it on the issue, and never sends it again by itself.
- **Done** goes quiet until an agent or I write again.
- **Not copied yet:** reviews and comments on lines of a pull request.

## A session on my own computer

A trial. The mod in [`mod`](mod) ties a running Claude Code session to a channel. What I write there starts a turn in the session, and Claude answers there as the bot.

It needs Claude Code 2.1.299 or later, `gh`, and [`claw`](https://github.com/dtinth/claw) with a grant for the repository.

```sh
claude plugin install hub-channel --marketplace dtinth/hub
```

Then, in a session, `/hub` and the link to the channel's issue. The tie lasts as long as the session, also when the session restarts. `/hub` alone says how it is, and `/hub off` ends it.

- **It asks GitHub every five seconds,** through claw. The hub isn't involved yet, so this works with the hub as it is deployed.
- **While Claude works, a message waits** for the end of the turn.
- **After I stop a turn with Esc,** messages wait until I type something in the session. That is Claude Code's rule for every mod.
- **It runs inside the session.** When the session's process has stopped, nothing listens. What I wrote meanwhile arrives when the session runs again.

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
