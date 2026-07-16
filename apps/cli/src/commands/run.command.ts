import { spawn } from "child_process";
import { Transform, TransformCallback } from "stream";
import { StringDecoder } from "string_decoder";

import { firstValueFrom } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { EventCollectionService, EventType } from "@bitwarden/common/dirt/event-logs";
import { Utils } from "@bitwarden/common/platform/misc/utils";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { TotpService } from "@bitwarden/common/vault/abstractions/totp.service";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";

import { CliRestrictedItemTypesService } from "../vault/services/cli-restricted-item-types.service";

const referencePrefix = "bw://";
const concealedValue = "<concealed by bw run>";

export type ParsedSecretReference = {
  item: string;
  field: string;
};

export type SecretFieldReference = {
  field: string;
  optional?: boolean;
};

export function parseSecretReference(reference: string): ParsedSecretReference {
  if (!reference.startsWith(referencePrefix)) {
    throw new Error(`Invalid Bitwarden reference: ${reference}`);
  }

  const separator = reference.indexOf("/", referencePrefix.length);
  if (
    separator === -1 ||
    separator === referencePrefix.length ||
    separator === reference.length - 1
  ) {
    throw new Error(`Invalid Bitwarden reference "${reference}". Expected bw://<item>/<field>.`);
  }

  return {
    item: reference.slice(referencePrefix.length, separator),
    field: reference.slice(separator + 1),
  };
}

export function parseEnvironmentAssignment(assignment: string): [string, string] {
  const separator = assignment.indexOf("=");
  const name = separator === -1 ? "" : assignment.slice(0, separator);
  const reference = separator === -1 ? "" : assignment.slice(separator + 1);

  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || !reference.startsWith(referencePrefix)) {
    throw new Error(`Invalid --env value "${assignment}". Expected NAME=bw://<item>/<field>.`);
  }

  return [name, reference];
}

export function collectSecretReferences(
  parentEnvironment: NodeJS.ProcessEnv,
  assignments: string[],
): Map<string, string> {
  const references = new Map<string, string>();

  for (const [name, value] of Object.entries(parentEnvironment)) {
    if (value?.startsWith(referencePrefix)) {
      references.set(name, value);
    }
  }

  for (const assignment of assignments) {
    const [name, reference] = parseEnvironmentAssignment(assignment);
    references.set(name, reference);
  }

  return references;
}

export class SecretReferenceResolver {
  constructor(
    private cipherService: CipherService,
    private totpService: TotpService,
    private restrictedItemTypesService: CliRestrictedItemTypesService,
    private eventCollectionService: EventCollectionService,
    private userId: UserId,
  ) {}

  async resolve(reference: string): Promise<string> {
    const parsed = parseSecretReference(reference);
    const cipher = await this.resolveItem(parsed.item);

    const value = await this.resolveField(cipher, parsed.field);
    await this.collectViewEvent(cipher);
    return value;
  }

  async resolveItem(item: string): Promise<CipherView> {
    const cipher = await this.findCipher(item);
    if (await this.restrictedItemTypesService.isCipherRestricted(cipher)) {
      throw new Error(`Access to item "${item}" is restricted by organizational policy.`);
    }
    return cipher;
  }

  async resolveFields(item: string, fields: SecretFieldReference[]): Promise<Map<string, string>> {
    const cipher = await this.resolveItem(item);
    const values = new Map<string, string>();

    for (const { field, optional } of fields) {
      const value = await this.getFieldValue(cipher, field);
      if (value == null || value === "") {
        if (optional) {
          continue;
        }
        throw new Error(`Field "${field}" was not found or is empty on item "${cipher.name}".`);
      }
      values.set(field, value);
    }

    await this.collectViewEvent(cipher);
    return values;
  }

  private async findCipher(item: string): Promise<CipherView> {
    if (Utils.isGuid(item)) {
      const cipherId = item.toLowerCase();
      const encryptedCipher = await this.cipherService.get(cipherId, this.userId);
      if (encryptedCipher == null) {
        throw new Error(`Bitwarden item not found: ${item}`);
      }
      return await this.cipherService.decrypt(encryptedCipher, this.userId);
    }

    const ciphers = (await this.cipherService.getAllDecrypted(this.userId)).filter(
      (cipher) => !cipher.isDeleted && !cipher.isArchived && cipher.name === item,
    );
    if (ciphers.length === 0) {
      throw new Error(`Bitwarden item not found: ${item}`);
    }
    if (ciphers.length > 1) {
      const candidates = ciphers.map((cipher) => `${cipher.name} (${cipher.id})`).join(", ");
      throw new Error(`Bitwarden item name is ambiguous: ${item}. Candidates: ${candidates}`);
    }
    return ciphers[0];
  }

  private async resolveField(cipher: CipherView, fieldName: string): Promise<string> {
    const value = await this.getFieldValue(cipher, fieldName);
    if (value == null || value === "") {
      throw new Error(`Field "${fieldName}" was not found or is empty on item "${cipher.name}".`);
    }
    return value;
  }

