# Working on the hub

The hub speaks in Thai's name on public issues, and for his agents there and on dev-null.sh. The worst mistakes are posting something twice, losing something he wrote, and telling him that an agent waits when it doesn't. The rules below make those hard to make.

## Checks

```sh
pnpm check   # format, lint, types
pnpm test    # unit tests, and random afternoons made up by fast-check
pnpm build && pnpm e2e   # the built hub in real browsers
```

All of them run in CI, which also builds the image and starts it.

## Where things go

| Folder       | Holds                                                            | May import    |
| ------------ | ---------------------------------------------------------------- | ------------- |
| `src/shared` | Types and pure functions for both sides                          | Nothing else  |
| `src/server` | The hub                                                          | `src/shared`  |
| `src/web`    | The page                                                         | `src/shared`  |
| `src/box`    | The program that wakes sessions on a box                         | `src/shared`  |
| `mod`        | What runs inside a session of Claude Code                        | Its own files |
| `dev`        | Stand-ins for GitHub, claw, dev-null.sh, Sockudo and Claude Code | Anything      |

Lint enforces this. `docs/feature-map.md` says where each feature lives, `docs/states.md` draws the states.

## Rules

1. **A correction becomes a check.** When a review or a bug finds a mistake, add the lint rule, type, database constraint or test that would have caught it, in the same pull request. Give a lint rule a message that says what to do instead.
2. **Every feature has a row in `docs/feature-map.md`,** with the tests that prove it. `test/featureMap.test.ts` fails when a named test doesn't exist, or when a browser test has no row.
3. **Save first, then act.** The store writes a message and its turn in one transaction before anyone posts or answers.
4. **Nothing is posted twice.** A post without an answer is `unsure`. Only a person sends their own message again. An agent's goes again by itself, but only through claw or dev-null-bridge, which look first.
5. **Outbox states change through `src/shared/outbox.ts`, and wake-ups through `src/shared/wake.ts`.** Add a step there first.
6. **Secrets are `Secret`.** Pass it on. Lint says which files may open one, and the browser tests look for secrets in the logs and the database.
7. **Migrations only grow.** Never change an entry in `src/server/db.ts` that has shipped.
8. **Effects live in `src/web/hooks`.** Components derive what they show.
9. **Comments say why, never what.** If one explains what the code does, change the code.
10. **An agent only gets words that are certainly Thai's or an agent's.** Everything else is counted, never shown. Names and session IDs go through `src/shared/agents.ts`, because they end up in commands.
11. **Only `src/box/claude.ts` knows how Claude is woken,** and only `src/box/process.ts` starts programs. Values travel as arguments or environment variables, never inside a line that a shell reads. When Claude Code turns out to behave in another way, change `dev/claude.ts` first, so that a test fails.
12. **The mod in `mod/` runs where Node isn't.** It is copied to a computer by itself, so it imports only its own files, and it reaches the world only through `$`, which `mod/hooks/api.ts` describes. `claude plugin validate mod` checks that against the real Claude Code, `dev/fakeSession.ts` stands in for it in the tests, and CI runs both the test kit and a real process. After a change, raise the version in `mod/.claude-plugin/plugin.json`, or nobody gets it.
13. **Anyone may ask for a code, and only Thai can use one.** Whatever comes in at `/session/ask` is shown to him and nothing else.
14. **Links to conversations and their names go through `src/shared/threads.ts`,** and only `src/server/github.ts` and `src/server/devnull.ts` know how each site's data looks. `dev/fakeBridge.ts` answers like dtinth/dev-null-bridge does, so when that changes, change it first.
15. **Pull requests carry evidence:** what was run, and pictures when the page changes. CI keeps the pictures of its last run on the `screenshots` branch.
