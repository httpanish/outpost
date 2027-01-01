import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test as base, type Page } from '@playwright/test';
import { startServer, type RunningServer } from '../../src/server/server.ts';
import { Arxiv } from '../../src/server/arxiv.ts';
import { OpenAlex } from '../../src/server/openalex.ts';
import type { Library } from '../../src/engine/index.ts';
import { RETRY_PART } from '../../src/shared/types.ts';
import { FakeArxiv } from '../fake-arxiv.ts';
import { FakeEngine } from '../fake-engine.ts';
import { FakeOpenAlex, GROKFAST } from '../fake-openalex.ts';

interface App { engine: FakeEngine; library: Library; arxiv: FakeArxiv; openAlex: FakeOpenAlex; server: RunningServer; dataFolder: string }
const test = base.extend<{ app: App }>({
  app: async ({ page }, use) => {
    const dataFolder = join(mkdtempSync(join(tmpdir(), 'outpost-browser-')), 'data');
    const engine = new FakeEngine();
    const arxiv = new FakeArxiv();
    const openAlex = new FakeOpenAlex();
    let library!: Library;
    const server = await startServer({
      port: 0, dataFolder, createEngine: (given) => { library = given; return engine; }, arxiv: new Arxiv({ fetch: arxiv.fetch, gapMs: 0 }),
      openAlex: new OpenAlex({ fetch: openAlex.fetch }),
    });
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error' && !/Failed to load resource|ERR_/.test(message.text())) problems.push(message.text()); });
    await page.goto(server.url);
    await use({ engine, library, arxiv, openAlex, server, dataFolder });
    await server.close();
    expect(problems).toEqual([]);
  },
});

