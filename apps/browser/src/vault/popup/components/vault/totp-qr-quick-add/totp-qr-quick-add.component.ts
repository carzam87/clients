import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { Router } from "@angular/router";
import { firstValueFrom } from "rxjs";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { getUserId } from "@bitwarden/common/auth/services/account.service";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { Utils } from "@bitwarden/common/platform/misc/utils";
import { UserId } from "@bitwarden/common/types/guid";
import { CipherService } from "@bitwarden/common/vault/abstractions/cipher.service";
import { CipherType } from "@bitwarden/common/vault/enums";
import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import { LoginUriView } from "@bitwarden/common/vault/models/view/login-uri.view";
import {
  AsyncActionsModule,
  DialogService,
  IconButtonModule,
  ToastService,
} from "@bitwarden/components";
import { TotpCaptureService } from "@bitwarden/vault";

import { BrowserApi } from "../../../../../platform/browser/browser-api";
import { BrowserTotpCaptureService } from "../../../services/browser-totp-capture.service";

import { TotpQrLoginPickerDialogComponent } from "./totp-qr-login-picker-dialog.component";

@Component({
  selector: "app-totp-qr-quick-add",
  template: `
    @if (canCaptureTotp) {
      <button
        type="button"
        bitIconButton="bwi-camera"
        [buttonType]="'primaryGhost'"
        [bitAction]="scanQrCode"
        [label]="'scanQrCodeFor2fa' | i18n"
        data-testid="totp-qr-quick-add"
      ></button>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AsyncActionsModule, IconButtonModule, JslibModule],
  providers: [{ provide: TotpCaptureService, useClass: BrowserTotpCaptureService }],
})
export class TotpQrQuickAddComponent {
  private readonly accountService = inject(AccountService);
  private readonly cipherService = inject(CipherService);
  private readonly dialogService = inject(DialogService);
  private readonly i18nService = inject(I18nService);
  private readonly router = inject(Router);
  private readonly toastService = inject(ToastService);
  private readonly totpCaptureService = inject(TotpCaptureService);

  protected get canCaptureTotp() {
    return this.totpCaptureService.canCaptureTotp(window);
  }

  protected readonly scanQrCode = async () => {
    try {
      const tab = await BrowserApi.getTabFromCurrentWindow();
      const totp = await this.totpCaptureService.captureTotpSecret();

      if (!tab?.url || !totp) {
        this.showCaptureError();
        return;
      }

      const userId = await firstValueFrom(this.accountService.activeAccount$.pipe(getUserId));
      const matchingLogins = (await this.cipherService.getAllDecryptedForUrl(tab.url, userId)).filter(
        (cipher) => cipher.type === CipherType.Login && cipher.edit && cipher.viewPassword,
      );

      if (matchingLogins.length === 0) {
        await this.offerNewLogin(tab.url, totp, userId);
        return;
      }

      const cipher =
        matchingLogins.length === 1
          ? await this.confirmSingleLogin(matchingLogins[0])
          : await firstValueFrom(
              TotpQrLoginPickerDialogComponent.open(this.dialogService, matchingLogins).closed,
            );

      if (cipher) {
        await this.attachTotp(cipher, totp, userId);
      }
    } catch {
      this.showCaptureError();
    }
  };

  private async confirmSingleLogin(cipher: CipherView) {
    const confirmed = await this.dialogService.openSimpleDialog({
      title: { key: "attachTotpToLogin" },
      content: { key: "attachTotpToLoginDescription", placeholders: [cipher.name] },
      type: "info",
      acceptButtonText: { key: "save" },
    });

    return confirmed ? cipher : undefined;
  }

  private async attachTotp(cipher: CipherView, totp: string, userId: UserId) {
    const originalCipher = await this.cipherService.get(cipher.id, userId);
    const updatedCipher = await this.cipherService.decrypt(originalCipher, userId);
    updatedCipher.login.totp = totp;

    await this.cipherService.updateWithServer(updatedCipher, userId, cipher);
    this.toastService.showToast({
      variant: "success",
      title: null,
      message: this.i18nService.t("totpCaptureSuccess"),
    });
  }

  private async offerNewLogin(tabUrl: string, totp: string, userId: UserId) {
    const confirmed = await this.dialogService.openSimpleDialog({
      title: { key: "createLoginWithTotp" },
      content: { key: "createLoginWithTotpDescription" },
      type: "info",
      acceptButtonText: { key: "create" },
    });

    if (!confirmed) {
      return;
    }

    const cipher = new CipherView();
    cipher.type = CipherType.Login;
    cipher.name = Utils.getHostname(tabUrl);
    cipher.login.totp = totp;
    const loginUri = new LoginUriView();
    loginUri.uri = tabUrl;
    cipher.login.uris = [loginUri];

    await this.cipherService.setAddEditCipherInfo({ cipher }, userId);
    await this.router.navigate(["/add-cipher"], {
      queryParams: { type: CipherType.Login.toString() },
    });
  }

  private showCaptureError() {
    this.toastService.showToast({
      variant: "error",
      title: this.i18nService.t("errorOccurred"),
      message: this.i18nService.t("totpCaptureError"),
    });
  }
}
