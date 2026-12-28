# Feature map

What the hub does, as its user sees it, where that lives, and the tests that prove it. `test/featureMap.test.ts` checks that every test named here exists and that every browser test has a row.

When you add or change a feature, update its row. A row without a test is a bug.

## Channels

| Feature                                                               | How you get there                                | Code                          | Tests                                                                                                                                                 |
| --------------------------------------------------------------------- | ------------------------------------------------ | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Make a channel from a link to an issue or pull request                | **New**, or a GitHub address with the hub's host | `app.ts`, `NewChannel.tsx`    | "copies the whole issue, already read", "reads every page of a long issue", "an address copied from GitHub opens its channel, and settings work"      |
| One channel per issue                                                 | The same link again                              | `store.createChannel`         | "the same issue gets one channel, whatever the link looks like"                                                                                       |
| A wrong link leaves nothing behind                                    | **New**                                          | `app.ts`                      | "an issue that GitHub can't show leaves no channel behind"                                                                                            |
| Rename, mark done, reopen, remove                                     | The channel's top row and its settings           | `store.ts`, `ChannelPane.tsx` | "reading clears the count, renaming keeps the issue, removing forgets the copy", "an address copied from GitHub opens its channel, and settings work" |
| Only channels are listed, the rest is folded under **Other activity** | The list                                         | `store.state`, `Sidebar.tsx`  | "an issue without a channel only shows under other activity", "an answer shows up by itself, and other activity stays folded"                         |

## Turns

| Feature                                                  | How you get there                      | Code                               | Tests                                                                                                                                   |
| -------------------------------------------------------- | -------------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| My words hand the turn to the agent, a tag hands it back | The list, and under the channel's name | `store.#moveTurn`, `text.mentions` | "my comment hands it to the agent, and only a tag hands it back", "whose turn it is doesn't depend on the order in which events arrive" |
| A stranger changes nothing                               |                                        | `github.kindOf`                    | "a stranger changes nothing, even with a tag"                                                                                           |
| Posts in my name by another app count as an agent's      |                                        | `github.kindOf`                    | "a comment in my name through Claude's own app counts as an agent's"                                                                    |
| Edits: mine count, others' edits of my words are marked  |                                        | `store.#receiveKnown`              | "my own edit calls the agent, somebody else's edit of my words doesn't", "an agent that adds a tag while editing hands it over"         |
| Done goes quiet until an agent or I write                | **Done**                               | `store.setStatus`                  | "done goes quiet until an agent or I write again"                                                                                       |
| An agent that says nothing for six hours stands out      | The list                               | `time.silence`                     | "times are short", "sign in, make channels, answer an agent"                                                                            |

## Messages from GitHub

| Feature                                                                  | How you get there | Code                               | Tests                                                                                                                                                                                 |
| ------------------------------------------------------------------------ | ----------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Take events that claw forwards, if they are signed                       | claw              | `signature.ts`, `github.readEvent` | "an event with a wrong signature changes nothing", "events that the hub has no use for are taken and ignored"                                                                         |
| Events may come twice, late or in any order                              | claw              | `store.receive`                    | "the same event twice is one message and one signal", "an old event after a newer one keeps the newer text", "whatever happens on the way, the hub ends up showing what GitHub shows" |
| Deleted stays deleted                                                    |                   | `store.receiveDeletion`            | "a deleted comment stays deleted, even if its first event comes last", "a late edit of a deleted comment is taken without bringing it back"                                           |
| Catch up on what never arrived                                           | Open the page     | `courier.catchUp`                  | "finds what claw couldn't deliver, once", "reading everything again notices a deleted comment"                                                                                        |
| Comment text is safe to show                                             | A channel         | `markdown.ts`                      | "nothing in a comment can run or restyle the page", "a stranger's picture doesn't load by itself", "a hostile comment can't run anything"                                             |
| Indented and marked lines wrap under their text                          | A channel         | `markdown.ts`                      | "a line with an indent or a mark keeps both apart from its text, so it can wrap", "a long answer opens at its start, and its marked lines wrap under their text"                      |
| A channel opens at the first new message, and follows the end once there | A channel         | `useFollowEnd.ts`                  | "a long answer opens at its start, and its marked lines wrap under their text", "a message that GitHub refuses stays, and can be sent again"                                          |

## Messages to GitHub

