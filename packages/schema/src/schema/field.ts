import type { TypedArray, TypedArrayConstructor } from '@dark-star/misc';

interface PropertyDescriptorAoS<T> extends TypedPropertyDescriptor<T> {
    get(this: { __view: DataView; __offset: number }): T;
    set?(this: { __view: DataView; __offset: number }, value: T): void;
}

interface PropertyDescriptorSoA<T> extends TypedPropertyDescriptor<T> {
    get(this: { __arrays: Record<string, TypedArray>; __index: number }): T;
    set?(this: { __arrays: Record<string, TypedArray>; __index: number }, value: T): void;
}

/**
 * Field metadata and descriptor factory for a single property in a schema.
 *
 * A {@link Field} describes how to read and write a single value when:
 * - data is stored as Array-of-Structs (AoS) via {@link DataView}
 * - data is stored as Structure-of-Arrays (SoA) via typed arrays
 *
 * The field is responsible for creating property descriptors that are applied
 * to view classes, so that each view property reads/writes the correct bytes.
 *
 * @typeParam T - Runtime value type produced by the field.
 *
 * @example
 * ```ts
 * import { float32, uint32 } from '@dark-star/schema';
 *
 * const Transaction = {
 * 	id: uint32,
 * 	amount: float32,
 * 	fee: float32
 * };
 * ```
 */
export type Field<T> = {
    /**
     * Size of the field in bytes.
     */
    bytes: number;
    /**
     * Required alignment in bytes when placed in AoS layouts.
     */
    alignment: number;
    /**
     * Typed array constructor used for SoA storage.
     *
     * The array element type matches the field's value type.
     */
    typedArray: TypedArrayConstructor;
    /**
     * Creates an AoS property descriptor for the field.
     *
     * @param fieldOffset - Byte offset of the field within the struct.
     * @param readonly - When true, the descriptor omits a setter.
     */
    createDescriptorAoS(fieldOffset: number, readonly: boolean): PropertyDescriptorAoS<T>;
    /**
     * Creates a SoA property descriptor for the field.
     *
     * @param propertyName - Property name in the SoA container.
     * @param readonly - When true, the descriptor omits a setter.
     */
    createDescriptorSoA(propertyName: string, readonly: boolean): PropertyDescriptorSoA<T>;
    /**
     * Reads the field value from a raw array at the given index.
     *
     * @param array - Source array holding field data.
     * @param index - Element index to read.
     * @returns Converted runtime value for the field.
     */
    readFromArray(array: TypedArray | readonly number[], index: number): T;
};

/**
 * Runtime type guard for {@link Field}.
 *
 * @example
 * ```ts
 * import { isField, float32 } from '@dark-star/schema';
 *
 * isField(float32); // true
 * isField({});      // false
 * ```
 */
export const isField = (value: unknown): value is Field<any> => {
    if (!value || typeof value !== 'object') {
        return false;
    }

    const field = value as Field<any>;

    return (
        typeof field.bytes === 'number' &&
        typeof field.alignment === 'number' &&
        typeof field.typedArray === 'function' &&
        typeof field.createDescriptorAoS === 'function' &&
        typeof field.createDescriptorSoA === 'function' &&
        typeof field.readFromArray === 'function'
    );
};

const LITTLE_ENDIAN: boolean = true;

const descriptorBase: Partial<PropertyDescriptor> = {
    enumerable: true,
    configurable: false
};

const createNumericDescriptorSoA = <T extends number | bigint>(
    propertyName: string,
    readonly: boolean = false
): PropertyDescriptorSoA<T> => {
    const descriptor: PropertyDescriptorSoA<T> = {
        get() {
            return this.__arrays[propertyName][this.__index];
        },
        ...descriptorBase
    };

    if (!readonly) {
        descriptor.set = function (value) {
            this.__arrays[propertyName][this.__index] = value;
        };
    }

    return descriptor;
};

const readNumericFromArray = <T extends number | bigint>(array: TypedArray | readonly number[], index: number): T =>
    array[index] as T;

const readCharFromArray = (array: TypedArray | readonly number[], index: number): string =>
    String.fromCharCode((array as readonly number[])[index]);

const readStringFromArray = (array: TypedArray | readonly number[], index: number, maxLength: number): string => {
    let value = '';
    let start = index * maxLength;
    const end = start + maxLength;
    for (let i = start; i < end; i++) {
        const charCode = (array as readonly unknown[])[i];
        if (typeof charCode !== 'number') {
            return value;
        }
        if (charCode === 0) {
            return value;
        }
        value += String.fromCharCode(charCode);
    }

    return value;
};

