export const StatusState = { Idle: 0, Working: 1, Complete: 2 } as const;
export type StatusState = (typeof StatusState)[keyof typeof StatusState];

export const statusLabel = (state: StatusState): string => {
	if (state === StatusState.Working) {
		return 'Working...';
	}
	if (state === StatusState.Complete) {
		return 'Complete';
	}
	return 'Idle';
};

export const statusClass = (state: StatusState): string => {
	if (state === StatusState.Working) {
		return 'status-pill status-working';
	}
	if (state === StatusState.Complete) {
		return 'status-pill status-complete';
	}
	return 'status-pill status-idle';
};

export const severityClass = (
	value: number,
	goodThreshold: number,
	warnThreshold: number,
	higherIsWorse: boolean = true
): string => {
	if (higherIsWorse) {
		if (value >= warnThreshold) {
			return 'result-value bad';
		}
		if (value >= goodThreshold) {
			return 'result-value warn';
		}
		return 'result-value good';
	}

	if (value <= goodThreshold) {
		return 'result-value bad';
	}
	if (value <= warnThreshold) {
		return 'result-value warn';
	}
	return 'result-value good';
};

export const formatNumber = (value: number): string => value.toLocaleString();
export const formatMs = (value: number): string => `${value.toFixed(1)}ms`;
export const formatFee = (value: number): string => `$${value.toFixed(2)}`;
