import { PluginBindingsService } from "./plugin-bindings.service";
import {
  getPluginTemplate,
  PluginTemplateName,
  pluginTemplates,
  resolveTemplateEnvironment,
} from "./plugin-templates";
import { RunCommand, SecretReferenceResolver } from "./run.command";

export type PluginListEntry = {
  tool: PluginTemplateName;
  binary: string;
  configured: boolean;
  itemId?: string;
};

export class PluginCommand {
  constructor(
    private resolver: SecretReferenceResolver,
    private bindingsService: PluginBindingsService,
    private runCommand: RunCommand,
  ) {}

  async list(): Promise<PluginListEntry[]> {
    const bindings = await this.bindingsService.getAll();
    return Object.entries(pluginTemplates).map(([tool, template]) => ({
      tool: tool as PluginTemplateName,
      binary: template.binary,
      configured: bindings[tool] != null,
      ...(bindings[tool] == null ? {} : { itemId: bindings[tool] }),
    }));
  }

  async init(tool: string, item: string): Promise<string> {
    getPluginTemplate(tool);
    const cipher = await this.resolver.resolveItem(item);
    if (cipher.id == null) {
      throw new Error(`Bitwarden item has no id: ${item}`);
    }
    await this.bindingsService.set(tool, cipher.id);
    return cipher.id;
  }

  async run(tool: string, args: string[]): Promise<number> {
    const template = getPluginTemplate(tool);
    const bindings = await this.bindingsService.getAll();
    const itemId = bindings[tool];
    if (itemId == null) {
      throw new Error(
        `Plugin "${tool}" is not configured. Run: bw plugin init ${tool} --item <idOrName>`,
      );
    }

    const pluginEnvironment = await resolveTemplateEnvironment(template, itemId, this.resolver);
    return await this.runCommand.runWithResolvedEnv(
      template.binary,
      args,
      { ...process.env, ...pluginEnvironment },
      true,
      Object.values(pluginEnvironment),
    );
  }

  alias(tool: string): string {
    getPluginTemplate(tool);
    return `alias ${tool}='bw plugin run ${tool} --'`;
  }
}