const createCharDescriptorSoA = (propertyName: string, readonly: boolean = false): PropertyDescriptorSoA<string> => {
    const descriptor: PropertyDescriptorSoA<string> = {
        get() {
            return String.fromCharCode(this.__arrays[propertyName][this.__index] as number);
        },
        ...descriptorBase
    };

    if (!readonly) {
        descriptor.set = function (value) {
            this.__arrays[propertyName][this.__index] = value.charCodeAt(0);
        };
    }

    return descriptor;
};

const createStringDescriptorSoA =
    (maxLength: number) =>
    (propertyName: string, readonly: boolean = false): PropertyDescriptorSoA<string> => {
        const descriptor: PropertyDescriptorSoA<string> = {
            get() {
                let value = '';
                let start = this.__index * maxLength;
                const end = start + maxLength;

                for (let i = start; i < end; i++) {
                    const charCode = this.__arrays[propertyName][i] as number;

                    if (charCode === 0) {
                        return value;
                    }

                    value += String.fromCharCode(charCode);
                }

                return value;
            },
            ...descriptorBase
        };

        if (!readonly) {
            descriptor.set = function (value) {
                const start = this.__index * maxLength;

                for (let i = 0; i < maxLength; i++) {
                    const charCode = i < value.length ? value.charCodeAt(i) : 0;
                    this.__arrays[propertyName][start + i] = charCode;
                }
            };
        }

        return descriptor;
    };

/**
 * Signed 8-bit integer field.
 *
 * Range: -128 to 127.
 *
 * @example
 * ```ts
 * import { int8 } from '@dark-star/schema';
 *
 * const RatingDelta = { value: int8 };
 * ```
 */
export const int8: Field<number> = {
    bytes: Int8Array.BYTES_PER_ELEMENT,
    alignment: Int8Array.BYTES_PER_ELEMENT,
    typedArray: Int8Array,
    createDescriptorAoS: (fieldOffset, readonly = false) => {
        const descriptor: PropertyDescriptorAoS<number> = {
            get() {
                return this.__view.getInt8(this.__offset + fieldOffset);
            },
            ...descriptorBase
        };

        if (!readonly) {
            descriptor.set = function (value) {
                this.__view.setInt8(this.__offset + fieldOffset, value);
            };
        }

        return descriptor;
    },
    createDescriptorSoA: createNumericDescriptorSoA,
    readFromArray: readNumericFromArray
};
/**
 * Alias of {@link int8}.
 */
export const i8 = int8;

/**
 * Unsigned 8-bit integer field.
 *
 * Range: 0 to 255.
 *
 * @example
 * ```ts
 * import { uint8 } from '@dark-star/schema';
 *
 * const Color = { r: uint8, g: uint8, b: uint8 };
 * ```
 */
export const uint8: Field<number> = {
    bytes: Uint8Array.BYTES_PER_ELEMENT,
    alignment: Uint8Array.BYTES_PER_ELEMENT,
    typedArray: Uint8Array,
    createDescriptorAoS: (fieldOffset, readonly = false) => {
        const descriptor: PropertyDescriptorAoS<number> = {
            get() {
                return this.__view.getUint8(this.__offset + fieldOffset);
            },
            ...descriptorBase
        };

        if (!readonly) {
            descriptor.set = function (value) {
                this.__view.setUint8(this.__offset + fieldOffset, value);
            };
        }

        return descriptor;
    },
    createDescriptorSoA: createNumericDescriptorSoA,
    readFromArray: readNumericFromArray
};
/**
 * Alias of {@link uint8}.
 */
export const u8 = uint8;

/**
 * Signed 16-bit integer field (little-endian in AoS).
 *
 * Range: -32768 to 32767.
 *
 * @example
 * ```ts
 * import { int16 } from '@dark-star/schema';
 *
 * const TemperatureDelta = { value: int16 };
 * ```
 */
