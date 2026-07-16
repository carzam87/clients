import { css } from "@emotion/css";
import { html } from "lit";

import { Theme } from "@bitwarden/common/platform/enums";

import { Globe } from "../../../content/components/icons";

export type CipherIconProps = {
  color: string;
  size: string;
  theme: Theme;
  uri?: string;
};

/**
 * @param {string} props.color contextual color override if no icon URI is available
 * @param {string} props.size valid CSS `width` value, represents the width-basis of the graphic, with height maintaining original aspect-ratio
 */
export function CipherIcon({ color, size, theme, uri }: CipherIconProps) {
  const iconClass = cipherIconStyle({ width: size });

  // FORK: fall back to the globe glyph when the icon image fails to load
  // (blocked request, unreachable icon service, internal-only domain, etc.).
  const handleImageError = (event: Event) => {
    const image = event.target as HTMLImageElement;
    image.style.display = "none";
    const fallback = image.nextElementSibling as HTMLElement | null;
    if (fallback) {
      fallback.style.display = "";
    }
  };

  return uri
    ? html`<img class=${iconClass} src=${uri} @error=${handleImageError} /><span
          class=${iconClass}
          style="display: none;"
          >${Globe({ color, theme })}</span
        >`
    : html`<span class=${iconClass}>${Globe({ color, theme })}</span>`;
}

const cipherIconStyle = ({ width }: { width: string }) => css`
  width: ${width};
  height: fit-content;
  max-height: 24px; /* fallback for Safari */
`;
