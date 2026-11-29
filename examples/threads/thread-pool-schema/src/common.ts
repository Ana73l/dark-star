import {
	createMutableSchemaViewClassAoS,
	float32,
	sizeOf,
	uint32,
	uint8
} from '@dark-star/schema';

export const ShipmentSchema = {
	id: uint32,
	weightKg: float32,
	distanceKm: float32,
	priority: uint8,
	risk: float32,
	fee: float32,
	score: float32
};

export const recordBytes: number = sizeOf(ShipmentSchema);
export const ShipmentView = createMutableSchemaViewClassAoS(ShipmentSchema);

export type ShipmentView = InstanceType<typeof ShipmentView>;

export type BufferLayout = {
	recordBytes: number;
	dataBytes: number;
	progressOffset: number;
	progressCount: number;
	totalBytes: number;
};

export type WorkerInitPayload = {
	buffer: SharedArrayBuffer;
	layout: BufferLayout;
	recordCount: number;
};

export type ShipmentSummary = {
	averageFee: number;
	averageScore: number;
	highRiskCount: number;
	maxFee: number;
};

const PROGRESS_STRIDE: number = Uint32Array.BYTES_PER_ELEMENT;

const alignTo = (value: number, alignment: number): number => {
	if (alignment === 0) {
		return value;
	}
	return Math.ceil(value / alignment) * alignment;
};

export const layoutFor = (recordCount: number, progressCount: number): BufferLayout => {
	const dataBytes = recordCount * recordBytes;
	const progressOffset = alignTo(dataBytes, PROGRESS_STRIDE);
	const totalBytes = progressOffset + progressCount * PROGRESS_STRIDE;

	return {
		recordBytes,
		dataBytes,
		progressOffset,
		progressCount,
		totalBytes
	};
};

export const createDataView = (buffer: SharedArrayBuffer, layout: BufferLayout): DataView =>
	new DataView(buffer as unknown as ArrayBuffer, 0, layout.dataBytes);

export const createProgressView = (buffer: SharedArrayBuffer, layout: BufferLayout): Uint32Array =>
	new Uint32Array(buffer as unknown as ArrayBuffer, layout.progressOffset, layout.progressCount);

export const seedShipments = (view: DataView, recordCount: number): void => {
	const row = new ShipmentView(view, 0);
	for (let i = 0; i < recordCount; i++) {
		row.__offset = i * recordBytes;
		row.id = i + 1;
		row.weightKg = 10 + Math.random() * 190;
		row.distanceKm = 25 + Math.random() * 2800;
		row.priority = Math.floor(Math.random() * 5);
		row.risk = Math.random();
		row.fee = 0;
		row.score = 0;
	}
};

const computeRecord = (row: ShipmentView): void => {
	const baseCost = row.weightKg * row.distanceKm * 0.018;
	const priorityBoost = 1 + row.priority * 0.08;
	const riskBoost = 1 + row.risk * 0.35;
	let fee = baseCost * priorityBoost * riskBoost;
	let score = fee * (1 - row.risk);

	for (let i = 0; i < 18; i++) {
		score = Math.fround(score * 1.013 + i * 0.37);
		fee = Math.fround(fee + (score * 0.0003));
	}

	row.fee = fee;
	row.score = score;
};

export const processRange = (
	view: DataView,
	start: number,
	end: number,
	progress?: Uint32Array,
	progressIndex?: number
): void => {
	const row = new ShipmentView(view, 0);
	const total = Math.max(0, end - start);
	const updateStride = progress ? Math.max(1, Math.floor(total / 40)) : 0;

	for (let i = start; i < end; i++) {
		row.__offset = i * recordBytes;
		computeRecord(row);

		if (progress && progressIndex !== undefined && updateStride > 0 && (i - start) % updateStride === 0) {
			progress[progressIndex] = Math.min(100, Math.floor(((i - start) / total) * 100));
		}
	}

	if (progress && progressIndex !== undefined) {
		progress[progressIndex] = 100;
	}
};

export const summarizeShipments = (view: DataView, recordCount: number): ShipmentSummary => {
	const row = new ShipmentView(view, 0);
	let totalFee = 0;
	let totalScore = 0;
	let maxFee = 0;
	let highRiskCount = 0;

	for (let i = 0; i < recordCount; i++) {
		row.__offset = i * recordBytes;
		totalFee += row.fee;
		totalScore += row.score;
		if (row.fee > maxFee) {
			maxFee = row.fee;
		}
		if (row.risk > 0.7) {
			highRiskCount++;
		}
	}

	return {
		averageFee: recordCount ? totalFee / recordCount : 0,
		averageScore: recordCount ? totalScore / recordCount : 0,
		highRiskCount,
		maxFee
	};
};