const box = (page: Page, name = 'Scout') => page.getByRole('textbox', { name: `Message ${name}` });
const chat = (page: Page) => page.getByRole('region', { name: 'Messages' });
async function send(page: Page, text: string, name?: string) {
  await box(page, name).fill(text);
  await box(page, name).press('Enter');
  await expect(chat(page).getByText(text, { exact: true })).toBeVisible();
}
async function createBot(page: Page, name: string) {
  await page.getByRole('button', { name: 'New bot' }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Role').fill('Poet');
  await page.getByLabel('Instructions').fill('Rhyme.');
  await page.getByRole('radio', { name: 'cloud' }).check({ force: true });
  await page.getByRole('radio', { name: 'pink' }).check({ force: true });
  await page.getByRole('dialog').getByLabel('Model').selectOption('haiku');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(box(page, name)).toBeVisible();
}

test('chats with Scout, creates a bot, and stops only one of two replies', async ({ page, app }) => {
  await send(page, 'hello');
  app.engine.say('Working on **it**');
  await expect(chat(page).locator('strong')).toHaveText('it');
  await expect(page.getByRole('link', { name: /Scout/ })).toContainText('Replying…');
  await createBot(page, 'Rhymer');
  await send(page, 'a verse', 'Rhymer');
  expect(app.engine.turns[1]).toMatchObject({ model: 'haiku', bot: { instructions: 'Rhyme.' } });
  app.engine.say('Roses');
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(chat(page).getByText('Stopped.')).toBeVisible();
  await expect(chat(page).getByText('Roses')).toBeVisible();
  await page.getByRole('link', { name: /Scout/ }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  app.engine.finish(0);
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();
});

test('refreshing mid-reply shows the text so far and continues', async ({ page, app }) => {
  await send(page, 'hello');
  app.engine.say('First half, ');
  await expect(chat(page).getByText('First half,')).toBeVisible();
  await page.reload();
  await expect(chat(page).getByText('First half,')).toBeVisible();
  app.engine.say('second half.');
  app.engine.finish();
  await expect(chat(page).getByText('First half, second half.')).toBeVisible();
});

test('a reply cannot run HTML or load a remote image', async ({ page, app }) => {
  const outside: string[] = [];
  page.on('request', (request) => { if (!request.url().startsWith(app.server.url)) outside.push(request.url()); });
  await send(page, 'hello');
  app.engine.say('<img src=x onerror="document.title=\'hacked\'"><script>document.title="hacked"</script>\n\n![chart](https://example.com/c.png) [bad](javascript:alert(1))\n\nEnd.');
  app.engine.finish();
  await expect(chat(page).getByText('End.')).toBeVisible();
  await expect(chat(page).getByRole('link', { name: 'chart' })).toHaveAttribute('target', '_blank');
  await expect(chat(page).locator('.markdown img, .markdown script, a[href^="javascript"]')).toHaveCount(0);
  await expect(page).toHaveTitle('Scout · Outpost');
  expect(outside).toEqual([]);
});

test('edited instructions reach the next message and the chat stays', async ({ page, app }) => {
  await send(page, 'hello');
  app.engine.finish();
  await page.getByRole('button', { name: /^Scout/ }).click();
  await page.getByLabel('Instructions').fill('Speak like a pirate.');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Discard changes?' })).toBeVisible();
  await page.getByRole('dialog', { name: 'Discard changes?' }).getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await send(page, 'again');
  expect(app.engine.turns[1]).toMatchObject({ sessionId: 'session-1', bot: { instructions: 'Speak like a pirate.' } });
  await expect(chat(page).getByText('hello')).toBeVisible();
});

test('starting fresh keeps unsaved edits open', async ({ page, app }) => {
  expect(app.engine.turns).toEqual([]);
  await page.getByRole('button', { name: /^Scout/ }).click();
  await page.getByLabel('Instructions').fill('Unsaved words.');
  await page.getByRole('button', { name: 'Start fresh' }).click();
  await page.getByRole('dialog', { name: 'Start fresh?' }).getByRole('button', { name: 'Start fresh' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(page.getByLabel('Instructions')).toHaveValue('Unsaved words.');
});

test('start fresh empties the chat; delete removes the bot', async ({ page, app }) => {
  await send(page, 'hello');
  app.engine.finish();
  await page.getByRole('button', { name: /^Scout/ }).click();
  await page.getByRole('button', { name: 'Start fresh' }).click();
  await page.getByRole('dialog', { name: 'Start fresh?' }).getByRole('button', { name: 'Start fresh' }).click();
  await expect(page.getByText('Send Scout a message to begin')).toBeVisible();
  await page.getByRole('button', { name: /^Scout/ }).click();
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: 'Delete Scout?' }).getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Create a bot' }).click();
  await expect(page.getByRole('dialog', { name: 'New bot' })).toBeVisible();
});

test('search, drafts, model menu and settings', async ({ page, app }) => {
  await createBot(page, 'Rhymer');
  await box(page, 'Rhymer').fill('unsent');
  const search = page.getByRole('searchbox');
  await search.fill('research');
  await expect(page.getByRole('link', { name: /Rhymer/ })).toHaveCount(0);
  await search.fill('zzz');
  await page.getByRole('button', { name: 'Clear search' }).click();
  await page.getByRole('link', { name: /Scout/ }).click();
  await expect(box(page)).toHaveValue('');
  await page.getByLabel('Model', { exact: true }).selectOption('haiku');
  await send(page, 'hi');
  expect(app.engine.turns[0]!.model).toBe('haiku');
  await expect(page.getByText('Changes apply to the next message')).toBeVisible();
  await page.getByRole('link', { name: /Rhymer/ }).click();
  await expect(box(page, 'Rhymer')).toHaveValue('unsent');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByText('2.1.358')).toBeVisible();
  await expect(page.getByText(app.dataFolder)).toBeVisible();
  await page.getByRole('button', { name: 'Check again' }).click();
  await page.goBack();
  await expect(box(page, 'Rhymer')).toBeVisible();
});

test('shows errors, and keeps the text when sending fails', async ({ page, app }) => {
  await send(page, 'hello');
  app.engine.finish(-1, { outcome: 'failed', error: { code: 'plan_limit', message: "You've reached your Claude plan limit.", resetsAt: Date.now() + 1000 } });
  await expect(chat(page).getByText(/plan limit\. It resets at \d\d:\d\d/)).toBeVisible();
  await page.route('**/messages', (route) => route.request().method() === 'POST' ? route.abort() : route.continue());
  await box(page).fill('keep me');
  await box(page).press('Enter');
  await expect(page.getByRole('alert')).toContainText("Can't reach Outpost");
  await expect(box(page)).toHaveValue('keep me');
});

test('follows new text only from the bottom, and loads older messages', async ({ page, app }) => {
  for (let i = 0; i < 28; i++) {
    await send(page, `question ${i}`);
    app.engine.say(`answer ${i}`);
    app.engine.finish();
    await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();
  }
  await page.reload();
  await expect(chat(page).getByText('answer 27')).toBeInViewport();
  await expect(chat(page).getByText('question 0', { exact: true })).toHaveCount(0);
  await chat(page).evaluate((element) => { element.scrollTop = 100; });
  await expect(chat(page).getByText('question 0', { exact: true })).toBeAttached();
  await expect(chat(page).getByText('answer 4', { exact: true })).toBeInViewport();
  await page.getByRole('button', { name: 'Jump to latest' }).click();
  await expect(chat(page).getByText('answer 27')).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Jump to latest' })).toHaveCount(0);
});

test('reconnects without a refresh after the server restarts', async ({ page, app }) => {
  await send(page, 'hello');
  app.engine.say('Half');
  await expect(chat(page).getByText('Half')).toBeVisible();
  await app.server.close();
  const engine = new FakeEngine();
  await expect(page.getByText('Reconnecting…')).toBeVisible();
  const again = await startServer({ port: Number(new URL(app.server.url).port), dataFolder: app.dataFolder, createEngine: () => engine, openAlex: new OpenAlex({ fetch: app.openAlex.fetch }) });
  await expect(page.getByText('Reconnecting…')).toHaveCount(0);
  await expect(chat(page).getByText('Outpost closed before this reply finished.')).toBeVisible();
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect.poll(() => engine.turns[0]?.text).toBe('hello');
  engine.say('Whole answer');
  engine.finish();
  await expect(chat(page).getByText('Whole answer')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  await again.close();
});

test('adds papers from + and from a message', async ({ page, app }) => {
  await page.getByRole('button', { name: 'Add a paper' }).click();
  const link = page.getByRole('textbox', { name: 'arXiv link' });
  await expect(link).toBeFocused();
  await link.fill('https://example.com');
  await link.press('Enter');
  await expect(page.getByRole('alert')).toContainText("isn't an arXiv link");
  await link.fill('https://arxiv.org/abs/1412.6980');
  await link.press('Enter');
  const card = chat(page).getByRole('article', { name: 'Adam' });
  await expect(card).toContainText('Only the abstract');
  await expect(card.getByRole('link', { name: /arXiv/ })).toHaveAttribute('href', 'https://arxiv.org/abs/1412.6980v9');
  await expect(link).toHaveCount(0);
  await expect(box(page)).toBeFocused();
  await send(page, 'Compare it with https://arxiv.org/abs/2405.20233');
  await expect(chat(page).getByRole('article', { name: /Grokfast/ })).toContainText('Jaerin Lee');
  await expect.poll(() => app.engine.turns.length).toBe(1);
  if (process.env.SHOTS) { app.engine.say('Section **2.1 Filter Design** says:\n\n$$\nh_t = \\frac{1}{w}\\sum_{i=0}^{w} g_{t-i}\n$$\n\nIt costs $5.'); app.engine.finish(); await page.waitForTimeout(300); await page.screenshot({ path: `${process.env.SHOTS}/papers.png` }); }
});

test('shows a paper the bot added in its reply', async ({ page, app }) => {
  await send(page, 'Find the Grokfast paper');
  await expect.poll(() => app.engine.turns.length).toBe(1);
  await app.library.add(app.engine.turns[0]!.chatId, '2405.20233');
  app.engine.say('Found it.');
  app.engine.finish();
  const reply = chat(page).getByRole('listitem').filter({ hasText: 'Found it.' });
  await expect(reply.getByRole('article', { name: /Grokfast/ })).toContainText('Jaerin Lee');
});

test('lists tool calls as they run, then folds them away', async ({ page, app }) => {
  const shot = async (name: string) => { if (process.env.SHOTS) { await page.waitForTimeout(250); await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); } };
  await send(page, 'Find work on grokking');
  await expect.poll(() => app.engine.turns.length).toBe(1);
  app.engine.step('a', 'Searching the web', 'done', 'grokking speed-up');
  app.engine.step('b', 'Getting a paper from arXiv', 'running', '2405.20233');
  await app.library.add(app.engine.turns[0]!.chatId, '2405.20233');
  app.engine.step('b', 'Getting a paper from arXiv', 'done', 'Grokfast: Accelerated Grokking');
  app.engine.step('c', 'Reading a section', 'failed', '"9.9" · Grokfast');
  app.engine.step('d', 'Searching inside papers', 'running', '"low-pass filter" · Grokfast');
  const steps = chat(page).locator('.step');
  await expect(steps).toHaveCount(4);
  await expect(steps.nth(2)).toContainText('Not finished');
  await expect(steps.nth(3)).toContainText('low-pass filter');
  const summary = chat(page).getByRole('button', { name: /4 steps/ });
  await expect(summary).toContainText('3 of 4');
  await shot('steps-running');
  app.engine.step('d', 'Searching inside papers', 'done', '"low-pass filter" · Grokfast');
  app.engine.sayNext('t', 'Grokfast filters the gradients.');
  await expect(steps).toHaveCount(0);
  await expect(summary).toHaveAttribute('aria-expanded', 'false');
  await expect(summary).toContainText('1 not finished');
  app.engine.finish();
  await shot('steps-folded');
  await summary.click();
  await expect(steps).toHaveCount(4);
  await shot('steps-opened');
  await page.setViewportSize({ width: 400, height: 720 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400);
  await summary.click();
  // The chat clips what overflows, so the page width alone would not show it.
  await expect(summary.locator('> svg')).toBeInViewport({ ratio: 1 });
  await shot('steps-narrow');
});

test('keeps the steps of a stopped reply open', async ({ page, app }) => {
  await send(page, 'hello');
  app.engine.step('a', 'Searching the web', 'running', 'grokking');
  await expect(chat(page).locator('.step.running')).toBeVisible();
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(chat(page).getByText('Stopped.')).toBeVisible();
  await expect(chat(page).locator('.step.failed')).toContainText('Not finished');
});

const topOf = (page: Page) => chat(page).evaluate((element) => element.scrollTop);
const jump = (page: Page) => page.getByRole('button', { name: 'Jump to latest' });

test('opening a card at the bottom keeps it in view', async ({ page, app }) => {
  await send(page, 'hello');
  await expect.poll(() => app.engine.turns.length).toBe(1);
  for (let i = 0; i < 20; i++) app.engine.step(`s${i}`, 'Searching the web', 'done', `query ${i}`);
  app.engine.sayNext('t', 'Answer.');
  app.engine.finish();
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();
  const summary = chat(page).getByRole('button', { name: /20 steps/ });
  await summary.click();
  await expect(jump(page)).toBeVisible();
  const top = await topOf(page);
  await box(page).fill('x');
  await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled();
  expect(await topOf(page)).toBe(top);
  await summary.click();
  await expect(jump(page)).toHaveCount(0);
});

test('a card that folds does not make a reader who scrolled up follow again', async ({ page, app }) => {
  await send(page, 'hello');
  await expect.poll(() => app.engine.turns.length).toBe(1);
  app.engine.say('Line\n\n'.repeat(40));
  for (let i = 0; i < 15; i++) app.engine.step(`s${i}`, 'Searching the web', 'done', `query ${i}`);
  await expect(chat(page).locator('.step')).toHaveCount(15);
  await chat(page).evaluate((element) => { element.scrollTop -= 300; });
  await expect(jump(page)).toBeVisible();
  app.engine.sayNext('t', 'Answer.');
  await expect(chat(page).locator('.step')).toHaveCount(0);
  await page.waitForTimeout(100);
  const top = await topOf(page);
  app.engine.sayNext('u', 'More\n\n'.repeat(40));
  await expect(chat(page).getByText('More').first()).toBeAttached();
  await expect(jump(page)).toBeVisible();
  expect(await topOf(page)).toBe(top);
  await chat(page).evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect(jump(page)).toHaveCount(0);
  app.engine.sayNext('v', 'Last\n\n'.repeat(40));
  await expect(chat(page).getByText('Last').last()).toBeInViewport();
});

test('older messages do not move the view after a card was opened', async ({ page, app }) => {
  for (let i = 0; i < 28; i++) {
    await send(page, `question ${i}`);
    await expect.poll(() => app.engine.turns.length).toBe(i + 1);
    if (i === 6) for (let j = 0; j < 10; j++) app.engine.step(`s${j}`, 'Searching the web', 'done', `query ${j}`);
    app.engine.sayNext('t', `answer ${i}`);
    app.engine.finish();
    await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();
  }
  await page.reload();
  await expect(chat(page).getByText('answer 27')).toBeInViewport();
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/messages?before=*', async (route) => { await held; await route.continue(); });
  const summary = chat(page).getByRole('button', { name: /10 steps/ });
  await summary.scrollIntoViewIfNeeded();
  await summary.click();
  await expect(chat(page).locator('.step')).toHaveCount(10);
  await chat(page).evaluate((element) => { element.scrollTop = 100; });
  await page.waitForTimeout(100);
  const place = () => chat(page).getByText('question 5', { exact: true }).evaluate((element) => element.getBoundingClientRect().top);
  const before = await place();
  release();
  await expect(chat(page).getByText('question 0', { exact: true })).toBeAttached();
  expect(Math.abs(await place() - before)).toBeLessThan(2);
});

test('shows activity between steps, and a lost connection outside them', async ({ page, app }) => {
  await send(page, 'hello');
  await expect.poll(() => app.engine.turns.length).toBe(1);
  const thinking = chat(page).getByText('Thinking', { exact: true });
  app.engine.say("I'll look that up.");
  await expect(chat(page).getByText("I'll look that up.")).toBeVisible();
  await expect(thinking).toHaveCount(0);
  app.engine.step('a', 'Searching the web', 'running', 'first');
  await expect(chat(page).locator('.step.running')).toBeVisible();
  await expect(thinking).toHaveCount(0);
  app.engine.step('a', 'Searching the web', 'done', 'first');
  await expect(thinking).toBeVisible();
  app.engine.step(RETRY_PART, 'Connection problem, retrying', 'running');
  await expect(chat(page).getByText('Connection problem, retrying')).toBeVisible();
  await expect(chat(page).getByRole('button', { name: '1 step' })).toBeVisible();
  await expect(thinking).toHaveCount(0);
  app.engine.remove(RETRY_PART);
  await expect(thinking).toBeVisible();
  app.engine.finish();
  await expect(thinking).toHaveCount(0);
});

test('a closed card stays closed when its first step is replaced', async ({ page, app }) => {
  await send(page, 'hello');
  app.engine.step('a', 'Searching the web', 'done', 'first');
  app.engine.step('b', 'Searching the web', 'running', 'second');
  await chat(page).getByRole('button', { name: /2 steps/ }).click();
  app.engine.remove('a');
  await expect(chat(page).getByRole('button', { name: /1 step/ })).toHaveAttribute('aria-expanded', 'false');
});

test('a folded summary fits a narrow window while steps run', async ({ page, app }) => {
  await send(page, 'hello');
  app.engine.step('a', 'Searching the web', 'done');
  app.engine.step('b', 'Getting a paper from arXiv', 'done');
  app.engine.step('c', 'Reading a section', 'failed');
  app.engine.step('d', 'Searching inside papers', 'running');
  const summary = chat(page).getByRole('button', { name: /4 steps/ });
  await expect(summary).toContainText('3 of 4');
  await summary.click();
  for (const width of [400, 320]) {
    await page.setViewportSize({ width, height: 720 });
    await expect(summary.locator('> svg')).toBeInViewport({ ratio: 1 });
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/steps-running-${width}.png` });
  }
});

test('reports a paper that fails after its form is hidden', async ({ page, app }) => {
  let release = () => {};
  app.arxiv.hold = new Promise((resolve) => (release = resolve));
  await page.getByRole('button', { name: 'Add a paper' }).click();
  await page.getByRole('textbox', { name: 'arXiv link' }).fill('https://arxiv.org/abs/2405.99999');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Hide' }).click();
  release();
  await expect(page.getByRole('alert')).toContainText('arXiv has no paper with that number');
  await page.getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('announces a finished reply even when a paper was added below it', async ({ page, app }) => {
  await send(page, 'hello');
  app.engine.say('All done');
  await page.getByRole('button', { name: 'Add a paper' }).click();
  await page.getByRole('textbox', { name: 'arXiv link' }).fill('https://arxiv.org/abs/1412.6980');
  await page.keyboard.press('Enter');
  await expect(chat(page).getByRole('article', { name: 'Adam' })).toBeVisible();
  app.engine.finish();
  await expect(page.getByRole('status').filter({ hasText: 'Scout: All done' })).toHaveCount(1);
});

test('shows equations, and leaves prices alone', async ({ page, app }) => {
  await send(page, 'hello');
  app.engine.say('Costs $5 or $10. Inline $$x^2$$ here.\n\n$$\n\\frac{a}{b}\n$$');
  app.engine.finish();
  await expect(chat(page).locator('.katex')).toHaveCount(2);
  await expect(chat(page).getByText('Costs $5 or $10.')).toBeVisible();
  expect(await page.evaluate(async () => { await document.fonts.ready; return [...document.fonts].some((font) => font.family.includes('KaTeX') && font.status === 'loaded'); })).toBe(true);
});

test('signed-out replies lead to Settings and can be retried', async ({ page, app }) => {
  await send(page, 'hello');
  app.engine.finish(-1, { outcome: 'failed', error: { code: 'signed_out', message: 'Claude Code is signed out. Run `claude auth login` in a terminal, then try again.' } });
  await expect(chat(page).getByRole('button', { name: 'Retry' })).toBeVisible();
  await chat(page).getByRole('button', { name: 'Open Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
});

test('works at 400px wide, without placeholder images', async ({ page, app }) => {
  await page.route('**/api/characters', (route) => route.fulfill({ json: [] }));
  await page.setViewportSize({ width: 400, height: 720 });
  await page.goto(app.server.url);
  await expect(page.locator('.character-shape').first()).toBeVisible();
  await page.getByRole('link', { name: /Scout/ }).click();
  await send(page, 'hello');
  app.engine.say('| a | b |\n|---|---|\n| 1 | 2 |\n\n' + 'x'.repeat(200));
  await expect(chat(page).getByRole('table')).toBeVisible();
  await expect(page.getByText('Changes apply to the next message')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/narrow.png` });
  await page.getByRole('button', { name: 'Back to bots' }).click();
  await expect(page.getByRole('searchbox')).toBeVisible();
});

test('works by keyboard alone', async ({ page, app }) => {
  await expect(box(page)).toBeFocused();
  await page.keyboard.type('one');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('two');
  await page.keyboard.press('Enter');
  await expect.poll(() => app.engine.turns[0]?.text).toBe('one\ntwo');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(chat(page).getByText('Stopped.')).toBeVisible();
  await expect(box(page)).toBeFocused();
  const title = page.getByRole('button', { name: /^Scout/ });
  await title.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Name')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(title).toBeFocused();
});

test('screenshots', async ({ page, app }) => {
  test.skip(!process.env.SHOTS);
  await send(page, 'What is grokking?');
  app.engine.say('**Grokking** is when a model suddenly generalises long after it has memorised its training data.\n\n- First seen on small maths tasks\n- [Grokfast](https://arxiv.org/abs/2405.20233) speeds it up\n\n```python\nloss.backward()\n```');
  app.engine.finish();
  await createBot(page, 'Rhymer');
  await page.getByRole('link', { name: /Scout/ }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${process.env.SHOTS}/chat.png` });
  await page.getByRole('button', { name: /^Scout/ }).click();
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${process.env.SHOTS}/panel.png` });
});