export const int16: Field<number> = {
    bytes: Int16Array.BYTES_PER_ELEMENT,
    alignment: Int16Array.BYTES_PER_ELEMENT,
    typedArray: Int16Array,
    createDescriptorAoS: (fieldOffset, readonly = false) => {
        const descriptor: PropertyDescriptorAoS<number> = {
            get() {
                return this.__view.getInt16(this.__offset + fieldOffset, LITTLE_ENDIAN);
            },
            ...descriptorBase
        };

        if (!readonly) {
            descriptor.set = function (value) {
                this.__view.setInt16(this.__offset + fieldOffset, value, LITTLE_ENDIAN);
            };
        }

        return descriptor;
    },
    createDescriptorSoA: createNumericDescriptorSoA,
    readFromArray: readNumericFromArray
};
/**
 * Alias of {@link int16}.
 */
export const i16 = int16;

/**
 * Unsigned 16-bit integer field (little-endian in AoS).
 *
 * Range: 0 to 65535.
 *
 * @example
 * ```ts
 * import { uint16 } from '@dark-star/schema';
 *
 * const Port = { value: uint16 };
 * ```
 */
export const uint16: Field<number> = {
    bytes: Uint16Array.BYTES_PER_ELEMENT,
    alignment: Uint16Array.BYTES_PER_ELEMENT,
    typedArray: Uint16Array,
    createDescriptorAoS: (fieldOffset, readonly = false) => {
        const descriptor: PropertyDescriptorAoS<number> = {
            get() {
                return this.__view.getUint16(this.__offset + fieldOffset, LITTLE_ENDIAN);
            },
            ...descriptorBase
        };

        if (!readonly) {
            descriptor.set = function (value) {
                this.__view.setUint16(this.__offset + fieldOffset, value, LITTLE_ENDIAN);
            };
        }

        return descriptor;
    },
    createDescriptorSoA: createNumericDescriptorSoA,
    readFromArray: readNumericFromArray
};
/**
 * Alias of {@link uint16}.
 */
export const u16 = uint16;

/**
 * Alias of {@link int16}.
 */
export const short = int16;
/**
 * Alias of {@link uint16}.
 */
export const ushort = uint16;

/**
 * Signed 32-bit integer field (little-endian in AoS).
 *
 * @example
 * ```ts
 * import { int32 } from '@dark-star/schema';
 *
 * const EmployeeId = { value: int32 };
 * ```
 */
export const int32: Field<number> = {
    bytes: Int32Array.BYTES_PER_ELEMENT,
    alignment: Int32Array.BYTES_PER_ELEMENT,
    typedArray: Int32Array,
    createDescriptorAoS: (fieldOffset, readonly = false) => {
        const descriptor: PropertyDescriptorAoS<number> = {
            get() {
                return this.__view.getInt32(this.__offset + fieldOffset, LITTLE_ENDIAN);
            },
            ...descriptorBase
        };

        if (!readonly) {
            descriptor.set = function (value) {
                this.__view.setInt32(this.__offset + fieldOffset, value, LITTLE_ENDIAN);
            };
        }

        return descriptor;
    },
    createDescriptorSoA: createNumericDescriptorSoA,
    readFromArray: readNumericFromArray
};
/**
 * Alias of {@link int32}.
 */
export const i32 = int32;

/**
 * Unsigned 32-bit integer field (little-endian in AoS).
 *
 * @example
 * ```ts
 * import { uint32 } from '@dark-star/schema';
 *
 * const InvoiceId = { value: uint32 };
 * ```
 */
export const uint32: Field<number> = {
    bytes: Uint32Array.BYTES_PER_ELEMENT,
    alignment: Uint32Array.BYTES_PER_ELEMENT,
    typedArray: Uint32Array,
    createDescriptorAoS: (fieldOffset, readonly = false) => {
        const descriptor: PropertyDescriptorAoS<number> = {
            get() {
                return this.__view.getUint32(this.__offset + fieldOffset, LITTLE_ENDIAN);
            },
            ...descriptorBase
        };

        if (!readonly) {
            descriptor.set = function (value) {
                this.__view.setUint32(this.__offset + fieldOffset, value, LITTLE_ENDIAN);
            };
        }

        return descriptor;
    },
    createDescriptorSoA: createNumericDescriptorSoA,
    readFromArray: readNumericFromArray
};
/**
 * Alias of {@link uint32}.
 */
export const u32 = uint32;

/**
 * Alias of {@link int32}.
 */
export const int = int32;
/**
 * Alias of {@link uint32}.
 */
export const uint = uint32;

