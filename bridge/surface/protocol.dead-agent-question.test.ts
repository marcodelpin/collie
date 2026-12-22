// covers: bridge/surface/protocol.ts
// An agent killed while its question was open (2026-12-23). The question's rows stay on screen and the shell
// draws its prompt over the first of them, so the last rows still read as a live dialog. The person's send from
// the phone goes on as a shell send when the live foreground read names the shell and the shell's own empty
// prompt stands over the leftover rows. Everything else is refused as before.

import { describe, expect, test } from "bun:test";
import type { SendAnswer } from "../../web/src/lib/surface/send.ts";
import { createPaneForeground, sharedForegroundRead } from "../pane-binary.ts";
import { NO_PROFILE, rig, ScreenPane, useScratchDir, type RigOptions } from "./protocol.override-reach.rig.ts";

useScratchDir();

const PROMPT = "user@host:~/project$";
const LINE = "cas -c";
/** The rows of the question the shell never cleared; the last one is the dialog's own key row. */
const LEFT = [
  "       Check the old zones first. The robot does not move.",
  "    3. Disk space",
  "       Read only: nothing is deleted.",
  "    4. Both",
  "    5. Type something else",
  "",
  "  \u2191/\u2193 to navigate \u00b7 enter to select \u00b7 esc to cancel",
];
const TOP = ["\u25cf Nothing else to do.", "", "\u2500".repeat(100), "  Ask \u00b7 Next", "", "  What now?", "  Killedlose the session (Recommended)"];
const screenOf = (...middle: readonly string[]): string => [...TOP, ...middle, ...LEFT].join("\n");

const running = (argv: string): RigOptions => ({
  foregroundRead: createPaneForeground(sharedForegroundRead(() => Promise.resolve({ ok: true, value: [{ argv: [argv], pid: 4242 }] }))!),
  foregroundLive: true,
});

async function sendOn(
  text: string,
  options: RigOptions,
  over: Parameters<ReturnType<typeof rig>["send"]>[1] = { fromPhone: true },
): Promise<{ answer: SendAnswer; screen: ScreenPane }> {
  const screen = new ScreenPane(text);
  const answer = await rig(screen, { harness: NO_PROFILE, ...options }).send(LINE, over);
  return { answer, screen };
}

function refused({ answer, screen }: { answer: SendAnswer; screen: ScreenPane }): void {
  expect(answer.receipt).toMatchObject({ outcome: "refused", keys: [] });
  expect(screen.writes).toEqual([]);
  expect(screen.keys).toEqual([]);
}

describe("a question left by a killed agent, the shell's prompt over its rows", () => {
  for (const [what, prompts] of [
    ["one prompt", [PROMPT]],
    ["two prompts, the person pressed Enter once", [PROMPT, PROMPT]],
    ["a folder that ends in a digit", ["user@host:~/proj2$"]],
    ["the default prompt of zsh", ["user@host project %"]],
    ["a root prompt", ["root@host:/srv#"]],
  ] as const) {
    test(`${what}: the text and Enter go in`, async () => {
      const { answer, screen } = await sendOn(screenOf(...prompts), running("-bash"));
      expect(answer.receipt).toMatchObject({ outcome: "sent", keys: ["Enter"], foreground: "shell" });
      expect(screen.writes.map((w) => w.text)).toEqual([LINE]);
      expect(screen.keys).toEqual(["Enter"]);
    });
  }

  test("a program in the foreground: refused", async () => {
    refused(await sendOn(screenOf(PROMPT), running("claude")));
  });

  test("a foreground read that may trail: refused", async () => {
    refused(await sendOn(screenOf(PROMPT), { ...running("bash"), foregroundLive: false }));
  });

  test("no prompt on the screen, so the question may be the shell's own: refused", async () => {
    refused(await sendOn(screenOf(), running("bash")));
  });

  // The shell may ask by itself under the command that ran it: that is no leftover.
  for (const [what, empty, typed] of [
    ["with a space", PROMPT, `${PROMPT} . ./setup.sh`],
    ["with no space", PROMPT, `${PROMPT}./setup.sh`],
    ["at a prompt sign alone", PROMPT, "\u276f . ./setup.sh"],
    ["at a drive prompt", "C:/work>", "C:/work>setup.bat"],
  ] as const) {
    test(`a command typed at the last prompt, ${what}: refused`, async () => {
      refused(await sendOn(screenOf(empty, typed), running("bash")));
      refused(await sendOn([empty, typed, "Continue? [y/N]"].join("\n"), running("bash")));
    });
  }

  test("an agent's own empty box is no shell prompt: refused", async () => {
    refused(await sendOn(screenOf("\u276f"), running("bash")));
  });

  // The independent review of 2026-12-23: rows that are no prompt, prompts of other shapes, and a shell that asks.
  for (const [what, rows] of [
    ["an address in the output", [`${PROMPT} . ./setup.sh`, "Author: Name Surname <name@example.com>", "Continue? [y/N]"]],
    ["a usage row", [`${PROMPT} . ./setup.sh`, "Usage: setup [options] <file>", "Continue? [y/N]"]],
    ["a word that ends in a prompt sign", [`${PROMPT} . ./setup.sh`, "Project language: C#", "Continue? [y/N]"]],
    ["a folder that ends in a digit", [PROMPT, "user@host:~/proj2$ . ./setup.sh", "Continue? [y/N]"]],
    ["a sign after a space", [PROMPT, "user@mac proj % . ./setup.sh", "Continue? [y/N]"]],
    ["a two-row prompt", [PROMPT, "\u2514\u2500$ . ./setup.sh", "Continue? [y/N]"]],
    ["a completion that asks", [PROMPT, "Display all 3000 possibilities? (y or n)", ...LEFT]],
    ["a key binding that asks", [PROMPT, "Continue? [y/N]", ...LEFT]],
    ["a password over the leftover rows", [PROMPT, "Password:", ...LEFT]],
    ["a script's own key row under a count", [`${PROMPT} . ./deploy.sh`, "deploy@web1:/srv/app 100%", "Press Enter to continue or Esc to cancel"]],
    ["a script's own key row under an address", [`${PROMPT} . ./setup.sh`, "me@example.com <me@example.com>", "Deploy now?", "Enter to confirm \u00b7 Esc to cancel"]],
    ["a key binding that draws a key row", [PROMPT, "Deploy now?", "Enter to confirm \u00b7 Esc to cancel"]],
    ["a command at another prompt sign", [PROMPT, "\u00bb . ./setup.sh", "Deploy now?", ...LEFT]],
    ["a command at an indented prompt", [PROMPT, "  $ . ./setup.sh", "Deploy now?", ...LEFT]],
    ["the pager of a completion", [PROMPT, "--More--", ...LEFT]],
    ["a completion list of zsh", [PROMPT, "zsh: do you wish to see all 1234 possibilities (412 lines)?", ...LEFT]],
    ["a value the shell waits for", [PROMPT, "Name:", ...LEFT]],
    ["a password under an address", [`${PROMPT} . ./s.sh`, "Author: N <name@example.com>", "Password:", ...LEFT]],
  ] as const) {
    test(`${what}: refused`, async () => {
      refused(await sendOn(rows.join("\n"), running("bash")));
    });
  }

  test("a prompt an agent quoted in its own text is no shell prompt: refused", async () => {
    refused(await sendOn(screenOf(`\u25cf Run it at ${PROMPT}`), running("bash")));
  });

  test("a send that is not the person's own from the phone: refused", async () => {
    refused(await sendOn(screenOf(PROMPT), running("bash"), {}));
  });
});