| Feature                                                                | How you get there      | Code                                     | Tests                                                                                                                                                                                                       |
| ---------------------------------------------------------------------- | ---------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Post as me, and answer before GitHub does                              | The box                | `store.enqueue`, `courier.post`          | "posts as me, hands the turn over, and its own event changes nothing", "the answer goes out before GitHub is asked", "sign in, make channels, answer an agent"                                              |
| Quick replies fill the box                                             | The chips over the box | `text.parseQuickReplies`, `Composer.tsx` | "quick replies come from claw's hidden block", "sign in, make channels, answer an agent"                                                                                                                    |
| Never twice by itself                                                  |                        | `courier.ts`                             | "the hub never posts a message twice by itself", "a message that never arrived stays unsure and is never sent again by itself", "sending again looks first, so a comment that showed up late isn't doubled" |
| The hub knows its own message when it comes back, even after a restart |                        | `store.#findUnconfirmed`                 | "its own comment coming back is recognized and doesn't call the agent again", "one message of mine calls the agent once, in whatever order and however often it arrives"                                    |
| A refusal keeps the text                                               | The message itself     | `courier.ts`, `Message.tsx`              | "a refusal keeps the text, says why, and can be dropped", "a message that GitHub refuses stays, and can be sent again"                                                                                      |
| A message written while the hub is away is kept and sent once          | The box                | `hub.ts` in `src/web`                    | "a deploy of the hub loses nothing and doubles nothing"                                                                                                                                                     |

## Live updates

| Feature                                             | How you get there | Code                    | Tests                                                                                         |
| --------------------------------------------------- | ----------------- | ----------------------- | --------------------------------------------------------------------------------------------- |
| A signal without text makes the page ask right away |                   | `sockudo.ts`, `live.ts` | "an answer shows up by itself, and other activity stays folded", "a subscription", "an event" |
| The live line outlasts a deploy and mends itself    |                   | `live.ts`               | "the live line outlasts a deploy, and mends itself after a failed start"                      |

## Signing in and running it

| Feature                                                  | How you get there | Code        | Tests                                                                                                                                                    |
| -------------------------------------------------------- | ----------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Only one GitHub account gets in                          | The first page    | `app.ts`    | "brings me in and back to where I was", "turns everyone else away", "a cookie for another account, or sealed with another secret, opens nothing"         |
| Another site can't act through my browser                |                   | `app.ts`    | "a request without the page's header can't change anything", "a callback that this browser didn't ask for is refused", "the way back stays on this site" |
| Secrets stay out of logs and the database                |                   | `secret.ts` | "a secret doesn't show itself", "a deploy of the hub loses nothing and doubles nothing"                                                                  |
| Wrong settings stop the start, with every problem listed |                   | `config.ts` | "every problem is listed at once"                                                                                                                        |
| Usable by keyboard and screen reader                     | Every screen      | `src/web`   | "sign in, make channels, answer an agent"                                                                                                                |

## A session on my own computer

A trial, with Claude Code's mod in `mod`.

| Feature                                                 | How you get there | Code                    | Tests                                                                                                                                                                                                               |
| ------------------------------------------------------- | ----------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tie a session to a channel                              | `/hub` and a link | `mod/hooks/register.ts` | "a message in the hub starts a turn in the session, and the answer goes back", "a link that can't be followed says why and changes nothing", "a link may be the short form, a pull request, or have the hub's host" |
| A message waits while Claude works, and isn't lost      |                   | `register.look`         | "messages written while Claude works wait, and arrive in order", "a message isn't lost when the user stops the turn it waits for", "trouble on the way shows, loses nothing and ends by itself"                     |
| Only my own words start a turn                          |                   | `thread.newsFor`        | "only the user's own words start a turn"                                                                                                                                                                            |
| The tie outlasts a restart, `/clear` and other sessions |                   | `register.pickUp`       | "a restarted session goes on, and gets what was written in between, once", "another session on the same computer hears nothing", "/clear keeps it, and /resume takes the other session's", "/hub off ends it"       |

## Known limits

- CI loads the mod in the real Claude Code, but without a sign-in, so no test has seen a message start a real turn.
- Reviews and comments on lines of a pull request aren't copied.
- The hub can only catch up while the page is open, because the GitHub sign-in stays in the browser.
- The tests use a stand-in for Sockudo that checks signatures the way Pusher's protocol describes. No test talks to a real Sockudo or to GitHub itself.
