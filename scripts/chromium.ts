// Loaded before the tests: Roam's page tests use the Chromium that Playwright installed, unless another is named.
import { chromium } from "playwright";

process.env.CHROMIUM_BIN ||= chromium.executablePath();
