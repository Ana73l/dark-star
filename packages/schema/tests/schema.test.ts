import { describe, expect, it } from 'vitest';

import {
	alignmentOf,
	calculatePadding,
	createMutableSchemaViewClassAoS,
	createMutableSchemaViewClassSoA,
	createReadonlySchemaViewClassAoS,
	createReadonlySchemaViewClassSoA,
	hasSchemaFields,
	isField,
	normalizeSchema,
	sizeOf,
	boolean as bool,
	char8,
	char16,
	float16,
	float32,
	float64,
	int8,
	int16,
	int32,
	int64,
	string8,
	string16,
	uint8,
	uint16,
	uint32,
	uint64
} from '@dark-star/schema';
import type { Schema, SoAContainer } from '@dark-star/schema';

const hasFloat16 = typeof Float16Array === 'function';

const createSoAArrays = <S extends Schema>(schema: S, capacity: number): SoAContainer<S> => {
	const arrays = {} as SoAContainer<S>;
	for (const fieldName in schema) {
		const field = schema[fieldName];
		const stride = field.bytes / field.typedArray.BYTES_PER_ELEMENT;
		(arrays[fieldName] as any) = new field.typedArray(capacity * stride) as SoAContainer<S>[typeof fieldName];
	}
	return arrays;
};

const HAN = 0x6c49;
const ZI = 0x5b57;
const HIERO_HIGH = 0xd80c;
const HIERO_LOW = 0xdc00;

const makeString = (...units: number[]): string => String.fromCharCode(...units);

const HAN_ZI = makeString(HAN, ZI);
const HIERO = makeString(HIERO_HIGH, HIERO_LOW);
const HAN_ZI_HIERO = makeString(HAN, ZI, HIERO_HIGH, HIERO_LOW);
const HAN_ZI_HIERO_TRUNC = makeString(HAN, ZI, HIERO_HIGH);

const expectArrayValue = <T>(value: T, expected: T): void => {
	expect(value).toBe(expected);
};

describe('schema utils', () => {
	it('calculates padding for common cases', () => {
		expect(calculatePadding(0, 4)).toBe(0);
		expect(calculatePadding(1, 2)).toBe(1);
		expect(calculatePadding(2, 4)).toBe(2);
		expect(calculatePadding(3, 0)).toBe(0);
		expect(calculatePadding(7, 8)).toBe(1);
	});

	it('returns max alignment and handles empty schema', () => {
		const schema = { a: float32, b: uint16 };
		expect(alignmentOf(schema)).toBe(4);
		expect(alignmentOf({} as Schema)).toBe(0);
	});

	it('calculates size with expected padding', () => {
		const schema = { a: uint8, b: uint32, c: uint16 };
		const size = sizeOf(schema);
		const expected = 12;
		expect(size).toBe(expected);
		expect(sizeOf({})).toBe(0);
	});

	it('normalizes schema order and handles ties', () => {
		const normalized = normalizeSchema({ a: uint16, b: float64, c: uint8 });
		const keys = Object.keys(normalized);
		expect(keys[0]).toBe('b');
		expect(keys[keys.length - 1]).toBe('c');

		const tied = normalizeSchema({ a: uint16, b: int16, c: uint8 });
		const tiedKeys = Object.keys(tied);
		expect(tiedKeys[tiedKeys.length - 1]).toBe('c');
		const firstTwo = new Set(tiedKeys.slice(0, 2));
		expect(firstTwo.has('a')).toBe(true);
		expect(firstTwo.has('b')).toBe(true);
	});

	it('detects schema fields', () => {
		expect(hasSchemaFields({})).toBe(false);
		expect(hasSchemaFields(undefined)).toBe(false);
		expect(hasSchemaFields({ x: float32 })).toBe(true);
	});
});

