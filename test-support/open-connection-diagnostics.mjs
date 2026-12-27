export async function openConnectionDiagnostics(page, { seatConsent = false } = {}) {
  await page.locator("#nav-settings").click();
  await page.locator("#settings-connection-tab").click();
  const panels = ["agent-advanced", "model-connection-panel"];
  if (seatConsent) panels.push("model-manual-controls");
  for (const id of panels) {
    const panel = page.locator(`#${id}`);
    if (!await panel.evaluate(element => element.open)) await panel.locator(":scope > summary").click();
  }
}
