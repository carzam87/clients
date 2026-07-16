import { SecretReferenceResolver } from "./run.command";

export type PluginEnvironmentField = {
  field: string;
  optional?: boolean;
};

export type PluginTemplate = {
  binary: string;
  environment: Readonly<Record<string, PluginEnvironmentField>>;
};

export const PluginTemplateName = {
  Aws: "aws",
  Gh: "gh",
  Glab: "glab",
  OpenAi: "openai",
} as const;

export type PluginTemplateName = (typeof PluginTemplateName)[keyof typeof PluginTemplateName];

export const pluginTemplates = {
  [PluginTemplateName.Aws]: {
    binary: "aws",
    environment: {
      AWS_ACCESS_KEY_ID: { field: "username" },
      AWS_SECRET_ACCESS_KEY: { field: "password" },
      AWS_SESSION_TOKEN: { field: "session token", optional: true },
    },
  },
  [PluginTemplateName.Gh]: {
    binary: "gh",
    environment: {
      GH_TOKEN: { field: "password" },
    },
  },
  [PluginTemplateName.Glab]: {
    binary: "glab",
    environment: {
      GITLAB_TOKEN: { field: "password" },
    },
  },
  [PluginTemplateName.OpenAi]: {
    binary: "openai",
    environment: {
      OPENAI_API_KEY: { field: "password" },
    },
  },
} as const satisfies Readonly<Record<PluginTemplateName, PluginTemplate>>;

export function getPluginTemplate(tool: string): PluginTemplate {
  const template = pluginTemplates[tool as PluginTemplateName];
  if (template == null) {
    throw new Error(`Unknown plugin template: ${tool}`);
  }
  return template;
}

export async function resolveTemplateEnvironment(
  template: PluginTemplate,
  itemId: string,
  resolver: SecretReferenceResolver,
): Promise<Record<string, string>> {
  const fields = Object.values(template.environment);
  const values = await resolver.resolveFields(itemId, fields);
  const environment: Record<string, string> = {};

  for (const [name, field] of Object.entries(template.environment)) {
    const value = values.get(field.field);
    if (value != null) {
      environment[name] = value;
    }
  }

  return environment;
}
