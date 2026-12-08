const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");
const ts = require("typescript");
const moment = require("moment");

function load(name, mocks = {}) {
  const filename = path.join(__dirname, "../src", `${name}.ts`);
  const code = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, {
    exports,
    require: key => key in mocks ? mocks[key] : key.startsWith("./") ? load(key.slice(2), mocks) : require(key),
    console: { ...console, debug() {}, error() {} },
    window: mocks.window || { moment },
    navigator: { appVersion: "Mac" },
    setTimeout,
    Map, Date, JSON, Error, Number, Array,
  }, { filename });
  return exports;
}

const source = load("omnifocus");
const utils = load("textUtils", { "./fileUtils": { getEditorForFile: () => null } });
const settings = load("settings", { obsidian: { PluginSettingTab: class {}, moment } });
const { LogbookRenderer } = load("renderer", { "./textUtils": utils, obsidian: {} });

function task(overrides = {}) {
  return {
    uuid: "task-1", title: "Finished Action", notes: "First line\nSecond line",
    area: "Work", project: "Launch", tags: ["Deep Work"], stopDate: 1700000000,
    cancelled: false, parentId: "", subtasks: [], ...overrides,
  };
}

test("export reads supported OmniFocus properties without project root rows", () => {
  const root = { project: {} };
  const child = {
    id: { primaryKey: "child" }, name: "Child", note: "", tags: [],
    effectiveCompletedDate: null, effectiveDropDate: null, children: [],
  };
  const finished = {
    ...child, id: { primaryKey: "action" }, name: "Done", note: "Note",
    effectiveCompletedDate: new Date(1700000000000), children: [child],
    parent: root, containingProject: { name: "Project", parentFolder: { name: "Folder" } },
    tags: [{ name: "Tag" }],
  };
  const dropped = {
    ...finished, id: { primaryKey: "dropped" }, effectiveCompletedDate: null,
    effectiveDropDate: new Date(1700000001000),
  };
  const result = source.parseOmniFocusTasks(vm.runInNewContext(source.OMNIFOCUS_EXPORT_SCRIPT, {
    flattenedTasks: [root, child, finished, dropped],
  }));
  assert.equal(result.length, 2);
  assert.equal(result[0].area, "Folder");
  assert.equal(result[0].project, "Project");
  assert.equal(result[0].parentId, "");
  assert.equal(result[0].subtasks[0].completed, false);
  assert.equal(result[1].cancelled, true);
});

test("snapshot has no row limit or loss for identical completion timestamps", () => {
  const tasks = Array.from({ length: 2500 }, (_, n) => task({ uuid: String(n) }));
  assert.equal(source.selectTasksForSync(source.parseOmniFocusTasks(JSON.stringify(tasks)), 0).length, 2500);
});

test("invalid exports fail instead of becoming an empty successful sync", () => {
  for (const output of ["{}", "invalid", JSON.stringify([task({ stopDate: "123" })]),
    JSON.stringify([task({ subtasks: [{}] })])]) {
    assert.throws(() => source.parseOmniFocusTasks(output));
  }
});

test("incremental selection includes every action from the last sync day", () => {
  const morning = new Date(2026, 9, 8, 9).getTime() / 1000;
  const evening = new Date(2026, 9, 8, 18).getTime() / 1000;
  const yesterday = new Date(2026, 9, 7, 18).getTime() / 1000;
  const selected = source.selectTasksForSync([
    task({ uuid: "old", stopDate: yesterday }),
    task({ uuid: "morning", stopDate: morning }),
    task({ uuid: "evening", stopDate: evening }),
  ], morning + 3600);
  assert.deepEqual(selected.map(t => t.uuid), ["morning", "evening"]);
});