describe('isField', () => {
	it('rejects primitive and nullish inputs', () => {
		for (const value of [undefined, null, 0, 'uint16', true]) {
			expect(isField(value)).toBe(false);
		}
	});

	it('accepts built-in fields', () => {
		const fields = [
			int8,
			uint8,
			int16,
			uint16,
			int32,
			uint32,
			int64,
			uint64,
			float16,
			float32,
			float64,
			bool,
			char8,
			char16,
			string8(4),
			string16(4)
		];
		for (const field of fields) {
			expect(isField(field)).toBe(true);
		}
	});

	it('rejects missing properties', () => {
		const base = {
			bytes: 1,
			alignment: 1,
		typedArray: Uint8Array,
			createDescriptorAoS: () => ({
				get() {
					return 0;
				},
				enumerable: true,
				configurable: false
			}),
			createDescriptorSoA: () => ({
				get() {
					return 0;
				},
				enumerable: true,
				configurable: false
			}),
			readFromArray: () => 0
		};
		const missingBytes = { ...base } as any;
		delete missingBytes.bytes;
		const missingAlignment = { ...base } as any;
		delete missingAlignment.alignment;
		const missingTypedArray = { ...base } as any;
		delete missingTypedArray.typedArray;
		const missingAoS = { ...base } as any;
		delete missingAoS.createDescriptorAoS;
		const missingSoA = { ...base } as any;
		delete missingSoA.createDescriptorSoA;
		const missingReader = { ...base } as any;
		delete missingReader.readFromArray;

		expect(isField(missingBytes)).toBe(false);
		expect(isField(missingAlignment)).toBe(false);
		expect(isField(missingTypedArray)).toBe(false);
		expect(isField(missingAoS)).toBe(false);
		expect(isField(missingSoA)).toBe(false);
		expect(isField(missingReader)).toBe(false);
	});

	it('rejects wrong property types', () => {
		const invalid = {
			bytes: '4',
			alignment: '4',
			typedArray: 123,
			createDescriptorAoS: 1,
			createDescriptorSoA: 1,
			readFromArray: 1
		};
		expect(isField(invalid as any)).toBe(false);
	});
});

describe('field descriptors', () => {
	it('marks AoS descriptors enumerable and non-configurable', () => {
		const readonlyDescriptor = int16.createDescriptorAoS(0, true) as PropertyDescriptor;
		const mutableDescriptor = int16.createDescriptorAoS(0, false) as PropertyDescriptor;
		expect(readonlyDescriptor.enumerable).toBe(true);
		expect(readonlyDescriptor.configurable).toBe(false);
		expect(readonlyDescriptor.set).toBeUndefined();
		expect(mutableDescriptor.set).toBeTypeOf('function');
	});

	it('marks SoA descriptors enumerable and non-configurable', () => {
		const readonlyDescriptor = int16.createDescriptorSoA('x', true) as PropertyDescriptor;
		const mutableDescriptor = int16.createDescriptorSoA('x', false) as PropertyDescriptor;
		expect(readonlyDescriptor.enumerable).toBe(true);
		expect(readonlyDescriptor.configurable).toBe(false);
		expect(readonlyDescriptor.set).toBeUndefined();
		expect(mutableDescriptor.set).toBeTypeOf('function');
	});
});