const card = (page: Page, name: string | RegExp) => chat(page).getByRole('article', { name });
const addLink = (app: App, id: string, link: string) =>
  fetch(`${app.server.url}/api/bots/${id}/papers`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ link }) });
const scoutId = async (app: App) => ((await (await fetch(`${app.server.url}/api/bots`)).json()) as { id: string }[])[0]!.id;

test('shows whether each paper has a retraction notice', async ({ page, app }) => {
  const kinds = [
    ['2401.00001', { pulled: true, retracted: true, notice: 'https://openalex.org/W3134090340' }, 'Retracted'],
    ['2401.00002', { pulled: true }, 'Withdrawn or removed'],
    ['2401.00003', { retracted: true }, 'Retraction notice, may be replaced'],
    ['2401.00004', {}, 'No notice found'],
    ['2401.00005', null, 'Status unknown'],
  ] as const;
  const id = await scoutId(app);
  for (const [paper, flags, badge] of kinds) {
    app.arxiv.papers.set(paper, { version: 1, title: `Paper ${badge}` });
    if (flags) app.openAlex.works.set(paper, { title: badge, arxiv: paper, ...flags });
    await addLink(app, id, `https://arxiv.org/abs/${paper}`);
    await expect(card(page, `Paper ${badge}`).locator('.badge')).toContainText(badge);
  }
  const retracted = card(page, 'Paper Retracted');
  await expect(retracted).toContainText('This may refer to the published version. Check the details before relying on it.');
  await expect(retracted.getByRole('link', { name: 'Details' })).toHaveAttribute('href', 'https://openalex.org/W3134090340');
  const fine = card(page, 'Paper No notice found');
  await expect(fine.getByRole('link', { name: 'Details' })).toHaveCount(0);
  await expect(fine.getByRole('tooltip')).toBeHidden();
  await fine.locator('.badge').focus();
  await expect(fine.getByRole('tooltip')).toContainText("doesn't mean the paper is correct");
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/badges.png` });
  await page.reload();
  await expect(retracted.locator('.badge')).toHaveText('Retracted');
});

test('updates a badge while the chat is open', async ({ page, app }) => {
  let release = () => {};
  app.openAlex.hold = new Promise((resolve) => (release = resolve));
  app.openAlex.works.set('2405.20233', { ...GROKFAST, pulled: true, retracted: true });
  await addLink(app, await scoutId(app), 'https://arxiv.org/abs/2405.20233');
  await expect(card(page, /Grokfast/)).toBeVisible();
  await expect(card(page, /Grokfast/).locator('.badge')).toHaveCount(0);
  release();
  await expect(card(page, /Grokfast/).locator('.badge')).toHaveText('Retracted');
});

test('searches from + and adds several papers', async ({ page, app }) => {
  app.arxiv.papers.set('1710.10701', { version: 1, title: 'Majorana' });
  app.openAlex.results = [
    GROKFAST,
    { title: 'Adam: A Method for Stochastic Optimization', arxiv: '1412.6980', authors: ['Diederik Kingma'], citations: 1 },
    { title: 'Quantized Majorana conductance', arxiv: '1710.10701', pulled: true, retracted: true },
  ];
  await page.getByRole('button', { name: 'Add a paper' }).click();
  const field = page.getByRole('textbox', { name: 'arXiv link or search words' });
  const form = page.locator('.add-paper');
  await field.fill('2405.20233');
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeVisible();
  await field.fill('faster grokking');
  await form.getByRole('button', { name: 'Search', exact: true }).click();
  const results = page.getByRole('list', { name: 'Search results' }).getByRole('listitem');
  await expect(results).toHaveCount(3);
  await expect(results.nth(0)).toContainText('Jaerin Lee, Bong Gyun Kang, Kihoon Kim and 1 more');
  await expect(results.nth(0)).toContainText('2024');
  await expect(results.nth(0).locator('.badge')).toHaveCount(0);
  await expect(results.nth(1)).toContainText('1 citation');
  await expect(results.nth(2).locator('.badge')).toHaveText('Retracted');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/search.png` });
  await results.nth(0).getByRole('button', { name: /^Add/ }).click();
  await expect(card(page, /Grokfast/)).toBeVisible();
  await expect(results.nth(0).getByRole('button')).toHaveText('Added');
  await expect(results.nth(0).getByRole('button')).toBeDisabled();
  await results.nth(1).getByRole('button', { name: /^Add/ }).click();
  await expect(card(page, 'Adam')).toBeVisible();
  expect(app.engine.turns).toEqual([]);
  expect(app.openAlex.searches()).toHaveLength(1);
  await page.setViewportSize({ width: 360, height: 640 });
  await expect(field).toBeInViewport();
  for (const button of [form.getByRole('button', { name: 'Close' }), results.nth(0).getByRole('button')]) {
    await expect(button).toBeInViewport({ ratio: 1 });
  }
  await expect(box(page)).toBeInViewport();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/search-narrow.png` });
  await field.press('Escape');
  await expect(results).toHaveCount(0);
  await expect(box(page)).toBeFocused();
});

test('says when a search finds nothing or fails', async ({ page, app }) => {
  await page.getByRole('button', { name: 'Add a paper' }).click();
  const field = page.getByRole('textbox', { name: 'arXiv link or search words' });
  await field.fill('zebra kettles');
  await field.press('Enter');
  await expect(page.getByText('No arXiv papers match "zebra kettles". Try fewer or different words.')).toBeVisible();
  app.openAlex.refillsIn = 60;
  await field.press('Enter');
  await expect(page.getByRole('alert')).toContainText('daily limit');
});

test('checks papers again when their chat is reopened a day later', async ({ page, app }) => {
  app.openAlex.works.set('2405.20233', GROKFAST);
  await addLink(app, await scoutId(app), 'https://arxiv.org/abs/2405.20233');
  await expect(card(page, /Grokfast/).locator('.badge')).toContainText('No notice found');
  await createBot(page, 'Rhymer');
  app.openAlex.works.set('2405.20233', { ...GROKFAST, pulled: true, retracted: true });
  const now = Date.now;
  Date.now = () => now() + 25 * 60 * 60_000; // The server runs in this process.
  try {
    await page.getByRole('link', { name: /Scout/ }).click();
    await expect(card(page, /Grokfast/).locator('.badge')).toHaveText('Retracted');
  } finally {
    Date.now = now;
  }
});

test('search results follow what is in the chat', async ({ page, app }) => {
  app.openAlex.results = [GROKFAST];
  await page.getByRole('button', { name: 'Add a paper' }).click();
  const field = page.getByRole('textbox', { name: 'arXiv link or search words' });
  await field.fill('grokking');
  await field.press('Enter');
  const button = page.getByRole('list', { name: 'Search results' }).getByRole('button');
  await expect(button).toHaveText('Add');
  await addLink(app, await scoutId(app), 'https://arxiv.org/abs/2405.20233');
  await expect(button).toHaveText('Added');
  await fetch(`${app.server.url}/api/bots/${await scoutId(app)}/start-fresh`, { method: 'POST' });
  await expect(card(page, /Grokfast/)).toHaveCount(0);
  await expect(button).toHaveCount(0);
});

const READ = 'https://arxiv.org/abs/2501.00001';
const reader = (page: Page) => page.getByRole('region', { name: 'Paper', exact: true });
const notesPane = (page: Page) => page.getByRole('complementary', { name: 'Notes' });

/** Opens the reading test paper from its card in Scout's chat. */
async function openReader(page: Page, app: App, link = READ, title = 'Reading Test: A paper to read') {
  const id = await scoutId(app);
  await addLink(app, id, link);
  await card(page, new RegExp(title)).getByRole('button', { name: 'Read' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  return id;
}

/** Selects `quote` inside the passage that holds it, as a reader dragging over it would. */
async function select(page: Page, quote: string, through?: string) {
  await reader(page).evaluate((root, [start, end]) => {
    const find = (text: string) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.textContent!.indexOf(text);
        if (at >= 0) return { node, at };
      }
      throw new Error(`No text "${text}"`);
    };
    const first = find(start!);
    const last = end ? find(end) : first;
    const range = document.createRange();
    range.setStart(first.node, first.at);
    range.setEnd(last.node, last.at + (end ?? start!).length);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    root.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  }, [quote, through]);
}
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Selected text' });

test('reads a paper from its card, with equations, tables and figures', async ({ page, app }) => {
  await openReader(page, app);
  await expect(page).toHaveURL(/\/bots\/[\w-]+\/papers\/2501\.00001v2$/);
  await expect(reader(page).getByRole('heading', { name: '2 Method' })).toBeVisible();
  await expect(reader(page).locator('.katex').first()).toBeVisible();
  await expect(reader(page).getByRole('cell', { name: '790' })).toBeVisible();
  await expect(reader(page).getByRole('img', { name: 'Figure 1: Accuracy over time.' })).toBeVisible();
  await expect(reader(page).getByText('[Note: See the appendix.]')).toBeVisible();
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: '2 Method' }).click();
  await page.getByRole('button', { name: 'Back to Scout' }).click();
  await expect(card(page, /Reading Test/)).toBeVisible();
});

test('draws vector figures, and says when a figure cannot be shown', async ({ page, app }) => {
  await addLink(app, await scoutId(app), 'https://arxiv.org/abs/2501.00002');
  await card(page, /Vector Test/).getByRole('button', { name: 'Read' }).click();
  const plot = reader(page).getByRole('img', { name: 'Figure 1: A plot.' });
  await expect(plot).toBeVisible();
  await expect.poll(() => plot.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(40);
  const drawing = reader(page).getByRole('figure').filter({ hasText: 'Figure 2: A drawing.' });
  await expect(drawing).toContainText('Figure not available. See the original PDF.');
});

test('highlights a passage with a note, and finds it again after a reload', async ({ page, app }) => {
  await openReader(page, app);
  await select(page, 'slow component');
  await bar(page).getByRole('button', { name: '+ Note' }).click();
  await page.getByRole('textbox', { name: 'New note' }).fill('Claimed, not shown.');
  await notesPane(page).getByRole('button', { name: 'Save' }).click();
  await expect(notesPane(page)).toContainText('Claimed, not shown.');
  await expect(notesPane(page)).toContainText('v2 · 2 Method · today');
  await expect(reader(page).locator('mark.highlight')).toHaveText('slow component');
  await expect(page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /2 Method/ }).locator('.noted')).toHaveCount(1);
  await page.reload();
  await expect(reader(page).locator('mark.highlight')).toHaveText('slow component');
  await notesPane(page).getByRole('button', { name: 'slow component' }).click();
  await expect(reader(page).locator('mark.highlight.flash')).toBeVisible();
  await reader(page).locator('mark.highlight').click();
  await expect(notesPane(page).locator('.note-card.focused')).toContainText('Claimed, not shown.');
});

test('keeps a highlight without a note, edits it and deletes it', async ({ page, app }) => {
  await openReader(page, app);
  await select(page, 'Accuracy over time');
  await bar(page).getByRole('button', { name: '+ Note' }).click();
  await notesPane(page).getByRole('button', { name: 'Save' }).click();
  const note = notesPane(page).locator('.note-card');
  await expect(note).toContainText('Accuracy over time');
  await note.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('textbox', { name: 'Edit note' }).fill('Check the axes.');
  await note.getByRole('button', { name: 'Save' }).click();
  await expect(note).toContainText('Check the axes.');
  await note.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: 'Delete this note?' }).getByRole('button', { name: 'Delete' }).click();
  await expect(notesPane(page).locator('.note-card')).toHaveCount(0);
  await expect(reader(page).locator('mark.highlight')).toHaveCount(0);
});

test('asks for a selection within one paragraph', async ({ page, app }) => {
  await openReader(page, app);
  await select(page, 'Grokking takes', 'responsible');
  await expect(bar(page)).toHaveText('Select text within one paragraph.');
});

test('notes a whole paragraph picked by a triple-click', async ({ page, app }) => {
  await openReader(page, app);
  const paragraph = reader(page).getByText('The slow component of the gradient');
  await paragraph.scrollIntoViewIfNeeded();
  await page.waitForTimeout(100); // Scrolling hides the selection bar, so let it settle first.
  await paragraph.click({ clickCount: 3 });
  await bar(page).getByRole('button', { name: '+ Note' }).click();
  await notesPane(page).getByRole('button', { name: 'Save' }).click();
  await expect(reader(page).locator('mark.highlight')).toHaveText('The slow component of the gradient is responsible for generalization.');
});

test('shows a note from another version, or says it is not there', async ({ page, app }) => {
  const other = await (await fetch(`${app.server.url}/api/bots`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Rhymer', role: 'Poet', shape: 'cloud', colour: 'pink', model: 'haiku', instructions: '' }),
  })).json() as { id: string };
  await addLink(app, other.id, `${READ}v1`);
  const write = (ref: string, body: object) => fetch(`${app.server.url}/api/papers/${ref}/notes`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  await write('2501.00001v1', { passage: 4, start: 10, end: 28, text: 'Same in both.' });
  await write('2501.00001v1', { passage: 6, start: 44, end: 59, text: 'Odd choice.' });
  await page.getByRole('link', { name: /Scout/ }).click();
  await openReader(page, app);
  await expect(notesPane(page).locator('.note-card').first()).toContainText('Written on v1 · 1 Introduction');
  await expect(reader(page).locator('mark.highlight')).toHaveText('Accuracy over time');
  await expect(notesPane(page).getByRole('heading', { name: 'Not found in this version' })).toBeVisible();
  await expect(notesPane(page)).toContainText('Not found in v2.');
  await notesPane(page).getByRole('button', { name: 'Show in v1' }).click();
  await expect(page).toHaveURL(/\/papers\/2501\.00001v1$/);
  await expect(reader(page).locator('mark.highlight')).toHaveText(['Accuracy over time', 'λ = 5 for MNIST']);
});

test('asks Scout about a passage without sending anything', async ({ page, app }) => {
  await openReader(page, app);
  await box(page).isVisible();
  await select(page, 'slow component');
  await bar(page).getByRole('button', { name: 'Ask Scout' }).click();
  await expect(box(page)).toHaveValue('"slow component" (Reading Test, arXiv 2501.00001v2, 2 Method)\n\n');
  expect(app.engine.turns).toHaveLength(0);
});

test('shows the original PDF in a frame, and opens papers without a web version there', async ({ page, app }) => {
  await openReader(page, app);
  await page.getByRole('button', { name: 'Original PDF' }).click();
  const frame = page.locator('iframe[title="Original PDF"]');
  await expect(frame).toHaveAttribute('src', '/api/papers/2501.00001v2/pdf');
  await expect.poll(() => page.frames().some((one) => one.url().endsWith('/api/papers/2501.00001v2/pdf'))).toBe(true);
  await expect(page.getByRole('link', { name: 'Open in new tab' })).toHaveAttribute('href', '/api/papers/2501.00001v2/pdf');
  await page.getByRole('button', { name: 'Back to Scout' }).click();
  await addLink(app, await scoutId(app), 'https://arxiv.org/abs/1412.6980');
  await card(page, 'Adam').getByRole('button', { name: 'Read' }).click();
  await expect(page.getByRole('button', { name: 'Original PDF' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Text' }).click();
  await expect(reader(page)).toContainText('Only the abstract can be read here.');
});

test('explains a PDF that is too large', async ({ page, app }) => {
  app.arxiv.pdf = new Uint8Array(50 * 1024 * 1024 + 1);
  await openReader(page, app);
  await page.getByRole('button', { name: 'Original PDF' }).click();
  await expect(reader(page).getByRole('alert')).toContainText('This PDF is too large to keep.');
  await expect(reader(page).getByRole('link', { name: 'Open on arXiv ↗' })).toHaveAttribute('href', 'https://arxiv.org/pdf/2501.00001v2');
});

test('folds the Code pane, and remembers it', async ({ page, app }) => {
  await openReader(page, app);
  const strip = page.getByRole('complementary', { name: 'Code' }).getByRole('button', { name: 'Code' });
  await expect(strip).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('No code linked to this paper yet.')).toBeHidden();
  await strip.click();
  await expect(page.getByText('No code linked to this paper yet.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('No code linked to this paper yet.')).toBeVisible();
  await strip.click();
  await expect(strip).toHaveAttribute('aria-expanded', 'false');
});

test('reads and notes at phone width', async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto(app.server.url);
  await page.getByRole('link', { name: /Scout/ }).click();
  await openReader(page, app);
  await expect(notesPane(page)).toBeHidden();
  await select(page, 'slow component');
  await bar(page).getByRole('button', { name: '+ Note' }).click();
  await expect(notesPane(page)).toBeVisible();
  await notesPane(page).getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Notes · 1' }).click();
  await expect(notesPane(page)).toBeHidden();
  await page.getByRole('button', { name: 'Code', exact: true }).first().click();
  await expect(page.getByText('No code linked to this paper yet.')).toBeVisible();
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  expect(wide).toBe(false);
});

const citation = (page: Page, text: string) => reader(page).getByRole('button', { name: text, exact: true });
const lookup = (page: Page) => page.getByRole('dialog', { name: 'Reference' });

test('opens each citation in a card, and closes it with Escape, a click elsewhere or scrolling', async ({ page, app }) => {
  await openReader(page, app);
  await citation(page, '7').click();
  await expect(lookup(page)).toContainText('[7] Alethea Power. Grokking, as in [12]. arXiv preprint arXiv:2201.02177, 2022.');
  await expect(lookup(page).getByRole('link')).toHaveText('arXiv ↗');
  await expect(lookup(page).getByRole('link')).toHaveAttribute('href', 'https://arxiv.org/abs/2201.02177');
  await expect(lookup(page).getByRole('button')).toHaveCount(0);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/citation.png` });
  await citation(page, '12').click();
  await expect(lookup(page)).toHaveCount(1);
  await expect(lookup(page)).toContainText('[12] Ada Lovelace. Notes on the Engine.');
  await expect(lookup(page).getByRole('link')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(lookup(page)).toHaveCount(0);
  await expect(citation(page, '12')).toBeFocused();
  await citation(page, '20').click();
  await expect(lookup(page).getByRole('link')).toHaveAttribute('href', 'https://arxiv.org/abs/2309.17179');

  await citation(page, 'Power et al.').click();
  await lookup(page).getByText('Alethea Power').click();
  await expect(lookup(page)).toBeVisible();
  await reader(page).click({ position: { x: 20, y: 20 } });
  await expect(lookup(page)).toHaveCount(0);
  await expect(citation(page, 'Power et al.')).toBeFocused();

  await citation(page, '7').click();
  await expect(lookup(page)).toBeVisible();
  await reader(page).hover({ position: { x: 20, y: 20 } });
  await page.mouse.wheel(0, -200);
  await expect(lookup(page)).toHaveCount(0);
  await expect(citation(page, '7')).toBeFocused();
});

