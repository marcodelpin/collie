import { expect, test } from "@playwright/test";

import { installApiStub } from "./fixtures/api";

// A PERSON'S OWN SKILLS ARE OFFERED WHERE A PERSON LOOKS (collie-piy). Two places: the chips above the box while a
// name is typed, and the Agent commands sheet with no search. The list has the size of a real one, 300 rows, so
// the sheet has to scroll to the row and the chips have to find it among the others.

test.use({ serviceWorkers: "block" });

const OWN = "/pppr-status";
const commands = [
  ...Array.from({ length: 300 }, (_, i) => ({ command: `/skill-${String(i).padStart(3, "0")}`, description: `Skill ${String(i)}`, argHint: "" })),
  { command: OWN, description: "PR status", argHint: "" },
];

test.beforeEach(async ({ page }) => {
  await installApiStub(page);
  await page.route("**/claude-commands**", (route) => route.fulfill({ json: { commands } }));
  await page.goto(`/pane/${encodeURIComponent("w1:p1")}`);
});

test("the chips above the box offer a skill by the first letters of its name", async ({ page }) => {
  const box = page.locator("textarea").first();
  await box.click();
  await box.pressSequentially("/ppp");
  const chip = page.locator('[data-slot="command-suggestions"]').getByRole("button", { name: OWN });
  await expect(chip).toBeInViewport();
  await chip.click();
  await expect(box).toHaveValue(`${OWN} `);
});

test("the command sheet has every skill with no search, and a tap puts it in the box", async ({ page }) => {
  await page.getByRole("button", { name: "Agent", exact: true }).click();
  const row = page.getByRole("dialog").getByText(OWN, { exact: true });
  await row.scrollIntoViewIfNeeded();
  await expect(row).toBeInViewport();
  // The last skill of 300 is there too: the list is not cut.
  const last = page.getByRole("dialog").getByText("/skill-299", { exact: true });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await row.click();
  await expect(page.locator("textarea").first()).toHaveValue(`${OWN} `);
});
