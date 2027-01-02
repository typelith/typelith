// The status of a video player in a real browser. $CHROME names it; without one the tests say NOT RUN.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inBrowser, skip } from "../../lapis-capability-types/test/support/browser.mjs";

const watched = `
  const seen = [];
  const read = (async () => { for await (const now of player.status()) seen.push(now.state); })();
  const currentStatus = async () => { await using f = player.status(); return (await f.next()).value; };
  const until = async state => { for (let i = 0; i < 400 && seen.at(-1) !== state; i++) await new Promise(r => setTimeout(r, 20)); if (seen.at(-1) !== state) throw new Error(state + " never came: " + seen); };`;

test("a play() that the browser refuses rejects and changes nothing", { skip, timeout: 60_000 }, async t => {
  assert.deepEqual(await inBrowser(t, ["--autoplay-policy=document-user-activation-required"], `
    const player = await openVideo(tone(1)); ${watched}
    const refused = await player.play().then(() => "played", e => e.code);
    await new Promise(r => setTimeout(r, 200));
    return { refused, seen, status: await currentStatus() };`),
  { refused: "PERMISSION_DENIED", seen: ["paused"], status: { state: "paused" } });
});

test("the statuses from the start to the end of the player", { skip, timeout: 60_000 }, async t => {
  assert.deepEqual(await inBrowser(t, ["--autoplay-policy=no-user-gesture-required"], `
    const player = await openVideo(tone(1)); ${watched}
    await using pFeed = player.presentation();
    const video = (await pFeed.next()).value.element;
    await player.play();
    await until("playing");
    await player.seek(0.3);
    await new Promise(r => video.addEventListener("seeked", r, { once: true }));
    const afterSeek = [...seen];
    video.pause(); // as the browser does for its media buttons
    await until("paused");
    await player.play();
    await until("ended");
    await player.seek(0.2);
    await until("paused");
    const all = [...seen];
    await player.close();
    await read;
    const closed = [await player.status().next().catch(e => e.code)];
    return { afterSeek, all, closed };`),
  { afterSeek: ["paused", "playing"], all: ["paused", "playing", "paused", "playing", "ended", "paused"], closed: ["HARDWARE_UNAVAILABLE"] });
});