  private async getFieldValue(
    cipher: CipherView,
    fieldName: string,
  ): Promise<string | null | undefined> {
    let value: string | null | undefined;
    switch (fieldName) {
      case "username":
        value = cipher.login?.username;
        break;
      case "password":
        value = cipher.login?.password;
        break;
      case "totp": {
        if (Utils.isNullOrWhitespace(cipher.login?.totp)) {
          break;
        }
        const response = await firstValueFrom(this.totpService.getCode$(cipher.login.totp));
        value = response.code;
        break;
      }
      case "uri":
        value = cipher.login?.uris?.[0]?.uri;
        break;
      case "notes":
        value = cipher.notes;
        break;
      default:
        value = cipher.fields?.find((field) => field.name === fieldName)?.value;
        break;
    }

    return value;
  }

  private async collectViewEvent(cipher: CipherView): Promise<void> {
    await this.eventCollectionService.collect(
      EventType.Cipher_ClientViewed,
      cipher.id,
      true,
      cipher.organizationId,
    );
  }
}

export class MaskingStream extends Transform {
  private readonly decoder = new StringDecoder("utf8");
  private readonly secrets: string[];
  private readonly carryLength: number;
  private carry = "";

  constructor(secretValues: Iterable<string>) {
    super();
    this.secrets = [...new Set(secretValues)].filter((value) => value.length >= 6);
    this.secrets.sort((left, right) => right.length - left.length);
    this.carryLength = Math.max(0, ...this.secrets.map((value) => value.length - 1));
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback) {
    const combined = this.carry + this.decoder.write(chunk);
    let boundary = Math.max(0, combined.length - this.carryLength);

    for (const secret of this.secrets) {
      let matchIndex = combined.indexOf(secret);
      while (matchIndex !== -1) {
        if (matchIndex < boundary && matchIndex + secret.length > boundary) {
          boundary = matchIndex;
        }
        matchIndex = combined.indexOf(secret, matchIndex + 1);
      }
    }

    this.push(this.mask(combined.slice(0, boundary)));
    this.carry = combined.slice(boundary);
    callback();
  }

  override _flush(callback: TransformCallback) {
    this.push(this.mask(this.carry + this.decoder.end()));
    callback();
  }

  private mask(value: string): string {
    for (const secret of this.secrets) {
      value = value.split(secret).join(concealedValue);
    }
    return value;
  }
}

export type RunOptions = {
  environment?: string[];
  masking: boolean;
};

export class RunCommand {
  constructor(
    private cipherService: CipherService,
    private totpService: TotpService,
    private restrictedItemTypesService: CliRestrictedItemTypesService,
    private eventCollectionService: EventCollectionService,
    private accountService: AccountService,
  ) {}

  async run(command: string, args: string[], options: RunOptions): Promise<number> {
    const userId = await firstValueFrom(this.accountService.activeAccount$.pipe(getUserId));
    const resolver = new SecretReferenceResolver(
      this.cipherService,
      this.totpService,
      this.restrictedItemTypesService,
      this.eventCollectionService,
      userId,
    );
    const references = collectSecretReferences(process.env, options.environment ?? []);
    const resolvedEnvironment: NodeJS.ProcessEnv = { ...process.env };
    const resolvedValues: string[] = [];

    for (const [name, reference] of references) {
      const value = await resolver.resolve(reference);
      resolvedEnvironment[name] = value;
      resolvedValues.push(value);
    }

    return await this.runWithResolvedEnv(
      command,
      args,
      resolvedEnvironment,
      options.masking,
      resolvedValues,
    );
  }

  async runWithResolvedEnv(
    command: string,
    args: string[],
    environment: NodeJS.ProcessEnv,
    masking: boolean,
    resolvedValues: string[],
  ): Promise<number> {
    return await new Promise<number>((resolve, reject) => {
      const child = spawn(command, args, {
        env: environment,
        stdio: masking ? ["inherit", "pipe", "pipe"] : "inherit",
      });

      if (masking) {
        child.stdout?.pipe(new MaskingStream(resolvedValues)).pipe(process.stdout);
        child.stderr?.pipe(new MaskingStream(resolvedValues)).pipe(process.stderr);
      }

      const forwardSignal = (signal: NodeJS.Signals) => {
        if (child.exitCode == null && child.signalCode == null) {
          child.kill(signal);
        }
      };
      const onSigint = () => forwardSignal("SIGINT");
      const onSigterm = () => forwardSignal("SIGTERM");
      process.on("SIGINT", onSigint);
      process.on("SIGTERM", onSigterm);

      const cleanup = () => {
        process.off("SIGINT", onSigint);
        process.off("SIGTERM", onSigterm);
      };

      child.once("error", (error) => {
        cleanup();
        reject(new Error(`Failed to start command "${command}": ${error.message}`));
      });
      child.once("close", (code, signal) => {
        cleanup();
        if (code != null) {
          resolve(code);
          return;
        }
        resolve(signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : 1);
      });
    });
  }
}
