/** `pnpm dev:fake` after `pnpm build`: the hub with made-up issues, and nothing real behind it. */
import { FakeWorld } from "./fakeWorld.ts";

const world = await new FakeWorld().start(Number(process.env["PORT"] ?? 8787));
const { sidebar, noise } = world.sample();
world.github.comment(noise, "dtinth-claw[bot]", "Bumped 3 packages.");
const thread = world.sampleThread();
console.log(`Open ${world.url} and make a channel for ${sidebar.repo}#${sidebar.number}.`);
console.log(`Or for a thread on dev-null.sh: ${thread.id}`);

process.once("SIGINT", () => void world.stop());
