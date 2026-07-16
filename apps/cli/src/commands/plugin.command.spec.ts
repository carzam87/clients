import { mock } from "jest-mock-extended";

import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";

import { PluginBindingsService } from "./plugin-bindings.service";
import { getPluginTemplate, pluginTemplates, resolveTemplateEnvironment } from "./plugin-templates";
import { PluginCommand } from "./plugin.command";
import { RunCommand, SecretReferenceResolver } from "./run.command";

describe("plugin templates", () => {
  const resolver = mock<SecretReferenceResolver>();

  beforeEach(() => jest.clearAllMocks());

  it("maps template fields to environment variables and skips absent optional fields", async () => {
    resolver.resolveFields.mockResolvedValue(
      new Map([
        ["username", "access-key"],
        ["password", "secret-key"],
      ]),
    );

    await expect(
      resolveTemplateEnvironment(pluginTemplates.aws, "item-id", resolver),
    ).resolves.toEqual({
      AWS_ACCESS_KEY_ID: "access-key",
      AWS_SECRET_ACCESS_KEY: "secret-key",
    });
    expect(resolver.resolveFields).toHaveBeenCalledWith("item-id", [
      { field: "username" },
      { field: "password" },
      { field: "session token", optional: true },
    ]);
  });

  it("propagates required-field resolution failures", async () => {
    resolver.resolveFields.mockRejectedValue(
      new Error('Field "password" was not found or is empty on item "GitHub".'),
    );

    await expect(
      resolveTemplateEnvironment(pluginTemplates.gh, "item-id", resolver),
    ).rejects.toThrow('Field "password" was not found or is empty');
  });

  it("rejects unknown templates", () => {
    expect(() => getPluginTemplate("unknown")).toThrow("Unknown plugin template: unknown");
  });
});

describe("PluginCommand", () => {
  const resolver = mock<SecretReferenceResolver>();
  const bindingsService = mock<PluginBindingsService>();
  const runCommand = mock<RunCommand>();
  let command: PluginCommand;

  beforeEach(() => {
    jest.clearAllMocks();
    command = new PluginCommand(resolver, bindingsService, runCommand);
  });

  it("validates the template and resolved item before persisting its UUID", async () => {
    const cipher = Object.assign(new CipherView(), {
      id: "22222222-2222-4222-8222-222222222222",
      name: "GitHub CLI",
    });
    resolver.resolveItem.mockResolvedValue(cipher);

    await expect(command.init("gh", "GitHub CLI")).resolves.toBe(cipher.id);
    expect(resolver.resolveItem).toHaveBeenCalledWith("GitHub CLI");
    expect(bindingsService.set).toHaveBeenCalledWith("gh", cipher.id);
  });

  it("does not resolve or persist an unknown template", async () => {
    await expect(command.init("unknown", "GitHub CLI")).rejects.toThrow(
      "Unknown plugin template: unknown",
    );
    expect(resolver.resolveItem).not.toHaveBeenCalled();
    expect(bindingsService.set).not.toHaveBeenCalled();
  });

  it("does not persist when item resolution fails", async () => {
    resolver.resolveItem.mockRejectedValue(new Error("Bitwarden item not found: Missing"));

    await expect(command.init("gh", "Missing")).rejects.toThrow(
      "Bitwarden item not found: Missing",
    );
    expect(bindingsService.set).not.toHaveBeenCalled();
  });

  it("runs the template binary through RunCommand with resolved secrets", async () => {
    bindingsService.getAll.mockResolvedValue({ gh: "item-id" });
    resolver.resolveFields.mockResolvedValue(new Map([["password", "github-token"]]));
    runCommand.runWithResolvedEnv.mockResolvedValue(17);

    await expect(command.run("gh", ["repo", "view"])).resolves.toBe(17);
    expect(runCommand.runWithResolvedEnv).toHaveBeenCalledWith(
      "gh",
      ["repo", "view"],
      expect.objectContaining({ GH_TOKEN: "github-token" }),
      true,
      ["github-token"],
    );
  });

  it("fails before resolving secrets when the tool is not configured", async () => {
    bindingsService.getAll.mockResolvedValue({});

    await expect(command.run("glab", [])).rejects.toThrow("bw plugin init glab --item <idOrName>");
    expect(resolver.resolveFields).not.toHaveBeenCalled();
    expect(runCommand.runWithResolvedEnv).not.toHaveBeenCalled();
  });
});
