/** GPU buffer allocation and copy operations used by the shared arenas. */
export interface BufferStorage<TBuffer, TData> {
	readonly maxBufferSize: number;
	create(size: number): TBuffer;
	write(buffer: TBuffer, offset: number, data: TData, start?: number, count?: number): void;
	destroy(buffer: TBuffer): void;
}
