import { firstValueFrom } from "rxjs";

import { CONFIG_DISK, UserKeyDefinition } from "@bitwarden/common/platform/state";
import { UserId } from "@bitwarden/common/types/guid";
import { SingleUserStateProvider } from "@bitwarden/state";

export type PluginBindings = Record<string, string>;

export const PLUGIN_BINDINGS = new UserKeyDefinition<PluginBindings>(
  CONFIG_DISK,
  "pluginBindings",
  {
    deserializer: (bindings) => bindings,
    clearOn: [],
  },
);

export class PluginBindingsService {
  constructor(
    private singleUserStateProvider: SingleUserStateProvider,
    private userId: UserId,
  ) {}

  async getAll(): Promise<PluginBindings> {
    return (
      (await firstValueFrom(
        this.singleUserStateProvider.get(this.userId, PLUGIN_BINDINGS).state$,
      )) ?? {}
    );
  }

  async set(tool: string, itemId: string): Promise<void> {
    await this.singleUserStateProvider
      .get(this.userId, PLUGIN_BINDINGS)
      .update((bindings) => ({ ...bindings, [tool]: itemId }));
  }
}
