import { chromium, type Browser } from "playwright-core";

export interface BrowserLaunchOptions {
  headless?: boolean;
  channel?: string;
}

export async function launchBrowser(options: BrowserLaunchOptions = {}): Promise<Browser> {
  const headless = options.headless ?? true;
  const channel = options.channel ?? "chrome";
  try {
    return await chromium.launch({
      channel,
      headless,
      args: ["--disable-blink-features=AutomationControlled"],
    });
  } catch {
    return await chromium.launch({
      headless,
      args: ["--disable-blink-features=AutomationControlled"],
    });
  }
}
