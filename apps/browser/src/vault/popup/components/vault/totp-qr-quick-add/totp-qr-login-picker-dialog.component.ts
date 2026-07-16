import { ChangeDetectionStrategy, Component, inject } from "@angular/core";

import { CipherView } from "@bitwarden/common/vault/models/view/cipher.view";
import {
  ButtonModule,
  DIALOG_DATA,
  DialogModule,
  DialogRef,
  DialogService,
  ItemModule,
} from "@bitwarden/components";
import { I18nPipe } from "@bitwarden/ui-common";

@Component({
  selector: "app-totp-qr-login-picker-dialog",
  template: `
    <bit-dialog>
      <span bitDialogTitle>{{ "chooseLoginForTotp" | i18n }}</span>
      <div bitDialogContent>
        <p>{{ "chooseLoginForTotpDescription" | i18n }}</p>
        <bit-item-group>
          @for (cipher of ciphers; track cipher.id) {
            <bit-item>
              <button type="button" bit-item-content (click)="select(cipher)">
                <span data-testid="totp-login-name">{{ cipher.name }}</span>
                @if (cipher.login.username) {
                  <span slot="secondary">{{ cipher.login.username }}</span>
                }
              </button>
            </bit-item>
          }
        </bit-item-group>
      </div>
      <ng-container bitDialogFooter>
        <button type="button" bitButton buttonType="secondary" (click)="dialogRef.close()">
          {{ "cancel" | i18n }}
        </button>
      </ng-container>
    </bit-dialog>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ButtonModule, DialogModule, ItemModule, I18nPipe],
})
export class TotpQrLoginPickerDialogComponent {
  protected readonly dialogRef = inject<DialogRef<CipherView | undefined>>(DialogRef);
  protected readonly ciphers = inject<CipherView[]>(DIALOG_DATA);

  protected select(cipher: CipherView) {
    void this.dialogRef.close(cipher);
  }

  static open(dialogService: DialogService, ciphers: CipherView[]) {
    return dialogService.open<CipherView | undefined, CipherView[]>(
      TotpQrLoginPickerDialogComponent,
      { data: ciphers },
    );
  }
}
