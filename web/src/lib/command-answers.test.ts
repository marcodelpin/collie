import { askCommands, commandAnswerKey, lastCommandAnswer } from "./command-answers";

const PANE = { scope: { host: "lodge" }, paneId: "w1:p1", instance: "i1", cwd: "/srv/alpha", family: "claude" };
const ROWS = [{ command: "/repo-alpha", description: "", argHint: "" }];

describe("the kept command list of a pane", () => {
  it("belongs to the machine, the pane, the process in it and its folder", async () => {
    await askCommands(commandAnswerKey(PANE), async () => ROWS);
    expect(lastCommandAnswer(commandAnswerKey({ ...PANE }))).toBe(ROWS);
    const others = [{ cwd: "/srv/beta" }, { instance: "i2" }, { paneId: "w1:p2" }, { scope: { host: "barn" } }, { family: "codex" }];
    for (const other of others) expect(lastCommandAnswer(commandAnswerKey({ ...PANE, ...other }))).toBeUndefined();
  });

  it("is forgotten when a later read fails", async () => {
    const key = commandAnswerKey(PANE);
    await askCommands(key, async () => ROWS);
    expect(await askCommands(key, () => Promise.reject(new Error("501")))).toBeNull();
    expect(lastCommandAnswer(key)).toBeUndefined();
  });
});
