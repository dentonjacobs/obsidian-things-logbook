import { App, Notice, PluginSettingTab, Setting, moment } from "obsidian";

import type OmniFocusLogbookPlugin from "./index";

export const DEFAULT_SECTION_HEADING = "## Completed Tasks";
export const DEFAULT_SYNC_FREQUENCY_SECONDS = 5 * 60;
export const DEFAULT_TAG_PREFIX = "";
export const DEFAULT_CANCELLED_MARK = "c";

export interface ISettings {
  source: "omnifocus";
  hasAcceptedDisclaimer: boolean;
  latestSyncTime: number;

  doesSyncNoteBody: boolean;
  doesSyncProject: boolean;
  doesAddNewlineBeforeHeadings: boolean;
  isSyncEnabled: boolean;
  sectionHeading: string;
  syncInterval: number;
  tagPrefix: string;
  canceledMark: string;
}

export const DEFAULT_SETTINGS: Readonly<ISettings> = Object.freeze({
  source: "omnifocus",
  hasAcceptedDisclaimer: false,
  latestSyncTime: 0,

  doesSyncNoteBody: true,
  doesSyncProject: false,
  doesAddNewlineBeforeHeadings: false,
  isSyncEnabled: false,
  syncInterval: DEFAULT_SYNC_FREQUENCY_SECONDS,
  sectionHeading: DEFAULT_SECTION_HEADING,
  tagPrefix: DEFAULT_TAG_PREFIX,
  canceledMark: DEFAULT_CANCELLED_MARK
});

export class OmniFocusLogbookSettingsTab extends PluginSettingTab {
  private plugin: OmniFocusLogbookPlugin;

  constructor(app: App, plugin: OmniFocusLogbookPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    this.containerEl.empty();

    this.addResetLastSyncSetting();

    this.containerEl.createEl("h3", {
      text: "Format Settings",
    });
    this.addSectionHeadingSetting();
    this.addTagPrefixSetting();
    this.addCanceledMarkSetting();
    this.addDoesAddNewlineBeforeHeadingsSetting();

    this.containerEl.createEl("h3", {
      text: "Sync",
    });
    this.addSyncEnabledSetting();
    this.addSyncIntervalSetting();
    this.addDoesSyncNoteBodySetting();
    this.addDoesSyncProjectSetting();
  }

  addSectionHeadingSetting(): void {
    new Setting(this.containerEl)
      .setName("Section heading")
      .setDesc(
        "Markdown heading under which task entries are merged into a daily note"
      )
      .addText((textfield) => {
        textfield.setValue(this.plugin.options.sectionHeading);
        textfield.onChange(async (rawSectionHeading) => {
          const sectionHeading = rawSectionHeading.trim();
          this.plugin.writeOptions({ sectionHeading });
        });
      });
  }

  addSyncEnabledSetting(): void {
    new Setting(this.containerEl)
      .setName("Enable periodic syncing")
      .addToggle((toggle) => {
        toggle.setValue(this.plugin.options.isSyncEnabled);
        toggle.onChange(async (isSyncEnabled) => {
          this.plugin.writeOptions({ isSyncEnabled });
        });
      });
  }

  addDoesSyncNoteBodySetting(): void {
    new Setting(this.containerEl)
      .setName("Include notes")
      .setDesc('Converts rich-text notes to Markdown for tasks and child actions; attachments are omitted')
      .addToggle((toggle) => {
        toggle.setValue(this.plugin.options.doesSyncNoteBody);
        toggle.onChange(async (doesSyncNoteBody) => {
          this.plugin.writeOptions({ doesSyncNoteBody })
        });
      });
  }

  addDoesSyncProjectSetting(): void {
    new Setting(this.containerEl)
        .setName("Include project")
        .setDesc("If the OmniFocus task belongs to a project, use its project name as the heading instead of its folder")
        .addToggle((toggle) => {
          toggle.setValue(this.plugin.options.doesSyncProject);
          toggle.onChange(async (doesSyncProject) => {
            this.plugin.writeOptions({ doesSyncProject })
          });
        });
  }

  addSyncIntervalSetting(): void {
    new Setting(this.containerEl)
      .setName("Sync Frequency")
      .setDesc("Number of seconds the plugin will wait before syncing again")
      .addText((textfield) => {
        textfield.setValue(String(this.plugin.options.syncInterval));
        textfield.inputEl.type = "number";
        textfield.inputEl.onblur = (e: FocusEvent) => {
          const syncInterval = Number((<HTMLInputElement>e.target).value);
          if (!Number.isFinite(syncInterval) || syncInterval <= 0) {
            textfield.setValue(String(this.plugin.options.syncInterval));
            new Notice("Sync Frequency must be a positive number of seconds");
            return;
          }
          textfield.setValue(String(syncInterval));
          this.plugin.writeOptions({ syncInterval });
        };
      });
  }

  addTagPrefixSetting(): void {
    new Setting(this.containerEl)
      .setName("Tag Prefix")
      .setDesc(
        "Prefix added to OmniFocus tags when imported into Obsidian (e.g. #logbook/work)"
      )
      .addText((textfield) => {
        textfield.setValue(this.plugin.options.tagPrefix);
        textfield.onChange(async (tagPrefix) => {
          this.plugin.writeOptions({ tagPrefix });
        });
      });
  }

  addCanceledMarkSetting(): void {
    new Setting(this.containerEl)
        .setName("Canceled Mark")
        .setDesc(
            "Mark character to use for canceled tasks"
        )
        .addText((textfield) => {
          textfield.setValue(this.plugin.options.canceledMark);
          textfield.onChange(async (canceledMark) => {
            this.plugin.writeOptions({ canceledMark });
          });
        });
  }

  addDoesAddNewlineBeforeHeadingsSetting(): void {
    new Setting(this.containerEl)
        .setName("Empty line before headings")
        .setDesc("When grouping tasks with headings by area or project, add an empty line before that heading")
        .addToggle((toggle) => {
          toggle.setValue(this.plugin.options.doesAddNewlineBeforeHeadings);
          toggle.onChange(async (doesAddNewlineBeforeHeadings) => {
            this.plugin.writeOptions({ doesAddNewlineBeforeHeadings });
          });
        });
  }

  addResetLastSyncSetting(): void {
    const { latestSyncTime } = this.plugin.options;
    const syncTime = latestSyncTime > 0 
      ? moment.unix(this.plugin.options.latestSyncTime).fromNow()
      : 'Never';

    new Setting(this.containerEl)
        .setDesc(createFragment(el => {
          el.appendText('Last sync: ');
          el.createSpan({ cls: 'u-pop', text: syncTime });
        }))
        .addButton(button => {
          button.setButtonText('Sync now');
          button.setClass('mod-cta');
          button.onClick(async () => {
            button.setDisabled(true);
            await this.plugin.tryToSyncLogbook();
            this.display();
          });
        })
        .addButton(button => {
          button.setButtonText('Sync today only');
          button.onClick(() => {
            this.plugin.tryToSyncToday();
          });
        })
        .addButton(button => {
          button.setButtonText('Reset sync history');
          button.setClass('mod-danger');
          button.onClick(async () => {
            await this.plugin.writeOptions({ latestSyncTime: 0 });
            this.display();
          });
        })
        .addExtraButton(component => {
          component.setIcon('lucide-info');
          component.setTooltip('Resetting sync history refreshes matching OmniFocus entries across all historical daily notes, while retaining other entries.');
        });
  }
}