test('leaves a mention that leads nowhere as plain text', async ({ page, app }) => {
  await openReader(page, app);
  const paragraph = reader(page).getByRole('paragraph').filter({ hasText: 'Others saw this early' });
  await expect(paragraph).toContainText('Lost: 99, odd, elsewhere.');
  await expect(paragraph.getByRole('button')).toHaveText(['7', '12', 'Power et al.', '20']);
  await expect(reader(page).getByRole('link')).toHaveCount(0);
});

test('opens and closes a citation by keyboard alone', async ({ page, app }) => {
  await openReader(page, app);
  await reader(page).focus();
  await page.keyboard.press('Tab');
  await expect(citation(page, '7')).toBeFocused();
  for (const key of ['Enter', 'Space']) {
    await page.keyboard.press(key);
    await expect(lookup(page)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(lookup(page).getByRole('link', { name: 'arXiv ↗' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(lookup(page)).toHaveCount(0);
    await expect(citation(page, '7')).toBeFocused();
  }
  await page.keyboard.press('Enter');
  await page.keyboard.press('Shift+Tab');
  await expect(lookup(page)).not.toBeFocused();
  await page.keyboard.press('Escape');
  await expect(citation(page, '7')).toBeFocused();
});

test('opens a citation inside a highlight, whose other words still show the note', async ({ page, app }) => {
  await openReader(page, app);
  const write = await fetch(`${app.server.url}/api/papers/2501.00001v2/notes`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passage: 15, start: 7, end: 31, text: '' }),
  });
  expect(((await write.json()) as { quote: string }).quote).toBe('saw this early [7, 12], ');
  await expect(notesPane(page)).toContainText('Notes · 1');
  await citation(page, '12').click();
  await expect(lookup(page)).toContainText('Ada Lovelace');
  await expect(notesPane(page).locator('.note-card.focused')).toHaveCount(0);
  await reader(page).locator('mark.highlight').first().click();
  await expect(lookup(page)).toHaveCount(0);
  await expect(notesPane(page).locator('.note-card.focused')).toHaveCount(1);
});

test('notes a quote that holds a citation', async ({ page, app }) => {
  await openReader(page, app);
  await select(page, 'early [', '], and');
  await expect(lookup(page)).toHaveCount(0);
  await bar(page).getByRole('button', { name: '+ Note' }).click();
  await notesPane(page).getByRole('button', { name: 'Save' }).click();
  await expect(notesPane(page).locator('.note-quote')).toHaveText('early [7, 12], and');
});

test('shows a citation card across the bottom of a narrow screen', async ({ page, app }) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto(app.server.url);
  await page.getByRole('link', { name: /Scout/ }).click();
  await openReader(page, app);
  await citation(page, '7').click();
  await expect(lookup(page)).toBeVisible();
  const box = (await lookup(page).boundingBox())!;
  expect([box.x, box.width, box.y + box.height]).toEqual([0, 390, 760]);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/citation-narrow.png` });
});

const openMentions = (page: Page, app: App) => openReader(page, app, 'https://arxiv.org/abs/2501.00003', 'Mention Test: Everything mentioned');
const opened = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
/** The first paragraph's, since captions and other passages mention some of the same things. */
const mention = (page: Page, text: string) => citation(page, text).first();

test('opens equations in a card with their numbers', async ({ page, app }) => {
  await openMentions(page, app);
  await mention(page, '2').click();
  await expect(opened(page, 'Equation').locator('.katex')).toHaveCount(1);
  await expect(opened(page, 'Equation').locator('annotation')).toHaveText('c=d');
  await expect(opened(page, 'Equation')).toContainText('(2)');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/equation.png` });
  await mention(page, '4b').click();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(opened(page, 'Equation').locator('annotation')).toHaveText('r=s');
  await expect(opened(page, 'Equation')).toContainText('(4b)');
});