test("day-only selection excludes modified history and other completion days", () => {
  const today = new Date(2026, 9, 8, 12).getTime() / 1000;
  const selected = source.selectTasksForSync([
    task({ uuid: "old-edited", stopDate: today - 86400, modifiedDate: today + 1 }),
    task({ uuid: "today-morning", stopDate: today - 3600 }),
    task({ uuid: "today-dropped", stopDate: today + 3600, cancelled: true }),
    task({ uuid: "tomorrow", stopDate: today + 86400 }),
  ], today, true);
  assert.deepEqual(selected.map(t => t.uuid), ["today-morning", "today-dropped"]);
});

test("children are deduplicated only when an ancestor finished on the same local day", () => {
  const date = new Date(2026, 9, 8, 12).getTime() / 1000;
  const selected = source.selectTasksForSync([
    task({ uuid: "parent", stopDate: date }),
    task({ uuid: "same-day", parentId: "parent", stopDate: date - 60 }),
    task({ uuid: "earlier", parentId: "parent", stopDate: date - 86400 }),
  ], 0);
  assert.deepEqual(selected.map(t => t.uuid), ["parent", "earlier"]);
});

const app = { vault: { getConfig: name => name === "useTab" ? false : 2 } };

test("rendering preserves notes, tags, cancellation, headings and nested checkboxes", () => {
  const renderer = new LogbookRenderer(app, { ...settings.DEFAULT_SETTINGS, sectionHeading: "## Logbook", tagPrefix: "logbook/" });
  assert.equal(renderer.render([task({ subtasks: [
    { uuid: "child", notes: "", title: "Child", completed: false, cancelled: false, subtasks: [
      { uuid: "dropped", notes: "", title: "Dropped Child", completed: false, cancelled: true, subtasks: [] },
    ] },
  ] })]), [
    "## Logbook", "### Work",
    "- [x] [Finished Action](omnifocus:///task/task-1) #logbook/deep-work",
    "  First line", "  Second line", "  - [ ] [Child](omnifocus:///task/child)", "    - [c] [Dropped Child](omnifocus:///task/dropped)",
  ].join("\n"));
  const noNotes = new LogbookRenderer(app, {
    ...settings.DEFAULT_SETTINGS, sectionHeading: "## Logbook", tagPrefix: "logbook/", doesSyncNoteBody: false, doesSyncProject: true,
    canceledMark: "-", doesAddNewlineBeforeHeadings: true,
  });
  assert.equal(noNotes.render([task({ cancelled: true })]),
    "## Logbook\n\n### Launch\n- [-] [Finished Action](omnifocus:///task/task-1) #logbook/deep-work");
});

test("section merging is idempotent and preserves neighboring sections", async () => {
  let contents = "# Daily\nIntro\n## Logbook\n### Folder\n- [x] [Old](omnifocus:///task/one)\n  old note\n## Journal\nKeep me";
  const mockApp = { vault: {
    read: async () => contents, modify: async (_file, text) => { contents = text; },
  } };
  for (let i = 0; i < 2; i++) {
    await utils.updateSection(mockApp, {}, "## Logbook", "## Logbook\n### Folder\n- [x] [New](omnifocus:///task/one)\n  new note");
    assert.equal(contents, "# Daily\nIntro\n## Logbook\n### Folder\n- [x] [New](omnifocus:///task/one)\n  new note\n## Journal\nKeep me");
  }
  await assert.rejects(utils.updateSection(mockApp, {}, "", "bad"));
});

test("open editor replacement uses unsaved text and preserves next heading", async () => {
  let contents = "# Unsaved\n## Logbook\n- [x] [Old](omnifocus:///task/one)\n## Journal\nKeep";
  const editor = {
    getValue: () => contents,
    replaceRange: (text, from, to) => {
      const lines = contents.split("\n");
      const offset = pos => lines.slice(0, pos.line).reduce((n, line) => n + line.length + 1, 0) + pos.ch;
      contents = contents.slice(0, offset(from)) + text + contents.slice(offset(to));
    },
  };
  const editorUtils = load("textUtils", { "./fileUtils": { getEditorForFile: () => editor } });
  await editorUtils.updateSection({ vault: {} }, {}, "## Logbook", "## Logbook\n- [x] [New](omnifocus:///task/one)");
  assert.equal(contents, "# Unsaved\n## Logbook\n- [x] [New](omnifocus:///task/one)\n## Journal\nKeep");
});

