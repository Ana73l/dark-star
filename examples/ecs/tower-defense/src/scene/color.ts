/** The battlefield palette uses sRGB. Graphics materials and vertex colors use linear RGB. */
export const toLinear = (channel: number): number =>
	channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