describe('field readFromArray', () => {
	it('reads numeric fields with min/max values', () => {
		expect(int8.readFromArray(new Int8Array([-128, 127]), 0)).toBe(-128);
		expect(int8.readFromArray(new Int8Array([-128, 127]), 1)).toBe(127);
		expect(uint8.readFromArray(new Uint8Array([0, 255]), 1)).toBe(255);
		expect(int16.readFromArray(new Int16Array([-32768, 32767]), 0)).toBe(-32768);
		expect(uint16.readFromArray(new Uint16Array([0, 65535]), 1)).toBe(65535);
		expect(int32.readFromArray(new Int32Array([-2147483648, 2147483647]), 0)).toBe(-2147483648);
		expect(uint32.readFromArray(new Uint32Array([0, 4294967295]), 1)).toBe(4294967295);
	});

	it('reads float values including Infinity and NaN', () => {
		const float32Array = new Float32Array([Infinity, -Infinity, NaN]);
		expect(float32.readFromArray(float32Array, 0)).toBe(Infinity);
		expect(float32.readFromArray(float32Array, 1)).toBe(-Infinity);
		const float32Nan = float32.readFromArray(float32Array, 2);
		expect(Number.isNaN(float32Nan)).toBe(true);

		const float64Array = new Float64Array([Infinity, -Infinity, NaN]);
		expect(float64.readFromArray(float64Array, 0)).toBe(Infinity);
		expect(float64.readFromArray(float64Array, 1)).toBe(-Infinity);
		const float64Nan = float64.readFromArray(float64Array, 2);
		expect(Number.isNaN(float64Nan)).toBe(true);
	});

	it('reads float16 when supported', () => {
		if (!hasFloat16) {
			return;
		}
		const float16Array = new Float16Array([1.5, 2.5]);
		expect(float16.readFromArray(float16Array, 0)).toBeCloseTo(1.5);
		const value = float16.readFromArray(float16Array, 1);
		expect(value).toBeCloseTo(2.5);
	});

	it('reads boolean values from numeric arrays', () => {
		const unsigned = new Uint8Array([0, 1, 2]);
		expect(bool.readFromArray(unsigned, 0)).toBe(false);
		expect(bool.readFromArray(unsigned, 1)).toBe(true);
		expect(bool.readFromArray(unsigned, 2)).toBe(true);

		const signed = new Int8Array([-1]);
		expect(bool.readFromArray(signed, 0)).toBe(true);
	});

	it('reads char fields from numeric arrays', () => {
		expect(char8.readFromArray(new Uint8Array([65]), 0)).toBe(makeString(65));
		expect(char8.readFromArray(new Uint8Array([255]), 0)).toBe(makeString(255));
		expect(char16.readFromArray(new Uint16Array([0x03a9]), 0)).toBe(makeString(0x03a9));
	});

	it('reads string8 with truncation and zero termination', () => {
		const field = string8(4);
		const array = new Uint8Array(8);
		array.set([65, 66, 67, 68], 0);
		array.set([69, 70, 71, 72], 4);
		expect(field.readFromArray(array, 0)).toBe('ABCD');
		expect(field.readFromArray(array, 1)).toBe('EFGH');

		const zeroStart = new Uint8Array([0, 65, 66, 67]);
		expect(field.readFromArray(zeroStart, 0)).toBe('');

		const nonAsciiValue = 300;
		const truncated = nonAsciiValue & 0xff;
		const truncArray = new Uint8Array([nonAsciiValue]);
		expect(field.readFromArray(truncArray, 0)).toBe(makeString(truncated));
	});

	it('reads string16 with surrogate pairs and truncation', () => {
		const field = string16(4);
		const array = new Uint16Array(8);
		array.set([HAN, ZI, HIERO_HIGH, HIERO_LOW], 0);
		array.set([0x0041, 0x0042, 0x0043, 0x0044], 4);
		expect(field.readFromArray(array, 0)).toBe(HAN_ZI_HIERO);
		expect(field.readFromArray(array, 1)).toBe('ABCD');

		const zeroStart = new Uint16Array([0, HAN, ZI, HIERO_HIGH]);
		expect(field.readFromArray(zeroStart, 0)).toBe('');

		const noTerminator = new Uint16Array([HAN, ZI, 0x0041, 0x0042]);
		expect(field.readFromArray(noTerminator, 0)).toBe(makeString(HAN, ZI, 0x0041, 0x0042));

		const truncatedField = string16(3);
		const truncArray = new Uint16Array([HAN, ZI, HIERO_HIGH, HIERO_LOW]);
		expect(truncatedField.readFromArray(truncArray, 0)).toBe(HAN_ZI_HIERO_TRUNC);
	});

	it('handles out-of-bounds indices', () => {
		expect(int8.readFromArray(new Int8Array([1]), 5)).toBeUndefined();
		expect(string8(4).readFromArray(new Uint8Array([]), 1)).toBe('');
	});
});