function pluginFixture(fetch = async () => [], overrides = {}) {
  const notices = [];
  const timers = [];
  const window = {
    moment, clearTimeout() {},
    setTimeout: (_fn, delay) => { timers.push(delay); return timers.length; },
  };
  const { default: Plugin } = load("index", {
    window,
    obsidian: { Plugin: class {}, Notice: class { constructor(text) { notices.push(text); } } },
    "obsidian-daily-notes-interface": {
      getAllDailyNotes: () => ({}), getDailyNote: () => ({}), createDailyNote: async () => ({}),
    },
    "./modal": { ConfirmationModal: class {} },
    "./renderer": { LogbookRenderer },
    "./settings": settings,
    "./omnifocus": { getTasksFromOmniFocusLogbook: fetch },
    "./textUtils": { ...utils, updateSection: async () => {} },
    ...overrides,
  });
  const plugin = new Plugin();
  plugin.app = app;
  plugin.options = {
    ...settings.DEFAULT_SETTINGS, source: "omnifocus", hasAcceptedDisclaimer: true,
    sectionHeading: "## Logbook", tagPrefix: "logbook/", syncInterval: 1800,
  };
  plugin.saveData = async () => {};
  return { plugin, notices, timers };
}

test("migration preserves formatting but resets Things timestamp and consent", async () => {
  const { plugin } = pluginFixture();
  plugin.loadData = async () => ({
    sectionHeading: "## History", tagPrefix: "done/", latestSyncTime: 1700000000,
    hasAcceptedDisclaimer: true, isSyncEnabled: true,
  });
  let persisted;
  plugin.saveData = async value => { persisted = { ...value }; };
  await plugin.loadOptions();
  assert.equal(persisted.source, "omnifocus");
  assert.equal(persisted.sectionHeading, "## History");
  assert.equal(persisted.tagPrefix, "done/");
  assert.equal(persisted.latestSyncTime, 0);
  assert.equal(persisted.hasAcceptedDisclaimer, false);
  assert.equal(persisted.isSyncEnabled, false);
});

test("OmniFocus settings retain successful sync history on reload", async () => {
  const { plugin } = pluginFixture();
  plugin.loadData = async () => ({
    source: "omnifocus", latestSyncTime: 1700000000, hasAcceptedDisclaimer: true,
  });
  await plugin.loadOptions();
  assert.equal(plugin.options.latestSyncTime, 1700000000);
  assert.equal(plugin.options.hasAcceptedDisclaimer, true);
});

test("source failure keeps history and retries after the configured interval", async () => {
  const { plugin, notices, timers } = pluginFixture(async () => { throw new Error("Permission denied"); });
  plugin.options.latestSyncTime = 123;
  plugin.options.isSyncEnabled = true;
  await plugin.syncLogbook();
  assert.equal(plugin.options.latestSyncTime, 123);
  assert.match(notices[0], /Permission denied/);
  assert.equal(timers[0], 1800000);
});

test("manual sync requires consent and overlapping syncs are prevented", async () => {
  let calls = 0;
  let finish;
  const { plugin } = pluginFixture(() => {
    calls++;
    return new Promise(resolve => { finish = resolve; });
  });
  plugin.options.hasAcceptedDisclaimer = false;
  await plugin.syncLogbook();
  assert.equal(calls, 0);
  plugin.options.hasAcceptedDisclaimer = true;
  const pending = plugin.syncLogbook();
  await plugin.syncLogbook();
  assert.equal(calls, 1);
  finish([]);
  await pending;
  assert.ok(plugin.options.latestSyncTime > 0);
});

