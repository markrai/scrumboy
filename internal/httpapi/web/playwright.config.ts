
import os from "node:os";
import path from "node:path";
import { defineConfig } from "@playwright/test";

const browserChannel = process.env.SCRUMBOY_PLAYWRIGHT_CHANNEL;

export default defineConfig({
  testDir: ".",
  testMatch: [
    "scripts/landing-mobile-mascot.playwright.ts",
    "scripts/cards-per-lane.playwright.ts",
    "scripts/tag-text-color.playwright.ts",
    "scripts/card-footer-tags-badges.playwright.ts",
    "scripts/wall-story-pin-footer.playwright.ts",
    "scripts/avatar-xss.playwright.ts",
    "scripts/board-select-icon.playwright.ts",
    "scripts/mermaid-vendor.playwright.ts",
    "scripts/public-board.playwright.ts",
    "scripts/public-board-phase5.playwright.ts",
    "scripts/inline-images.playwright.ts",
    "scripts/attachment-admission.playwright.ts",
    "scripts/drawing.playwright.ts",
    "scripts/todo-creator-selector.playwright.ts",
    "scripts/todo-codepoint-dialog.playwright.ts",
    "scripts/logout-return-to-origin.playwright.ts",
    "scripts/service-account-auto-join.playwright.ts",
    "scripts/instance-config.playwright.ts",
  ],
  outputDir: path.join(os.tmpdir(), "scrumboy-web-playwright-results"),
  reporter: "line",
  timeout: 120_000,
  use: {
    browserName: "chromium",
    ...(browserChannel ? { channel: browserChannel } : {}),
  },
});