describe('schema views (AoS)', () => {
	it('reads numeric fields from raw buffer data', () => {
		const schema = normalizeSchema({
			i8: int8,
			u8: uint8,
			i16: int16,
			u16: uint16,
			i32: int32,
			u32: uint32,
			f32: float32,
			f64: float64
		});
		const View = createMutableSchemaViewClassAoS(schema);
		const buffer = new ArrayBuffer(sizeOf(schema));
		const view = new View(new DataView(buffer));
		const dataView = new DataView(buffer);

		let offset = 0;
		for (const fieldName in schema) {
			const field = schema[fieldName];
			offset += calculatePadding(offset, field.alignment);
			if (field === int8) {
				dataView.setInt8(offset, -5);
			} else if (field === uint8) {
				dataView.setUint8(offset, 250);
			} else if (field === int16) {
				dataView.setInt16(offset, -1234, true);
			} else if (field === uint16) {
				dataView.setUint16(offset, 60000, true);
			} else if (field === int32) {
				dataView.setInt32(offset, -123456, true);
			} else if (field === uint32) {
				dataView.setUint32(offset, 3000000000, true);
			} else if (field === float32) {
				dataView.setFloat32(offset, 3.25, true);
			} else if (field === float64) {
				dataView.setFloat64(offset, 9.125, true);
			}
			offset += field.bytes;
		}

		expect(view.i8).toBe(-5);
		expect(view.u8).toBe(250);
		expect(view.i16).toBe(-1234);
		expect(view.u16).toBe(60000);
		expect(view.i32).toBe(-123456);
		expect(view.u32).toBe(3000000000);
		expect(view.f32).toBeCloseTo(3.25);
		expect(view.f64).toBeCloseTo(9.125);
	});

	it('reads float16 when supported', () => {
		if (!hasFloat16) {
			return;
		}
		const schema = normalizeSchema({ f16: float16 });
		const View = createMutableSchemaViewClassAoS(schema);
		const buffer = new ArrayBuffer(sizeOf(schema));
		const view = new View(new DataView(buffer));
		const dataView = new DataView(buffer);

		const offset = 0;
		dataView.setFloat16(offset, 1.5, true);
		expect(view.f16).toBeCloseTo(1.5);
	});

	it('writes numeric fields and verifies with DataView', () => {
		const schema = normalizeSchema({
			i8: int8,
			u8: uint8,
			i16: int16,
			u16: uint16,
			i32: int32,
			u32: uint32,
			f32: float32,
			f64: float64
		});
		const View = createMutableSchemaViewClassAoS(schema);
		const buffer = new ArrayBuffer(sizeOf(schema));
		const view = new View(new DataView(buffer));
		const dataView = new DataView(buffer);

		view.i8 = -5;
		view.u8 = 250;
		view.i16 = -1234;
		view.u16 = 60000;
		view.i32 = -123456;
		view.u32 = 3000000000;
		view.f32 = 3.25;
		view.f64 = 9.125;

		let offset = 0;
		for (const fieldName in schema) {
			const field = schema[fieldName];
			offset += calculatePadding(offset, field.alignment);
			if (field === int8) {
				expect(dataView.getInt8(offset)).toBe(-5);
			} else if (field === uint8) {
				expect(dataView.getUint8(offset)).toBe(250);
			} else if (field === int16) {
				expect(dataView.getInt16(offset, true)).toBe(-1234);
			} else if (field === uint16) {
				expect(dataView.getUint16(offset, true)).toBe(60000);
			} else if (field === int32) {
				expect(dataView.getInt32(offset, true)).toBe(-123456);
			} else if (field === uint32) {
				expect(dataView.getUint32(offset, true)).toBe(3000000000);
			} else if (field === float32) {
				expect(dataView.getFloat32(offset, true)).toBeCloseTo(3.25);
			} else if (field === float64) {
				expect(dataView.getFloat64(offset, true)).toBeCloseTo(9.125);
			}
			offset += field.bytes;
		}
	});

	it('writes float16 when supported', () => {
		if (!hasFloat16) {
			return;
		}
		const schema = normalizeSchema({ f16: float16 });
		const View = createMutableSchemaViewClassAoS(schema);
		const buffer = new ArrayBuffer(sizeOf(schema));
		const view = new View(new DataView(buffer));
		const dataView = new DataView(buffer);
	
		view.f16 = 2.5;
		const value = dataView.getFloat16(0, true);
		expect(value).toBeCloseTo(2.5);
	});

	it('reads bigint fields from raw buffer data', () => {
		const schema = normalizeSchema({ i64: int64, u64: uint64 });
		const View = createMutableSchemaViewClassAoS(schema);
		const buffer = new ArrayBuffer(sizeOf(schema));
		const view = new View(new DataView(buffer));
		const dataView = new DataView(buffer);

		let offset = 0;
		for (const fieldName in schema) {
			const field = schema[fieldName];
			offset += calculatePadding(offset, field.alignment);
			if (field === int64) {
				dataView.setBigInt64(offset, -123456789n, true);
			} else if (field === uint64) {
				dataView.setBigUint64(offset, 123456789n, true);
			}
			offset += field.bytes;
		}

		expect(view.i64).toBe(-123456789n);
		expect(view.u64).toBe(123456789n);
	});

	it('writes bigint fields and verifies with DataView', () => {
		const schema = normalizeSchema({ i64: int64, u64: uint64 });
		const View = createMutableSchemaViewClassAoS(schema);
		const buffer = new ArrayBuffer(sizeOf(schema));
		const view = new View(new DataView(buffer));
		const dataView = new DataView(buffer);

		view.i64 = -123456789n;
		view.u64 = 123456789n;

		let offset = 0;
		for (const fieldName in schema) {
			const field = schema[fieldName];
			offset += calculatePadding(offset, field.alignment);
			if (field === int64) {
				expect(dataView.getBigInt64(offset, true)).toBe(-123456789n);
			} else if (field === uint64) {
				expect(dataView.getBigUint64(offset, true)).toBe(123456789n);
			}
			offset += field.bytes;
		}
	});

	it('reads boolean/char/string fields from raw buffer data', () => {
		const schema = normalizeSchema({
			flag: bool,
			c8: char8,
			c16: char16,
			name8: string8(4),
			name16: string16(4)
		});
		const View = createMutableSchemaViewClassAoS(schema);
		const buffer = new ArrayBuffer(sizeOf(schema));
		const view = new View(new DataView(buffer));
		const dataView = new DataView(buffer);

		let offset = 0;
		for (const fieldName in schema) {
			const field = schema[fieldName];
			offset += calculatePadding(offset, field.alignment);
			if (field === bool) {
				dataView.setUint8(offset, 1);
			} else if (field === char8) {
				dataView.setUint8(offset, 65);
			} else if (field === char16) {
				dataView.setUint16(offset, 79, true);
			} else if (fieldName === 'name8') {
				dataView.setUint8(offset + 0, 65);
				dataView.setUint8(offset + 1, 66);
				dataView.setUint8(offset + 2, 0);
				dataView.setUint8(offset + 3, 0);
			} else if (fieldName === 'name16') {
				dataView.setUint16(offset + 0, HAN, true);
				dataView.setUint16(offset + 2, ZI, true);
				dataView.setUint16(offset + 4, 0, true);
				dataView.setUint16(offset + 6, 0, true);
			}
			offset += field.bytes;
		}

		expect(view.flag).toBe(true);
		expect(view.c8).toBe('A');
		expect(view.c16).toBe('O');
		expect(view.name8).toBe('AB');
		expect(view.name16).toBe(HAN_ZI);
	});

	it('writes boolean/char/string fields and verifies with DataView', () => {
		const schema = normalizeSchema({
			flag: bool,
			c8: char8,
			c16: char16,
			name8: string8(4),
			name16: string16(4)
		});
		const View = createMutableSchemaViewClassAoS(schema);
		const buffer = new ArrayBuffer(sizeOf(schema));
		const view = new View(new DataView(buffer));
		const dataView = new DataView(buffer);

		view.flag = true;
		view.c8 = 'A';
		view.c16 = 'O';
		view.name8 = 'ABCDZ';
		view.name16 = HAN_ZI_HIERO + 'Z';

		let offset = 0;
		for (const fieldName in schema) {
			const field = schema[fieldName];
			offset += calculatePadding(offset, field.alignment);
			if (field === bool) {
				expect(dataView.getUint8(offset)).toBe(1);
			} else if (field === char8) {
				expect(dataView.getUint8(offset)).toBe(65);
			} else if (field === char16) {
				expect(dataView.getUint16(offset, true)).toBe(79);
			} else if (fieldName === 'name8') {
				expect(dataView.getUint8(offset + 0)).toBe(65);
				expect(dataView.getUint8(offset + 1)).toBe(66);
				expect(dataView.getUint8(offset + 2)).toBe(67);
				expect(dataView.getUint8(offset + 3)).toBe(68);
			} else if (fieldName === 'name16') {
				expect(dataView.getUint16(offset + 0, true)).toBe(HAN);
				expect(dataView.getUint16(offset + 2, true)).toBe(ZI);
				expect(dataView.getUint16(offset + 4, true)).toBe(HIERO_HIGH);
				expect(dataView.getUint16(offset + 6, true)).toBe(HIERO_LOW);
			}
			offset += field.bytes;
		}
	});

	it('respects view offsets and exposes metadata', () => {
		const schema = normalizeSchema({ x: uint32 });
		const View = createMutableSchemaViewClassAoS(schema);
		const stride = sizeOf(schema);
		const buffer = new ArrayBuffer(stride * 2);
		const dataView = new DataView(buffer);
		dataView.setUint32(stride, 123, true);
		const view = new View(dataView, stride);

		const internal = view as { __view: DataView; __offset: number };
		expect(internal.__view).toBe(dataView);
		expect(internal.__offset).toBe(stride);
		expect(view.x).toBe(123);
	});

	it('creates readonly AoS views without setters', () => {
		const schema = normalizeSchema({ x: float32 });
		const View = createReadonlySchemaViewClassAoS(schema);
		const buffer = new ArrayBuffer(sizeOf(schema));
		const view = new View(new DataView(buffer));
		const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(view), 'x');
		expect(descriptor?.set).toBeUndefined();

		expect(() => {
			(view as { x: number }).x = 1.25;
		}).toThrow();
	});
});