test("today-only trial writes one day without accepting backfill or changing settings", async () => {
  const today = moment().startOf("day").unix();
  const writes = [];
  let request;
  const { plugin, notices, timers } = pluginFixture(async (...args) => {
    request = args;
    return [
      task({ uuid: "old-edited", stopDate: today - 86400 }),
      task({ uuid: "today", stopDate: today + 1 }),
      task({ uuid: "tomorrow", stopDate: moment.unix(today).add(1, "day").unix() }),
    ];
  }, {
    "./textUtils": { ...utils, updateSection: async (_app, _file, _heading, text) => {
      writes.push(text);
    } },
  });
  plugin.options.hasAcceptedDisclaimer = false;
  plugin.options.latestSyncTime = 123;
  plugin.saveData = async () => { throw new Error("Today's trial must not write settings"); };
  const original = { ...plugin.options };
  await plugin.syncLogbook(true);
  assert.equal(request[2], true);
  assert.ok(request[0] >= today);
  assert.equal(writes.length, 1);
  assert.match(writes[0], /omnifocus:\/\/\/task\/today/);
  assert.doesNotMatch(writes[0], /old-edited|tomorrow/);
  assert.deepEqual(plugin.options, original);
  assert.equal(timers.length, 0);
  assert.equal(notices[0], "OmniFocus Logbook: today's sync complete");
});

test("today-only trial waits for confirmation and reports no matching actions", async () => {
  let confirmation;
  let calls = 0;
  const { plugin, notices } = pluginFixture(async () => { calls++; return []; }, {
    "./modal": { ConfirmationModal: class {
      constructor(_app, options) { confirmation = options; }
      open() {}
    } },
    "./textUtils": { ...utils, updateSection: async () => {
      throw new Error("No daily note should be written");
    } },
  });
  plugin.options.hasAcceptedDisclaimer = false;
  plugin.tryToSyncToday();
  assert.equal(calls, 0);
  assert.equal(confirmation.cta, "Sync today only");
  await confirmation.onAccept();
  assert.equal(calls, 1);
  assert.equal(plugin.options.hasAcceptedDisclaimer, false);
  assert.equal(plugin.options.latestSyncTime, 0);
  assert.equal(notices[0], "OmniFocus Logbook: no completed or dropped actions found for today");
});

test("scheduler uses seconds consistently and unload prevents new timers", () => {
  const { plugin, timers } = pluginFixture();
  plugin.options.isSyncEnabled = true;
  plugin.options.latestSyncTime = moment().unix();
  plugin.scheduleNextSync();
  assert.ok(timers[0] <= 1800000 && timers[0] >= 1799000);
  plugin.onunload();
  plugin.scheduleNextSync();
  assert.equal(timers.length, 1);
});