test('opens figures and tables in a card with their captions, scaled to fit', async ({ page, app }) => {
  await openMentions(page, app);
  await mention(page, 'Figure 1').click();
  await expect(opened(page, 'Figure').getByRole('img', { name: 'Figure 1: Both runs.' })).toHaveCount(2);
  await expect(opened(page, 'Figure').locator('figcaption')).toHaveText('Figure 1: Both runs.');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/figure.png` });
  await mention(page, 'Table 1').click();
  await expect(opened(page, 'Table')).toContainText('Table 1: Scores, next to Figure 1.');
  await expect(opened(page, 'Table').getByRole('cell', { name: '790' })).toBeVisible();
  // A mention inside a card is plain text.
  await expect(opened(page, 'Table').getByRole('button')).toHaveCount(0);

  for (const width of [1200, 390]) {
    await page.setViewportSize({ width, height: 760 });
    await mention(page, 'Table 2').click();
    await expect(opened(page, 'Table').getByRole('cell')).toHaveCount(10);
    const hidden = await opened(page, 'Table').evaluate((card) => {
      const padding = parseFloat(getComputedStyle(card).paddingLeft);
      const left = card.getBoundingClientRect().left + padding;
      const right = card.getBoundingClientRect().right - padding;
      return [...card.querySelectorAll('td')].filter((cell) => {
        const box = cell.getBoundingClientRect();
        return box.left < left - 1 || box.right > right + 1;
      }).length;
    });
    expect(hidden).toBe(0);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/table-${width}.png` });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
});

