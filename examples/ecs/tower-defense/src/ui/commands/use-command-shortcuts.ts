import { onCleanup } from 'solid-js';

interface CommandShortcuts {
	readonly build: () => void;
	readonly upgrade: () => void;
	readonly changeView: () => void;
	readonly placing: () => boolean;
}

/** Route keyboard input through the button handlers and release the listener with the panel. */
export const useCommandShortcuts = (commands: CommandShortcuts): void => {
	const shortcut = (event: KeyboardEvent) => {
		if (event.repeat || event.altKey || event.metaKey || event.ctrlKey) {
			return;
		}
		if (event.target instanceof Element && event.target.closest('select')) {
			return;
		}
		if (document.querySelector('dialog[open]')) {
			return;
		}

		switch (event.code) {
			case 'KeyB':
				commands.build();
				break;
			case 'KeyU':
				commands.upgrade();
				break;
			case 'KeyM':
				commands.changeView();
				break;
			case 'Escape':
				if (commands.placing()) {
					commands.build();
				}
				break;
		}
	};

	window.addEventListener('keydown', shortcut);
	onCleanup(() => window.removeEventListener('keydown', shortcut));
};
