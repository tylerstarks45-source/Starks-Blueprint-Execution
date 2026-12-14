#!/usr/bin/env node
// Phase 20 browser smoke: verifies server-owned ASH continuity in the real web client.
// Creates an isolated test user; no provider verification, payment, deployment, spending,
// financial custody, or public launch action is performed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../artifacts/api-server/package.json', import.meta.url));
const { chromium } = require('playwright');

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
};
const apiBase = opt('api-base', 'http://127.0.0.1:8080').replace(/\/$/, '');
const webBase = opt('web-base', 'https://4ee81d4a-7687-4e53-938a-35ca1024c0e3-00-24e4u9c2ntfw3.riker.replit.dev').replace(/\/$/, '');
const out = opt('out', 'phase20-ash-continuity-smoke.json');
const stamp = Date.now();
const runId = `p20-${stamp}`;
const password = `P20!${crypto.randomBytes(24).toString('base64url')}`;
const marker = `continuity marker ${stamp}`;
const results = [];
let token = null;
let authUser = null;
let failed = false;

function writeReport() {
  fs.writeFileSync(out, JSON.stringify({
    phase: 20,
    kind: 'browser_ash_continuity_smoke',
    apiBase,
    webBase,
    generatedAt: new Date().toISOString(),
    status: failed ? 'FAIL' : 'PASS',
    safety: {
      isolatedTestUser: true,
      liveProviderVerification: false,
      livePaymentOperation: false,
      liveFinancialCustody: false,
      productionDeployment: false,
      publicLaunch: false,
    },
    results,
  }, null, 2));
}

async function step(name, work) {
  try {
    const value = await work();
    results.push({ name, status: 'pass', value });
    console.log(`PASS ${name}`);
    return value;
  } catch (error) {
    failed = true;
    results.push({ name, status: 'fail', error: error instanceof Error ? error.message : String(error) });
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : error}`);
    writeReport();
    process.exit(1);
  }
}

async function api(method, path, body, expected = [200]) {
  const response = await fetch(`${apiBase}/api${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!expected.includes(response.status)) {
    throw new Error(`${method} ${path} expected ${expected.join('/')} got ${response.status}: ${JSON.stringify(data).slice(0, 700)}`);
  }
  return data;
}

async function poll(label, check, timeoutMs = 15000, intervalMs = 400) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`${label} timed out`);
}

function chromiumPath() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  try {
    return execSync('which chromium 2>/dev/null || which chromium-browser 2>/dev/null || which google-chrome 2>/dev/null', { encoding: 'utf8' }).trim().split('\n')[0];
  } catch {
    return undefined;
  }
}

async function enableAsh(page) {
  if (!page.ashConsoleMessages) {
    page.ashConsoleMessages = [];
    page.on('console', (message) => {
      if (['error', 'warning'].includes(message.type())) page.ashConsoleMessages.push(`${message.type()}: ${message.text()}`.slice(0, 500));
    });
    page.on('pageerror', (error) => page.ashConsoleMessages.push(`pageerror: ${error.message}`.slice(0, 500)));
  }
  const talk = page.locator('button[aria-label="Talk to ASH"]');
  if (await talk.count()) await talk.first().click();
  const turnOn = page.getByRole('button', { name: 'Turn on ASH' });
  if (await turnOn.count()) await turnOn.first().click();
  try {
    await page.waitForSelector('button[aria-label="Stop ASH"]:not([disabled])', { timeout: 25000 });
  } catch (error) {
    const body = await page.locator('body').innerText().catch(() => '');
    const alerts = await page.locator('[role="alert"]').allInnerTexts().catch(() => []);
    throw new Error(`${error instanceof Error ? error.message : error}; alerts=${JSON.stringify(alerts)}; console=${JSON.stringify(page.ashConsoleMessages?.slice(-8) ?? [])}; body=${JSON.stringify(body.slice(0, 1200))}`);
  }
}

async function continuityState(page) {
  return page.evaluate(() => {
    const keys = Object.keys(localStorage);
    const valueFor = (prefix) => {
      const key = keys.find((entry) => entry.startsWith(prefix));
      return key ? localStorage.getItem(key) : null;
    };
    return {
      deviceId: valueFor('ash_web_device_v2_'),
      sessionId: valueFor('ash_web_device_session_'),
    };
  });
}