/**
 * Signed 64-bit integer field (little-endian in AoS).
 *
 * Uses {@link BigInt} and {@link BigInt64Array} in SoA mode.
 *
 * @example
 * ```ts
 * import { int64 } from '@dark-star/schema';
 *
 * const LedgerDelta = { value: int64 };
 * ```
 */
export const int64: Field<bigint> = {
    bytes: BigInt64Array.BYTES_PER_ELEMENT,
    alignment: BigInt64Array.BYTES_PER_ELEMENT,
    typedArray: BigInt64Array,
    createDescriptorAoS: (fieldOffset, readonly = false) => {
        const descriptor: PropertyDescriptorAoS<bigint> = {
            get() {
                return this.__view.getBigInt64(this.__offset + fieldOffset, LITTLE_ENDIAN);
            },
            ...descriptorBase
        };

        if (!readonly) {
            descriptor.set = function (value) {
                this.__view.setBigInt64(this.__offset + fieldOffset, value, LITTLE_ENDIAN);
            };
        }

        return descriptor;
    },
    createDescriptorSoA: createNumericDescriptorSoA,
    readFromArray: readNumericFromArray
};
/**
 * Alias of {@link int64}.
 */
export const i64 = int64;

/**
 * Unsigned 64-bit integer field (little-endian in AoS).
 *
 * Uses {@link BigInt} and {@link BigUint64Array} in SoA mode.
 *
 * @example
 * ```ts
 * import { uint64 } from '@dark-star/schema';
 *
 * const EventId = { value: uint64 };
 * ```
 */
export const uint64: Field<bigint> = {
    bytes: BigUint64Array.BYTES_PER_ELEMENT,
    alignment: BigUint64Array.BYTES_PER_ELEMENT,
    typedArray: BigUint64Array,
    createDescriptorAoS: (fieldOffset, readonly = false) => {
        const descriptor: PropertyDescriptorAoS<bigint> = {
            get() {
                return this.__view.getBigUint64(this.__offset + fieldOffset, LITTLE_ENDIAN);
            },
            ...descriptorBase
        };

        if (!readonly) {
            descriptor.set = function (value) {
                this.__view.setBigUint64(this.__offset + fieldOffset, value, LITTLE_ENDIAN);
            };
        }

        return descriptor;
    },
    createDescriptorSoA: createNumericDescriptorSoA,
    readFromArray: readNumericFromArray
};
/**
 * Alias of {@link uint64}.
 */
export const u64 = uint64;

/**
 * Alias of {@link int64}.
 */
export const long = int64;
/**
 * Alias of {@link uint64}.
 */
export const ulong = uint64;

/**
 * 16-bit float field (little-endian in AoS).
 *
 * Requires {@link Float16Array} support in the runtime.
 *
 * @example
 * ```ts
 * import { float16 } from '@dark-star/schema';
 *
 * const Probability = { value: float16 };
 * ```
 */
export const float16: Field<number> = {
    bytes: Float16Array.BYTES_PER_ELEMENT,
    alignment: Float16Array.BYTES_PER_ELEMENT,
    typedArray: Float16Array,
    createDescriptorAoS: (fieldOffset, readonly = false) => {
        const descriptor: PropertyDescriptorAoS<number> = {
            get() {
                return this.__view.getFloat16(this.__offset + fieldOffset, LITTLE_ENDIAN);
            },
            ...descriptorBase
        };

        if (!readonly) {
            descriptor.set = function (value) {
                this.__view.setFloat16(this.__offset + fieldOffset, value, LITTLE_ENDIAN);
            };
        }

        return descriptor;
    },
    createDescriptorSoA: createNumericDescriptorSoA,
    readFromArray: readNumericFromArray
};
/**
 * Alias of {@link float16}.
 */
export const f16 = float16;

/**
 * 32-bit float field (little-endian in AoS).
 *
 * @example
 * ```ts
 * import { float32 } from '@dark-star/schema';
 *
 * const Location = { x: float32, y: float32 };
 * ```
 */
export const float32: Field<number> = {
    bytes: Float32Array.BYTES_PER_ELEMENT,
    alignment: Float32Array.BYTES_PER_ELEMENT,
    typedArray: Float32Array,
    createDescriptorAoS: (fieldOffset, readonly = false) => {
        const descriptor: PropertyDescriptorAoS<number> = {
            get() {
                return this.__view.getFloat32(this.__offset + fieldOffset, LITTLE_ENDIAN);
            },
            ...descriptorBase
        };

        if (!readonly) {
            descriptor.set = function (value) {
                this.__view.setFloat32(this.__offset + fieldOffset, value, LITTLE_ENDIAN);
            };
        }

        return descriptor;
    },
    createDescriptorSoA: createNumericDescriptorSoA,
    readFromArray: readNumericFromArray
};
/**
 * Alias of {@link float32}.
 */
