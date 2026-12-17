import { assert } from '@dark-star/ecs';

import { BlockFormat, type BlockImage } from '../../model';

const DDS_MAGIC = 0x2053_4444;
const HEADER_BYTES = 128;
const PIXEL_FORMAT_BYTES = 32;
const DX10_BYTES = 20;
const FOUR_CC = 4;
const CUBEMAP_OR_VOLUME = 0x0020_0200;
const DdsCode = {
	DXT1: 0x3154_5844,
	DXT3: 0x3354_5844,
	DXT5: 0x3554_5844,
	DX10: 0x3031_5844
} as const;
const Texture2D = 3;
const TextureCube = 4;
const dxgiFormats: Readonly<Record<number, BlockFormat | undefined>> = {
	71: BlockFormat.BC1,
	72: BlockFormat.BC1,
	74: BlockFormat.BC2,
	75: BlockFormat.BC2,
	77: BlockFormat.BC3,
	78: BlockFormat.BC3
};

/** Reads the BC1, BC2 and BC3 mip payloads of a two-dimensional DDS image. */
export const readDds = (bytes: Uint8Array<ArrayBuffer>): BlockImage => {
	const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const word = (offset: number) => header.getUint32(offset, true);
	assert(
		bytes.byteLength >= HEADER_BYTES &&
			word(0) === DDS_MAGIC &&
			word(4) === HEADER_BYTES - 4 &&
			word(76) === PIXEL_FORMAT_BYTES &&
			(word(80) & FOUR_CC) !== 0,
		'Invalid DDS header'
	);
	assert((word(112) & CUBEMAP_OR_VOLUME) === 0, 'Expected a two-dimensional DDS texture');
	const width = word(16);
	const height = word(12);
	const count = Math.max(1, word(28));
	assert(
		width > 0 &&
			height > 0 &&
			width % 4 === 0 &&
			height % 4 === 0 &&
			count <= Math.floor(Math.log2(Math.max(width, height))) + 1,
		'Invalid DDS texture dimensions or mip count'
	);
	const code = word(84);
	let format: BlockFormat | undefined;
	let offset = HEADER_BYTES;

	switch (code) {
		case DdsCode.DXT1:
			format = BlockFormat.BC1;
			break;
		case DdsCode.DXT3:
			format = BlockFormat.BC2;
			break;
		case DdsCode.DXT5:
			format = BlockFormat.BC3;
			break;
		case DdsCode.DX10: {
			offset += DX10_BYTES;
			assert(
				bytes.byteLength >= offset &&
					word(132) === Texture2D &&
					(word(136) & TextureCube) === 0 &&
					word(140) === 1,
				'Expected a single two-dimensional DX10 texture'
			);
			format = dxgiFormats[word(128)];
			break;
		}
	}

	assert(format !== undefined, 'Unsupported DDS block format');
	const blockBytes = format === BlockFormat.BC1 ? 8 : 16;
	const levels: Uint8Array<ArrayBuffer>[] = [];

	for (let level = 0, w = width, h = height; level < count; level++) {
		const length = Math.ceil(w / 4) * Math.ceil(h / 4) * blockBytes;
		assert(length <= bytes.byteLength - offset, 'Truncated DDS mip data');
		levels.push(bytes.subarray(offset, offset + length));
		offset += length;
		w = Math.max(1, Math.floor(w / 2));
		h = Math.max(1, Math.floor(h / 2));
	}

	return { format, width, height, levels };
};
