import { monoDark, monoLight } from '../lib/logoMono.generated';
import { needsDarkTile, needsLightTile } from '../lib/logoPolarity.generated';

type ProviderMarkProps = {
  logo?: string;
  initial: string;
  color: string;
  className?: string;
};

/**
 * The tile a logo sits on, when the tile has to be the opposite of the logo.
 *
 * Fixed rather than themed for coloured marks: the tile follows the *mark*, not the page, because a
 * white glyph on a white tile (or black on black) is invisible whichever theme asked for it.
 *
 * A **monochrome** mark is different. It can be inverted safely, so it gets a true light/dark variant
 * instead of a permanent sticker tile: white glyphs become dark on the light theme, black glyphs
 * become light on the dark theme, and the tile disappears. The generated `logoMono` list only holds
 * assets whose visible pixels are grayscale, so brand colours are never inverted.
 */
const DARK_TILE = '#15130e';
const LIGHT_TILE = '#ffffff';

export function ProviderMark({ logo, initial, color, className = 'rounded-xl' }: ProviderMarkProps) {
  // `logo` is a `/providers/<file>.svg` path, and the polarity index is keyed by file name.
  const file = logo?.split('/').pop() ?? '';
  const lightMark = Boolean(logo && needsDarkTile(file));
  const darkMark = Boolean(logo && needsLightTile(file));
  const adaptive = lightMark ? monoLight.has(file) : darkMark ? monoDark.has(file) : false;
  const backgroundColor = !logo
    ? `${color}14`
    : adaptive
      ? undefined
      : lightMark
        ? DARK_TILE
        : darkMark
          ? LIGHT_TILE
          : undefined;
  const themeFilter = adaptive ? (lightMark ? 'provider-logo-on-light' : 'provider-logo-on-dark') : '';

  return (
    <span
      aria-hidden="true"
      className={`grid shrink-0 place-items-center overflow-hidden border text-xs font-bold ${className}`}
      style={{
        borderColor: `${color}35`,
        // Undefined lets the card's own surface through for the marks that are neither white
        // nor black — the multi-coloured brand logos, which suit either background.
        ...(backgroundColor ? { backgroundColor } : {}),
        color,
      }}
    >
      {logo ? (
        <img
          src={logo}
          alt=""
          loading="lazy"
          decoding="async"
          className={`provider-logo ${themeFilter} h-[68%] w-[68%] object-contain`}
          draggable={false}
        />
      ) : (
        initial
      )}
    </span>
  );
}