export const f32 = float32;

/**
 * 64-bit float field (little-endian in AoS).
 *
 * @example
 * ```ts
 * import { float64 } from '@dark-star/schema';
 *
 * const Price = { value: float64 };
 * ```
 */
export const float64: Field<number> = {
    bytes: Float64Array.BYTES_PER_ELEMENT,
    alignment: Float64Array.BYTES_PER_ELEMENT,
    typedArray: Float64Array,
    createDescriptorAoS: (fieldOffset, readonly = false) => {
        const descriptor: PropertyDescriptorAoS<number> = {
            get() {
                return this.__view.getFloat64(this.__offset + fieldOffset, LITTLE_ENDIAN);
            },
            ...descriptorBase
        };

        if (!readonly) {
            descriptor.set = function (value) {
                this.__view.setFloat64(this.__offset + fieldOffset, value, LITTLE_ENDIAN);
            };
        }

        return descriptor;
    },
    createDescriptorSoA: createNumericDescriptorSoA,
    readFromArray: readNumericFromArray
};
/**
 * Alias of {@link float64}.
 */
export const f64 = float64;

/**
 * Alias of {@link float32}.
 *
 * Intended for semantically "number" fields.
 */
export const number = float32;
/**
 * Alias of {@link float16}.
 */
export const half = float16;
/**
 * Alias of {@link float32}.
 */
export const float = float32;
/**
 * Alias of {@link float64}.
 */
export const double = float64;

/**
 * Boolean field stored as an 8-bit integer.
 *
 * `true` is stored as 1, `false` as 0.
 *
 * @example
 * ```ts
 * import { boolean } from '@dark-star/schema';
 *
 * const Active = { value: boolean };
 * ```
 */
export const boolean: Field<boolean> = {
    bytes: Uint8Array.BYTES_PER_ELEMENT,
    alignment: Uint8Array.BYTES_PER_ELEMENT,
    typedArray: Uint8Array,
    createDescriptorAoS: (fieldOffset, readonly = false) => {
        const descriptor: PropertyDescriptorAoS<boolean> = {
            get() {
                return this.__view.getUint8(this.__offset + fieldOffset) !== 0;
            },
            ...descriptorBase
        };

        if (!readonly) {
            descriptor.set = function (value) {
                this.__view.setUint8(this.__offset + fieldOffset, value ? 1 : 0);
            };
        }

        return descriptor;
    },
    createDescriptorSoA: (propertyName, readonly = false) => {
        const descriptor: PropertyDescriptorSoA<boolean> = {
            get() {
                return this.__arrays[propertyName][this.__index] !== 0;
            },
            ...descriptorBase
        };

        if (!readonly) {
            descriptor.set = function (value) {
                this.__arrays[propertyName][this.__index] = value ? 1 : 0;
            };
        }

        return descriptor;
    },
    readFromArray: (array, index): boolean => array[index] !== 0
};
/**
 * Alias of {@link boolean}.
 */
export const bool = boolean;

/**
 * 8-bit character field.
 *
 * Stores a single UTF-16 code unit truncated to 8 bits.
 *
 * @example
 * ```ts
 * import { char8 } from '@dark-star/schema';
 *
 * const Grade = { value: char8 };
 * ```
 */
export const char8: Field<string> = {
    bytes: Uint8Array.BYTES_PER_ELEMENT,
    alignment: Uint8Array.BYTES_PER_ELEMENT,
    typedArray: Uint8Array,
    createDescriptorAoS: (fieldOffset, readonly = false) => {
        const descriptor: PropertyDescriptorAoS<string> = {
            get() {
                return String.fromCharCode(this.__view.getUint8(this.__offset + fieldOffset));
            },
            ...descriptorBase
        };

        if (!readonly) {
            descriptor.set = function (value) {
                this.__view.setUint8(this.__offset + fieldOffset, value.charCodeAt(0) & 0xff);
            };
        }

        return descriptor;
    },
    createDescriptorSoA: createCharDescriptorSoA,
    readFromArray: readCharFromArray
};