describe('schema views (SoA)', () => {
	it('reads numeric fields from raw typed arrays', () => {
		const schema = normalizeSchema({
			i8: int8,
			u8: uint8,
			i16: int16,
			u16: uint16,
			i32: int32,
			u32: uint32,
			f32: float32,
			f64: float64
		});
		const View = createMutableSchemaViewClassSoA(schema);
		const arrays = createSoAArrays(schema, 2);
		const view = new View(arrays, 1);

		arrays.i8[1] = -7;
		arrays.u8[1] = 200;
		arrays.i16[1] = -4321;
		arrays.u16[1] = 50000;
		arrays.i32[1] = -98765;
		arrays.u32[1] = 2000000000;
		arrays.f32[1] = 6.25;
		arrays.f64[1] = 12.5;

		expect(view.i8).toBe(-7);
		expect(view.u8).toBe(200);
		expect(view.i16).toBe(-4321);
		expect(view.u16).toBe(50000);
		expect(view.i32).toBe(-98765);
		expect(view.u32).toBe(2000000000);
		expect(view.f32).toBeCloseTo(6.25);
		expect(view.f64).toBeCloseTo(12.5);
	});

	it('reads float16 when supported', () => {
		if (!hasFloat16) {
			return;
		}
		const schema = normalizeSchema({ f16: float16 });
		const View = createMutableSchemaViewClassSoA(schema);
		const arrays = createSoAArrays(schema, 2);
		const view = new View(arrays, 1);
	
		arrays.f16[1] = 2.5;
		expect(view.f16).toBeCloseTo(2.5);
	});

	it('writes numeric fields and verifies with typed arrays', () => {
		const schema = normalizeSchema({
			i8: int8,
			u8: uint8,
			i16: int16,
			u16: uint16,
			i32: int32,
			u32: uint32,
			f32: float32,
			f64: float64
		});
		const View = createMutableSchemaViewClassSoA(schema);
		const arrays = createSoAArrays(schema, 2);
		const view = new View(arrays, 1);

		view.i8 = -7;
		view.u8 = 200;
		view.i16 = -4321;
		view.u16 = 50000;
		view.i32 = -98765;
		view.u32 = 2000000000;
		view.f32 = 6.25;
		view.f64 = 12.5;

		expectArrayValue(arrays.i8[1], -7);
		expectArrayValue(arrays.u8[1], 200);
		expectArrayValue(arrays.i16[1], -4321);
		expectArrayValue(arrays.u16[1], 50000);
		expectArrayValue(arrays.i32[1], -98765);
		expectArrayValue(arrays.u32[1], 2000000000);
		expect(arrays.f32[1]).toBeCloseTo(6.25);
		expect(arrays.f64[1]).toBeCloseTo(12.5);
	});

	it('writes float16 when supported', () => {
		if (!hasFloat16) {
			return;
		}
		const schema = normalizeSchema({ f16: float16 });
		const View = createMutableSchemaViewClassSoA(schema);
		const arrays = createSoAArrays(schema, 2);
		const view = new View(arrays, 1);

		view.f16 = 2.5;
		expect(arrays.f16[1]).toBeCloseTo(2.5);
	});

	it('reads bigint fields from raw typed arrays', () => {
		const schema = normalizeSchema({ i64: int64, u64: uint64 });
		const View = createMutableSchemaViewClassSoA(schema);
		const arrays = createSoAArrays(schema, 2);
		const view = new View(arrays, 0);

		arrays.i64[0] = -42n;
		arrays.u64[0] = 9007199254740991n;

		expect(view.i64).toBe(-42n);
		expect(view.u64).toBe(9007199254740991n);
	});

	it('writes bigint fields and verifies with typed arrays', () => {
		const schema = normalizeSchema({ i64: int64, u64: uint64 });
		const View = createMutableSchemaViewClassSoA(schema);
		const arrays = createSoAArrays(schema, 2);
		const view = new View(arrays, 0);

		view.i64 = -42n;
		view.u64 = 9007199254740991n;

		expect(arrays.i64[0]).toBe(-42n);
		expect(arrays.u64[0]).toBe(9007199254740991n);
	});

	it('reads boolean/char/string fields from raw typed arrays', () => {
		const schema = normalizeSchema({
			flag: bool,
			c8: char8,
			c16: char16,
			name8: string8(4),
			name16: string16(4)
		});
		const View = createMutableSchemaViewClassSoA(schema);
		const arrays = createSoAArrays(schema, 2);
		const view = new View(arrays, 1);

		arrays.flag[1] = 1;
		arrays.c8[1] = 90;
		arrays.c16[1] = HAN;

		const name8 = arrays.name8;
		const name8Start = 1 * 4;
		name8[name8Start + 0] = 81;
		name8[name8Start + 1] = 82;
		name8[name8Start + 2] = 83;
		name8[name8Start + 3] = 0;

		const name16 = arrays.name16;
		const name16Start = 1 * 4;
		name16[name16Start + 0] = ZI;
		name16[name16Start + 1] = HIERO_HIGH;
		name16[name16Start + 2] = HIERO_LOW;
		name16[name16Start + 3] = 0;

		expect(view.flag).toBe(true);
		expect(view.c8).toBe('Z');
		expect(view.c16).toBe(HAN_ZI.slice(0, 1));
		expect(view.name8).toBe('QRS');
		expect(view.name16).toBe(makeString(ZI, HIERO_HIGH, HIERO_LOW));
	});

	it('writes boolean/char/string fields and verifies with typed arrays', () => {
		const schema = normalizeSchema({
			flag: bool,
			c8: char8,
			c16: char16,
			name8: string8(4),
			name16: string16(4)
		});
		const View = createMutableSchemaViewClassSoA(schema);
		const arrays = createSoAArrays(schema, 2);
		const view = new View(arrays, 1);

		view.flag = true;
		view.c8 = 'Z';
		view.c16 = HAN_ZI.slice(0, 1);
		view.name8 = 'QRSTU';
		view.name16 = HAN_ZI_HIERO + 'Z';

		expect(arrays.flag[1]).toBe(1);
		expect(arrays.c8[1]).toBe(90);
		expect(arrays.c16[1]).toBe(HAN);

		const name8 = arrays.name8;
		expect(name8[1 * 4 + 0]).toBe(81);
		expect(name8[1 * 4 + 1]).toBe(82);
		expect(name8[1 * 4 + 2]).toBe(83);
		expect(name8[1 * 4 + 3]).toBe(84);

		const name16 = arrays.name16;
		const name16Start = 1 * 4;
		expect(name16[name16Start + 0]).toBe(HAN);
		expect(name16[name16Start + 1]).toBe(ZI);
		expect(name16[name16Start + 2]).toBe(HIERO_HIGH);
		expect(name16[name16Start + 3]).toBe(HIERO_LOW);
	});

	it('respects indices and exposes metadata', () => {
		const schema = normalizeSchema({ x: uint32 });
		const View = createMutableSchemaViewClassSoA(schema);
		const arrays = createSoAArrays(schema, 2);
		arrays.x[1] = 123;
		const view = new View(arrays, 1);

		const internal = view as { __arrays: SoAContainer<Schema>; __index: number };
		expect(internal.__arrays).toBe(arrays);
		expect(internal.__index).toBe(1);
		expect(view.x).toBe(123);
	});

	it('creates readonly SoA views without setters', () => {
		const schema = normalizeSchema({ x: float32 });
		const View = createReadonlySchemaViewClassSoA(schema);
		const arrays = createSoAArrays(schema, 1);
		const view = new View(arrays, 0);
		const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(view), 'x');
		expect(descriptor?.set).toBeUndefined();
	
		expect(() => {
			(view as { x: number }).x = 1.25;
		}).toThrow();
		expect(arrays.x[0]).toBe(0);
	});
});