test('opens sections, theorems and algorithms in a card that shows how they start', async ({ page, app }) => {
  await openMentions(page, app);
  await mention(page, 'Section 2').click();
  await expect(opened(page, 'Section').getByRole('heading')).toHaveText('2 Method');
  await expect(opened(page, 'Section')).toContainText('The method starts here, as Figure 1 shows.');
  await expect(opened(page, 'Section').getByRole('button')).toHaveCount(0);
  await expect(opened(page, 'Section').locator('.katex')).toHaveCount(0);
  await mention(page, 'Theorem 1').click();
  await expect(opened(page, 'Passage')).toContainText('Theorem 1.');
  await expect(opened(page, 'Passage')).toContainText('Every filter is linear.');
  await mention(page, 'Algorithm 2').click();
  await expect(opened(page, 'Passage')).toHaveText('Algorithm 2 Filtering');
  await expect(reader(page).getByRole('button', { name: '99', exact: true })).toHaveCount(0);
  await expect(reader(page).getByRole('button', { name: 'nothing' })).toHaveCount(0);
});

test('notes a numbered equation without its number', async ({ page, app }) => {
  await openMentions(page, app);
  const equation = reader(page).locator('.equation').filter({ hasText: '(2)' });
  await expect(equation).toBeVisible();
  const [whole, number] = [(await equation.boundingBox())!, (await equation.getByText('(2)').boundingBox())!];
  expect(number.x + number.width).toBeGreaterThan(whole.x + whole.width - 4);
  await equation.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  expect(await page.evaluate(() => getSelection()!.toString())).not.toContain('(2)');
  await bar(page).getByRole('button', { name: '+ Note' }).click();
  await notesPane(page).getByRole('button', { name: 'Save' }).click();
  await expect(notesPane(page)).toContainText('Notes · 1');
  const saved = await (await fetch(`${app.server.url}/api/papers/2501.00003v1/notes`)).json() as { quote: string }[];
  expect(saved.map((note) => note.quote)).toEqual(['$$c=d$$']);
});