/**
 * 16-bit character field.
 *
 * Stores a single UTF-16 code unit.
 *
 * @example
 * ```ts
 * import { char16 } from '@dark-star/schema';
 *
 * const Category = { value: char16 };
 * ```
 */
export const char16: Field<string> = {
    bytes: Uint16Array.BYTES_PER_ELEMENT,
    alignment: Uint16Array.BYTES_PER_ELEMENT,
    typedArray: Uint16Array,
    createDescriptorAoS: (fieldOffset, readonly = false) => {
        const descriptor: PropertyDescriptorAoS<string> = {
            get() {
                return String.fromCharCode(this.__view.getUint16(this.__offset + fieldOffset, LITTLE_ENDIAN));
            },
            ...descriptorBase
        };

        if (!readonly) {
            descriptor.set = function (value) {
                this.__view.setUint16(this.__offset + fieldOffset, value.charCodeAt(0), LITTLE_ENDIAN);
            };
        }

        return descriptor;
    },
    createDescriptorSoA: createCharDescriptorSoA,
    readFromArray: readCharFromArray
};

/**
 * Fixed-length 8-bit string field.
 *
 * Strings are stored as a fixed-size buffer with zero padding.
 *
 * @param maxLength - Maximum number of characters stored.
 *
 * @example
 * ```ts
 * import { string8 } from '@dark-star/schema';
 *
 * const Sku = { value: string8(32) };
 * ```
 */
export const string8 = (maxLength: number): Field<string> => ({
    bytes: maxLength * Uint8Array.BYTES_PER_ELEMENT,
    alignment: Uint8Array.BYTES_PER_ELEMENT,
    typedArray: Uint8Array,
    createDescriptorAoS: (fieldOffset, readonly = false) => {
        const descriptor: PropertyDescriptorAoS<string> = {
            get() {
                const offset = this.__offset + fieldOffset;
                let value = '';

                for (let i = 0; i < maxLength; i++) {
                    const charCode = this.__view.getUint8(offset + i);

                    if (charCode === 0) {
                        return value;
                    }

                    value += String.fromCharCode(charCode);
                }

                return value;
            },
            ...descriptorBase
        };

        if (!readonly) {
            descriptor.set = function (value) {
                const offset = this.__offset + fieldOffset;

                for (let i = 0; i < maxLength; i++) {
                    const charCode = i < value.length ? value.charCodeAt(i) : 0;
                    this.__view.setUint8(offset + i, charCode & 0xff);
                }
            };
        }

        return descriptor;
    },
    createDescriptorSoA: createStringDescriptorSoA(maxLength),
    readFromArray: (array: readonly number[], index) => readStringFromArray(array, index, maxLength)
});

/**
 * Fixed-length 16-bit string field.
 *
 * Strings are stored as a fixed-size buffer with zero padding.
 *
 * @param maxLength - Maximum number of characters stored.
 *
 * @example
 * ```ts
 * import { string16 } from '@dark-star/schema';
 *
 * const DisplayName = { value: string16(64) };
 * ```
 */
export const string16 = (maxLength: number): Field<string> => ({
    bytes: maxLength * Uint16Array.BYTES_PER_ELEMENT,
    alignment: Uint16Array.BYTES_PER_ELEMENT,
    typedArray: Uint16Array,
    createDescriptorAoS: (fieldOffset, readonly = false) => {
        const descriptor: PropertyDescriptorAoS<string> = {
            get() {
                const offset = this.__offset + fieldOffset;
                let value = '';

                for (let i = 0; i < maxLength; i++) {
                    const charCode = this.__view.getUint16(offset + i * Uint16Array.BYTES_PER_ELEMENT, LITTLE_ENDIAN);

                    if (charCode === 0) {
                        return value;
                    }

                    value += String.fromCharCode(charCode);
                }

                return value;
            },
            ...descriptorBase
        };

        if (!readonly) {
            descriptor.set = function (value) {
                const offset = this.__offset + fieldOffset;

                for (let i = 0; i < maxLength; i++) {
                    const charCode = i < value.length ? value.charCodeAt(i) : 0;
                    this.__view.setUint16(offset + i * Uint16Array.BYTES_PER_ELEMENT, charCode, LITTLE_ENDIAN);
                }
            };
        }

        return descriptor;
    },
    createDescriptorSoA: createStringDescriptorSoA(maxLength),
    readFromArray: (array: readonly number[], index) => readStringFromArray(array, index, maxLength)
});
