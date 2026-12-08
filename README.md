# OmniFocus Logbook for Obsidian

Periodically sync completed and dropped [OmniFocus](https://www.omnigroup.com/omnifocus)
actions into [Obsidian](https://obsidian.md/) Daily Notes, grouped by their completion
or drop date in your local time zone.

## Requirements

- macOS, Obsidian 0.15.0 or later, and configured Daily Notes.
- OmniFocus 3.8 or later with automation/scripting support (a Pro license or
  subscription that includes automation).
- Allow Obsidian to control OmniFocus when macOS asks for Automation permission.
  If access is denied, enable it in System Settings > Privacy & Security >
  Automation. OmniFocus may launch when you sync.

The plugin calls OmniFocus's supported JavaScript automation and macOS rich-text
scripting APIs through `/usr/bin/osascript`. It only reads task data: it does not modify OmniFocus,
read its private database, or require Things to be installed.

## Back up your vault before syncing

The first normal sync backfills **all completed and dropped actions currently in your
OmniFocus database**. This can create or modify hundreds of notes. History moved
to a separate OmniFocus archive database is not included.

The configured section is merged by OmniFocus task ID. Historical entries no
longer present in OmniFocus, Things entries, and unrelated section content are
retained. Matching task blocks are refreshed, including their notes and children.
**Edits you make inside an imported task block are overwritten when that task is
refreshed.** Content outside the section is preserved. Test in a disposable vault first.

For a limited trial, use **OmniFocus Logbook: Sync today only** in the command
palette, or **Sync today only** in the plugin settings. After confirmation, it
updates only today's daily note using actions completed or dropped today.
It does not refresh historical days, advance normal sync history, accept the
full-history disclaimer, or enable periodic syncing. Child actions and notes
are included according to your formatting settings.

## Output

- Completed actions become checked Markdown tasks with `omnifocus:///task/` links.
- Dropped actions use the configurable canceled marker.
- OmniFocus tags use the existing tag prefix and whitespace normalization.
- The project's immediate parent folder takes the place of a Things area.
- With **Include project** enabled, the project name takes precedence over the folder.
- Child actions appear as nested, linked checkboxes, including incomplete and dropped
  children. Nested action groups keep their indentation.
- A child completed on the same day as a finished ancestor appears under that
  ancestor rather than also appearing as a duplicate top-level entry. A child
  finished on a different day also gets an entry on its own completion day.
- Project root tasks are not exported as actions. Inbox actions are ungrouped.
- Task and child-action notes are included when **Include notes** is enabled.

## Note conversion

Rich-text runs are converted locally to clean Markdown: bold, italics,
strikethrough, hyperlinks (including app deep links), paragraph breaks, and
textual bullet/numbered lists are preserved. Existing Markdown, code fences,
`[[Wiki Links]]`, and Obsidian tags are retained. Fonts, sizes, colors, and other
visual-only styles are discarded; no HTML or AI service is used.

Images and file attachments are omitted, including inline attachment placeholders.
Child notes are indented beneath the child's checkbox. Turning **Include notes**
off skips rich-text extraction entirely and omits notes from refreshed entries.
Conversion errors fail the sync visibly rather than silently falling back to
plain text.

Each sync fetches a complete task snapshot and merges days from the start of the
last successful sync day, plus historical days containing modified finished
actions or modified descendants. Matching entries update in place; new entries
are appended to their folder/project group. Duplicate group headings and task IDs
are consolidated. An existing standalone child entry is folded into a newly
exported parent on the same daily note.

Reopened, deleted, and archived actions remain as historical records. If an
action's completion date moves to another day, its old-day entry is also retained;
this is a history-preserving log, not a mirror that deletes past entries.
Reset sync history to refresh every finished action still present in OmniFocus.

## Settings

| Setting | Description |
| --- | --- |
| Section heading | Daily-note section to merge into; defaults to `## Completed Tasks` |
| Enable periodic syncing | Automatically sync at the configured frequency |
| Sync Frequency | Positive number of seconds between sync attempts; defaults to 300 |
| Tag Prefix | Prefix for exported tags; defaults to an empty string |
| Canceled Mark | Checkbox marker for dropped actions; defaults to `c` |
| Empty line before headings | Add spacing before folder/project headings |
| Include notes | Convert and include rich-text notes for actions and their children |
| Include project | Group by project instead of folder when available |
| Sync now | Run a manual sync, after accepting the backfill disclaimer |
| Sync today only | Confirm and sync only today's completed/dropped actions without advancing normal sync history |
| Reset sync history | Backfill history again on the next sync |

Sync failures display an Obsidian notice and are logged to the developer console.
They do not advance sync history. Periodic sync retries at the configured interval.

## Upgrading the previous OmniFocus Logbook attempt

Version 0.4.0 uses the installed attempt's `omnifocus-logbook` ID and directory,
so its saved heading, tag prefix, frequency, and formatting settings are loaded
automatically when you replace its plugin files. Keep the existing `data.json`.
The first upgrade resets its timestamp and disclaimer consent and disables
periodic syncing until you enable it again. The fresh backfill updates existing
matching entries while retaining other history.

To migrate a Things installation instead, disable Things Logbook and copy its
formatting settings into the new plugin. Do not run both plugins against the same
section. The command remains **OmniFocus Logbook: Sync**.

## Development

Use Node.js 22 and Yarn Classic:

```sh
yarn install
yarn test
yarn build
```

Copy `main.js` and `manifest.json` into a test vault's
`.obsidian/plugins/omnifocus-logbook/` directory and enable the plugin. Do not test
the initial backfill against your only copy of a vault.

Originally based on Liam Cain's Things Logbook plugin, under the MIT license.
