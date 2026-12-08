/**
 * Cartographic Palette & Smooth Elevation Shading Helpers (V2 §13).
 * Uses continuous relief shading + NW->SE hillshade (no hard stepped bands).
 */

export const BIOME_RGB = {
  ocean: [70, 124, 168],
  shallow_water: [104, 160, 198],
  beach_sand: [215, 200, 158],
  plains: [108, 142, 78],
  savanna: [158, 162, 86],
  desert: [204, 178, 122],
  forest: [48, 88, 56],
  dense_forest: [34, 68, 42],
  jungle: [38, 94, 54],
  wetland: [74, 108, 90],
  highland: [126, 122, 102],
  mountain: [120, 114, 106],
  tundra: [138, 148, 124],
  // Toned near-white snow preserves NW->SE hillshade detail without clipping to flat #fff
  snow: [214, 222, 232],
};

// Matches outer ocean rim shadeTerrainColor(BIOME_RGB.ocean, 0.11, true, 0) -> rgb(60, 107, 145)
export const DEEP_OCEAN_BG = '#3c6b91';

export const WATER_COLORS = {
  riverStroke: '#66a0ca',
  riverBank: '#2f5c7e',
  coastInk: 'rgba(22, 42, 58, 0.78)',
  shoreGlow: 'rgba(224, 236, 244, 0.26)',
};

export function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

/**
 * Apply smooth elevation tonal curve + NW->SE hillshade to base biome RGB.
 * Caps peak brightening gently so alpine snow retains sculpted ridge contrast.
 */
export function shadeTerrainColor(rgb, elev, isWater, slopeNW, mountainTransition = 0.55) {
  if (isWater) {
    const depthShade = 0.78 + Math.min(0.24, elev * 0.76);
    return [
      clampByte(rgb[0] * depthShade),
      clampByte(rgb[1] * depthShade),
      clampByte(rgb[2] * depthShade),
    ];
  }

  const elevCurve = 0.9 + Math.max(0, elev - 0.32) * (0.24 + mountainTransition * 0.12);
  const hillshade = Math.max(-0.24, Math.min(0.22, slopeNW * (2.2 + mountainTransition * 1.5)));
  const factor = Math.min(1.13, elevCurve + hillshade);

  return [
    clampByte(rgb[0] * factor),
    clampByte(rgb[1] * factor),
    clampByte(rgb[2] * factor),
  ];
}