async function clearBrowserTranscriptCache(page) {
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) {
      if (key.includes('ash_conversation')) localStorage.removeItem(key);
    }
    sessionStorage.clear();
  });
}

async function sharedConversation() {
  const listed = await api('GET', '/devices/conversations');
  const conversation = (listed.conversations ?? []).find((row) => row.title === 'ASH shared conversation') ?? listed.conversations?.[0];
  if (!conversation?.conversationId) throw new Error('shared ASH conversation was not created');
  return conversation;
}

async function eventsFor(deviceId, conversationId) {
  const data = await api('GET', `/devices/conversations/${conversationId}/events?afterSeq=0&deviceId=${encodeURIComponent(deviceId)}`);
  return data.events ?? [];
}

function countDisconnects(events) {
  return events.filter((event) => event.eventType === 'session.disconnect').length;
}

await step('register isolated browser-smoke user', async () => {
  const data = await api('POST', '/auth/register', {
    email: `phase20-smoke-${stamp}@example.test`,
    password,
    name: 'Phase 20 Smoke',
  }, [201]);
  token = data.token;
  authUser = data.user;
  if (!token || !authUser) throw new Error('registration did not return a token and user');
  return { userId: data.user?.id, emailVerified: data.user?.emailVerified };
});

const browser = await chromium.launch({
  headless: true,
  executablePath: chromiumPath(),
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

try {
  const context1 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context1.addInitScript(({ token: value, user }) => {
    localStorage.setItem('sbep_auth_token', value);
    localStorage.setItem('sbep_auth_user', JSON.stringify(user));
  }, { token, user: authUser });
  const page1 = await context1.newPage();

  await step('open workspace and establish bound ASH session', async () => {
    await page1.goto(`${webBase}/workspace`, { waitUntil: 'domcontentloaded' });
    await enableAsh(page1);
    const state = await continuityState(page1);
    if (!state.deviceId || !state.sessionId) throw new Error(`missing continuity state: ${JSON.stringify(state)}`);
    const devices = await api('GET', '/devices');
    const device = (devices.devices ?? []).find((row) => row.deviceId === state.deviceId);
    if (!device || device.status !== 'active' || device.surface !== 'web') throw new Error('server did not report an active scoped web device');
    return state;
  });

  const firstState = await continuityState(page1);
  const conversation = await step('read server-owned shared conversation', async () => sharedConversation());

  await step('send a live ASH turn and persist it server-side', async () => {
    await page1.fill('input[aria-label="Message ASH"]', `Reply briefly. ${marker}`);
    await page1.click('button[aria-label="Send message"]');
    await page1.waitForSelector(`text=${marker}`, { timeout: 10000 });
    return poll('durable user/assistant events', async () => {
      const events = await eventsFor(firstState.deviceId, conversation.conversationId);
      const user = events.some((event) => event.eventType === 'user.text' && String(event.payload?.text ?? '').includes(marker));
      const assistant = events.some((event) => event.eventType === 'assistant.text');
      return user && assistant ? { userEvent: true, assistantEvent: true } : null;
    }, 45000, 1000);
  });

  await step('record page change without restarting the conversation', async () => {
    const factoryLink = page1.locator('a[href="/factory"]').first();
    if (await factoryLink.count()) await factoryLink.click();
    else await page1.evaluate(() => {
      window.history.pushState({}, '', '/factory');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await page1.waitForFunction(() => location.pathname === '/factory', null, { timeout: 8000 });
    if (!(await page1.locator(`text=${marker}`).count())) throw new Error('transcript disappeared during in-app navigation');
    return poll('server page.change event', async () => {
      const events = await eventsFor(firstState.deviceId, conversation.conversationId);
      return events.some((event) => event.eventType === 'page.change' && event.payload?.page === '/factory') ? { pageChangeRecorded: true } : null;
    }, 10000);
  });

  await step('restore server history after reload and browser-cache clearing', async () => {
    await page1.reload({ waitUntil: 'domcontentloaded' });
    await clearBrowserTranscriptCache(page1);
    await enableAsh(page1);
    const state = await continuityState(page1);
    if (state.sessionId !== firstState.sessionId) throw new Error('reload did not reconnect the same durable session');
    await page1.waitForSelector(`text=${marker}`, { timeout: 15000 });
    return { sessionIdPreserved: true, serverTranscriptRestored: true };
  });

  let secondTab;
  await step('share the same browser-device session across a second tab', async () => {
    const tab = await context1.newPage();
    secondTab = tab;
    await tab.goto(`${webBase}/operations`, { waitUntil: 'domcontentloaded' });
    await enableAsh(tab);
    const state = await continuityState(tab);
    if (state.sessionId !== firstState.sessionId || state.deviceId !== firstState.deviceId) {
      throw new Error(`second tab used a different session/device: ${JSON.stringify({ state, firstState })}`);
    }
    await tab.waitForSelector(`text=${marker}`, { timeout: 15000 });
    return { sharedDevice: true, sharedSession: true };
  });

  await step('closing one enabled tab keeps the shared session active', async () => {
    const before = countDisconnects(await eventsFor(firstState.deviceId, conversation.conversationId));
    await secondTab.close({ runBeforeUnload: true });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const after = countDisconnects(await eventsFor(firstState.deviceId, conversation.conversationId));
    if (after !== before) throw new Error(`session disconnect count changed from ${before} to ${after}`);
    return { disconnectCountBefore: before, disconnectCountAfter: after };
  });

  await step('closing the final enabled tab disconnects the shared session', async () => {
    const before = countDisconnects(await eventsFor(firstState.deviceId, conversation.conversationId));
    await page1.close({ runBeforeUnload: true });
    return poll('final tab session.disconnect event', async () => {
      const after = countDisconnects(await eventsFor(firstState.deviceId, conversation.conversationId));
      return after > before ? { disconnectCountBefore: before, disconnectCountAfter: after } : null;
    }, 10000);
  });

  const context2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context2.addInitScript(({ token: value, user }) => {
    localStorage.setItem('sbep_auth_token', value);
    localStorage.setItem('sbep_auth_user', JSON.stringify(user));
  }, { token, user: authUser });
  const page2 = await context2.newPage();
  const secondState = await step('restore shared conversation on a separate browser device', async () => {
    await page2.goto(`${webBase}/learning`, { waitUntil: 'domcontentloaded' });
    await enableAsh(page2);
    const state = await continuityState(page2);
    if (!state.deviceId || !state.sessionId) throw new Error('second browser device did not establish continuity');
    if (state.deviceId === firstState.deviceId || state.sessionId === firstState.sessionId) {
      throw new Error('separate browser context incorrectly reused the first device/session');
    }
    await page2.waitForSelector(`text=${marker}`, { timeout: 15000 });
    return state;
  });


  await step('turning ASH off disconnects and turning it on reconnects the session', async () => {
    const before = countDisconnects(await eventsFor(secondState.deviceId, conversation.conversationId));
    await page2.getByRole('button', { name: 'Turn off ASH' }).click();
    await poll('explicit turn-off session.disconnect event', async () => {
      const after = countDisconnects(await eventsFor(secondState.deviceId, conversation.conversationId));
      return after > before ? { disconnectCountBefore: before, disconnectCountAfter: after } : null;
    }, 10000);
    await enableAsh(page2);
    const state = await continuityState(page2);
    if (state.sessionId !== secondState.sessionId) throw new Error('turning ASH back on did not reconnect the same durable session');
    await page2.waitForSelector(`text=${marker}`, { timeout: 15000 });
    return { disconnected: true, reconnectedSameSession: true };
  });

  await step('in-app logout disconnects the final active session', async () => {
    const before = countDisconnects(await eventsFor(secondState.deviceId, conversation.conversationId));
    await page2.evaluate(() => {
      window.history.pushState({}, '', '/about');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await page2.waitForFunction(() => location.pathname === '/about', null, { timeout: 8000 });
    const closeAsh = page2.locator('button[aria-label="Close ASH"]');
    if (await closeAsh.count()) await closeAsh.first().click();
    await page2.evaluate(() => document.getElementById('replit-dev-banner')?.remove());
    await page2.getByLabel('Open account menu').click();
    await page2.getByText('Log Out', { exact: true }).click();
    return poll('logout session.disconnect event', async () => {
      const after = countDisconnects(await eventsFor(secondState.deviceId, conversation.conversationId));
      return after > before ? { disconnectCountBefore: before, disconnectCountAfter: after } : null;
    }, 10000);
  });
} finally {
  await browser.close();
  writeReport();
}

if (!failed) writeReport();