test("automation bridge reports process errors and passes script as an argument", async () => {
  let args;
  const bridge = load("omnifocus", {
    child_process: { execFile: (_file, input, _options, callback) => {
      args = input;
      callback(new Error("denied"), "", "Not authorized (-1743)");
    } },
  });
  await assert.rejects(bridge.getTasksFromOmniFocusLogbook(0), /Not authorized/);
  assert.deepEqual(Array.from(args.slice(0, 3)), ["-l", "JavaScript", "-e"]);
  assert.match(args[3], /^Application\("OmniFocus"\)\.evaluateJavascript\(/);
});

test("sync renders local-day entries and creates missing daily notes", async () => {
  const firstDay = new Date(2026, 9, 7, 12).getTime() / 1000;
  const secondDay = new Date(2026, 9, 8, 12).getTime() / 1000;
  const existing = { path: "2026-10-07.md" };
  const created = [];
  const writes = [];
  const { plugin, notices } = pluginFixture(async () => [
    task({ uuid: "first", stopDate: firstDay }),
    task({ uuid: "second", stopDate: secondDay }),
    task({ uuid: "third", stopDate: secondDay + 1 }),
  ], {
    "obsidian-daily-notes-interface": {
      getAllDailyNotes: () => ({}),
      getDailyNote: date => date.format("YYYY-MM-DD") === "2026-10-07" ? existing : null,
      createDailyNote: async date => {
        const file = { path: date.format("YYYY-MM-DD") + ".md" };
        created.push(file);
        return file;
      },
    },
    "./textUtils": { ...utils, updateSection: async (_app, file, heading, text) => {
      writes.push({ file, heading, text });
    } },
  });
  let saved;
  plugin.saveData = async options => { saved = { ...options }; };
  await plugin.syncLogbook();
  assert.equal(created.length, 1);
  assert.equal(writes.length, 2);
  assert.equal(writes[0].file, existing);
  assert.equal(writes[1].file.path, "2026-10-08.md");
  assert.match(writes[1].text, /omnifocus:\/\/\/task\/second/);
  assert.match(writes[1].text, /omnifocus:\/\/\/task\/third/);
  assert.equal(writes[1].heading, "## Logbook");
  assert.ok(saved.latestSyncTime > 0);
  assert.equal(notices[0], "OmniFocus Logbook sync complete");
});

test("note write and settings persistence failures never advance sync history", async () => {
  for (const failSave of [false, true]) {
    const { plugin, notices } = pluginFixture(async () => [task()], {
      "./textUtils": { ...utils, updateSection: async () => {
        if (!failSave) throw new Error("Note write failed");
      } },
    });

    plugin.options.latestSyncTime = 123;
    if (failSave) plugin.saveData = async () => { throw new Error("Settings write failed"); };
    await plugin.syncLogbook();
    assert.equal(plugin.options.latestSyncTime, 123);
    assert.match(notices[0], /sync failed/);
    assert.equal(notices.length, 1);
  }
});

test("section boundaries ignore headings inside fenced Markdown examples", async () => {
  let content = "# Daily\n## Logbook\n````md\n## Example\n```\nStill inside\n````\n### Work\n- [x] [Old](omnifocus:///task/one)\n## Journal\nKeep";
  await utils.updateSection({ vault: {
    read: async () => content,
    modify: async (_file, value) => { content = value; },
  } }, {}, "## Logbook", "## Logbook\n### Work\n- [x] [New](omnifocus:///task/one)");
  assert.ok(content.includes("````md\n## Example\n```\nStill inside\n````"));
  assert.ok(content.includes("[New](omnifocus:///task/one)\n## Journal\nKeep"));
  assert.ok(!content.includes("[Old]"));
});

test("Markdown links remain intact when rich-text attributes split their source syntax", () => {
  const { richNoteToMarkdown } = load("notes");
  const run = (text, link = "") => ({ text, link, bold: false, italic: false, strike: false });
  assert.equal(richNoteToMarkdown([
    run("[Source]("), run("obsidian://open?vault=Notes", "obsidian://open?vault=Notes"), run(")"),
  ]), "[Source](obsidian://open?vault=Notes)");
  assert.equal(richNoteToMarkdown([
    run("```js\nconst "), run("value", "https://example.com"), run(" = 1;\n```"),
  ]), "```js\nconst value = 1;\n```");
  assert.equal(richNoteToMarkdown([run("    indented code")]), "    indented code");
  assert.equal(richNoteToMarkdown([
    run("**"), { ...run("Existing"), bold: true }, run("**"),
  ]), "**Existing**");
  assert.equal(richNoteToMarkdown([run("https://example.com/a_b_c", "https://example.com/a_b_c")]),
    "[https://example.com/a_b_c](https://example.com/a_b_c)");
});

test("manual fenced examples and reserved folder names are preserved safely", () => {
  const { mergeLogbookContent } = load("logbook");
  const incoming = "## Logbook\n### constructor\n- [x] [New](omnifocus:///task/new)";
  const existing = "```\n### Example\n- [x] [Example](omnifocus:///task/example)\n```";
  const merged = mergeLogbookContent(existing, incoming, "## Logbook");
  assert.ok(merged.includes(existing));
  assert.equal(mergeLogbookContent(merged, incoming, "## Logbook"), merged);
  const renderer = new LogbookRenderer(app, { ...settings.DEFAULT_SETTINGS });
  assert.ok(renderer.render([task({ area: "constructor" })]).includes("### constructor"));
});

test("note headings matching the logbook heading cannot consume neighboring sections", async () => {
  let content = "# Daily\n## Logbook\n- [x] [Old](omnifocus:///task/one)\n  ## Logbook\n  Old note\n## Journal\nKeep";
  await utils.updateSection({ vault: {
    read: async () => content,
    modify: async (_file, value) => { content = value; },
  } }, {}, "## Logbook", "## Logbook\n- [x] [New](omnifocus:///task/one)\n  ## Logbook\n  New note");
  assert.ok(content.includes("  ## Logbook\n  New note\n## Journal\nKeep"));
  assert.ok(!content.includes("Old note"));
});

const { richNoteToMarkdown, parseRichNotes } = load("notes");
const { mergeLogbookContent } = load("logbook");
const richRun = (text, styles = {}) => ({ text, bold: false, italic: false, strike: false, link: "", ...styles });
const entry = (id, name = id) => `- [x] [${name}](omnifocus:///task/${id})`;

test("rich notes convert combined emphasis, strikethrough, deep links and paragraphs", () => {
  assert.equal(richNoteToMarkdown([
    richRun("Bold", { bold: true }), richRun(" text", { bold: true }),
    richRun("\n\n"), richRun("Both", { bold: true, italic: true }),
    richRun("\n"), richRun("Gone", { strike: true }),
    richRun("\n"), richRun("Reference", { link: "x-devonthink-item://ABC" }),
  ]), "**Bold text**\n\n***Both***\n~~Gone~~\n[Reference](x-devonthink-item://ABC)");
});

test("rich notes preserve existing Markdown, wiki links, tags, code and textual lists", () => {
  const text = "[Source](obsidian://open?vault=Notes) [[Wiki Link]] #tag `code`\n\n- [ ] Checklist\n1. Ordered";
  assert.equal(richNoteToMarkdown([richRun(text)]), text);
  assert.equal(richNoteToMarkdown([richRun("[Source](obsidian://open)", { link: "obsidian://open" })]),
    "[Source](obsidian://open)");
  assert.equal(richNoteToMarkdown([richRun("[[Wiki]]", { link: "obsidian://open" })]), "[[Wiki]]");
  assert.equal(richNoteToMarkdown([richRun("\u2022 Item\n2.\tNext", { bold: true })]), "- **Item**\n2. **Next**");
  assert.equal(richNoteToMarkdown([richRun("```js\nx * y\n```", { bold: true })]), "```js\nx * y\n```");
  assert.equal(richNoteToMarkdown([richRun("`code`", { bold: true, italic: true })]), "`code`");
});

test("link conversion escapes labels and destinations; inline attachments are omitted", () => {
  assert.equal(richNoteToMarkdown([richRun("A [Label]", { link: "https://example.com/a(b) c" })]),
    "[A \\[Label\\]](https://example.com/a%28b%29%20c)");
  assert.equal(richNoteToMarkdown([richRun("Before\uFFFCafter")]), "Beforeafter");
  assert.equal(richNoteToMarkdown([richRun(" leading and trailing ", { bold: true })]), " **leading and trailing** ");
});

test("rich-note schema errors fail visibly instead of falling back to plain text", () => {
  assert.throws(() => parseRichNotes("{}"));
  assert.throws(() => parseRichNotes(JSON.stringify([{ uuid: "one", runs: [{ text: "bad" }] }])));
  const notes = parseRichNotes(JSON.stringify([{ uuid: "one", runs: [richRun("Text", { bold: true })] }]));
  assert.equal(notes.get("one"), "**Text**");
});

test("renderer preserves paragraph gaps and converts child notes into indented Markdown", () => {
  const renderer = new LogbookRenderer(app, { ...settings.DEFAULT_SETTINGS, sectionHeading: "## Logbook" });
  const output = renderer.render([task({
    notes: "**Paragraph one**\n\n[Paragraph two](obsidian://open)",
    subtasks: [{ uuid: "child", title: "Child", notes: "Child note\n\n- List item", completed: true, cancelled: false, subtasks: [] }],
  })]);
  assert.ok(output.includes("  **Paragraph one**\n\n  [Paragraph two](obsidian://open)"));
  assert.ok(output.includes("  - [x] [Child](omnifocus:///task/child)\n    Child note\n\n    - List item"));
  const disabled = new LogbookRenderer(app, { ...settings.DEFAULT_SETTINGS, doesSyncNoteBody: false });
  assert.ok(!disabled.render([task({ subtasks: [
    { uuid: "child", title: "Child", notes: "Hidden note", completed: false, cancelled: false, subtasks: [] },
  ] })]).includes("Hidden note"));
});

test("history merging refreshes matching IDs while retaining archived and Things entries", () => {
  const existing = `Personal note\n\n### Work\n${entry("archived")}\n  Old history\n${entry("updated", "Old title")}\n  Old note\n- [x] [Things](things:///show?id=old)`;
  const incoming = `## Logbook\n### Work\n${entry("updated", "New title")}\n  **New note**\n\n  Next paragraph\n${entry("new")}`;
  const merged = mergeLogbookContent(existing, incoming, "## Logbook");
  assert.ok(merged.includes(entry("archived") + "\n  Old history"));
  assert.ok(merged.includes("Personal note"));
  assert.ok(merged.includes("things:///show?id=old"));
  assert.ok(merged.includes(entry("updated", "New title") + "\n  **New note**\n\n  Next paragraph"));
  assert.ok(!merged.includes("Old title") && !merged.includes("Old note"));
  assert.equal(merged.split("### Work").length - 1, 1);
  assert.equal(mergeLogbookContent(merged, incoming, "## Logbook"), merged);
});

test("merging does not split child checkboxes or note headings into top-level entries", () => {
  const incoming = `## Logbook\n### Work\n${entry("parent")}\n  ## Logbook\n  - [x] [Child](omnifocus:///task/child)\n    Child note\n\n    Second paragraph\n${entry("other")}`;
  const existing = `### Work\n${entry("parent")}\n${entry("child")}\n### Work\n${entry("other")}`;
  const merged = mergeLogbookContent(existing, incoming, "## Logbook");
  assert.equal(merged, incoming);
  assert.equal(mergeLogbookContent(merged, incoming, "## Logbook"), incoming);
});

test("merging moves refreshed entries between groups without duplicating their old group", () => {
  const merged = mergeLogbookContent(`### Old\n${entry("one")}\n${entry("archived")}`,
    `## Logbook\n\n### New\n${entry("one", "Changed")}`, "## Logbook");
  assert.equal(merged.split("omnifocus:///task/one").length - 1, 1);
  assert.ok(merged.includes("### Old\n" + entry("archived")));
  assert.ok(merged.includes("### New\n" + entry("one", "Changed")));
});

test("historical note changes refresh the whole affected day", () => {
  const today = new Date(2026, 9, 8, 12).getTime() / 1000;
  const old = today - 86400 * 10;
  const selected = source.selectTasksForSync([
    task({ uuid: "edited", stopDate: old, modifiedDate: today + 10 }),
    task({ uuid: "same-old-day", stopDate: old + 10, modifiedDate: old }),
    task({ uuid: "untouched", stopDate: old - 86400, modifiedDate: old }),
  ], today);
  assert.deepEqual(selected.map(t => t.uuid), ["edited", "same-old-day"]);
});

test("upgrade defaults and identity match the installed OmniFocus attempt", async () => {
  assert.equal(settings.DEFAULT_SETTINGS.sectionHeading, "## Completed Tasks");
  assert.equal(settings.DEFAULT_SETTINGS.syncInterval, 300);
  assert.equal(settings.DEFAULT_SETTINGS.tagPrefix, "");
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../manifest.json"), "utf8"));
  assert.equal(manifest.id, "omnifocus-logbook");
  assert.equal(manifest.version, "0.4.0");
  const { plugin } = pluginFixture();
  plugin.loadData = async () => ({
    hasAcceptedDisclaimer: true, latestSyncTime: 1766259371, doesSyncNoteBody: true,
    doesSyncProject: false, doesAddNewlineBeforeHeadings: false, isSyncEnabled: true,
    syncInterval: 300, sectionHeading: "## Completed Tasks", tagPrefix: "", canceledMark: "c",
  });
  await plugin.loadOptions();
  assert.equal(plugin.options.sectionHeading, "## Completed Tasks");
  assert.equal(plugin.options.syncInterval, 300);
  assert.equal(plugin.options.tagPrefix, "");
  assert.equal(plugin.options.hasAcceptedDisclaimer, false);
  assert.equal(plugin.options.latestSyncTime, 0);
  assert.equal(plugin.options.isSyncEnabled, false);
});

test("day-only automation does not extract notes from other days", async () => {
  const today = new Date(2026, 9, 8, 12).getTime() / 1000;
  let calls = 0;
  let ids;
  const bridge = load("omnifocus", {
    child_process: { execFile: (_file, _args, _options, callback) => {
      calls++;
      if (calls === 1) callback(null, JSON.stringify([
        task({ uuid: "old", stopDate: today - 86400, modifiedDate: today + 1 }),
        task({ uuid: "today", stopDate: today }),
      ]), "");
      return { stdin: { on() {}, end(input) {
        ids = JSON.parse(input);
        callback(null, JSON.stringify(ids.map(uuid => ({ uuid, runs: [richRun(uuid)] }))), "");
      } } };
    } },
  });
  const tasks = await bridge.getTasksFromOmniFocusLogbook(today, true, true);
  assert.deepEqual(ids, ["today"]);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].notes, "today");
});