test('lists saved papers and reads one without a bot', async ({ page, app }) => {
  const papers = page.getByRole('region', { name: 'Papers' });
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Papers' }).click();
  await expect(papers).toContainText('No papers yet. Add an arXiv link in a chat, and it shows here.');
  const id = await scoutId(app);
  await addLink(app, id, READ);
  await fetch(`${app.server.url}/api/papers/2501.00001v2/notes`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passage: 6, start: 4, end: 18, text: '' }),
  });
  const row = papers.getByRole('button', { name: /Reading Test/ });
  await expect(row).toContainText('arXiv 2501.00001v2');
  await expect(row).toContainText('Scout');
  await expect(row).toContainText('1 note');
  await row.click();
  await expect(page).toHaveURL(/\/papers\/2501\.00001v2$/);
  await expect(reader(page).locator('mark.highlight')).toHaveText('slow component');
  await select(page, 'responsible');
  await expect(bar(page).getByRole('button', { name: '+ Note' })).toBeVisible();
  await expect(bar(page).getByRole('button', { name: /^Ask/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to Papers' }).click();
  await fetch(`${app.server.url}/api/bots/${id}`, { method: 'DELETE' });
  await expect(papers.getByRole('button', { name: /Reading Test/ })).toContainText('In no chat');
  await page.reload();
  await expect(papers.getByRole('button', { name: /Reading Test/ })).toContainText('1 note');
});
