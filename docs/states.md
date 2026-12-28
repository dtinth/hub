# States

## A message on its way out

`src/shared/outbox.ts` holds these steps. The store refuses every other one, and `test/featureMap.test.ts` keeps this drawing equal to the code. What GitHub means here is dev-null.sh for an agent's answer in a channel for a thread there.

```mermaid
stateDiagram-v2
  queued --> sending
  sending --> sent
  sending --> unsure
  sending --> failed
  sending --> queued
  unsure --> sent
  unsure --> unsure
  unsure --> queued
  failed --> queued
  sent --> unsure
```

| State     | What it means                                     | What the page shows       |
| --------- | ------------------------------------------------- | ------------------------- |
| `queued`  | Saved. Nobody has asked GitHub yet                | Waiting                   |
| `sending` | GitHub has been asked                             | Sending                   |
| `sent`    | It is a comment on GitHub                         | The comment               |
| `unsure`  | GitHub didn't answer, so the comment may be there | Not sure it arrived       |
| `failed`  | GitHub refused it                                 | Not sent, with the reason |

- **`unsure` to `queued`** happens to my own messages only when I ask, and only after the hub has looked for the comment on the issue. An agent's answer goes back in line by itself each minute, because claw and the dev-null.sh bridge look before they post again.
- **`sending` to `queued`** happens when claw says that it posted nothing and wants a new pass. The hub gets one the next time I open the page. It also happens when the bridge no longer takes the hub's token.
- **`unsure` to `failed`,** through `queued` and `sending`, happens to an answer for dev-null.sh when the bridge has named a problem for an hour.
- **`sent` to `unsure`** corrects a mix-up between two messages with the same text.
- **A restart** turns `sending` into `unsure`.

## A wake-up call for an agent

`src/shared/wake.ts` holds these steps, and the same test compares them with this drawing.

```mermaid
stateDiagram-v2
  waiting --> ringing
  waiting --> read
  ringing --> rung
  ringing --> waiting
  ringing --> failed
  ringing --> read
  rung --> read
  failed --> read
```

| State     | What it means                               | What the page shows |
| --------- | ------------------------------------------- | ------------------- |
| `waiting` | Nobody has tried to wake the agent yet      | Waiting to be woken |
| `ringing` | A box, or the session itself, has taken it  | Waking up           |
| `rung`    | The session got it, and hasn't answered yet | Woken, and when     |
| `failed`  | It can't be woken, and the reason is known  | Couldn't be woken   |
| `read`    | The agent has read its channels since       | Looked in, and when |

- **One waiting call per agent.** Another message changes nothing about it. When a box takes the call, the hub puts every word of mine into it that the agent hasn't heard, in order.
- **A message while the call is `ringing` or `rung`** makes a new one. The agent may have looked just before the message came.
- **`ringing` to `waiting`** happens when it may work later, when the box that took the call has been silent for ten minutes, when a session with the mod doesn't say any more that it holds the call, or when another session has taken the name over. If a newer call waits already, this one becomes `read` instead, because the newer one does for both.
- **Tries get rarer:** after 1, 2, 5, 10, 15 and then every 30 minutes. After nine tries, about two hours, the call has failed. A new message starts over at once.
- **Words count as heard** once the session took them, and only if I didn't change them on the way. Then they are news again.
- **Reading ends every open call** of that agent, also a failed one.

## A session with the mod

| State      | What it means                                                                   |
| ---------- | ------------------------------------------------------------------------------- |
| Asked      | It has a token and shows a code. The hub knows both for ten minutes             |
| Listening  | I approved the code, and the session asked within the last minute               |
| Away       | It hasn't asked for a minute. Its calls go to a box, if there is one            |
| Not paired | I removed it, it left, or another session took its name. Its token is worthless |

- **One question at a time.** The hub holds it for 20 seconds, because Claude Code gives up after 30. A deploy ends it, and the session asks again.
- **A session that is open twice** has two that ask. The newer question wins, and the other one rests.
- **While a message waits for Claude to finish,** the session says so every 15 seconds. If its process ends before that, the message goes out again.

## Whose turn it is

```mermaid
stateDiagram-v2
  state "Nobody has started" as none
  state "Agent's turn" as agent
  state "Your turn" as me
  [*] --> none
  none --> agent: I write, or an agent writes
  none --> me: an agent tags me
  agent --> me: an agent tags me
  me --> agent: I write, or edit what I wrote
  agent --> done: I mark it done
  me --> done: I mark it done
  none --> done: I mark it done
  done --> agent: I write, or an agent writes
  done --> me: an agent tags me, or I reopen it
```

Anyone else's words change nothing. A late event never undoes the turn that a newer one set.
