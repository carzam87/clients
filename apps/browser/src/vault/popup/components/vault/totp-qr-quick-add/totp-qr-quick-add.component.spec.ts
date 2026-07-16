import { ComponentFixture, TestBed } from "@angular/core/testing";
import { Router } from "@angular/router";
import { mock, MockProxy } from "jest-mock-extended";
import { BehaviorSubject, of } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { Cipher } from "@bitwarden/common/vault/models/domain/cipher";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { DialogService, ToastService } from "@bitwarden/components";
import { TotpCaptureService } from "@bitwarden/vault";

import { BrowserApi } from "../../../../../platform/browser/browser-api";

import { TotpQrLoginPickerDialogComponent } from "./totp-qr-login-picker-dialog.component";
import { TotpQrQuickAddComponent } from "./totp-qr-quick-add.component";

jest.mock("qrcode-parser", () => {});

describe("TotpQrQuickAddComponent", () => {
  let component: TotpQrQuickAddComponent;
  let fixture: ComponentFixture<TotpQrQuickAddComponent>;
  let cipherService: MockProxy<CipherService>;
  let dialogService: MockProxy<DialogService>;
  let router: MockProxy<Router>;
  let toastService: MockProxy<ToastService>;
  let captureService: MockProxy<TotpCaptureService>;

  const userId = "user-id" as UserId;
  const tabUrl = "https://example.com/settings/2fa";
  const totp = "otpauth://totp/Example?secret=ABC123";

  beforeEach(async () => {
    cipherService = mock<CipherService>();
    dialogService = mock<DialogService>();
    router = mock<Router>();
    toastService = mock<ToastService>();
    captureService = mock<TotpCaptureService>({ canCaptureTotp: () => true });

    jest
      .spyOn(BrowserApi, "getTabFromCurrentWindow")
      .mockResolvedValue({ url: tabUrl } as chrome.tabs.Tab);
    captureService.captureTotpSecret.mockResolvedValue(totp);

    await TestBed.configureTestingModule({
      imports: [TotpQrQuickAddComponent],
      providers: [
        { provide: AccountService, useValue: { activeAccount$: new BehaviorSubject({ id: userId }) } },
        { provide: CipherService, useValue: cipherService },
        { provide: DialogService, useValue: dialogService },
        { provide: Router, useValue: router },
        { provide: ToastService, useValue: toastService },
        { provide: I18nService, useValue: { t: (key: string) => key } },
      ],
    })
      .overrideComponent(TotpQrQuickAddComponent, {
        set: { providers: [{ provide: TotpCaptureService, useValue: captureService }] },
      })
      .overrideProvider(DialogService, { useValue: dialogService })
      .compileComponents();

    fixture = TestBed.createComponent(TotpQrQuickAddComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => jest.restoreAllMocks());

  it("shows a capture error when no QR code is found", async () => {
    captureService.captureTotpSecret.mockResolvedValue(null);

    await component["scanQrCode"]();

    expect(toastService.showToast).toHaveBeenCalledWith({
      variant: "error",
      title: "errorOccurred",
      message: "totpCaptureError",
    });
  });

  it("confirms and saves the TOTP key when exactly one login matches", async () => {
    const cipher = makeLogin("Login 1");
    const refreshedCipher = makeLogin("Login 1");
    const originalCipher = {} as Cipher;
    cipherService.getAllDecryptedForUrl.mockResolvedValue([cipher]);
    dialogService.openSimpleDialog.mockResolvedValue(true);
    cipherService.get.mockResolvedValue(originalCipher);
    cipherService.decrypt.mockResolvedValue(refreshedCipher);

    await component["scanQrCode"]();

    expect(dialogService.openSimpleDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        title: { key: "attachTotpToLogin" },
        content: { key: "attachTotpToLoginDescription", placeholders: ["Login 1"] },
      }),
    );
    expect(refreshedCipher.login.totp).toBe(totp);
    expect(cipherService.updateWithServer).toHaveBeenCalledWith(refreshedCipher, userId, cipher);
  });

  it("opens a picker when multiple logins match", async () => {
    const first = makeLogin("Login 1");
    const selected = makeLogin("Login 2");
    const refreshedCipher = makeLogin("Login 2");
    cipherService.getAllDecryptedForUrl.mockResolvedValue([first, selected]);
    jest
      .spyOn(TotpQrLoginPickerDialogComponent, "open")
      .mockReturnValue({ closed: of(selected) } as never);
    cipherService.get.mockResolvedValue({} as Cipher);
    cipherService.decrypt.mockResolvedValue(refreshedCipher);

    await component["scanQrCode"]();

    expect(TotpQrLoginPickerDialogComponent.open).toHaveBeenCalledWith(dialogService, [
      first,
      selected,
    ]);
    expect(cipherService.updateWithServer).toHaveBeenCalledWith(
      refreshedCipher,
      userId,
      selected,
    );
  });

  it("offers a pre-filled new login when no login matches", async () => {
    cipherService.getAllDecryptedForUrl.mockResolvedValue([]);
    dialogService.openSimpleDialog.mockResolvedValue(true);

    await component["scanQrCode"]();

    const cachedCipher = cipherService.setAddEditCipherInfo.mock.calls[0][0].cipher;
    expect(cachedCipher.name).toBe("example.com");
    expect(cachedCipher.login.totp).toBe(totp);
    expect(cachedCipher.login.uris[0].uri).toBe(tabUrl);
    expect(router.navigate).toHaveBeenCalledWith(["/add-cipher"], {
      queryParams: { type: CipherType.Login.toString() },
    });
  });

  function makeLogin(name: string) {
    const cipher = new CipherView();
    cipher.id = `${name}-id`;
    cipher.name = name;
    cipher.type = CipherType.Login;
    cipher.edit = true;
    return cipher;
  }
});
