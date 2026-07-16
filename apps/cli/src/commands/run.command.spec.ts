import { mock } from "jest-mock-extended";
import { of } from "rxjs";

import { EventCollectionService } from "@bitwarden/common/dirt/event-logs";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { TotpService } from "@bitwarden/common/vault/abstractions/totp.service";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { FieldView } from "@bitwarden/common/vault/models/view/field.view";

import { CliRestrictedItemTypesService } from "../vault/services/cli-restricted-item-types.service";

import {
  collectSecretReferences,
  MaskingStream,
  parseEnvironmentAssignment,
  parseSecretReference,
  SecretReferenceResolver,
} from "./run.command";

describe("bw run secret references", () => {
  describe("parseSecretReference", () => {
    it("parses an item and a built-in field", () => {
      expect(parseSecretReference("bw://Production Database/password")).toEqual({
        item: "Production Database",
        field: "password",
      });
    });

    it("keeps slashes in a custom field name", () => {
      expect(parseSecretReference("bw://API/custom/token")).toEqual({
        item: "API",
        field: "custom/token",
      });
    });

    it.each(["not-a-reference", "bw://missing-field", "bw:///password", "bw://item/"])(
      "rejects malformed reference %s",
      (reference) => {
        expect(() => parseSecretReference(reference)).toThrow();
      },
    );
  });

  describe("environment collection", () => {
    it("lets --env assignments override parent references", () => {
      const references = collectSecretReferences(
        { TOKEN: "bw://Old/password", NORMAL: "unchanged" },
        ["TOKEN=bw://New/password", "USER=bw://New/username"],
      );

      expect([...references]).toEqual([
        ["TOKEN", "bw://New/password"],
        ["USER", "bw://New/username"],
      ]);
    });

    it("rejects invalid --env assignments", () => {
      expect(() => parseEnvironmentAssignment("TOKEN=plain-text")).toThrow(
        "Expected NAME=bw://<item>/<field>",
      );
    });
  });
});

describe("SecretReferenceResolver", () => {
  const userId = "11111111-1111-4111-8111-111111111111" as UserId;
  const cipherService = mock<CipherService>();
  const totpService = mock<TotpService>();
  const restrictedItemTypesService = mock<CliRestrictedItemTypesService>();
  const eventCollectionService = mock<EventCollectionService>();
  let resolver: SecretReferenceResolver;

  beforeEach(() => {
    jest.clearAllMocks();
    restrictedItemTypesService.isCipherRestricted.mockResolvedValue(false);
    eventCollectionService.collect.mockResolvedValue(undefined);
    resolver = new SecretReferenceResolver(
      cipherService,
      totpService,
      restrictedItemTypesService,
      eventCollectionService,
      userId,
    );
  });

  it("resolves built-in and exact custom fields by unique exact item name", async () => {
    const cipher = makeCipher("Database", "cipher-id");
    cipher.login.password = "database-password";
    cipher.fields = [Object.assign(new FieldView(), { name: "API token", value: "custom-token" })];
    cipherService.getAllDecrypted.mockResolvedValue([cipher]);

    await expect(resolver.resolve("bw://Database/password")).resolves.toBe("database-password");
    await expect(resolver.resolve("bw://Database/API token")).resolves.toBe("custom-token");
  });

  it("decrypts an item found by UUID", async () => {
    const id = "22222222-2222-4222-8222-222222222222";
    const cipher = makeCipher("Database", id);
    cipher.notes = "private notes";
    const encryptedCipher = {} as never;
    cipherService.get.mockResolvedValue(encryptedCipher);
    cipherService.decrypt.mockResolvedValue(cipher);

    await expect(resolver.resolve(`bw://${id}/notes`)).resolves.toBe("private notes");
    expect(cipherService.decrypt).toHaveBeenCalledWith(encryptedCipher, userId);
  });

  it("generates the current TOTP code with the existing service", async () => {
    const cipher = makeCipher("VPN", "cipher-id");
    cipher.login.totp = "otpauth://totp/example";
    cipherService.getAllDecrypted.mockResolvedValue([cipher]);
    totpService.getCode$.mockReturnValue(of({ code: "123456", period: 30 }));

    await expect(resolver.resolve("bw://VPN/totp")).resolves.toBe("123456");
  });

  it("lists candidates when an exact item name is ambiguous", async () => {
    cipherService.getAllDecrypted.mockResolvedValue([
      makeCipher("Database", "first-id"),
      makeCipher("Database", "second-id"),
    ]);

    await expect(resolver.resolve("bw://Database/password")).rejects.toThrow(
      "Candidates: Database (first-id), Database (second-id)",
    );
  });

  it("fails clearly when the item or field does not exist", async () => {
    cipherService.getAllDecrypted.mockResolvedValue([]);
    await expect(resolver.resolve("bw://Missing/password")).rejects.toThrow(
      "Bitwarden item not found: Missing",
    );

    cipherService.getAllDecrypted.mockResolvedValue([makeCipher("Database", "cipher-id")]);
    await expect(resolver.resolve("bw://Database/password")).rejects.toThrow(
      'Field "password" was not found or is empty',
    );
  });

  it("skips missing optional fields while required fields still fail fast", async () => {
    const cipher = makeCipher("AWS", "cipher-id");
    cipher.login.username = "access-key";
    cipher.login.password = "secret-key";
    cipherService.getAllDecrypted.mockResolvedValue([cipher]);

    await expect(
      resolver.resolveFields("AWS", [
        { field: "username" },
        { field: "password" },
        { field: "session token", optional: true },
      ]),
    ).resolves.toEqual(
      new Map([
        ["username", "access-key"],
        ["password", "secret-key"],
      ]),
    );

    await expect(resolver.resolveFields("AWS", [{ field: "session token" }])).rejects.toThrow(
      'Field "session token" was not found or is empty',
    );
  });
});

describe("MaskingStream", () => {
  it("masks secrets split across input chunks and repeated occurrences", async () => {
    const output = await runMaskingStream(
      ["prefix super", "secret suffix supersecret"],
      ["supersecret"],
    );

    expect(output).toBe("prefix <concealed by bw run> suffix <concealed by bw run>");
  });

  it("does not mask values shorter than six characters", async () => {
    await expect(runMaskingStream(["short abcde long abcdef"], ["abcde", "abcdef"])).resolves.toBe(
      "short abcde long <concealed by bw run>",
    );
  });

  it("preserves multi-byte text split across buffer boundaries", async () => {
    const stream = new MaskingStream(["secreto"]);
    const output = collectStream(stream);
    const text = Buffer.from("emoji 🔐 secreto");
    stream.write(text.subarray(0, 7));
    stream.end(text.subarray(7));

    await expect(output).resolves.toBe("emoji 🔐 <concealed by bw run>");
  });
});

function makeCipher(name: string, id: string): CipherView {
  const cipher = new CipherView();
  cipher.name = name;
  cipher.id = id;
  return cipher;
}

async function runMaskingStream(chunks: string[], secrets: string[]): Promise<string> {
  const stream = new MaskingStream(secrets);
  const output = collectStream(stream);
  for (const chunk of chunks) {
    stream.write(Buffer.from(chunk));
  }
  stream.end();
  return await output;
}

function collectStream(stream: MaskingStream): Promise<string> {
  return new Promise((resolve, reject) => {
    let output = "";
    stream.on("data", (chunk: Buffer) => (output += chunk.toString()));
    stream.on("error", reject);
    stream.on("end", () => resolve(output));
  });
}
