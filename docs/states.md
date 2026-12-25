# States

## A message on its way to GitHub

`src/shared/outbox.ts` holds these steps. The store refuses every other one, and `test/featureMap.test.ts` keeps this drawing equal to the code.

```mermaid
stateDiagram-v2
  queued --> sending
  sending --> sent
  sending --> unsure
  sending --> failed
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

- **`unsure` to `queued`** happens only when a person asks, and only after the hub has looked for the comment on the issue.
- **`sent` to `unsure`** corrects a mix-up between two messages with the same text.
- **A restart** turns `sending` into `unsure`.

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