test("large rich-note exports are batched without losing entries", async () => {
  let calls = 0;
  const batches = [];
  const exported = Array.from({ length: 205 }, (_, index) => task({ uuid: `id-${index}`, notes: "Raw" }));
  const bridge = load("omnifocus", {
    child_process: { execFile: (_file, _args, _options, callback) => {
      calls++;
      if (calls === 1) callback(null, JSON.stringify(exported), "");
      return { stdin: { on() {}, end(input) {
        const ids = JSON.parse(input);
        batches.push(ids);
        callback(null, JSON.stringify(ids.map(uuid => ({ uuid, runs: [richRun(uuid)] }))), "");
      } } };
    } },
  });
  const result = await bridge.getTasksFromOmniFocusLogbook(0, true);
  assert.deepEqual(batches.map(batch => batch.length), [100, 100, 5]);
  assert.equal(result.length, 205);
  assert.equal(result[204].notes, "id-204");
});

test("automation bridge extracts rich notes once per ID and skips extraction when disabled", async () => {
  for (const includeNotes of [true, false]) {
    const calls = [];
    let ids;
    const exported = [task({ notes: "Raw", subtasks: [
      { uuid: "child", title: "Child", notes: "Raw child", completed: true, cancelled: false, subtasks: [] },
    ] })];
    const bridge = load("omnifocus", {
      child_process: { execFile: (_file, args, _options, callback) => {
        calls.push(args);
        if (calls.length === 1) callback(null, JSON.stringify(exported), "");
        return { stdin: { on() {}, end(input) {
          ids = JSON.parse(input);
          callback(null, JSON.stringify(ids.map(uuid => ({ uuid, runs: [richRun(uuid, { bold: true })] }))), "");
        } } };
      } },
    });
    const result = await bridge.getTasksFromOmniFocusLogbook(0, includeNotes);
    assert.equal(calls.length, includeNotes ? 2 : 1);
    assert.equal(result[0].notes, includeNotes ? "**task-1**" : "Raw");
    assert.equal(result[0].subtasks[0].notes, includeNotes ? "**child**" : "Raw child");
    if (includeNotes) assert.deepEqual(ids, ["task-1", "child"]);
  }
});
