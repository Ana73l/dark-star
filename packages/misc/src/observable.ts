/**
 * Observer callback type for an Observable.
 */
export type Observer<T> = (event: T) => void;

/**
 * Minimal observable implementation with permanent and one-shot subscribers.
 *
 * @example
 * ```ts
 * const stream = new Observable<number>();
 * stream.subscribe((value) => console.log(value));
 * stream.notify(123);
 * ```
 */
export class Observable<T> {
    #permanent: Observer<T>[] = [];
    #once: Observer<T>[] = [];

    /**
     * Subscribes a permanent observer.
     *
     * @param observer - Callback invoked on notifications.
     */
    public subscribe(observer: Observer<T>): void {
        if (!this.#permanent.includes(observer)) {
            this.#permanent.push(observer);
        }
    }

    /**
     * Subscribes a one-shot observer.
     *
     * The observer is removed after the next notification.
     *
     * @param observer - Callback invoked once.
     */
    public once(observer: Observer<T>): void {
        const permanentIndex = this.#permanent.indexOf(observer);
        if (permanentIndex > -1) {
            this.#permanent.splice(permanentIndex, 1);
        }
        
        if (!this.#once.includes(observer)) {
            this.#once.push(observer);
        }
    }

    /**
     * Notifies all observers.
     *
     * @param value - Payload value.
     */
    public notify(value: T): void {
        for (const observer of this.#permanent) {
            observer(value);
        }
        for (const observer of this.#once) {
            observer(value);
        }
        this.#once.length = 0;
    }

    /**
     * Unsubscribes an observer from both permanent and one-shot lists.
     *
     * @param observer - Callback to remove.
     */
    public unsubscribe(observer: Observer<T>): void {
        const permanentIndex = this.#permanent.indexOf(observer);
        if (permanentIndex > -1) {
            this.#permanent.splice(permanentIndex, 1);
        }
        
        const onceIndex = this.#once.indexOf(observer);
        if (onceIndex > -1) {
            this.#once.splice(onceIndex, 1);
        }
    }
}

